import { existsSync, lstatSync, readFileSync, realpathSync, unwatchFile, watchFile } from 'fs'
import { homedir } from 'os'
import { isAbsolute, join, relative } from 'path'
import { assertPrimaryForGlobalWrite, mayInstallGlobalConfig } from '../instance'
import { FEATURES } from '../../../shared/feature-flags'
import { writePrivateCopy } from '../config-backup'
import { restrictIfKeyed } from '../key-holding-files'
import { rewriteFileAtomic } from '../settings-atomic-write'

/**
 * 207 — every account profile gets the founder's permission allow-list.
 *
 * Agents run under per-account config dirs (`CLAUDE_CONFIG_DIR=~/.claude-accounts/<id>`),
 * and Claude reads `permissions.allow` from THAT dir's settings.json. A profile
 * without the rules asks the founder for every read-only command. The source of
 * truth is the default config's `permissions.allow` (`~/.claude/settings.json`):
 * on start, whenever that file changes, and when a profile is (re)provisioned,
 * its allow rules are MERGED into each profile:
 *
 *   - union: the profile's own rules stay first and in order; nothing is removed;
 *   - only `permissions.allow` — never deny/ask, defaultMode, hooks, env or any
 *     other key;
 *   - atomic write (temp + rename), only when something is missing, and the
 *     file as it was before the FIRST merge is kept once as `<file>.hw-permsync.bak`;
 *     an existing file keeps its mode, a created one is 0600;
 *   - compare-and-retry (W1): the merge is built on the file as it is when it is
 *     published, so a setting Claude or an editor saves meanwhile is kept
 *     (`rewriteFileAtomic`, the writer under `rewriteSettingsAtomic`); a file that
 *     changes at every try is left alone;
 *   - a symlinked settings.json is written THROUGH (temp beside the real file,
 *     renamed over it; the links survive); a dangling link or a real file
 *     outside HOME is skipped and reported;
 *   - an unreadable settings.json or a non-list `allow` is left alone;
 *   - a missing profile folder is never recreated (T4.3, same rule as provisionAll).
 *
 * Never runs in a secondary (demo) instance or under E2E: those must not write
 * the founder's shared config.
 *
 * G1b A4 (public 1.0.6): founder builds only (`FEATURES.founderTools`). A
 * public build never copies a permission grant from one Claude profile into
 * another: the sync does not start, a provisioning call is refused
 * (`disabled`), and a new profile's settings seed carries no `permissions`
 * (provision.ts `sanitizeSeedSettings`).
 */

export const BACKUP_SUFFIX = '.hw-permsync.bak'
const DEFAULT_WATCH_INTERVAL_MS = 2000

export type MergeStatus = 'updated' | 'unchanged' | 'skipped' | 'missing' | 'source' | 'disabled'
export interface MergeResult {
  status: MergeStatus
  added: string[]
  dir?: string
  reason?: string
}

type Env = Record<string, string | undefined>

/** G1b A4: may a permission rule travel from one Claude profile into another at all (the sync, a new profile's
 *  settings seed)? Founder builds only: a public build never copies a grant the user gave one profile into another. */
export function permissionCopyAllowed(): boolean {
  return FEATURES.founderTools
}

/** Whether the sync runs at all: a founder build (G1b A4, `permissionCopyAllowed`)
 *  and F4's `mayInstallGlobalConfig()` (not in a secondary instance, not under
 *  E2E). The writer itself is also gated. */
export function permissionSyncAllowed(env: Env = process.env, founderBuild: boolean = permissionCopyAllowed()): boolean {
  return founderBuild && mayInstallGlobalConfig(env)
}

function readObject(path: string): Record<string, unknown> | null {
  try {
    return parseObject(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** The source's allow rules; null when the file is missing or unparsable (a
 *  half-written source must never be read as "no rules"). */
export function readAllowRules(sourcePath: string): string[] | null {
  const settings = readObject(sourcePath)
  if (!settings) return null
  const permissions = settings.permissions
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return []
  const allow = (permissions as Record<string, unknown>).allow
  if (!Array.isArray(allow)) return []
  return allow.filter((r): r is string => typeof r === 'string' && r.length > 0)
}

function inside(path: string, dir: string): boolean {
  const rel = relative(dir, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * The file to actually write. A symlinked settings.json (a dotfiles copy, a
 * chain of links) is written THROUGH: the real file is replaced, every link
 * stays and points at the updated content (VERDICT-207 finding 1). A dangling
 * link, a loop, or a target outside HOME is refused.
 */
function writeTarget(settingsPath: string, homeDir: string): { path: string } | { reason: string } {
  let link = false
  try {
    link = lstatSync(settingsPath).isSymbolicLink()
  } catch {
    return { path: settingsPath } // no file yet: created in place
  }
  if (!link) return { path: settingsPath }
  let real: string
  try {
    real = realpathSync(settingsPath)
  } catch {
    return { reason: 'settings.json is a dangling symlink' }
  }
  if (!inside(real, canonical(homeDir))) return { reason: `settings.json links to ${real}, outside HOME` }
  return { path: real }
}

export interface MergeOptions {
  /** A symlinked settings.json is written through only when its real file is under this dir. Default: os.homedir(). */
  homeDir?: string
}

/** Union `allow` into the profile's settings.json. See the module comment for the rules. */
export function mergeAllowIntoProfile(settingsPath: string, allow: string[], opts: MergeOptions = {}): MergeResult {
  // Account profiles' settings.json are shared config (F4-r3): refused in a secondary, whoever calls.
  assertPrimaryForGlobalWrite('Sync the permission allow-list into an account profile')
  const home = opts.homeDir ?? homedir()
  const target = writeTarget(settingsPath, home)
  if ('reason' in target) return { status: 'skipped', added: [], reason: target.reason }
  const backup = settingsPath + BACKUP_SUFFIX
  // W1 #1 (REVIEW-RC357-INTERACTION-CODEX 1): the one compare-and-retry writer (`rewriteFileAtomic`, in bytes so the
  // backup is the file byte for byte; `rewriteSettingsAtomic` is it in text). `edit` gets the file as it is now and the
  // replacement is renamed in only if nobody wrote it meanwhile; otherwise the merge starts over on what they saved, so a
  // preference saved while this merged is kept. Before W1 the replacement was built on an earlier read and renamed over
  // whatever was there. Its temp sits beside the REAL file (`exclusiveTemp`, O_EXCL); its mode (`finalModeFor`): an
  // existing file keeps its own, a file created here is 0600, either is owner-only when it holds the Workspace key (Q1 r2).
  // The link rules hold at every try, not only the first: a settings.json that became a dangling link, or one leading
  // out of HOME or somewhere else, while this merged is left as it is. W1 r2 (REVIEW-W1-CODEX 4): asked again at the
  // final comparison, after the temp is flushed (`stillBound`), so a profile link moved from file A to file B meanwhile
  // never gets A rewritten and reported as updated: the try starts over and the edit below skips it.
  const bound = (): { reason: string } | null => {
    const now = writeTarget(settingsPath, home)
    if ('reason' in now) return now
    return now.path === target.path ? null : { reason: 'settings.json changed where it leads while the allow-list was merged' }
  }
  const outcome = rewriteFileAtomic(target.path, (raw): { out: string | null; outcome: MergeResult } => {
    const moved = bound()
    if (moved) return { out: null, outcome: { status: 'skipped', added: [], reason: moved.reason } }
    const plan = mergePlan(raw === null ? null : raw.toString('utf8'), allow)
    if ('result' in plan) return { out: null, outcome: plan.result }
    // The backup stays beside the profile's settings.json (never in a link's target dir). Q1 r2 (REVIEW-Q1-C3-CODEX 1):
    // private from its first byte (RC F1's writePrivateCopy), because the settings it copies may hold the Workspace key;
    // a copy used to take the source's mode (0644). Written once, from the bytes the first merge is built on.
    if (raw !== null && !existsSync(backup)) writePrivateCopy(backup, raw)
    return { out: plan.bytes, outcome: { status: 'updated', added: plan.added } }
  }, undefined, undefined, () => bound() === null)
  if (outcome === 'busy') return { status: 'skipped', added: [], reason: 'settings.json changed at every try while the allow-list was merged; left for the next sync' }
  return outcome
}

/** What the merge would publish for `raw` (null: no file), or the result that needs no write. */
function mergePlan(raw: string | null, allow: string[]): { result: MergeResult } | { bytes: string; added: string[] } {
  const current = raw === null ? {} : parseObject(raw)
  if (!current) return { result: { status: 'skipped', added: [], reason: 'settings.json is not a readable JSON object' } }
  const permissions = current.permissions ?? {}
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
    return { result: { status: 'skipped', added: [], reason: 'permissions is not an object' } }
  }
  const own = (permissions as Record<string, unknown>).allow ?? []
  if (!Array.isArray(own)) return { result: { status: 'skipped', added: [], reason: 'permissions.allow is not a list' } }

  const have = new Set<unknown>(own)
  const added: string[] = []
  for (const rule of allow) {
    if (have.has(rule)) continue
    have.add(rule)
    added.push(rule)
  }
  if (!added.length) return { result: { status: 'unchanged', added } }
  current.permissions = { ...(permissions as Record<string, unknown>), allow: [...own, ...added] }
  return { bytes: JSON.stringify(current, null, 2) + '\n', added }
}

export interface PermissionSyncOptions {
  /** `~/.claude/settings.json`. */
  sourcePath(): string
  /** Every account profile's config dir. */
  profileDirs(): string[]
  /** The shared-config gate; false → the sync never reads, writes or watches. */
  allowed?(): boolean
  watchIntervalMs?: number
  onResult?(result: MergeResult): void
  /** See MergeOptions.homeDir. */
  homeDir?(): string
}

/**
 * Keeps every profile's allow list a superset of the source's. All file work is
 * synchronous, so two triggers (a watcher tick, a new profile) never interleave
 * inside one process.
 */
export class PermissionSync {
  private watching: string | null = null
  private readonly listener = (): void => {
    this.syncAll()
  }

  constructor(private readonly opts: PermissionSyncOptions) {}

  private allowed(): boolean {
    return this.opts.allowed?.() ?? permissionSyncAllowed()
  }

  /** Sync now and watch the source. False (and nothing done) when not allowed. */
  start(): boolean {
    if (!this.allowed()) return false
    this.makeKeyedBackupsPrivate()
    this.syncAll()
    if (!this.watching) {
      const source = this.opts.sourcePath()
      // Stat polling, not fs.watch: Claude and editors replace settings.json by
      // rename, which orphans an inode watch.
      watchFile(source, { interval: this.opts.watchIntervalMs ?? DEFAULT_WATCH_INTERVAL_MS, persistent: false }, this.listener)
      this.watching = source
    }
    return true
  }

  stop(): void {
    if (this.watching) unwatchFile(this.watching, this.listener)
    this.watching = null
  }

  /** Q1 r2 (REVIEW-Q1-C3-CODEX 1): a `settings.json.hw-permsync.bak` an earlier version copied at the source's mode is
   *  made owner-only when it holds the Workspace key (G1b's rule, `restrictIfKeyed`); a key-free one keeps its mode.
   *  Never throws: a copy it can't read or tighten is reported through `onResult` and the sync goes on. */
  private makeKeyedBackupsPrivate(): void {
    for (const dir of this.opts.profileDirs()) {
      const bak = join(dir, 'settings.json' + BACKUP_SUFFIX)
      try {
        if (existsSync(bak)) restrictIfKeyed(bak)
      } catch (err) {
        this.opts.onResult?.({ status: 'skipped', added: [], dir, reason: `backup left as it is: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
  }

  syncAll(): MergeResult[] {
    if (!this.allowed()) return []
    const allow = readAllowRules(this.opts.sourcePath())
    if (allow === null) return []
    return this.opts.profileDirs().map((dir) => this.syncDir(dir, allow))
  }

  /** A profile just created or (re)provisioned. */
  syncProfile(dir: string): MergeResult {
    if (!this.allowed()) return { status: 'disabled', added: [], dir }
    const allow = readAllowRules(this.opts.sourcePath())
    if (allow === null) return { status: 'skipped', added: [], dir, reason: 'source settings.json unreadable' }
    return this.syncDir(dir, allow)
  }

  private syncDir(dir: string, allow: string[]): MergeResult {
    let result: MergeResult
    if (!existsSync(dir)) {
      result = { status: 'missing', added: [], dir }
    } else if (canonical(join(dir, 'settings.json')) === canonical(this.opts.sourcePath())) {
      result = { status: 'source', added: [], dir }
    } else {
      try {
        result = { ...mergeAllowIntoProfile(join(dir, 'settings.json'), allow, { homeDir: this.opts.homeDir?.() }), dir }
      } catch (err) {
        result = { status: 'skipped', added: [], dir, reason: err instanceof Error ? err.message : String(err) }
      }
    }
    this.opts.onResult?.(result)
    return result
  }
}
