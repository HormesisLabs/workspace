import { formatBytes } from './selector'

/**
 * What to SAY a pass freed — pure, so a test can read it without dragging
 * Electron and the database in behind the janitor host.
 *
 * `measured` is the volume's real delta across the pass
 * (`ScratchGcRun.deltaBytes`, a `statfs` before and after) and is what the
 * founder is told. The `du`-derived sum of the entries' own bytes is the
 * fallback, used only when a disk read failed — and then it is marked an
 * estimate, because `du` counts a cloned block once per clone: 138 lane copies
 * read as ~2 GB each on 20 Sep when the real delta was ~22 MB each (the agent).
 * A toast that claims 276 GB and frees 3 is how the founder stops believing
 * this thing.
 */
export interface FreedBytes { bytes: number; measured: boolean }

export function freedBytesOf(run: { freedBytes: number; trashedBytes: number; deltaBytes: number | null } | null): FreedBytes {
  if (!run) return { bytes: 0, measured: true }
  return run.deltaBytes === null ? { bytes: run.freedBytes + run.trashedBytes, measured: false } : { bytes: run.deltaBytes, measured: true }
}

export const describeFreed = (f: FreedBytes): string => (f.measured ? formatBytes(f.bytes) : `~${formatBytes(f.bytes)} (estimate)`)
