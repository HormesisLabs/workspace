import { lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { fsyncDir, fsyncFile } from '../durable-fs'
import { sealText } from './sweep'

/**
 * 717: a reclaimed tree leaves `<tree>.hw-reclaimed.json` (sealed with this install's key) where it was. A pane that
 * would start in that folder is told, and un-archiving it restores the tree first (`restore-tree.ts`).
 */
export const RECLAIMED_SUFFIX = '.hw-reclaimed.json'
export interface ReclaimedMarker { tree: string; rescue: string; manifest: string; seal: string }
export type TreeRestore = (tree: string) => Promise<{ ok: boolean; reason: string }>

const text = (m: Omit<ReclaimedMarker, 'seal'>): string => JSON.stringify(['reclaimed', m.tree, m.rescue, m.manifest])

export function writeReclaimedMarker(base: string, tree: string, rescue: string, manifest: string): void {
  const seal = sealText(base, text({ tree, rescue, manifest }))
  if (!seal) throw new Error('the reclaimed marker could not be sealed: tree kept')
  const path = tree + RECLAIMED_SUFFIX, temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify({ tree, rescue, manifest, seal }), { mode: 0o600 })
  fsyncFile(temp); renameSync(temp, path); fsyncDir(dirname(path))
}

export function clearReclaimedMarker(tree: string): void {
  rmSync(tree + RECLAIMED_SUFFIX, { force: true })
}

function read(tree: string): ReclaimedMarker | null {
  try {
    const m = JSON.parse(readFileSync(tree + RECLAIMED_SUFFIX, 'utf8')) as ReclaimedMarker
    return typeof m?.tree === 'string' && typeof m.rescue === 'string' && typeof m.manifest === 'string' && typeof m.seal === 'string' ? m : null
  } catch { return null }
}

/** The marker as sealed by this install for this tree, else null. Only a sealed marker is ever restored from. */
export function sealedMarker(base: string, tree: string): ReclaimedMarker | null {
  const m = read(tree)
  return m && m.tree === tree && sealText(base, text(m)) === m.seal ? m : null
}

/** Is anything at the marker's path? Only "there is nothing" clears it: an error is a marker that cannot be read. */
function marked(tree: string): boolean {
  try { lstatSync(tree + RECLAIMED_SUFFIX); return true } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

/** `p` with its existing part resolved, so a link into a reclaimed tree is that tree. */
function canonical(p: string): string {
  let q = p
  const rest: string[] = []
  for (let i = 0; i < 64; i++) {
    try { return join(realpathSync(q), ...rest) } catch { /* missing: resolve the folder above */ }
    // A dangling link points where its target would be.
    try { if (lstatSync(q).isSymbolicLink()) { q = resolve(dirname(q), readlinkSync(q)); continue } } catch { /* not there */ }
    const up = dirname(q)
    if (up === q) break
    rest.unshift(basename(q)); q = up
  }
  return p
}

/**
 * The reclaimed tree holding `cwd` (itself or a folder above it, as written or resolved), or null. A marker that is
 * there counts whatever is at the tree's path (a folder made there again restores nothing) and whether or not it can
 * be read: only a verified restore removes it. `rescue` names where to look.
 */
export function reclaimedMarkerFor(cwd: string): { tree: string; rescue: string } | null {
  for (const start of new Set([resolve(cwd), canonical(resolve(cwd))])) {
    for (let p = start; ;) {
      const up = dirname(p)
      if (up === p) break
      if (marked(p)) {
        // <base>/worker-trees/<project>/<tree>: the rescues are in <base>/worker-tree-rescue.
        return { tree: p, rescue: read(p)?.rescue ?? `${join(dirname(dirname(dirname(p))), 'worker-tree-rescue')} (its marker ${p + RECLAIMED_SUFFIX} cannot be read)` }
      }
      p = up
    }
  }
  return null
}

export class ReclaimedTreeError extends Error {
  constructor(readonly tree: string, readonly rescue: string, readonly restore: (() => ReturnType<TreeRestore>) | null) {
    super(`the worker tree ${tree} was reclaimed. Its verified rescue is at ${rescue} (see RESTORE.txt there). Unarchiving the pane that worked in it restores it.`)
  }
}

let restorer: TreeRestore | null = null
export function setTreeRestorer(fn: TreeRestore | null): void { restorer = fn }

/** Every pane start makes this check: `ptyManager.create` for all local PTYs, and `spawnLeafPty` before it. */
export function assertTreeRestored(cwd: string | null | undefined): void {
  if (!cwd) return
  const m = reclaimedMarkerFor(cwd)
  if (!m) return
  const run = restorer
  throw new ReclaimedTreeError(m.tree, m.rescue, run ? () => run(m.tree) : null)
}
