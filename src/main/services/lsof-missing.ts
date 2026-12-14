/**
 * `lsof` is part of macOS but an optional package on most Linux distributions. Without it every caller used to get a
 * swallowed ENOENT and carry on as if lsof had answered "nothing": no hint why a feature came back empty.
 *
 * This module only classifies and remembers. It imports no Electron and no logger, because the scratch cleaner's worker
 * thread uses it too: callers hand it whatever log sink they have (the main process reports once per run).
 *
 * Rule for every caller: a missing lsof means "cannot tell", never "nothing is open". Destructive callers keep what
 * they cannot check.
 */

/** Names the package, not a distribution's install command. */
export const LSOF_MISSING_MESSAGE =
  'lsof is not installed: install the lsof package. Without it Workspace cannot tell which files are open, so cleanup keeps anything it cannot check, and looking up which session owns a process or folder can come back empty.'

export interface LsofLogSink {
  warn(message: string): void
}

let missing = false
let reported = false

/** True when `err` is the spawn failure for a lsof binary that is not on PATH. Linux only: macOS and Windows keep their behaviour. */
export function isLsofNotInstalled(err: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin' || platform === 'win32') return false
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; path?: unknown; syscall?: unknown; message?: unknown }
  if (e.code !== 'ENOENT') return false
  if (e.path === 'lsof' || e.syscall === 'spawn lsof') return true
  return typeof e.message === 'string' && /\bspawn lsof\b/.test(e.message)
}

/** Remember a missing lsof and say so once in the log. Returns true on every call after the first sighting too. */
export function reportLsofMissing(log: LsofLogSink): void {
  missing = true
  if (reported) return
  reported = true
  try { log.warn(LSOF_MISSING_MESSAGE) } catch { /* logging never breaks the caller */ }
}

/** Classify a spawn failure; when it is a missing lsof, remember and report it. Returns whether it was. */
export function noteLsofFailure(err: unknown, log: LsofLogSink, platform: NodeJS.Platform = process.platform): boolean {
  if (!isLsofNotInstalled(err, platform)) return false
  reportLsofMissing(log)
  return true
}

/** Has this run seen lsof missing? Drives the workspace health entry. */
export function lsofKnownMissing(): boolean {
  return missing
}

/** The workspace health report's entry: empty until a caller has seen lsof missing in this run. */
export function lsofHealthErrors(): string[] {
  return missing ? [LSOF_MISSING_MESSAGE] : []
}

export function resetLsofMissingForTests(): void {
  missing = false
  reported = false
}
