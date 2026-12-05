import { existsSync } from 'fs'
import { statfs } from 'fs/promises'
import { dirname } from 'path'
import { pressureLevel, PRESSURE_PAUSE_BYTES, type PressureLevel } from '../scratch-gc/policy'

/**
 * 435 S1 r2 (Quill Z., F1): the disk floor for a new tree, read at spawn time on the tree's OWN volume.
 *
 * scratch-gc's `diskPressure()` is the last report (every 5 min, `ok` before the first one, and for the temp folder's
 * volume), so it is no floor for a spawn: a fresh app on a full disk made trees. Here one `statfs` of the destination
 * (its nearest existing folder) decides, with scratch-gc's own lines (pause below 10 GB, gc below 20 GB). At `gc` and
 * `pause` the cleanup is KICKED (scratch-gc's pressure tick: it refreshes the report and runs a pass at gc), never
 * awaited: a pass can take minutes, and a tree costs tens of MB against a 10 GB floor. A volume whose free space cannot
 * be read is `pause`: fail closed, the worker shares the checkout and says why.
 */

export type DiskLevel = PressureLevel

export interface DiskDeps {
  /** Free bytes on the volume holding `path` (an existing folder), or null when unreadable. */
  freeBytes?: (path: string) => Promise<number | null>
  /** Start the cleanup for this level (not awaited). */
  kick?: (level: DiskLevel) => void
}

export async function statfsFree(path: string): Promise<number | null> {
  try {
    const s = await statfs(path)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/** The nearest folder of `path` that exists (the tree's parents are made only after this check). */
export function nearestExisting(path: string): string {
  let p = path
  for (let i = 0; i < 64 && !existsSync(p); i++) {
    const up = dirname(p)
    if (up === p) break
    p = up
  }
  return p
}

export async function diskPressureAt(destination: string, deps: DiskDeps = {}): Promise<DiskLevel> {
  const free = await (deps.freeBytes ?? statfsFree)(nearestExisting(destination)).catch(() => null)
  // pressureLevel reads null as ok (scratch-gc's choice for a report); for a spawn an unknown volume is no floor.
  const level: DiskLevel = free === null ? 'pause' : pressureLevel(free)
  if (level !== 'ok') { try { deps.kick?.(level) } catch { /* a cleanup that will not start never blocks the answer */ } }
  return level
}

export { PRESSURE_PAUSE_BYTES }
