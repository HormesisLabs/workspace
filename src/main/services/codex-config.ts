import { readFile, mkdir } from 'fs/promises'
import { existsSync, writeFileSync } from 'fs'
import { apiPort } from './instance'
import { rewriteCodexConfig } from './codex-config-file'
import { restrictIfKeyed } from './key-holding-files'
import { assertPrimaryForGlobalWrite } from './instance'
import { PANE_ROUTE_ENV_VARS } from './pane-route'
import { homedir } from 'os'
import { join, isAbsolute } from 'path'
import { app } from 'electron'
import TOML from '@iarna/toml'
import { getLogger } from './logger'
import { getApiKeyPath } from './api-auth'
import { resolveNodeCommand, mcpServerCommand, reclaimsDevServerEntry } from './mcp-server-entry'
import { isUsableNode, noteSetupOutcome } from './node-runtime'
import { NODE_MISSING_NOTICE } from '../../shared/global-config-consent'
import { codexNotifyScript } from './codex-notify-script'
import { syncClaudeSkill, removeClaudeSkill } from './claude-skill-sync'
import { backupConfigFile } from './config-backup'
import { CODEX_HOOK_SCRIPT, codexStateScript, installCodexHooks, removeCodexHooks } from './codex-hooks'
import { pathReach } from './claude-destinations'

/**
 * Self-install into the user's OpenAI Codex CLI config — the Codex
 * counterpart of claude-config.ts. Codex reads MCP servers from
 * `~/.codex/config.toml`:
 *
 *   [mcp_servers.hormesis-workspace]
 *   command = "<abs node>"
 *   args = ["<abs server.js>"]
 *   env = { HORMESIS_API_KEY = "…" }
 *
 * plus a top-level `notify = ["<abs node>", "<codex-notify.js>"]` program
 * that Codex invokes with a JSON event arg when a turn completes — our shim
 * maps it to the same /api/toast POST the Claude hooks use.
 *
 * Same discipline as installIntoClaude: a copy in userData before any write (G2a A7), never
 * touch other keys, idempotent (skip when the existing entry already points
 * at a real args[0] + absolute command).
 *
 * TOML differs from JSON in one way that matters here: `~/.codex/config.toml`
 * is a HAND-WRITTEN file (model, approval_policy, sandbox, profiles) and
 * comments are the norm, whereas `~/.claude.json` is machine-generated. And
 * @iarna/toml round-trips *data* faithfully but drops every comment and all
 * formatting. So we must never re-stringify the whole document: we parse only
 * to DECIDE what to change, then splice our own block into the raw text and
 * leave every other byte — comments, ordering, spacing — exactly as the user
 * wrote it. See renderMcpBlock/spliceMcpBlock/spliceNotify below.
 */

const logger = getLogger('codex-config')

const CODEX_DIR = process.env.CODEX_HOME || join(homedir(), '.codex')
const CODEX_CONFIG = join(CODEX_DIR, 'config.toml')
const WORKSPACE_MCP_NAME = 'hormesis-workspace'
const NOTIFY_SCRIPT_NAME = 'codex-notify.js'

export interface CodexMcpEntry {
  command: string
  args: string[]
  env: Record<string, string>
  /** Variables Codex passes through from the agent's env (it scrubs the rest). */
  env_vars?: string[]
}

/** The entry must pass the pane route through (pane-route.ts), or it is outdated. */
function passesPaneRoute(e: Partial<CodexMcpEntry> | undefined): boolean {
  return PANE_ROUTE_ENV_VARS.every((v) => Array.isArray(e?.env_vars) && e!.env_vars.includes(v))
}

type MergeStatus = 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'

export interface CodexInstallReport {
  mcp: { status: MergeStatus; message?: string }
  notify: { status: MergeStatus; message?: string }
  hooks?: { status: MergeStatus; message?: string }
  skill?: { status: MergeStatus; message?: string }
  /** 411: no Node.js to run notify, the hooks and the server with, so none of them was written. */
  nodeMissing?: boolean
}

/** Any TOML table header line — `[x]` or `[[x]]`. */
function isTableHeader(line: string): boolean {
  return /^[ \t]*\[/.test(line)
}

/** A header for OUR mcp entry: the table itself or any of its sub-tables
 *  (`[mcp_servers.hormesis-workspace]`, `[mcp_servers.hormesis-workspace.env]`),
 *  with the key bare or quoted. */
function isOurMcpHeader(line: string): boolean {
  return /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:"hormesis-workspace"|'hormesis-workspace'|hormesis-workspace)[ \t]*(?:\]|\.)/.test(
    line,
  )
}

/** Render our MCP entry as a canonical TOML block. Values go through
 *  JSON.stringify — TOML basic strings share JSON's escaping, so Windows
 *  paths (`C:\Users\…`) emit correctly as `"C:\\Users\\…"`. */
function renderMcpBlock(e: CodexMcpEntry): string {
  const q = (s: string) => JSON.stringify(s)
  const env = Object.entries(e.env)
    .map(([k, v]) => `${k} = ${q(v)}`)
    .join(', ')
  return [
    `[mcp_servers.${WORKSPACE_MCP_NAME}]`,
    `command = ${q(e.command)}`,
    `args = [${e.args.map(q).join(', ')}]`,
    `env = { ${env} }`,
    ...(e.env_vars?.length ? [`env_vars = [${e.env_vars.map(q).join(', ')}]`] : []),
  ].join('\n')
}

/** Replace our MCP block in `raw` (or append it), preserving everything else
 *  byte-for-byte. The block ends at the next table header that isn't one of
 *  our own sub-tables. */
function spliceMcpBlock(raw: string, block: string): string {
  const lines = raw.split('\n')
  const start = lines.findIndex(isOurMcpHeader)
  if (start === -1) {
    const body = raw.trimEnd()
    return (body ? `${body}\n\n` : '') + block + '\n'
  }
  let end = start + 1
  while (end < lines.length && !(isTableHeader(lines[end]) && !isOurMcpHeader(lines[end]))) end++
  return [...lines.slice(0, start), ...block.split('\n'), ...lines.slice(end)].join('\n')
}

/** Replace (or insert) the top-level `notify` key. A top-level key must live
 *  before the first table header, so an insert goes there. Only ever called
 *  when notify is absent or already ours. */
function spliceNotify(raw: string, value: string[]): string {
  const rendered = `notify = [${value.map((v) => JSON.stringify(v)).join(', ')}]`
  const lines = raw.split('\n')
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    if (isTableHeader(lines[i])) break
    if (/^[ \t]*notify[ \t]*=/.test(lines[i])) {
      idx = i
      break
    }
  }
  if (idx === -1) {
    let at = lines.findIndex(isTableHeader)
    if (at === -1) at = lines.length
    return [...lines.slice(0, at), rendered, ...lines.slice(at)].join('\n')
  }
  // Consume a multi-line array if present (defensive — we always write ours
  // on one line, but a hand-edited one of ours could wrap).
  const delta = (s: string) => (s.match(/\[/g) ?? []).length - (s.match(/\]/g) ?? []).length
  let end = idx + 1
  let depth = delta(lines[idx])
  while (depth > 0 && end < lines.length) {
    depth += delta(lines[end])
    end++
  }
  return [...lines.slice(0, idx), rendered, ...lines.slice(end)].join('\n')
}

/**
 * Pure TOML merge — parses `raw` to decide what needs changing, then splices
 * the MCP entry + notify program into the RAW TEXT (never re-stringifying the
 * document, so the user's comments and formatting survive). Returns
 * `out: null` when nothing needs writing. Extracted from the installer so it
 * can be unit-tested without Electron; `fileExists` is injectable for the same
 * reason (the idempotency rule checks paths on disk).
 */
export function mergeCodexConfig(
  raw: string,
  desired: CodexMcpEntry,
  notifyCmd: string[] | null,
  opts: {
    onlyInstallIfMissing?: boolean
    fileExists?: (p: string) => boolean
    /** 549 (#129): the running app is an installed one, on this platform (reclaimsDevServerEntry). */
    packaged?: boolean
    platform?: NodeJS.Platform
  } = {},
): { out: string | null; mcp: MergeStatus; notify: MergeStatus; error?: string } {
  const fileExists = opts.fileExists ?? existsSync
  let json: Record<string, unknown>
  try {
    json = TOML.parse(raw) as Record<string, unknown>
  } catch (err) {
    return {
      out: null,
      mcp: 'error',
      notify: 'error',
      error: `~/.codex/config.toml is not valid TOML: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  // Accumulated as text edits on `raw` so untouched bytes stay untouched.
  let out = raw
  let changed = false

  // ── [mcp_servers.hormesis-workspace] ──
  const mcpServers = (json.mcp_servers as Record<string, unknown> | undefined) ?? {}
  const existing = mcpServers[WORKSPACE_MCP_NAME] as Partial<CodexMcpEntry> | undefined
  const isSame =
    existing &&
    existing.command === desired.command &&
    JSON.stringify(existing.args) === JSON.stringify(desired.args) &&
    existing.env?.HORMESIS_API_KEY === desired.env.HORMESIS_API_KEY &&
    JSON.stringify(existing.env_vars ?? []) === JSON.stringify(desired.env_vars ?? [])
  // "Working" mirrors installIntoClaude: args[0] is a real file AND command
  // is an absolute path that exists. A bare `node` command is treated as
  // broken — MCP spawns don't do PATH lookup from a thin env.
  const existingWorks =
    !!existing &&
    !!existing.args?.[0] &&
    fileExists(existing.args[0]) &&
    !!existing.command &&
    isAbsolute(existing.command) &&
    fileExists(existing.command)
  let mcp: MergeStatus = 'unchanged'
  // A working entry is kept on boot — unless it predates the pane route, which
  // must be upgraded like a hook set missing PostToolUse (claude-config), or an
  // installed app must take it back from a dev checkout's server (549, #129).
  if (opts.onlyInstallIfMissing && existingWorks && (!desired.env_vars || passesPaneRoute(existing))
    && !reclaimsDevServerEntry(existing!.args![0], desired.args[0], { packaged: !!opts.packaged, platform: opts.platform ?? process.platform })) {
    mcp = 'unchanged'
  } else if (!isSame) {
    out = spliceMcpBlock(out, renderMcpBlock(desired))
    mcp = existing ? 'updated' : 'installed'
    changed = true
  }

  // ── notify program ──
  // Set when absent; refresh when it's OURS (points at our codex-notify.js);
  // leave any user-configured notify program alone.
  let notify: MergeStatus = 'skipped'
  if (notifyCmd) {
    const current = json.notify as unknown
    const isOurs =
      Array.isArray(current) && current.some((a) => typeof a === 'string' && a.includes(NOTIFY_SCRIPT_NAME))
    if (current === undefined || isOurs) {
      if (JSON.stringify(current) !== JSON.stringify(notifyCmd)) {
        out = spliceNotify(out, notifyCmd)
        notify = current === undefined ? 'installed' : 'updated'
        changed = true
      } else {
        notify = 'unchanged'
      }
    } else {
      notify = 'skipped' // user has their own notify program — hands off
    }
  }

  if (!changed) return { out: null, mcp, notify }
  return { out, mcp, notify }
}

/** True when the Codex CLI appears to be installed on this machine —
 *  either its home dir exists or the binary is on PATH. Used to guard the
 *  boot-time auto-install so we never create config for a CLI the user
 *  doesn't have. */
export async function isCodexPresent(): Promise<boolean> {
  if (existsSync(CODEX_DIR)) return true
  // G2b r2 (Codex 4): a fresh lookup, so a Codex installed while Workspace runs is found (the process cache kept its first
  // "no"). A lookup that failed is not "present": nothing is written for a CLI Workspace could not find.
  const { probeAvailability } = await import('./agent-adapters')
  const availability = await probeAvailability(['codex'])
  return availability.some((a) => a.name === 'codex' && a.available === true)
}

/**
 * Idempotent merge of the workspace MCP entry + notify shim into
 * ~/.codex/config.toml. Safe to call repeatedly; keeps a copy in userData before
 * the one write it ever makes. No-ops entirely when Codex isn't installed.
 */
export async function installIntoCodex(opts: {
  onlyInstallIfMissing?: boolean
} = {}): Promise<CodexInstallReport> {
  assertPrimaryForGlobalWrite('Install into Codex (config.toml, hooks, skill)', process.env, 'codex')
  const report: CodexInstallReport = {
    mcp: { status: 'skipped' },
    notify: { status: 'skipped' },
  }
  try {
    if (!(await isCodexPresent())) {
      report.mcp.message = 'Codex CLI not installed'
      noteSetupOutcome('codex', { nodeMissing: false })
      return report
    }

    try {
      // RC F2 (Kip RC r2 3): after the awaited presence check; the skill folder is shared config, asked about in the step
      // that writes it (`consent`).
      const result = syncClaudeSkill({ appPath: app.getAppPath(),
        targetDirOverride: codexSkillDir(), consent: 'codex' })
      // G2a A6: 'kept' is the user's edited copy, left as it is: not an install, not a failure.
      report.skill = { status: result.status === 'wrote' ? 'installed' : result.status === 'skipped' || result.status === 'kept' ? 'unchanged' : 'error',
        message: result.status === 'missing-source' ? 'Bundled workspace skill missing'
          : result.status === 'kept' ? 'Your edited copy of the Workspace skill was kept.' : 'Workspace and graph instructions installed for Codex.' }
    } catch (err) {
      report.skill = { status: 'error', message: String(err) }
    }

    // 411: no Node found. Nothing that runs with it is written (notify, hooks, the MCP entry): each would fail in
    // every Codex session and nothing would say so. An entry that already runs (its own absolute Node still exists)
    // is a working install and is left as it is, as on the Claude side; otherwise the report names what is missing,
    // and a config that cannot be read keeps its own message beside it.
    // G1b A15: a config.toml that already holds the Workspace key is owner-only from here on, written or not; so is the
    // `.bak` an earlier version wrote beside it (r3: its key is the live one, no rotation).
    for (const file of [CODEX_CONFIG, `${CODEX_CONFIG}.bak`]) if (existsSync(file)) restrictIfKeyed(file)
    if (!isUsableNode(resolveNodeCommand())) {
      const existing = existsSync(CODEX_CONFIG) ? existingCodexMcp(await readFile(CODEX_CONFIG, 'utf8')) : { works: false }
      if (existing.works) {
        report.mcp = { status: 'unchanged' }
        noteSetupOutcome('codex', { nodeMissing: false })
        logger.info('installIntoCodex: no Node.js found by lookup; the existing entry still runs (unchanged)')
        return report
      }
      report.nodeMissing = true
      report.mcp = { status: 'error', message: existing.error ? `${NODE_MISSING_NOTICE} ${existing.error}` : NODE_MISSING_NOTICE }
      noteSetupOutcome('codex', { nodeMissing: true, problem: existing.error ?? null })
      logger.warn('installIntoCodex: no Node.js found (nothing written)')
      return report
    }

    // Write the notify shim next to hook-toast.js in userData. Best-effort:
    // MCP is the headline integration; a failed shim write only downgrades
    // notify, never blocks the MCP entry.
    const scriptPath = join(app.getPath('userData'), NOTIFY_SCRIPT_NAME)
    let notifyCmd: string[] | null = null
    try {
      writeFileSync(scriptPath, codexNotifyScript(getApiKeyPath(), apiPort()), 'utf8')
      notifyCmd = [resolveNodeCommand(), scriptPath]
      const statePath = join(app.getPath('userData'), CODEX_HOOK_SCRIPT)
      try {
        writeFileSync(statePath, codexStateScript(getApiKeyPath(), apiPort()), 'utf8')
        await installCodexHooks(CODEX_DIR, statePath, resolveNodeCommand())
        report.hooks = { status: 'installed', message: 'Review and trust the workspace hooks in Codex to enable approval/input states.' }
      } catch (err) {
        report.hooks = { status: 'error', message: String(err) }
        logger.warn(`Codex state hooks not installed: ${err}`)
      }
    } catch (err) {
      logger.warn(`failed to write ${NOTIFY_SCRIPT_NAME}: ${err}`)
      report.notify = { status: 'error', message: String(err) }
    }

    const merge = (text: string) => mergeCodexConfig(text, { ...mcpServerCommand(), env_vars: [...PANE_ROUTE_ENV_VARS] }, notifyCmd, {
      onlyInstallIfMissing: opts.onlyInstallIfMissing,
      packaged: app.isPackaged,
    })
    const existed = existsSync(CODEX_CONFIG)
    let merged = merge(existed ? await readFile(CODEX_CONFIG, 'utf8') : '')

    // 577 r2: whatever waits comes first. The write is built on a fresh read, with no await before its rename, so a key
    // written during the backup (a human's `untrusted`, a trust key) is kept.
    if (merged.out !== null) {
      if (existed) await backupConfigFile(CODEX_CONFIG) // G2a A7: Workspace's copy goes to userData, never a .bak in HOME
      if (!existsSync(CODEX_DIR)) await mkdir(CODEX_DIR, { recursive: true })
      const outcome = rewriteCodexConfig(CODEX_CONFIG, (raw) => {
        merged = merge(raw)
        return { out: merged.out, outcome: 'written' as const }
      })
      if (outcome !== 'written') throw new Error(`~/.codex/config.toml not written: ${outcome}`)
    }
    report.mcp = { status: merged.mcp, message: merged.error }
    if (notifyCmd) report.notify = { status: merged.notify }
  } catch (err) {
    report.mcp = { status: 'error', message: err instanceof Error ? err.message : String(err) }
  }
  logger.info(`installIntoCodex: mcp=${report.mcp.status} notify=${report.notify.status}`)
  // 411 r3: every step that failed, not only the MCP entry: hooks that could not be installed (an unreadable
  // hooks.json) or a notify program that could not be written leave Codex not connected, and the panel says which.
  const failed = ([['', report.mcp], ['hooks: ', report.hooks], ['notify: ', report.notify]] as const)
    .filter(([, step]) => step?.status === 'error')
    .map(([name, step]) => `${name}${step!.message ?? 'failed'}`)
  noteSetupOutcome('codex', { nodeMissing: false, problem: failed.length ? failed.join('; ') : null })
  return report
}

/** 411: does config.toml already hold a Workspace MCP entry that runs (an absolute Node and a server that both exist)? */
function existingCodexMcp(raw: string): { works: boolean; error?: string } {
  try {
    const servers = (TOML.parse(raw) as Record<string, unknown>).mcp_servers as Record<string, Partial<CodexMcpEntry>> | undefined
    const e = servers?.[WORKSPACE_MCP_NAME]
    return { works: !!e?.command && isAbsolute(e.command) && existsSync(e.command) && !!e.args?.[0] && existsSync(e.args[0]) }
  } catch (err) {
    return { works: false, error: `~/.codex/config.toml is not valid TOML: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/**
 * Pure undo of mergeCodexConfig: drops our `[mcp_servers.hormesis-workspace]`
 * block (and its sub-tables) and a `notify` that is OURS, splicing raw text so
 * every other byte — the user's comments included — stays. Null = nothing of ours.
 */
export function removeFromCodexConfig(raw: string): string | null {
  const lines = raw.split('\n')
  let changed = false
  const start = lines.findIndex(isOurMcpHeader)
  if (start !== -1) {
    let end = start + 1
    while (end < lines.length && !(isTableHeader(lines[end]) && !isOurMcpHeader(lines[end]))) end++
    // The block runs up to the next header, so its trailing blank line goes with it.
    lines.splice(start, end - start)
    changed = true
  }
  for (let i = 0; i < lines.length; i++) {
    if (isTableHeader(lines[i])) break
    if (/^[ \t]*notify[ \t]*=/.test(lines[i]) && lines[i].includes(NOTIFY_SCRIPT_NAME)) {
      lines.splice(i, 1)
      changed = true
      break
    }
  }
  return changed ? lines.join('\n') : null
}

/** Undo of installIntoCodex (F1): our entries out of config.toml and hooks.json
 *  (a copy of each in userData first), and our skill file when it is still the one Workspace wrote (G2a A6).
 *  G2b r3 (Reviewer r2 1): `home` is a Codex home an earlier Allow covered (CODEX_HOME then; this one by default), and
 *  `skill: false` leaves the skill, which every home shares, for the caller to take once. */
export async function removeFromCodex(opts: { backup?: (path: string) => Promise<void>; home?: string; skill?: boolean } = {}): Promise<{ config: 'removed' | 'absent' | 'error'; message?: string }> {
  const backup = opts.backup ?? backupConfigFile
  assertPrimaryForGlobalWrite('Remove Workspace from Codex (config.toml, hooks, skill)')
  const home = opts.home ?? CODEX_DIR
  const file = join(home, 'config.toml')
  let config: 'removed' | 'absent' | 'error' = 'absent'
  let message: string | undefined
  // G2b r4 (Reviewer r3 1): G2a's rule for "there or not" (`pathReach`). A file that is a link into a disk that is not connected
  // (or a chain that can't be followed) is not absent: it can't be reached, and what Workspace wrote there is still to remove.
  const cantReach: string[] = []
  const there = (path: string): boolean => {
    const where = pathReach(path)
    if (where.reach === 'unreachable') cantReach.push(`${path} can't be reached (${where.why})`)
    return where.reach === 'present'
  }
  try {
    if (there(file)) {
      if (removeFromCodexConfig(await readFile(file, 'utf8')) !== null) {
        await backup(file)
        const outcome = rewriteCodexConfig(file, (raw) => ({ out: removeFromCodexConfig(raw), outcome: 'removed' as const }))
        if (outcome !== 'removed') throw new Error(`${file} not written: ${outcome}`)
        config = 'removed'
      }
    }
    if (there(join(home, 'hooks.json'))) await removeCodexHooks(home, backup)
    if (opts.skill !== false && removeClaudeSkill(codexSkillDir()) === 'kept') logger.info('removeFromCodex: the Codex skill was edited by the user and is kept')
    if (cantReach.length) throw new Error(`${cantReach.join('; ')}; Workspace's entries there are still to remove`)
  } catch (err) {
    config = 'error'
    message = err instanceof Error ? err.message : String(err)
  }
  logger.info(`removeFromCodex (${home}): config=${config}`)
  return { config, message }
}

/** The files installIntoCodex writes, for the consent screen. */
export function codexConfigTargets(): { config: string; hooks: string; skill: string } {
  return { config: CODEX_CONFIG, hooks: join(CODEX_DIR, 'hooks.json'), skill: codexSkillDir() }
}

function codexSkillDir(): string {
  return join(homedir(), '.agents', 'skills', 'hormesis-workspace')
}

/** Cheap inspection for the settings panel — is the workspace wired into
 *  ~/.codex/config.toml, and is Codex even installed? */
export async function getCodexInstallStatus(home?: string): Promise<{
  codexPresent: boolean
  mcp: 'installed' | 'not-installed' | 'error'
  notify: 'installed' | 'not-installed' | 'error'
  /** With `error`: why the config could not be read. */
  why?: string
}> {
  const codexPresent = await isCodexPresent().catch(() => false)
  // G2b r5 (Reviewer r4 2): a given home (one a Remove could not read before) is asked as itself, whatever CODEX_HOME is now.
  const config = home ? join(home, 'config.toml') : CODEX_CONFIG
  let mcp: 'installed' | 'not-installed' | 'error' = 'not-installed'
  let notify: 'installed' | 'not-installed' | 'error' = 'not-installed'
  // G2b r4 (Reviewer r3 1, 2): a config that can't be reached (no permission on its folder, a link into a disk not connected) is
  // unknown, never "not installed".
  const where = pathReach(config)
  if (where.reach === 'unreachable') return { codexPresent, mcp: 'error', notify: 'error', why: `${config} can't be reached (${where.why})` }
  try {
    if (where.reach === 'present') {
      const raw = await readFile(config, 'utf8')
      const parsed = TOML.parse(raw) as Record<string, unknown>
      const servers = parsed.mcp_servers as Record<string, unknown> | undefined
      if (servers && servers[WORKSPACE_MCP_NAME]) mcp = 'installed'
      const notifyVal = parsed.notify as unknown
      if (
        Array.isArray(notifyVal) &&
        notifyVal.some((a) => typeof a === 'string' && a.includes(NOTIFY_SCRIPT_NAME))
      ) {
        notify = 'installed'
      }
    }
  } catch (err) {
    return { codexPresent, mcp: 'error', notify: 'error', why: `${config} can't be read (${err instanceof Error ? err.message : String(err)})` }
  }
  return { codexPresent, mcp, notify }
}
