import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { assertPrimaryForGlobalWrite } from '../instance'
import { createConfigFile, replaceFile, whenNotBusy, withConfigLock } from './claude-config-file'
import type { AccountProfile } from '../../../shared/accounts'
import { carriedTrustAllowed, recordCarriedTrust } from './carried-trust'
import { getLogger } from '../logger'
import { STATUSLINE_MARKER } from '../claude-statusline'
import { recordClaudeDestination } from '../claude-destinations'
import { permissionCopyAllowed } from './permission-sync'

/**
 * Make an account profile's Claude config directory a working Workspace home
 * BEFORE its first pane runs (S4): the same hooks (Stop/Notification/… — graph
 * nodes only advance on Stop), the `hormesis-workspace` MCP entry, the plan
 * usage statusline bridge when the human enabled it, and the user's own global
 * assets so an agent on account B behaves like one on account A.
 *
 * What is NEVER touched: `.credentials.json`, the Keychain, `projects/`,
 * `todos/`, history, or any login state. Provisioning writes only config files
 * it owns or seeds from the user's own non-credential config, and the provider's
 * `/login`, run by the human in a Workspace-opened pane, does the sign-in.
 */

/** User-level Claude assets shared into every profile by symlink, so there is
 *  one copy to edit. Credentials and per-account state are deliberately absent. */
export const SHARED_CLAUDE_ASSETS = ['CLAUDE.md', 'skills', 'agents', 'commands', 'output-styles', 'plugins'] as const

/** Never linked, copied or read, whatever list above changes to. */
export const NEVER_SHARED = ['.credentials.json', 'projects', 'todos', 'statsig', 'shell-snapshots', 'history.jsonl', '.claude.json'] as const

const SECRET_ENV_KEY = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i

/**
 * The user's settings.json as a seed for a new profile, minus anything that
 * would bill or authenticate the profile as something else: `apiKeyHelper`,
 * and secret-looking `env` entries (an `ANTHROPIC_API_KEY` there would silently
 * move the account's panes to API billing). Hooks are re-merged afterwards.
 * Workspace's own statusline bridge is dropped (it is re-installed per
 * directory with its own restore state); a user's own statusline is kept.
 *
 * G1b A4: `permissions` (allow/deny/ask rules, defaultMode, extra folders) is
 * carried only in a founder build. A public build's new profile starts with
 * Claude's own defaults, so no grant reaches another account unasked.
 */
export function sanitizeSeedSettings(settings: Record<string, unknown>, opts: { carryPermissions?: boolean } = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { ...settings }
  delete out.apiKeyHelper
  if (!(opts.carryPermissions ?? permissionCopyAllowed())) delete out.permissions
  const sl = out.statusLine as { command?: unknown } | undefined
  if (sl && typeof sl.command === 'string' && sl.command.includes(STATUSLINE_MARKER)) delete out.statusLine
  if (out.env && typeof out.env === 'object' && !Array.isArray(out.env)) {
    const env: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(out.env as Record<string, unknown>)) {
      if (!SECRET_ENV_KEY.test(k)) env[k] = v
    }
    out.env = env
  }
  return out
}

/**
 * Folders the human already trusted on the default account. Claude Code keeps
 * folder trust per config directory (`projects[<path>].hasTrustDialogAccepted`
 * in `.claude.json`), so without this every project opens on account B behind
 * "Do you trust the files in this folder?" — and a brief queued to a new B agent
 * would be typed into that dialog. Only the `true` booleans are carried: no
 * other project state, no account fields.
 */
export function trustedFolders(defaultClaudeJson: Record<string, unknown> | null): string[] {
  const projects = defaultClaudeJson?.projects
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return []
  return Object.entries(projects as Record<string, unknown>)
    .filter(([, v]) => !!v && typeof v === 'object' && (v as Record<string, unknown>).hasTrustDialogAccepted === true)
    .map(([path]) => path)
}

/** Add trust for `folders` to a profile's `.claude.json` object, touching no
 *  other key. A `false` stays unless `overFalse`: it is Claude's own default for
 *  a folder it ran in, not a human's no (577, measured: "No" writes nothing).
 *  Returns how many folders were added. */
export function mergeFolderTrust(target: Record<string, unknown>, folders: string[], opts: { overFalse?: boolean; added?: string[] } = {}): number {
  const projects = (target.projects && typeof target.projects === 'object' && !Array.isArray(target.projects))
    ? target.projects as Record<string, Record<string, unknown>>
    : {}
  let added = 0
  for (const folder of folders) {
    const entry = projects[folder]
    if (entry && typeof entry === 'object') {
      if (entry.hasTrustDialogAccepted === true || (entry.hasTrustDialogAccepted !== undefined && !opts.overFalse)) continue
      entry.hasTrustDialogAccepted = true
    } else {
      projects[folder] = { hasTrustDialogAccepted: true }
    }
    opts.added?.push(folder)
    added++
  }
  if (added) target.projects = projects
  return added
}

/**
 * First-run acknowledgements Claude Code keeps in `.claude.json` and asks about
 * ONCE per config directory: onboarding (theme picker), release notes, the
 * Claude-in-Chrome "use browser tools?" prompt, cost and data-sharing notices,
 * one-time hints. On a new account every one of them comes back, and a brief
 * queued to the first agent there is typed into the prompt — its Enter answers
 * it and the brief is lost (D46, founder 2026-09-15, MAX2).
 *
 * An explicit ALLOWLIST of plain acknowledgement flags/versions, copied only
 * when the profile lacks them and only with the default's own value type. No
 * account, identity, token, cache, counter or usage field is ever carried.
 */
export const FIRST_RUN_ACK_KEYS: Readonly<Record<string, 'boolean' | 'string'>> = {
  hasCompletedOnboarding: 'boolean',
  lastOnboardingVersion: 'string',
  lastReleaseNotesSeen: 'string',
  hasCompletedClaudeInChromeOnboarding: 'boolean',
  claudeInChromeDefaultEnabled: 'boolean',
  initialDataSharingMessageSeen: 'boolean',
  hasAcknowledgedCostThreshold: 'boolean',
  shiftEnterKeyBindingInstalled: 'boolean',
  hasSeenTasksHint: 'boolean',
  hasSeenStashHint: 'boolean',
  hasSeenAutoModeOutsideReadPrompt: 'boolean',
  effortCalloutDismissed: 'boolean',
  effortCalloutV2Dismissed: 'boolean',
  resumeReturnDismissed: 'boolean',
  // NEVER `bypassPermissionsModeAccepted`: that is a safety warning (running
  // with permissions skipped), not a first-run nicety — each account must see it.
}

/** Add the default account's first-run acknowledgements the profile lacks.
 *  Never overwrites a key the profile already has. Returns keys added. */
export function mergeFirstRunAcks(target: Record<string, unknown>, defaultClaudeJson: Record<string, unknown> | null): string[] {
  const added: string[] = []
  if (!defaultClaudeJson) return added
  for (const [key, type] of Object.entries(FIRST_RUN_ACK_KEYS)) {
    const value = defaultClaudeJson[key]
    if (typeof value !== type || key in target) continue
    if (type === 'string' && (value as string).length > 32) continue
    target[key] = value
    added.push(key)
  }
  return added
}

/**
 * Carry folder trust from the default account into a profile's `.claude.json`
 * now (sync), without the rest of provisioning. Used right before an agent is
 * relaunched on that account, so a folder trusted on the default since the last
 * boot does not open behind the trust dialog. Returns folders added.
 */
export function carryFolderTrust(profileConfigDir: string, defaultClaudeJsonPath: string): number {
  return carryClaudeDefaults(profileConfigDir, defaultClaudeJsonPath).trusted
}

/**
 * Folder trust AND first-run acknowledgements from the default account, in one
 * read-merge-write of the profile's `.claude.json` (atomic, and only when
 * something is missing). Run before an agent starts on a Workspace-created
 * account, so no one-time Claude prompt can take its brief.
 *
 * 577 r2: a Claude may be running on this account, so the write takes its lock
 * and merges again what it finds under it. Busy goes round on a timer: the
 * result then says nothing was carried yet.
 */
export function carryClaudeDefaults(profileConfigDir: string, defaultClaudeJsonPath: string): { trusted: number; acks: string[] } {
  assertPrimaryForGlobalWrite('Carry Claude first-run defaults into an account profile')
  const defaults = readJson(defaultClaudeJsonPath)
  const trusted = trustedFolders(defaults)
  const file = join(profileConfigDir, '.claude.json')
  // R2 round 2 (Codex 1): the trust part only under an Allow of the current list, asked at every try (`carried-trust.ts`).
  const merge = (current: Record<string, unknown>, added?: string[]): { trusted: number; acks: string[] } => {
    const carried = trusted.length && carriedTrustAllowed() ? mergeFolderTrust(current, trusted, { added }) : 0
    // Acknowledgements only once the account is signed in: before that, Claude's
    // own first-run screens ARE the sign-in flow (theme → login method → browser).
    const signedIn = !!current.oauthAccount && typeof current.oauthAccount === 'object'
    return { trusted: carried, acks: signedIn ? mergeFirstRunAcks(current, defaults) : [] }
  }
  const nothing = (r: { trusted: number; acks: string[] }): boolean => !r.trusted && !r.acks.length
  const seen = exists(file) ? readJson(file) : {}
  if (!seen || nothing(merge(seen))) return { trusted: 0, acks: [] } // most starts: no write, so no lock
  let result: { trusted: number; acks: string[] } = { trusted: 0, acks: [] }
  whenNotBusy(() => {
    const added: string[] = []
    if (!exists(file)) {
      const seed: Record<string, unknown> = {}
      const merged = merge(seed, added)
      const made = createConfigFile(file, JSON.stringify(seed, null, 2))
      if (made === 'added') { result = merged; recordCarriedTrust(file, added, warn) }
      return made
    }
    return withConfigLock(file, (real) => {
      const current = readJson(real)
      if (!current) return 'unreadable' // Claude's to repair
      const merged = merge(current, added)
      if (nothing(merged)) return 'present'
      replaceFile(real, JSON.stringify(current, null, 2))
      result = merged
      recordCarriedTrust(file, added, warn)
      return 'added'
    })
  }, () => undefined)
  return result
}

export interface ProvisionDeps {
  /** Claude's default config dir (`~/.claude`). */
  defaultClaudeDir: string
  /** The default `.claude.json` (MCP registry) to seed `mcpServers` from. */
  defaultMcpJson: string
  install(opts: { withHooks: true; onlyInstallIfMissing: boolean; paths: { mcpJson: string; settings: string } }): Promise<{
    mcp: { status: string; message?: string }
    hooks: { status: string; message?: string }
  }>
  statusLine?: { enabled(): boolean; enable(target: { settingsPath: string; stateKey: string }): Promise<unknown> }
  platform?: NodeJS.Platform
  /** G1b A4: copy the default's `permissions` into a new profile's settings seed. Default: founder builds only. */
  carryPermissions?: boolean
}

export interface ProvisionReport {
  configDir: string
  linked: string[]
  seededSettings: boolean
  seededMcp: boolean
  /** Folders whose trust was carried over from the default account this run. */
  trustedAdded: number
  /** First-run acknowledgement keys carried over this run (D46). */
  firstRunAcks?: string[]
  mcp: string
  hooks: string
  statusLine: 'enabled' | 'skipped' | 'error'
  errors: string[]
}

const warn = (message: string): void => getLogger('provision').warn(message)

function readJson(path: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

export async function provisionClaudeProfile(profile: AccountProfile, deps: ProvisionDeps): Promise<ProvisionReport> {
  assertPrimaryForGlobalWrite('Provision a Claude account profile (hooks, MCP, statusLine)')
  if (!profile.configDir) throw new Error('the default account uses Claude’s own directory and needs no provisioning')
  const dir = profile.configDir
  const report: ProvisionReport = {
    configDir: dir, linked: [], seededSettings: false, seededMcp: false, trustedAdded: 0,
    mcp: 'skipped', hooks: 'skipped', statusLine: 'skipped', errors: [],
  }
  const imported = profile.origin === 'imported'
  if (imported && !existsSync(dir)) throw new Error(`the imported folder ${dir} is missing`)
  // G2a A5: on Remove's list before the first write here, with the profile id its status line is restored under, so
  // Remove still cleans this folder after the account is forgotten (forgetting keeps the folder).
  recordClaudeDestination({ mcpJson: join(dir, '.claude.json'), settings: join(dir, 'settings.json'), stateKey: profile.id })
  if (!imported) mkdirSync(dir, { recursive: true, mode: 0o700 })

  for (const name of imported ? [] : SHARED_CLAUDE_ASSETS) {
    const src = join(deps.defaultClaudeDir, name)
    const dst = join(dir, name)
    if (!existsSync(src) || exists(dst)) continue
    try {
      const isDir = lstatSync(src).isDirectory()
      symlinkSync(src, dst, isDir && (deps.platform ?? process.platform) === 'win32' ? 'junction' : undefined)
      report.linked.push(name)
    } catch (err) {
      report.errors.push(`link ${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const settingsPath = join(dir, 'settings.json')
  if (!imported && !exists(settingsPath)) {
    const seed = readJson(join(deps.defaultClaudeDir, 'settings.json'))
    writeFileSync(settingsPath, JSON.stringify(sanitizeSeedSettings(seed ?? {}, { carryPermissions: deps.carryPermissions }), null, 2), { encoding: 'utf8', mode: 0o600 })
    report.seededSettings = true
  }

  const mcpJson = join(dir, '.claude.json')
  // Folders trusted on the default since this profile was created, and — once
  // signed in — the first-run acknowledgements (D46). A file Claude has made
  // unreadable mid-write is left alone, never replaced.
  const carry = (): void => {
    const carried = carryClaudeDefaults(dir, deps.defaultMcpJson)
    report.trustedAdded = carried.trusted
    report.firstRunAcks = carried.acks
  }
  const defaultClaudeJson = readJson(deps.defaultMcpJson)
  const trusted = trustedFolders(defaultClaudeJson)
  if (imported) {
    // The human's own directory: its MCP servers, trust and settings are theirs.
  } else if (!exists(mcpJson)) {
    // Only the MCP server registry and folder-trust booleans are carried over —
    // never the account, onboarding or other per-project state in that file.
    const seed: Record<string, unknown> = {}
    const servers = defaultClaudeJson?.mcpServers
    if (servers && typeof servers === 'object') seed.mcpServers = servers
    // R2 round 2 (Codex 1): trust only under an Allow of the current list, and on the undo ledger.
    const added: string[] = []
    const trustedAdded = carriedTrustAllowed() ? mergeFolderTrust(seed, trusted, { added }) : 0
    let seeded: 'added' | 'busy' | 'not made' = 'added'
    try {
      if (Object.keys(seed).length) seeded = createConfigFile(mcpJson, JSON.stringify(seed, null, 2))
    } catch (err) {
      // G2b r4 (Reviewer r3 4): a volume that can't make it in one step (no hard links); Claude makes it at its first start.
      report.errors.push(`seed .claude.json: ${err instanceof Error ? err.message : String(err)}`)
      seeded = 'not made'
    }
    if (seeded === 'added') {
      recordCarriedTrust(mcpJson, added, warn)
      report.seededMcp = !!seed.mcpServers
      report.trustedAdded = trustedAdded
    } else if (seeded === 'busy') carry() // 577 r2: another writer made it or holds it: theirs stands, and the trust goes on top
  } else {
    carry()
  }

  try {
    const r = await deps.install({ withHooks: true, onlyInstallIfMissing: true, paths: { mcpJson, settings: settingsPath } })
    report.mcp = r.mcp.status
    report.hooks = r.hooks.status
    if (r.mcp.message) report.errors.push(`mcp: ${r.mcp.message}`)
    if (r.hooks.message) report.errors.push(`hooks: ${r.hooks.message}`)
  } catch (err) {
    report.errors.push(`install: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (deps.statusLine?.enabled()) {
    try {
      await deps.statusLine.enable({ settingsPath, stateKey: profile.id })
      report.statusLine = 'enabled'
    } catch (err) {
      report.statusLine = 'error'
      report.errors.push(`statusLine: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return report
}
