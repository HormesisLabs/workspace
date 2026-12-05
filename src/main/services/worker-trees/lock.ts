import { existsSync } from 'fs'
import { basename, dirname, join, sep } from 'path'
import { foldPath, pathInside, realPathOf } from './path-case'

/**
 * 435 S3 r2 (Quill Z., F3): the per-tree exclusion between a removal and pane creation. JS is single-threaded, so a
 * SYNCHRONOUS mark is enough: the human's confirmed removal (`cleanUpTree`, r3) marks a tree (`beginTreeRemoval`)
 * before its last checks, and from then until `endTreeRemoval` no pane or PTY may start in it. r3 (F2): the check is
 * in the central spawn path, `ptyManager.create`, and in every tab-store path that makes or binds a pane (`addTab`,
 * `splitPane`, `spawnLeafPty`: restore and undo-close), plus the spawn route: `assertTreeFree`. A pane made before the
 * mark is in the pane list read right before `git worktree remove`; one made after it is refused. An archived pane that
 * resumes is already in the pane list (archived panes count), so its tree is never eligible.
 * Paths are compared resolved (a link to a tree is the tree).
 * J4: and folded where the filesystem folds case (macOS, Windows): `path-case.ts`. A marked path keeps the disk's spelling.
 * 534 r3: scratch-gc holds the same mark on a rescued copy from its last check until the worker answers its rm
 * (`scratch-gc/host.ts` `reserveRemoval`), so every path that guards a tree guards that copy too.
 */

/** Marked path → what it is, for the refusal ("worker tree", "working copy"). */
const removing = new Map<string, string>()

function canon(p: string): string {
  let q = p
  const rest: string[] = []
  for (let i = 0; i < 64 && !existsSync(q); i++) { rest.unshift(basename(q)); const up = dirname(q); if (up === q) break; q = up }
  try { const r = realPathOf(q); return rest.length ? join(r, ...rest) : r } catch { return p }
}

/** Mark a tree as being removed; false when it (or a folder around or inside it) already is. */
export function beginTreeRemoval(tree: string, what = 'worker tree'): boolean {
  const t = canon(tree)
  for (const held of removing.keys()) if (pathInside(held, t, sep) || pathInside(t, held, sep)) return false
  removing.set(t, what)
  return true
}

export function endTreeRemoval(tree: string): void {
  const t = foldPath(canon(tree))
  for (const held of [...removing.keys()]) if (foldPath(held) === t) removing.delete(held)
}

/** 534 r3: the mark and its one-shot release, for a holder across awaits (scratch-gc's rm); null when already held. */
export function holdTreeRemoval(path: string, what: string): (() => void) | null {
  const reserved = canon(path)
  if (!beginTreeRemoval(path, what)) return null
  let held = true
  // A rejected swap/symlink must release the original reservation, not whatever path resolves now.
  return () => { if (held) { held = false; removing.delete(reserved) } }
}

/** The tree being removed that `path` is in (as written or resolved), or null. */
export function treeUnderRemoval(path: string | null | undefined): string | null {
  if (!path || !removing.size) return null
  const c = canon(path)
  for (const t of removing.keys()) if (pathInside(c, t, sep) || pathInside(path, t, sep)) return t
  return null
}

/** r3: thrown wherever a pane or a PTY would start in a tree being removed. */
export class TreeBeingRemovedError extends Error {
  constructor(readonly tree: string, what = 'worker tree') { super(`the ${what} ${tree} is being removed: no pane can open in it`) }
}

/** r3: the one check every spawn and pane path makes. */
export function assertTreeFree(path: string | null | undefined): void {
  const t = treeUnderRemoval(path)
  if (t) throw new TreeBeingRemovedError(t, removing.get(t))
}
