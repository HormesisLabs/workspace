import { createHash } from 'crypto'
import { mkdirSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'

/**
 * 727: one scratch folder per Codex pane in a linked worktree, outside the tree and outside its repository, so scripts,
 * logs and test data have a writable place that is never committed: `<tmp>/hw-lane-scratch/<tree name>-<hash of its path>`.
 * The only write is its creation (0700). Kept apart from `codex-worktree-roots.ts`, which only reads.
 */
export const LANE_SCRATCH_DIR = 'hw-lane-scratch'

const realOr = (path: string): string => { try { return realpathSync(path) } catch { return path } }

export function laneScratchPath(tree: string, tmp = tmpdir()): string {
  const name = basename(tree).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'tree'
  return join(realOr(tmp), LANE_SCRATCH_DIR, `${name}-${createHash('sha256').update(tree).digest('hex').slice(0, 8)}`)
}

export function makeLaneScratch(scratch: string): void {
  mkdirSync(scratch, { recursive: true, mode: 0o700 })
}
