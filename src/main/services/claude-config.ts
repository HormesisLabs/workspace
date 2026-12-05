import { readFile, mkdir, unlink } from 'fs/promises'
import { existsSync, readFileSync, writeFileSync, accessSync, constants, mkdirSync, statSync } from 'fs'
import { rewriteSettingsAtomic } from './settings-atomic-write'
import { backupConfigFile, backupConfigFileSync } from './config-backup'
import { recordClaudeDestination } from './claude-destinations'
import { rewriteClaudeJson } from './accounts/claude-config-file'
import { apiPort } from './instance'
import { PANE_KEY_PATH_ENV } from './pane-route'
import { assertPrimaryForGlobalWrite } from './instance'
import { homedir } from 'os'
import { join, dirname, isAbsolute } from 'path'
import { app } from 'electron'
import { getLogger } from './logger'
import { getApiKeyPath } from './api-auth'
import { hookToastScript, PERMISSION_HOOK_TIMEOUT_SEC, POLL_HOOK_TIMEOUT_SEC, SUBAGENT_HOOK_TIMEOUT_SEC, FRESH_HOOK_TIMEOUT_SEC } from './hook-toast-script'
import { SUBAGENT_HOOK_MATCHER } from '../../shared/subagent-guard'
import { claudeMcpJsonPath } from './claude-paths'
import { pathReach } from './claude-destinations'
import { installedClaudeVersion, supportsPermissionDenied } from './claude-capabilities'
import { resolveNodeCommand, mcpServerCommand, reclaimsDevServerEntry } from './mcp-server-entry'
import { isUsableNode, noteSetupOutcome } from './node-runtime'
import { restrictIfKeyed } from './key-holding-files'
import { launchOf, sameLaunch, staleWorkspaceKey, WORKSPACE_KEY_ENV, type McpLaunch } from './mcp-entry-key'
import { NODE_MISSING_NOTICE } from '../../shared/global-config-consent'
import { claudeStatusLineScript } from './claude-statusline-script'
import {
  STATUSLINE_MARKER, enableStatusLine, disableStatusLine, installedStatusLine, readState,
  type StatusLinePaths, type EnableOutcome, type DisableOutcome,
} from './claude-statusline'

// Node-resolution helpers moved to mcp-server-entry.ts (shared with the
// Codex installer). Re-exported so existing imports/tests keep working.
export { nodeCandidatePaths, resolveNodeCommand, mcpServerArgsPath } from './mcp-server-entry'

/**
 * Self-install into the user's Claude Code config.
 *
 * Two artifacts to wire up so the workspace becomes invisible to the
 * agent layer:
 *
 *   1. `~/.claude.json` — Claude Code's MCP server registry. Adding
 *      `hormesis-workspace` here lets `claude` discover the workspace's
 *      MCP tools (workspace.openClaudePane, workspace.toast, ...) from
 *      every CLI session — inside the workspace, in iTerm, anywhere.
 *
 *   2. `~/.claude/settings.json` — Hook config. Adding Notification
 *      and Stop hooks pings the workspace's `/api/toast` endpoint when
 *      a Claude session asks for input or finishes, and a PostToolUse
 *      hook pings `/api/agent-tool-done` (silently) so a pane whose
 *      permission prompt was ANSWERED stops reading as blocked — the
 *      one transition Claude Code fires no event for (#100).
 *
 * Both files are user-owned and likely already populated. We merge
 * minimally: don't touch any existing keys, never reorder, and always
 * keep a copy of the file in userData before changing it (G2a A7: never a
 * `.bak` beside it, which is the user's name to use).
 */

const logger = getLogger('claude-config')

// Claude Code reads MCP server configs from `.claude.json` (NOT
// ~/.claude/mcp.json — that file exists in some setups but claude
// silently ignores it). Confirmed empirically with `claude mcp list`:
// only entries in `.claude.json` show up as registered servers.
// History: an earlier iteration of this module mistakenly pointed at
// ~/.claude/mcp.json AND added a "legacy cleanup" that stripped from
// `.claude.json` on boot. The net effect was that every HW restart
// deleted the working entry from the canonical file. Both bugs are
// fixed here — single source of truth + no cleanup.
//
// WHICH `.claude.json` is platform-dependent: Windows panes are pinned
// to CLAUDE_CONFIG_DIR=~/.claude, so claude reads ~/.claude/.claude.json
// there; macOS/Linux use the default ~/.claude.json. `claudeMcpJsonPath`
// (shared with pty-manager, which sets the env) resolves the right one —
// writing to the wrong file is exactly what broke workspace.* tools in
// Windows panes before.
const DEFAULT_CLAUDE_MCP_JSON = claudeMcpJsonPath()
const DEFAULT_CLAUDE_SETTINGS = join(homedir(), '.claude', 'settings.json')
const WORKSPACE_MCP_NAME = 'hormesis-workspace'
export const HOOK_MARKER = 'hormesis-workspace-toast'

/** Build a Notification/Stop hook command that invokes the toast script via an
 *  absolute Node path. Both the node path and the script path are JSON.stringify'd
 *  for shell quoting — the resolved absolute node command is never a bare `node`,
 *  which fails when node isn't on the hook shell's PATH. */
export function buildHookCommand(
  nodeCommand: string,
  scriptPath: string,
  kind: 'notification' | 'stop' | 'tooldone' | 'compact' | 'stopfailure' | 'permission' | 'poll' | 'prompt' | 'subagent' | 'denied' | 'fresh',
): string {
  const nodePath = JSON.stringify(nodeCommand)
  const quotedScript = JSON.stringify(scriptPath)
  return `${nodePath} ${quotedScript} ${kind} # ${HOOK_MARKER}`
}

/** Every hook Workspace installs into Claude's settings, merged into `hooks` (mutated) beside the user's own. Pure:
 *  the 277 real-PTY suite passes the same set to a test Claude with --settings. */
export function applyWorkspaceHooks(hooks: Record<string, unknown>, nodeCommand: string, scriptPath: string, opts: { permissionDenied?: boolean | null } = {}): Record<string, unknown> {
  const notificationCmd = buildHookCommand(nodeCommand, scriptPath, 'notification')
  const stopCmd = buildHookCommand(nodeCommand, scriptPath, 'stop')
  const toolDoneCmd = buildHookCommand(nodeCommand, scriptPath, 'tooldone')
  hooks.Notification = mergeHookEntry(hooks.Notification, notificationCmd)
  hooks.Stop = mergeHookEntry(hooks.Stop, stopCmd)
  // Fires on every tool call — the script exits in ~29ms without touching
  // the network unless HORMESIS_PANE_ID says it's a workspace pane.
  hooks.PostToolUse = mergeHookEntry(hooks.PostToolUse, toolDoneCmd)
  const compactCmd = buildHookCommand(nodeCommand, scriptPath, 'compact')
  hooks.PreCompact = mergeHookEntry(hooks.PreCompact, compactCmd)
  hooks.PostCompact = mergeHookEntry(hooks.PostCompact, compactCmd)
  // A turn that failed on a usage/rate limit: automatic account moves (opt-in).
  hooks.StopFailure = mergeHookEntry(hooks.StopFailure, buildHookCommand(nodeCommand, scriptPath, 'stopfailure'))
  // Approve from map (193): answers a native permission prompt from a card.
  // Runs beside the in-pane dialog and prints nothing unless Workspace
  // decides, so the dialog is never held; the long timeout only bounds how
  // long the card stays answerable (the script exits itself far sooner).
  hooks.PermissionRequest = mergeHookEntry(hooks.PermissionRequest, buildHookCommand(nodeCommand, scriptPath, 'permission'), PERMISSION_HOOK_TIMEOUT_SEC)
  // 277: agent messages that are never typed. A turn start (UserPromptSubmit; prints nothing), and the wake poll:
  // run in the background (async) and allowed to wake Claude on exit 2 (asyncRewake), armed when a turn ends,
  // when a session starts or resumes, and at Claude's idle prompt. See hook-wake.ts.
  const pollCmd = buildHookCommand(nodeCommand, scriptPath, 'poll')
  hooks.UserPromptSubmit = mergeHookEntry(hooks.UserPromptSubmit, buildHookCommand(nodeCommand, scriptPath, 'prompt'))
  // 320: with its own long timeout — without one Claude kills an async hook at its 600 s default (measured on 2.1.289),
  // and an idle agent then has no wake poll until its next turn.
  hooks.Stop = mergeHookEntry(hooks.Stop, pollCmd, POLL_HOOK_TIMEOUT_SEC, ASYNC_REWAKE)
  hooks.SessionStart = mergeHookEntry(hooks.SessionStart, pollCmd, POLL_HOOK_TIMEOUT_SEC, ASYNC_REWAKE)
  // 725: after a `/clear`, synchronously: the new conversation starts with the hand-off Workspace holds for the pane.
  hooks.SessionStart = mergeHookEntry(hooks.SessionStart, buildHookCommand(nodeCommand, scriptPath, 'fresh'), FRESH_HOOK_TIMEOUT_SEC, { matcher: OWNED_HOOK_MATCHERS.SessionStart.fresh })
  hooks.Notification = mergeHookEntry(hooks.Notification, pollCmd, POLL_HOOK_TIMEOUT_SEC, { ...ASYNC_REWAKE, matcher: OWNED_HOOK_MATCHERS.Notification.poll })
  // 366: inside a Workspace pane the built-in subagent tools are refused (the script exits at once outside one).
  hooks.PreToolUse = mergeHookEntry(hooks.PreToolUse, buildHookCommand(nodeCommand, scriptPath, 'subagent'), SUBAGENT_HOOK_TIMEOUT_SEC, { matcher: OWNED_HOOK_MATCHERS.PreToolUse.subagent })
  // 421: a tool call the permission check refused in auto mode. No prompt is drawn for it; this hook tells Workspace
  // at once (the script sends the tool's name and a hash of the call, never its text).
  // r3: written ONLY for a Claude Code known to accept the event (claude-capabilities.ts). For a known older one ours
  // is taken out again (a downgrade); with the version unknown the event is left exactly as it is. The Stop hook's
  // transcript read raises the same item on every version, so nothing depends on this entry.
  if (opts.permissionDenied === true) hooks.PermissionDenied = mergeHookEntry(hooks.PermissionDenied, buildHookCommand(nodeCommand, scriptPath, 'denied'))
  else if (opts.permissionDenied === false) {
    const rest = withoutWorkspaceHooks({ hooks: { PermissionDenied: hooks.PermissionDenied } })
    if (rest) { if ((rest.hooks as Record<string, unknown> | undefined)?.PermissionDenied) hooks.PermissionDenied = (rest.hooks as Record<string, unknown>).PermissionDenied; else delete hooks.PermissionDenied }
  }
  return hooks
}

/** 421 r3: is the refusal hook as it should be for this Claude Code? Present and working where the event is known to be
 *  accepted; ABSENT (ours) where it is known not to be; left alone, whatever it is, when the version is unknown. */
export function refusalHookCurrent(hooks: Record<string, unknown>, supported: boolean | null): boolean {
  if (supported === null) return true
  return supported ? existingHookWorks(hooks.PermissionDenied) && hasWorkspaceHook(hooks.PermissionDenied, 'denied') : !hasWorkspaceHook(hooks.PermissionDenied, 'denied')
}

function mcpServerEntry(): {
  type: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
} {
  return {
    // Without `type: "stdio"`, claude silently drops the entry (observed
    // empirically: a registered entry without this field is missing from
    // claude's MCP server list). The other working entries (domorbit,
    // homeroom-finance) all carry it.
    type: 'stdio',
    // Shared command/args/env — see mcp-server-entry.ts (also feeds the
    // Codex installer).
    ...mcpServerCommand(),
  }
}

interface InstallReport {
  mcp: { status: 'installed' | 'updated' | 'unchanged' | 'error'; message?: string }
  hooks: { status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'; message?: string }
  /** 411: no Node.js to run the hooks and the server with, so the entries that need it were NOT written. */
  nodeMissing?: boolean
}

/** W1 #3: the current key into the Workspace entry of `mcpJson`, as the file is when written (under Claude's own lock),
 *  and nothing else: the entry's command, server and other settings stay. A copy goes to userData first (G2a A7).
 *  W1 r2 (REVIEW-W1-CODEX 3): bound to the entry chosen before that wait (`launch`): one that now launches another command
 *  or server was not chosen, so it is left as it is and the report says so. */
async function refreshEntryKey(mcpJson: string, key: string, launch: McpLaunch): Promise<InstallReport['mcp']> {
  await backupConfigFile(mcpJson)
  let moved = false
  const outcome = await rewriteClaudeJson(mcpJson, (fresh) => {
    moved = false
    const servers = (fresh.mcpServers as Record<string, unknown> | undefined) ?? {}
    const entry = servers[WORKSPACE_MCP_NAME] as ({ env?: Record<string, unknown> } & McpLaunch) | undefined
    if (!entry || typeof entry !== 'object' || !staleWorkspaceKey(entry.env, key)) return null
    if (!sameLaunch(entry, launch)) { moved = true; return null }
    return { ...fresh, mcpServers: { ...servers, [WORKSPACE_MCP_NAME]: { ...entry, env: { ...entry.env, [WORKSPACE_KEY_ENV]: key } } } }
  })
  if (outcome === 'busy') return { status: 'error', message: `${mcpJson} stayed locked while Claude saved it, so Workspace's entry kept its old key. Check again in a moment.` }
  if (typeof outcome === 'object') return { status: 'error', message: outcome.error }
  if (moved) return { status: 'unchanged', message: `Workspace's entry in ${mcpJson} was changed to run something else while its key was refreshed; it was left as it is.` }
  return { status: outcome === 'written' ? 'updated' : 'unchanged' }
}

/** Does this MCP server file read the pane route (F4)? A server without it predates F4 and must be replaced. */
function serverRoutesByPane(serverPath: string): boolean {
  try {
    return readFileSync(serverPath, 'utf8').includes(PANE_KEY_PATH_ENV)
  } catch {
    return false
  }
}

/**
 * Idempotent merge of the workspace's MCP entry + (optionally) the
 * notification hooks into the user's Claude config files. Returns a
 * report describing what changed; safe to call repeatedly.
 */
export async function installIntoClaude(opts: {
  withHooks: boolean
  /** When true, only writes the MCP entry if there isn't already a working
   *  one in `~/.claude.json` (no entry, or entry pointing at a missing
   *  args[0] file). Used by the boot-time auto-install so we never clobber
   *  a hand-tuned config — that has happened in practice (Electron's
   *  `process.execPath` isn't a usable `node`, so rewriting on every boot
   *  would replace a working `command: "node"` entry with a broken one). */
  onlyInstallIfMissing?: boolean
  /** Another Claude config directory's files (an account profile, S4). The
   *  default is the user's own `.claude.json` + `~/.claude/settings.json`. */
  paths?: { mcpJson: string; settings: string }
}): Promise<InstallReport> {
  assertPrimaryForGlobalWrite('Install into Claude (MCP entry, hooks)')
  const CLAUDE_MCP_JSON = opts.paths?.mcpJson ?? DEFAULT_CLAUDE_MCP_JSON
  const CLAUDE_SETTINGS = opts.paths?.settings ?? DEFAULT_CLAUDE_SETTINGS
  // G2a A5: another folder (an account profile) is on Remove's list before anything is written there.
  if (opts.paths) recordClaudeDestination({ mcpJson: CLAUDE_MCP_JSON, settings: CLAUDE_SETTINGS })
  const report: InstallReport = {
    mcp: { status: 'unchanged' },
    hooks: { status: 'skipped' },
  }

  // ── ~/.claude.json mcpServers merge ──
  try {
    let json: Record<string, unknown> = {}
    let existed = false
    // G1b A15: a `.bak` an earlier version wrote beside the config holds the live key (no rotation), so it is made
    // owner-only whether or not the config itself is there (r4: the config may be gone while its backup stays).
    if (existsSync(`${CLAUDE_MCP_JSON}.bak`)) restrictIfKeyed(`${CLAUDE_MCP_JSON}.bak`)
    if (existsSync(CLAUDE_MCP_JSON)) {
      existed = true
      const raw = await readFile(CLAUDE_MCP_JSON, 'utf8')
      // G1b A15: a config that already holds the Workspace key is owner-only from here on, written or not.
      restrictIfKeyed(CLAUDE_MCP_JSON, raw)
      try {
        json = JSON.parse(raw) as Record<string, unknown>
      } catch (err) {
        report.mcp = {
          status: 'error',
          message: `${CLAUDE_MCP_JSON} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        }
        return noted(report, opts.paths)
      }
    }
    const mcpServers = (json.mcpServers as Record<string, unknown> | undefined) ?? {}
    const desired = mcpServerEntry()
    const existing = mcpServers[WORKSPACE_MCP_NAME] as {
      type?: string
      command?: string
      args?: string[]
      env?: Record<string, string>
    } | undefined
    // We deliberately don't compare env: the api-key embedded there is
    // expected to update across installs without flagging the entry as
    // changed, but if type/command/args drift we always rewrite. The
    // type field is what claude requires to recognise an MCP entry at all
    // — entries missing it are silently dropped from the server list.
    const isSame =
      existing &&
      existing.type === desired.type &&
      existing.command === desired.command &&
      JSON.stringify(existing.args) === JSON.stringify(desired.args) &&
      existing.env?.HORMESIS_API_KEY === desired.env.HORMESIS_API_KEY
    // Boot-time auto-install: leave a working entry alone. "Working" =
    //   - args[0] points at a real file AND
    //   - command is an absolute path that exists.
    // The absolute-path requirement was added after we observed claude
    // ignoring entries with `command: "node"` — claude's MCP spawn doesn't
    // do PATH lookup, so a bare command silently fails to launch and
    // every claude session reports "MCP not connected". An installed entry
    // with bare command is treated as broken and rewritten with our
    // resolved absolute Node path.
    const existingWorks =
      !!existing &&
      existing.type === 'stdio' &&
      !!existing.args?.[0] &&
      existsSync(existing.args[0]) &&
      !!existing.command &&
      isAbsolute(existing.command) &&
      existsSync(existing.command)
    // F4d: a working entry is only preserved if its server routes by pane (reads PANE_KEY_PATH_ENV). A stale build
    // would send every agent's tool calls — a demo instance's included — to 7020 with this app's key. Measured on the
    // founder's machine after release210: all four Claude configs still pointed at a 13 Sep server without the route.
    // 549 (#129): nor one an installed app must take back: a dev checkout's server (mcp-server-entry reclaimsDevServerEntry).
    const skipBecausePreservingWorking = !!opts.onlyInstallIfMissing && existingWorks && serverRoutesByPane(existing!.args![0])
      && !reclaimsDevServerEntry(existing!.args![0], desired.args[0], { packaged: app.isPackaged, platform: process.platform })
    if (skipBecausePreservingWorking) {
      report.mcp = { status: 'unchanged' }
    }
    // 411: no Node found. A bare `node` is never written: Claude cannot start the server with it, and nothing would
    // say so. An entry that already works is left as it is; otherwise the report says what is missing.
    const nodeFound = isUsableNode(desired.command)
    if (!nodeFound) report.mcp = existingWorks ? { status: 'unchanged' } : { status: 'error', message: NODE_MISSING_NOTICE }
    // W1 #3 (REVIEW-RC357-INTERACTION-CODEX 3): an entry kept above (a working server that routes by pane, or one that
    // runs on its own Node when none is found) still gets the current key when RC F1 replaced it. A Claude outside a
    // Workspace pane sends the embedded key (mcp-server/route.ts), so the retired one failed every authenticated call.
    // Only the key changes, under the grant this install already runs under (rewriteClaudeJson asks again as it writes).
    if ((skipBecausePreservingWorking || (!nodeFound && existingWorks)) && staleWorkspaceKey(existing!.env, desired.env.HORMESIS_API_KEY)) {
      report.mcp = await refreshEntryKey(CLAUDE_MCP_JSON, desired.env.HORMESIS_API_KEY, launchOf(existing!))
    }
    if (nodeFound && !isSame && !skipBecausePreservingWorking) {
      if (existed) await backupConfigFile(CLAUDE_MCP_JSON) // G2a A7: in userData, never a .bak in HOME
      // Create ~/.claude/ if it's not there yet (fresh-install machines).
      // The file write would otherwise ENOENT.
      if (!existsSync(dirname(CLAUDE_MCP_JSON))) {
        await mkdir(dirname(CLAUDE_MCP_JSON), { recursive: true })
      }
      // A12 (357 G2b): the entry goes into the file as it is NOW, read again under Claude's own lock, never into the copy
      // read before the backup: a preference Claude (or the user) saved during that wait stays.
      const outcome = await rewriteClaudeJson(CLAUDE_MCP_JSON, (fresh) => {
        const servers = { ...((fresh.mcpServers as Record<string, unknown> | undefined) ?? {}) }
        if (JSON.stringify(servers[WORKSPACE_MCP_NAME]) === JSON.stringify(desired)) return null
        servers[WORKSPACE_MCP_NAME] = desired
        return { ...fresh, mcpServers: servers }
      })
      report.mcp = outcome === 'busy' ? { status: 'error', message: `${CLAUDE_MCP_JSON} stayed locked while Claude saved it, so Workspace's entry was not written. Check again in a moment.` }
        : typeof outcome === 'object' ? { status: 'error', message: outcome.error }
        : { status: existing ? 'updated' : 'installed' }
    }
  } catch (err) {
    report.mcp = { status: 'error', message: err instanceof Error ? err.message : String(err) }
  }

  // ── ~/.claude/settings.json hooks merge (optional) ──
  if (opts.withHooks) {
    try {
      // Write a small Node.js script to appData that the hook commands
      // invoke via an absolute Node executable (see resolveNodeCommand). A Node
      // script keeps the hook shell-agnostic — works in bash, PowerShell,
      // cmd.exe, zsh — on every platform without escaping issues. The script
      // reads the API key from disk, POSTs to the workspace's /api/toast
      // endpoint, and exits.
      //
      // THIS RUNS BEFORE THE PRESERVE-WORKING SHORT-CIRCUIT BELOW, and that
      // ordering is load-bearing. The short-circuit exists to protect the
      // absolute node path recorded in settings.json — it says nothing about
      // the SCRIPT, and leaving a stale hook-toast.js on disk is how a change
      // to what the hook reports (e.g. #93's `lastMessage`) would ship dead to
      // every existing install while reporting "hooks=unchanged". Rewriting
      // the script is safe: same path, no settings mutation.
      const keyPath = getApiKeyPath()
      const scriptPath = join(app.getPath('userData'), 'hook-toast.js')
      // 421 r3: does the installed Claude Code accept the PermissionDenied event? (null: unknown.)
      const permissionDenied = supportsPermissionDenied(await installedClaudeVersion())
      knownPermissionDenied = permissionDenied
      try {
        const scriptSrc = hookToastScript(keyPath, apiPort())
        // Only touch the file when the contents actually differ, so a boot
        // that changes nothing doesn't churn the mtime.
        const onDisk = existsSync(scriptPath) ? readFileSync(scriptPath, 'utf8') : null
        if (onDisk !== scriptSrc) writeFileSync(scriptPath, scriptSrc, 'utf8')
      } catch (err) {
        logger.warn(`failed to write hook-toast.js: ${err}`)
      }
      const seen = readSettings(CLAUDE_SETTINGS)
      if ('error' in seen) {
        report.hooks = { status: 'error', message: seen.error }
        return noted(report, opts.paths)
      }
      // Boot-time install: if BOTH hooks already point at a node + script that
      // exist, leave settings.json alone. Rewriting on every boot risks
      // replacing a working absolute path with resolveNodeCommand()'s
      // bare-`node` fallback (see existingHookWorks) — after which toasts die
      // silently. The script itself was already refreshed above.
      // PostToolUse is part of the required set, not an optional extra: without
      // it the blocked latch has no way to clear when a permission prompt is
      // answered (#100), so an install that predates it must be upgraded rather
      // than preserved.
      if (opts.onlyInstallIfMissing && workspaceHooksCurrent(seen.hooks, permissionDenied)) {
        report.hooks = { status: 'unchanged' }
        logger.info(`installIntoClaude: mcp=${report.mcp.status} hooks=unchanged (preserved working)`)
        return noted(report, opts.paths)
      }
      // Emit an absolute Node path, never a bare `node` — see resolveNodeCommand()
      // for why (standalone claude.exe has no node on the hook shell's PATH). The
      // same resolver backs the MCP command, so both are fixed together.
      const nodeCommand = resolveNodeCommand()
      // 411: no Node found, so no hook is written: each would exit 127 in every Claude session, in Workspace or not.
      // Hooks that already run (their own absolute Node still exists) are left as they are.
      if (!isUsableNode(nodeCommand)) {
        report.hooks = existingHookWorks(seen.hooks.Stop) && existingHookWorks(seen.hooks.Notification)
          ? { status: 'unchanged' }
          : { status: 'error', message: NODE_MISSING_NOTICE }
        return noted(report, opts.paths)
      }
      // 578: the merge reads afresh and has no await before its write. What another writer put there while the version
      // probe or the Node lookup above ran is kept, no other install or permission sync can run between the two, and the
      // rename shows Claude a whole file. Not covered: a write already in flight (the status line's async compare-and-write,
      // the human's Remove), which was as exposed before.
      const now = readSettings(CLAUDE_SETTINGS)
      if ('error' in now) {
        report.hooks = { status: 'error', message: now.error }
        return noted(report, opts.paths)
      }
      const beforeJson = JSON.stringify(now.hooks)
      applyWorkspaceHooks(now.hooks, nodeCommand, scriptPath, { permissionDenied })
      const afterJson = JSON.stringify(now.hooks)
      if (afterJson !== beforeJson) {
        // RC F2 (Kip RC r2 3): a Remove that ran during the version probe has taken the answer back; asked again in this
        // synchronous step, which writes.
        assertPrimaryForGlobalWrite('Install into Claude (hooks in settings.json)')
        if (now.existed) backupConfigFileSync(CLAUDE_SETTINGS) // G2a A7: in userData, never a .bak in HOME
        if (!existsSync(dirname(CLAUDE_SETTINGS))) mkdirSync(dirname(CLAUDE_SETTINGS), { recursive: true })
        // A12 (357 G2b): compare-and-retry. The merge is made again on the file as it is right before the rename, so a
        // preference another process saved during the backup or the merge is kept.
        const written = rewriteSettingsAtomic(CLAUDE_SETTINGS, (raw): { out: string | null; outcome: InstallReport['hooks'] } => {
          const fresh = settingsFromText(CLAUDE_SETTINGS, raw)
          if ('error' in fresh) return { out: null, outcome: { status: 'error', message: fresh.error } }
          const before = JSON.stringify(fresh.hooks)
          applyWorkspaceHooks(fresh.hooks, nodeCommand, scriptPath, { permissionDenied })
          if (JSON.stringify(fresh.hooks) === before) return { out: null, outcome: { status: 'unchanged' } }
          fresh.json.hooks = fresh.hooks
          return { out: JSON.stringify(fresh.json, null, 2), outcome: { status: fresh.existed && before !== '{}' ? 'updated' : 'installed' } }
        })
        report.hooks = written !== 'busy' ? written : { status: 'error', message: `${CLAUDE_SETTINGS} kept changing while Workspace wrote its hooks; Check again in a moment.` }
      } else {
        report.hooks = { status: 'unchanged' }
      }
    } catch (err) {
      report.hooks = { status: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }

  logger.info(`installIntoClaude: mcp=${report.mcp.status} hooks=${report.hooks.status}`)
  return noted(report, opts.paths)
}

/** 411: mark a report whose entries could not be written for want of Node, and record it for the user's own setup
 *  (an account profile's install does not speak for it). */
function noted(report: InstallReport, profile: unknown): InstallReport {
  const blocked = report.mcp.message === NODE_MISSING_NOTICE || report.hooks.message === NODE_MISSING_NOTICE
  if (blocked) {
    report.nodeMissing = true
    logger.warn(`installIntoClaude: no Node.js found; mcp=${report.mcp.status} hooks=${report.hooks.status} (nothing that needs it was written)`)
  }
  if (!profile) {
    const other = [report.mcp, report.hooks].filter((s) => s.status === 'error' && s.message !== NODE_MISSING_NOTICE).map((s) => s.message ?? 'failed')
    noteSetupOutcome('claude', { nodeMissing: blocked, problem: other.length ? other.join('; ') : null })
  }
  return report
}

/**
 * Add or replace our hook command inside an existing hook section.
 * Claude Code's hook config shape:
 *   "Notification": [ { "matcher": "*", "hooks": [ { type, command } ] } ]
 * We find any block whose hooks include a command tagged with our
 * HOOK_MARKER and replace it; otherwise we append a fresh block.
 */
/**
 * Is there already a hormesis hook command in `existing` whose Node path and
 * script path both resolve on disk? Mirrors the MCP block's `existingWorks`
 * rule so the boot-time `onlyInstallIfMissing` install leaves a WORKING hook
 * alone.
 *
 * Why this matters: `resolveNodeCommand()` is not stable — it probes
 * `which`/`where` with a 3s timeout and falls back to a bare `node` as a last
 * resort. Without this guard, one boot where the probe times out under load
 * rewrites a good absolute-path hook to bare `node`, and toasts then fail
 * silently forever (the failure happens inside claude's hook shell, so nothing
 * surfaces). Same clobber-a-working-config bug `onlyInstallIfMissing` was
 * added to prevent for MCP.
 *
 * `exists` is injectable for tests.
 */
/**
 * Is this path something we can actually execute?
 *
 * `existsSync` is not enough, and the difference is what kept a broken install
 * broken. A test run with a temp userData dir wrote its own paths into the
 * REAL ~/.claude/settings.json, including a 10-byte non-executable stub named
 * `node`. That stub EXISTS, so the preserve-working guard below declared the
 * install healthy and refused to repair it — on every boot, forever — while
 * every Stop / Notification / PostToolUse hook died with "Permission denied".
 *
 * Checking the executable bit is what lets the guard fail, which is what lets
 * the reinstall path run and fix it.
 */
function isExecutableFile(p: string): boolean {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function existingHookWorks(
  existing: unknown,
  exists: (p: string) => boolean = existsSync,
  executable: (p: string) => boolean = isExecutableFile,
): boolean {
  if (!Array.isArray(existing)) return false
  for (const block of existing as Array<Record<string, unknown>>) {
    const hooksArr = (block?.hooks as Array<Record<string, unknown>> | undefined) ?? []
    for (const h of hooksArr) {
      const cmd = h?.command
      if (typeof cmd !== 'string' || !cmd.includes(HOOK_MARKER)) continue
      // Shape: "<abs node>" "<script>" <kind> # hormesis-workspace-toast
      // Both paths are JSON.stringify'd by buildHookCommand, so read them back
      // as JSON string tokens.
      const tokens = cmd.match(/"(?:[^"\\]|\\.)*"/g)
      if (!tokens || tokens.length < 2) return false
      try {
        const nodePath = JSON.parse(tokens[0]) as string
        const scriptPath = JSON.parse(tokens[1]) as string
        // Node must be EXECUTABLE, not merely present — see isExecutableFile.
        return (
          isAbsolute(nodePath) &&
          exists(nodePath) &&
          executable(nodePath) &&
          exists(scriptPath)
        )
      } catch {
        return false
      }
    }
  }
  return false
}

/** 277: how the wake poll runs — in the background, allowed to wake Claude when it exits 2. */
const ASYNC_REWAKE = { async: true, asyncRewake: true } as const

/** Which of our hooks a command is: the kind argument after the script path (`… "<script>" stop # marker`). */
function workspaceHookKind(command: unknown): string | null {
  if (typeof command !== 'string' || !command.includes(HOOK_MARKER)) return null
  return new RegExp(`"\\s+([a-z]+)\\s+#\\s*${HOOK_MARKER}`).exec(command)?.[1] ?? null
}

/** Does this event hold our hook of this kind? */
export function hasWorkspaceHook(existing: unknown, kind: string): boolean {
  if (!Array.isArray(existing)) return false
  return (existing as Array<Record<string, unknown>>).some((block) =>
    ((block?.hooks as Array<Record<string, unknown>> | undefined) ?? []).some((h) => workspaceHookKind(h?.command) === kind))
}

/** 320: every wake poll of ours (Stop, SessionStart, idle_prompt) carries POLL_HOOK_TIMEOUT_SEC. */
export function pollHooksCurrent(hooks: Record<string, unknown>): boolean {
  return ['Stop', 'SessionStart', 'Notification'].every((event) => {
    const blocks = hooks[event]
    if (!Array.isArray(blocks)) return false
    const polls = (blocks as Array<Record<string, unknown>>).flatMap((b) => ((b?.hooks as Array<Record<string, unknown>> | undefined) ?? []))
      .filter((h) => workspaceHookKind(h?.command) === 'poll')
    return polls.length > 0 && polls.every((h) => h.timeout === POLL_HOOK_TIMEOUT_SEC)
  })
}

/** 366: our subagent guard sits on PreToolUse under the Agent|Task matcher, with a node and script that exist. */
export function subagentGuardCurrent(hooks: Record<string, unknown>): boolean {
  const blocks = hooks.PreToolUse
  if (!Array.isArray(blocks) || !existingHookWorks(blocks)) return false
  return (blocks as Array<Record<string, unknown>>).some((b) => b?.matcher === SUBAGENT_HOOK_MATCHER &&
    ((b?.hooks as Array<Record<string, unknown>> | undefined) ?? []).some((h) => workspaceHookKind(h?.command) === 'subagent'))
}

/**
 * J4 (port of an earlier contributor’s dddadf66d): does any event hold two of our hooks of one kind? Every kind is there once per event
 * (Stop has `stop` and `poll`: two kinds). A second copy comes from another build of Workspace or a hand edit; the
 * install then rewrote both in place into identical twins and called the result unchanged: two wake polls per turn
 * end, session start and idle prompt, two permission requests per prompt. Other people's hooks never count.
 */
export function hookKindsUnique(hooks: Record<string, unknown>): boolean {
  for (const blocks of Object.values(hooks)) {
    if (!Array.isArray(blocks)) continue
    const seen = new Set<string>()
    for (const block of blocks as Array<Record<string, unknown>>) {
      const list = block?.hooks
      for (const h of Array.isArray(list) ? list as Array<Record<string, unknown>> : []) {
        const kind = workspaceHookKind(h?.command)
        if (!kind) continue
        if (seen.has(kind)) return false
        seen.add(kind)
      }
    }
  }
  return true
}

/** The matcher each of ours is installed under, where it is not "every" (`applyWorkspaceHooks` passes the same). */
const OWNED_HOOK_MATCHERS: Record<string, Record<string, string>> = {
  SessionStart: { fresh: 'clear' },
  Notification: { poll: 'idle_prompt' },
  PreToolUse: { subagent: SUBAGENT_HOOK_MATCHER },
}

/**
 * J4 r2 (Codex review r1, required 2): is each of our hooks under the matcher the install puts it under? One under
 * another matcher fires on the wrong occasion: the fresh-start hand-off under `resume` never runs after a /clear, the
 * idle poll under `*` runs at every notification. Such an install is rewritten (`mergeHookEntry` moves it), not
 * preserved. Other people's hooks and their matchers never count.
 */
export function ownedHookPlacesCurrent(hooks: Record<string, unknown>): boolean {
  for (const [event, blocks] of Object.entries(hooks)) {
    if (!Array.isArray(blocks)) continue
    for (const block of blocks as Array<Record<string, unknown>>) {
      const list = block?.hooks
      for (const h of Array.isArray(list) ? list as Array<Record<string, unknown>> : []) {
        const kind = workspaceHookKind(h?.command)
        if (kind && matcherOf(block) !== (OWNED_HOOK_MATCHERS[event]?.[kind] ?? '*')) return false
      }
    }
  }
  return true
}

/** 578: is every hook Workspace installs here and able to run? The ONE definition: the install's preserve-working check
 *  and every check that decides a repair (a resumed pane's, a move target's) read this, so they cannot drift apart. */
export function workspaceHooksCurrent(hooks: Record<string, unknown>, permissionDenied: boolean | null): boolean {
  return existingHookWorks(hooks.Notification) &&
    existingHookWorks(hooks.Stop) &&
    existingHookWorks(hooks.PostToolUse) &&
    existingHookWorks(hooks.PreCompact) &&
    existingHookWorks(hooks.PostCompact) &&
    existingHookWorks(hooks.StopFailure) &&
    existingHookWorks(hooks.PermissionRequest) &&
    // 277: messages delivered without typing — the turn-start hook and the wake polls (an install from before
    // 277 is upgraded, not preserved).
    existingHookWorks(hooks.UserPromptSubmit) &&
    existingHookWorks(hooks.SessionStart) &&
    // 725: and the fresh-start hand-off — an install from before it is upgraded on its next boot.
    hasWorkspaceHook(hooks.SessionStart, 'fresh') &&
    hasWorkspaceHook(hooks.Stop, 'poll') &&
    hasWorkspaceHook(hooks.Notification, 'poll') &&
    // 320: and with their long timeout — an install whose polls Claude kills at 600 s is upgraded on its next boot.
    pollHooksCurrent(hooks) &&
    // 366: and the subagent guard on its matcher — an install from before it is upgraded on its next boot.
    subagentGuardCurrent(hooks) &&
    // 421: and the refusal hook, where this Claude Code is known to accept it (r3) — such an install from before
    // it is upgraded on its next boot; one whose Claude Code is known NOT to accept it loses ours.
    refusalHookCurrent(hooks, permissionDenied) &&
    // J4: and no second copy of one of ours — an install with one is rewritten (mergeHookEntry drops it), not preserved.
    hookKindsUnique(hooks) &&
    // J4 r2: and each of ours under its own matcher.
    ownedHookPlacesCurrent(hooks)
}

/** 578: what the last install learned of this Claude Code. A check before a move reads this rather than start `claude
 *  --version`: moves come in batches, on a Mac already under load. Null (no install yet, or the version is unknown) leaves
 *  the refusal hook unjudged, as the install does. */
let knownPermissionDenied: boolean | null = null

/** 578: does this settings.json hold Workspace's whole hook set? Unreadable or not JSON: no. Starts no process. */
export function settingsHooksCurrent(settingsPath: string): boolean {
  try {
    const json = JSON.parse(readFileSync(settingsPath, 'utf8')) as { hooks?: Record<string, unknown> } | null
    return workspaceHooksCurrent(json?.hooks ?? {}, knownPermissionDenied)
  } catch {
    return false
  }
}

/** settings.json as it is now, read in this tick. A file that is not JSON is reported, never replaced. */
/** Is the file there? G2a r2 (Sonnet 2): only "no such file" says no. Any other error (a folder Workspace may not open)
 *  is thrown, so a file that can't be reached is never taken for one that isn't there. */
function fileIsThere(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const r = pathReach(path) // G2a r3 (Codex r2 1): a link into a disk that is not connected is not "no file"
      if (r.reach !== 'unreachable') return false
      throw new Error(`can't be reached: ${r.why}`)
    }
    throw err
  }
}

function readSettings(path: string): { json: Record<string, unknown>; hooks: Record<string, unknown>; existed: boolean } | { error: string } {
  let raw: string
  try {
    if (!fileIsThere(path)) return { json: {}, hooks: {}, existed: false }
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    return { error: `${path} can't be read: ${err instanceof Error ? err.message : String(err)}` }
  }
  return settingsFromText(path, raw)
}

/** settings.json from its text (null: no file). */
function settingsFromText(path: string, raw: string | null): { json: Record<string, unknown>; hooks: Record<string, unknown>; existed: boolean } | { error: string } {
  if (raw === null) return { json: {}, hooks: {}, existed: false }
  try {
    const json = JSON.parse(raw) as Record<string, unknown>
    return { json, hooks: (json.hooks as Record<string, unknown> | undefined) ?? {}, existed: true }
  } catch (err) {
    return { error: `${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** A block's matcher as Claude reads it: none, an empty one and `*` all mean "every". */
const matcherOf = (block: Record<string, unknown> | null | undefined): string => typeof block?.matcher === 'string' && block.matcher !== '' ? block.matcher : '*'

/** Put our hook of `command`'s kind into an event, under ITS matcher: replaced in place in the first block of that
 *  matcher that holds one, else appended as its own block (277: an event can hold two of ours, Stop has `stop` and
 *  `poll`). J4 (port of an earlier contributor’s dddadf66d): every other one of that kind is a second copy (`hookKindsUnique`) and is
 *  dropped. r2 (Codex review r1, required 2): so is one under another matcher, wherever it comes in the list, since it
 *  fires on the wrong occasion and its place said nothing of where ours belongs (`ownedHookPlacesCurrent`). A block left
 *  with nothing in it goes too. A hook that is not ours is never touched, and its block keeps its matcher. */
function mergeHookEntry(existing: unknown, command: string, timeoutSec?: number, opts: { async?: boolean; asyncRewake?: boolean; matcher?: string } = {}): unknown {
  const { matcher = '*', ...flags } = opts
  const desiredHook = { type: 'command', command, ...(timeoutSec ? { timeout: timeoutSec } : {}), ...flags }
  const desiredBlock = { matcher, hooks: [desiredHook] }
  if (!Array.isArray(existing)) return [desiredBlock]
  const kind = workspaceHookKind(command)

  let placed = false
  const next: Array<Record<string, unknown>> = []
  for (const block of existing as Array<Record<string, unknown>>) {
    const hooksArr = (block.hooks as Array<Record<string, unknown>> | undefined) ?? []
    const here = matcherOf(block) === matcherOf(desiredBlock)
    const newHooks: Array<Record<string, unknown>> = []
    let dropped = false
    for (const h of hooksArr) {
      if (!(typeof h.command === 'string' && h.command.includes(HOOK_MARKER) && workspaceHookKind(h.command) === kind)) { newHooks.push(h); continue }
      if (placed || !here) { dropped = true; continue }
      placed = true
      newHooks.push(desiredHook)
    }
    // A block that held nothing but a copy of ours goes with it; every other block stays, whatever it holds.
    if (dropped && newHooks.length === 0) continue
    next.push({ ...block, hooks: newHooks })
  }
  if (!placed) next.push(desiredBlock)
  return next
}

/** `~/.claude.json` without our MCP entry; null when there is none to remove. */
export function withoutWorkspaceMcp(json: Record<string, unknown>): Record<string, unknown> | null {
  const servers = json.mcpServers as Record<string, unknown> | undefined
  if (!servers || !(WORKSPACE_MCP_NAME in servers)) return null
  const { [WORKSPACE_MCP_NAME]: _ours, ...rest } = servers
  return { ...json, mcpServers: rest }
}

/** `settings.json` without any hook command of ours (HOOK_MARKER); other
 *  hooks, blocks and keys stay as they were. Null when there is nothing of ours. */
export function withoutWorkspaceHooks(json: Record<string, unknown>): Record<string, unknown> | null {
  const hooks = json.hooks as Record<string, unknown> | undefined
  if (!hooks || typeof hooks !== 'object') return null
  let removed = false
  const next: Record<string, unknown> = {}
  for (const [event, blocks] of Object.entries(hooks)) {
    if (!Array.isArray(blocks)) { next[event] = blocks; continue }
    const kept = (blocks as Array<Record<string, unknown>>).flatMap((block) => {
      const list = block?.hooks
      if (!Array.isArray(list)) return [block]
      const mine = (h: Record<string, unknown>) => typeof h?.command === 'string' && h.command.includes(HOOK_MARKER)
      if (!list.some(mine)) return [block]
      removed = true
      const rest = list.filter((h) => !mine(h))
      return rest.length ? [{ ...block, hooks: rest }] : []
    })
    if (kept.length) next[event] = kept
  }
  if (!removed) return null
  const out = { ...json }
  if (Object.keys(next).length) out.hooks = next
  else delete out.hooks
  return out
}

type RemoveStep = 'removed' | 'absent' | 'error'

export interface ClaudeRemoveReport {
  mcp: RemoveStep
  hooks: RemoveStep
  statusLine: RemoveStep
  /** Every step that failed, with its file. */
  message?: string
}

/** A destination recorded with no profile id: its status line can still be taken out, with no saved prior to chain back. */
const UNRECORDED_STATE_KEY = 'unrecorded'

/**
 * Undo of installIntoClaude (first run F1: every change is reversible): our
 * MCP entry out of `.claude.json`, our hooks out of `settings.json` (a copy of
 * each in userData first), and our statusLine restored if it was on. Only OUR
 * entries are touched — everything the user wrote stays byte-identical in meaning.
 *
 * G2a A5: any Claude config folder, the user's own (default) or an account profile's (`paths`, with the profile's
 * status-line `statusLine` target). Every step that fails is reported with its file, a status line that would not come
 * out included. G2a A7/A12 (the Remove side): `.claude.json` is edited under Claude's own lock and read again under it,
 * `settings.json` is read and written in one tick after the backup, so a key Claude or the user wrote meanwhile stays.
 * G2a r2: a file that can't be reached is an error, never "absent"; `parts` leaves out a file another folder shares
 * (a profile whose settings.json links to the user's own), which that folder's Remove takes care of.
 */
export async function removeFromClaude(opts: {
  backup?: (path: string) => Promise<void>
  paths?: { mcpJson: string; settings: string }
  statusLine?: StatusLineTarget
  parts?: { mcp: boolean; settings: boolean }
  /** G2a r3: other folders' status-line targets for this same settings.json (their visit leaves the file out). */
  statusLineShares?: StatusLineTarget[]
} = {}): Promise<ClaudeRemoveReport> {
  assertPrimaryForGlobalWrite('Remove Workspace from Claude (MCP entry, hooks)')
  const mcpJson = opts.paths?.mcpJson ?? DEFAULT_CLAUDE_MCP_JSON
  const settings = opts.paths?.settings ?? DEFAULT_CLAUDE_SETTINGS
  // The copy of the file WITH our entries goes where the caller says (the consent service keeps it with the Remove),
  // else to Workspace's own copies in userData: never a .bak in HOME.
  const backup = opts.backup ?? backupConfigFile
  const problems: string[] = []
  const failed = (path: string, err: unknown): RemoveStep => {
    problems.push(`${path}: ${err instanceof Error ? err.message : String(err)}`)
    return 'error'
  }

  const mcp = async (): Promise<RemoveStep> => {
    if (opts.parts && !opts.parts.mcp) return 'absent'
    try {
      if (!fileIsThere(mcpJson)) return 'absent'
      if (!withoutWorkspaceMcp(JSON.parse(readFileSync(mcpJson, 'utf8')) as Record<string, unknown>)) return 'absent'
      await backup(mcpJson)
      // A12 (357 G2b): made again on the file as it is NOW, under Claude's own lock and read again there
      // (`rewriteClaudeJson`): a key Claude or the user saved during the backup stays.
      const outcome = await rewriteClaudeJson(mcpJson, withoutWorkspaceMcp)
      if (outcome === 'busy') throw new Error('Claude kept the file locked; nothing was removed from it')
      if (typeof outcome === 'object') throw new Error(outcome.error)
      return outcome === 'written' ? 'removed' : 'absent'
    } catch (err) {
      return failed(mcpJson, err)
    }
  }

  const statusLine = async (): Promise<RemoveStep> => {
    if (opts.parts && !opts.parts.settings) return 'absent'
    const target = opts.statusLine ?? (opts.paths ? { settingsPath: settings, stateKey: UNRECORDED_STATE_KEY } : undefined)
    try {
      if (!(await getClaudeStatusLineStatus(target)).installed) return 'absent'
      // 'user-replaced': the status line there now is the user's own, and stays.
      const holder = await statusLineStateHolder(target, opts.statusLineShares ?? [])
      // Undecided while Workspace's line is still live: left in place and reported. Once the user has set their own, the
      // disable below leaves theirs and drops Workspace's state.
      if (holder === 'undecided' && await installedStatusLine(claudeStatusLinePaths(target).settingsPath)) {
        throw new Error('Workspace saved two status lines of yours here and can\'t tell which you had last; its own is left in place. Set yours in this file and press Remove again')
      }
      return (await disableClaudeStatusLine(holder === 'undecided' ? target : holder)).outcome === 'restored' ? 'removed' : 'absent'
    } catch (err) {
      return failed(settings, err)
    }
  }

  const hooks = async (): Promise<RemoveStep> => {
    if (opts.parts && !opts.parts.settings) return 'absent'
    try {
      const seen = readSettings(settings)
      if ('error' in seen) throw new Error(seen.error)
      if (!seen.existed || !withoutWorkspaceHooks(seen.json)) return 'absent'
      await backup(settings)
      // A12 (357 G2b): compare-and-retry (`rewriteSettingsAtomic`): edited on the file as it is now, renamed in only if
      // nobody wrote it meanwhile (another process too, not only this one's awaits), else edited again on what is there.
      const outcome = rewriteSettingsAtomic(settings, (raw): { out: string | null; outcome: RemoveStep } => {
        const now = settingsFromText(settings, raw)
        if ('error' in now) throw new Error(now.error)
        const next = now.existed ? withoutWorkspaceHooks(now.json) : null
        return next ? { out: JSON.stringify(next, null, 2), outcome: 'removed' } : { out: null, outcome: 'absent' }
      })
      if (outcome === 'busy') throw new Error('it kept changing while Workspace took its hooks out; press Remove again')
      return outcome
    } catch (err) {
      return failed(settings, err)
    }
  }

  const report: ClaudeRemoveReport = { mcp: await mcp(), statusLine: await statusLine(), hooks: await hooks() }
  if (problems.length) report.message = problems.join('; ')
  logger.info(`removeFromClaude${opts.paths ? ` (${dirname(settings)})` : ''}: mcp=${report.mcp} statusLine=${report.statusLine} hooks=${report.hooks}`)
  return report
}

/**
 * G2a r3 (Codex r2 3): which restore state to take a status line out with, when other folders share the settings.json.
 * The one that saved the user's own command before Workspace's went in (its `prior` is a value); else this folder's own
 * state if it has one, else a shared one that exists. The status line went in once, through one of them; the others hold
 * no prior, or "unknown". G2a r4 (Codex r3 2): two that saved a command: the one that displaced it last (`displacedAt`);
 * when that can't be told (a state saved before 1.0.6), none, and the caller leaves the live setting as it is.
 */
async function statusLineStateHolder(own: StatusLineTarget | undefined, shares: StatusLineTarget[]): Promise<StatusLineTarget | undefined | 'undecided'> {
  if (!shares.length) return own
  const states = await Promise.all([own, ...shares].map(async (t) => ({ t, state: await readState(claudeStatusLinePaths(t).statePath) })))
  const saved = states.filter((x) => x.state?.prior.kind === 'value')
  if (saved.length > 1) {
    if (saved.some((x) => typeof x.state?.displacedAt !== 'number')) return 'undecided'
    return saved.reduce((a, b) => (b.state!.displacedAt! > a.state!.displacedAt! ? b : a)).t
  }
  return (saved[0] ?? states.find((x) => x.state) ?? states[0]).t
}

/** G2a A5: an account folder's two Claude files, as provisioning and the profile status line write them. */
export function claudeFolderFiles(dir: string): { mcpJson: string; settings: string } {
  return { mcpJson: join(dir, '.claude.json'), settings: join(dir, 'settings.json') }
}

/** The files installIntoClaude writes, for the consent screen. */
export function claudeConfigTargets(): { mcpJson: string; settings: string } {
  return { mcpJson: DEFAULT_CLAUDE_MCP_JSON, settings: DEFAULT_CLAUDE_SETTINGS }
}

/** Report whether each artifact is already wired up. Cheap inspection
 *  for the settings panel + wizard "current state" UI. */
export async function getClaudeInstallStatus(): Promise<{
  mcp: 'installed' | 'not-installed' | 'error'
  hooks: 'installed' | 'not-installed' | 'error'
}> {
  let mcp: 'installed' | 'not-installed' | 'error' = 'not-installed'
  let hooks: 'installed' | 'not-installed' | 'error' = 'not-installed'
  try {
    if (existsSync(DEFAULT_CLAUDE_MCP_JSON)) {
      const raw = await readFile(DEFAULT_CLAUDE_MCP_JSON, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const servers = parsed.mcpServers as Record<string, unknown> | undefined
      if (servers && servers[WORKSPACE_MCP_NAME]) mcp = 'installed'
    }
  } catch {
    mcp = 'error'
  }
  try {
    if (existsSync(DEFAULT_CLAUDE_SETTINGS)) {
      const raw = await readFile(DEFAULT_CLAUDE_SETTINGS, 'utf8')
      if (raw.includes(HOOK_MARKER)) hooks = 'installed'
    }
  } catch {
    hooks = 'error'
  }
  return { mcp, hooks }
}

// ── Claude plan usage statusLine (opt-in) ────────────────────────────────
// Never called by installIntoClaude or at boot unless the human enabled
// "Show Claude plan usage": this writes the user's global statusLine. The text
// surgery and exact-restore rules live in claude-statusline.ts; this region
// only binds the real paths and the Node resolution shared with the hooks.

/** A non-default Claude config dir to bridge (an account profile, S4): its own
 *  settings.json, its own restore state, and its own script. The script embeds
 *  its state path (the chained user statusLine), so one shared script would
 *  chain every account to whichever directory was enabled last. */
export interface StatusLineTarget {
  settingsPath: string
  /** Distinguishes this directory's restore state, e.g. the profile id. */
  stateKey: string
}

export function claudeStatusLinePaths(target?: StatusLineTarget): StatusLinePaths & { scriptPath: string } {
  const userData = app.getPath('userData')
  return {
    settingsPath: target?.settingsPath ?? DEFAULT_CLAUDE_SETTINGS,
    statePath: join(userData, target ? `claude-statusline-state-${target.stateKey}.json` : 'claude-statusline-state.json'),
    scriptPath: join(userData, target ? `claude-statusline-${target.stateKey}.js` : 'claude-statusline.js'),
  }
}

export function buildStatusLineCommand(nodeCommand: string, scriptPath: string): string {
  return `${JSON.stringify(nodeCommand)} ${JSON.stringify(scriptPath)} # ${STATUSLINE_MARKER}`
}

/** Does an installed statusLine command still point at an executable node and our script? */
export function statusLineCommandWorks(
  command: string,
  exists: (p: string) => boolean = existsSync,
  executable: (p: string) => boolean = isExecutableFile,
): boolean {
  const tokens = command.match(/"(?:[^"\\]|\\.)*"/g)
  if (!tokens || tokens.length < 2) return false
  try {
    const nodePath = JSON.parse(tokens[0]) as string
    const scriptPath = JSON.parse(tokens[1]) as string
    return isAbsolute(nodePath) && exists(nodePath) && executable(nodePath) && exists(scriptPath)
  } catch {
    return false
  }
}

/**
 * Install (or repair) the chained statusLine. Rewrites the script when its
 * source changed, keeps a working installed command (same preserve-working
 * rule as the hooks: resolveNodeCommand can fall back to a bare `node`), and
 * otherwise points the entry at a freshly resolved Node.
 */
export async function enableClaudeStatusLine(target?: StatusLineTarget): Promise<{ outcome: EnableOutcome; chained: boolean }> {
  const paths = claudeStatusLinePaths(target)
  const source = claudeStatusLineScript(getApiKeyPath(), apiPort(), paths.statePath)
  const onDisk = existsSync(paths.scriptPath) ? readFileSync(paths.scriptPath, 'utf8') : null
  if (onDisk !== source) {
    await mkdir(dirname(paths.scriptPath), { recursive: true })
    writeFileSync(paths.scriptPath, source, 'utf8')
  }
  const installed = await installedStatusLine(paths.settingsPath)
  // Kept only when it points at THIS directory's script (each embeds its own state).
  const kept = installed && statusLineCommandWorks(installed.command) && installed.command.includes(JSON.stringify(paths.scriptPath))
    ? installed.command
    : null
  const node = kept ? null : resolveNodeCommand()
  // 411: no Node found. The user's statusLine is not replaced by a command that cannot run.
  if (node !== null && !isUsableNode(node)) {
    logger.warn(`claude statusLine enable${target ? ` (${target.stateKey})` : ''}: no Node.js found, left as it is`)
    return { outcome: 'unchanged', chained: false }
  }
  const command = kept ?? buildStatusLineCommand(node!, paths.scriptPath)
  // G2a A5: a profile's status line is on Remove's list, with the id its restore state is kept under.
  if (target) recordClaudeDestination({ mcpJson: claudeFolderFiles(dirname(target.settingsPath)).mcpJson, settings: target.settingsPath, stateKey: target.stateKey })
  const { outcome, state } = await enableStatusLine(paths, command)
  logger.info(`claude statusLine enable${target ? ` (${target.stateKey})` : ''}: ${outcome} chained=${state.chainCommand !== null}`)
  return { outcome, chained: state.chainCommand !== null }
}

/** Restore the prior statusLine exactly and remove the script. */
export async function disableClaudeStatusLine(target?: StatusLineTarget): Promise<{ outcome: DisableOutcome }> {
  const paths = claudeStatusLinePaths(target)
  const result = await disableStatusLine(paths)
  if (result.outcome !== 'user-replaced') {
    try { await unlink(paths.scriptPath) } catch (err) { // G2b r2 (Codex 2): reported, never swallowed
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
  logger.info(`claude statusLine disable: ${result.outcome}`)
  return result
}

export async function getClaudeStatusLineStatus(target?: StatusLineTarget): Promise<{ installed: boolean; chained: boolean }> {
  const paths = claudeStatusLinePaths(target)
  const [installed, state] = await Promise.all([installedStatusLine(paths.settingsPath), readState(paths.statePath)])
  return { installed: installed !== null, chained: !!installed && !!state?.chainCommand }
}
