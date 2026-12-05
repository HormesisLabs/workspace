import { execFile } from 'child_process'
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { getLogger } from './logger'
import { FEATURES } from '../../shared/feature-flags'

/**
 * Captured login-shell environment — the fix for the boot shell storm.
 *
 * Restoring a 45-pane fleet used to spawn 45 `zsh -l -i` shells at once, each
 * sourcing zprofile + rc (~750ms of CPU apiece ≈ 34 CPU-seconds of
 * simultaneous init) — most of the "app is sluggish for the first minute".
 * The shells only exist to HOST agents; what the agents actually need from
 * the login shell is its ENVIRONMENT (PATH with brew/node, API keys, exports
 * for claude's own Bash tool and MCP servers), not its aliases or prompt.
 *
 * So: capture `zsh -l -i -c env` ONCE, cache it to disk, and let background
 * fleet shells spawn as `zsh -f` (no rc, ~0ms) carrying the captured env —
 * byte-identical environment for claude, none of the per-shell init. VS
 * Code's shell-environment resolution, applied to a fleet.
 *
 * Freshness: the CACHED capture (from a previous boot) is used immediately —
 * zero added boot latency — and a background refresh updates the cache for
 * late spawns and the next boot. First-ever boot has no cache; callers fall
 * back to full login shells for one launch.
 *
 * Fidelity boundary, on purpose: only the FOCUSED tab and user-created panes
 * keep full login shells (aliases + prompt when you drop to the shell).
 * A background agent pane's shell is visible only after its claude exits.
 *
 * G1b A11 (public 1.0.6 pre-release audit): the capture holds whatever the
 * user's shell exports, provider keys included, so a PUBLIC build never writes
 * it to disk. Only `PERSISTED_KEYS` (PATH and launch metadata) is saved, as an
 * `ALLOWLIST_FORMAT` record (0600). The full capture lives in this process's
 * memory, so until this run's capture lands `getCachedLoginEnv()` is null and a
 * fast shell is not offered (login shells, as on a first boot). The saved PATH
 * and launch metadata still reach every program Workspace starts itself
 * (`getLaunchEnv`, `getLoginPath`, the `whenLoginEnvReady` / `recaptureLoginEnv`
 * fallbacks), before this run's capture and after a failed one. On upgrade, any
 * cache that is not exactly an allowlist record (an older full cache, a
 * truncated one, a record with an extra field) is deleted at the first read,
 * whatever the shell then does; nothing is taken out of it, and a delete that
 * fails is logged as such. Founder builds (`FEATURES.founderTools`) keep
 * today's full cache.
 */

const logger = getLogger('login-env')

const CACHE_FILE = 'login-env.json'

/** G1b A11: the only names a public build saves: where programs are, and how the shell runs them. Never a value
 *  the user exported for a program to read. */
export const PERSISTED_KEYS = [
  'PATH', 'MANPATH', 'INFOPATH', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'HOMEBREW_PREFIX', 'HOMEBREW_CELLAR', 'HOMEBREW_REPOSITORY',
] as const
/** The saved shape of an allowlisted cache. A full cache (older builds, founder builds) is the flat env itself. */
export const ALLOWLIST_FORMAT = 'hw-login-env-allowlist-v1'

/** G1b A11: does this build keep the whole capture on disk? Founder builds only. */
function savesFullEnv(): boolean {
  return FEATURES.founderTools
}

/** This run's full capture (or a founder build's full cache from disk): what a fast shell may carry. */
let cached: Record<string, string> | null = null
/** The allowlisted record from disk (public builds): PATH for callers that need only PATH. */
let persistedMeta: Record<string, string> | null = null
let loadedFromDisk = false
/** The capture refreshLoginEnvCache started, until it settles (success or not). */
let inFlight: Promise<void> | null = null

function cachePath(): string {
  return join(app.getPath('userData'), CACHE_FILE)
}

/** The allowlisted part of a captured env. Exported for tests. */
export function allowlistedEnv(env: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of PERSISTED_KEYS) {
    const value = env[key]
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/** Write the cache file: temp + rename, 0600 (the mode passed to writeFileSync is masked by the umask). */
function writeCache(text: string): void {
  const file = cachePath()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** What a capture leaves on disk: the full env only in a founder build. */
function persist(env: Record<string, string>): void {
  writeCache(savesFullEnv() ? JSON.stringify(env) : JSON.stringify({ format: ALLOWLIST_FORMAT, env: allowlistedEnv(env) }))
}

/** The saved allowlist record in `text`, or null unless it is exactly one: the format label, and an env of
 *  allowlisted names with string values, nothing else. */
function allowlistRecord(text: string): Record<string, string> | null {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (record.format !== ALLOWLIST_FORMAT || Object.keys(record).length !== 2) return null
  const env = record.env
  if (!env || typeof env !== 'object' || Array.isArray(env)) return null
  const allowed = new Set<string>(PERSISTED_KEYS)
  for (const [key, value] of Object.entries(env)) if (!allowed.has(key) || typeof value !== 'string') return null
  return env as Record<string, string>
}

/** G1b A11, public build: a cache that is not an allowlist record may hold whatever a shell exported. It is deleted,
 *  never read for values. A failed delete is reported as one: the file may still hold those values. */
function deleteOldCache(file: string): void {
  try {
    rmSync(file, { force: true })
    logger.info('login-env: deleted an older login-env cache that was not PATH-only (nothing was read from it)')
  } catch (err) {
    logger.warn(`login-env: could not delete the older login-env cache ${file} (${(err as NodeJS.ErrnoException).code ?? String(err)}); `
      + 'it may still hold values the login shell exported. The next capture replaces it.')
  }
}

/** Make the cache file owner-only if group or others can reach it; a stricter mode is kept. */
function makeCachePrivate(file: string): void {
  try {
    if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600)
  } catch (err) {
    logger.warn(`login-env: could not make ${file} private: ${err}`)
  }
}

/** Read the cache file once per process. A public build keeps only an exact allowlist record (made 0600 if it was
 *  not) and deletes anything else (G1b A11). A founder build keeps its full cache and makes it owner-only on this
 *  first read, whatever its format and whether or not a capture follows: founder 356 wrote it at the umask's mode
 *  (Q1 round 2, REVIEW-Q1-C2-CODEX.md item 2). */
function loadFromDisk(): void {
  if (loadedFromDisk) return
  loadedFromDisk = true
  const file = cachePath()
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`login-env: cannot read ${file}: ${err}`)
    return
  }
  const saved = allowlistRecord(text)
  if (saved) {
    if (saved.PATH) persistedMeta = saved
    makeCachePrivate(file)
    return
  }
  if (!savesFullEnv()) {
    deleteOldCache(file)
    return
  }
  makeCachePrivate(file)
  let record: unknown
  try { record = JSON.parse(text) } catch { return }
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    const env = record as Record<string, unknown>
    if (typeof env.PATH === 'string' && env.PATH.length > 0 && !cached) cached = env as Record<string, string>
  }
}

/** Parse `env -0` output (NUL-separated KEY=VALUE records; values may span
 *  lines). Exported for tests. */
export function parseNulEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rec of raw.split('\0')) {
    if (!rec) continue
    const eq = rec.indexOf('=')
    if (eq <= 0) continue
    out[rec.slice(0, eq)] = rec.slice(eq + 1)
  }
  return out
}

/** The captured login env, or null when no FULL capture exists yet (first boot, capture failed, or a public build
 *  before this run's capture lands: G1b A11). Sync — read once from disk, then memory. */
export function getCachedLoginEnv(): Record<string, string> | null {
  if (cached) return cached
  loadFromDisk()
  return cached
}

/** The login PATH as known now: this run's capture, else the saved one (G1b A11: a public build saves PATH only). */
export function getLoginPath(): string | undefined {
  return getCachedLoginEnv()?.PATH ?? persistedMeta?.PATH
}

/**
 * G1b A11: the env for a program Workspace starts itself (Codex's login check, monitors, widgets, secret commands):
 * this run's full capture, else the app's own env with the saved PATH and launch metadata over it, so a tool found
 * only on the login PATH is found at a cold start too, and after a failed capture. Never a fast shell's env: that one
 * needs the full capture (`getCachedLoginEnv`).
 */
export function getLaunchEnv(): Record<string, string | undefined> {
  const full = getCachedLoginEnv()
  if (full) return full
  return { ...process.env, ...(persistedMeta ?? {}) }
}

/** The best env for a caller that reads only `.PATH`: the full capture, else the saved allowlisted record. */
function pathEnv(): Record<string, string> | null {
  return getCachedLoginEnv() ?? persistedMeta
}

/** Re-capture the login environment in the background and persist it. Fire
 *  once per boot; also updates the in-memory copy for late spawns. */
export function refreshLoginEnvCache(): void {
  // Windows has no login shell to capture, and no $SHELL: the `?? '/bin/zsh'`
  // default below passed the zsh/bash test and spawned a binary that cannot
  // exist, once per boot, logging a warning that reads like a real failure.
  // cmd.exe/PowerShell panes never take the fast-shell path anyway
  // (isLoginCapableShell is false for them), so there is nothing to capture.
  // G1b A11: read (and in a public build clean) any older cache first, whatever happens next.
  loadFromDisk()
  if (process.platform === 'win32') return
  const shell = process.env.SHELL ?? '/bin/zsh'
  // Only shells whose init we understand; anything exotic keeps login spawns.
  if (!/\b(zsh|bash)$/.test(shell)) return
  const capture = new Promise<void>((resolve) => execFile(
    shell,
    ['-l', '-i', '-c', 'command env -0'],
    { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    (err, stdout) => {
      try {
        if (err) {
          logger.warn(`login-env capture failed: ${err.message}`)
          return
        }
        const env = parseNulEnv(stdout)
        if (!env.PATH) {
          logger.warn('login-env capture produced no PATH — keeping previous cache')
          return
        }
        cached = env
        try {
          persist(env)
          logger.info(`login-env captured (${Object.keys(env).length} vars; saved ${savesFullEnv() ? 'all' : 'PATH and launch metadata only'} → ${CACHE_FILE})`)
        } catch (werr) {
          logger.warn(`login-env cache write failed: ${werr}`)
        }
      } finally {
        resolve()
      }
    },
  ))
  inFlight = capture
  void capture.then(() => { if (inFlight === capture) inFlight = null })
}

/**
 * 373: capture the login env AGAIN and wait for it (at most `timeoutMs`), for a caller whose user just changed it:
 * onboarding's "Check again" after an installer added a PATH line to the shell's startup file. Falls back to the
 * previous capture when the new one fails or is late.
 */
export async function recaptureLoginEnv(timeoutMs: number): Promise<Record<string, string> | null> {
  refreshLoginEnvCache()
  const capture = inFlight
  if (capture) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([capture, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs) })])
    clearTimeout(timer)
  }
  return pathEnv()
}

/**
 * The login env for a caller that must not decide on a guess (307 B3): the cached capture when there is one,
 * else the in-flight first-boot capture, waited for at most `timeoutMs`. Null when nothing was captured in
 * time; the caller then knows its answer was made WITHOUT the login PATH.
 */
export async function whenLoginEnvReady(timeoutMs: number): Promise<Record<string, string> | null> {
  const now = getCachedLoginEnv()
  if (now || !inFlight) return now ?? persistedMeta
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([inFlight, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs) })])
  clearTimeout(timer)
  return pathEnv()
}

/** Tests only: forget what this process read or captured. */
export function resetLoginEnvForTests(): void {
  cached = null
  persistedMeta = null
  loadedFromDisk = false
  inFlight = null
}
