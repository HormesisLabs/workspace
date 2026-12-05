import { statfsSync, statSync } from 'fs'
import { dirname } from 'path'
import { externalPathIssue } from './availability'

/**
 * 528 (FINDINGS P1, heavy-slots / host-governor): a heavy run's disk was only ever the app's own (userData), so a run
 * in a worker tree on a full or unplugged SSD was admitted. The run's own folder decides when it is on ANOTHER device
 * than the app's (an SSD, a link onto one): an offline drive, a reading that fails, or less than the floor refuses.
 * A run on the app's own disk is left to the host reading (memory and swap always stay the internal machine's).
 */
export interface DestinationDeps {
  internal: string
  floorBytes: number
  issue?: (path: string) => string | null
  dev?: (path: string) => number
  freeBytes?: (path: string) => number
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
const why = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.message : String(err))

/** 528 r1 (Reviewer R1): the device of the nearest folder that exists above a MISSING `cwd`; null when a read fails
 *  any other way, or nothing above it can be read. */
function deviceAbove(cwd: string, dev: (p: string) => number): number | null {
  for (let p = dirname(cwd); ; p = dirname(p)) {
    try { return dev(p) } catch (err) { if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT' || p === dirname(p)) return null }
  }
}

export function heavyDestinationProblem(cwd: string | null, d: DestinationDeps): string | null {
  if (!cwd) return null
  const issue = (d.issue ?? externalPathIssue)(cwd)
  if (issue) return `${issue} Nothing was admitted.`
  const dev = d.dev ?? ((p: string) => statSync(p).dev)
  let own: number
  try { own = dev(cwd) } catch (err) {
    // 528 r1 (Reviewer R1): a device that cannot be read is not evidence of the app's own disk. Only a MISSING folder below
    // a folder on the app's own disk is left to fail its run itself; anything else refuses.
    const above = (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? deviceAbove(cwd, dev) : null
    let internal: number | null = null
    try { internal = dev(d.internal) } catch { /* unknown: the missing folder cannot be placed */ }
    if (above !== null && above === internal) return null
    return `the drive of ${cwd} could not be identified (${why(err)}): nothing was admitted`
  }
  try { if (own === dev(d.internal)) return null } catch { /* the app's own folder unreadable: read the run's drive */ }
  let free: number
  try {
    free = (d.freeBytes ?? ((p: string) => { const s = statfsSync(p); return Number(s.bavail) * Number(s.bsize) }))(cwd)
  } catch (err) {
    return `free space on the drive of ${cwd} could not be read (${err instanceof Error ? err.message : String(err)}): nothing was admitted`
  }
  if (!Number.isFinite(free)) return `free space on the drive of ${cwd} could not be read: nothing was admitted`
  if (free < d.floorBytes) return `${gb(free)} GB free on the drive of ${cwd} (no heavy runs there below ${gb(d.floorBytes)} GB): nothing was admitted`
  return null
}
