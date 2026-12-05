import { lstat, realpath } from 'fs/promises'
import { isUnder } from './selector'

/**
 * 231-r2: the janitor never follows a link.
 *
 * Verifier D (26 Sep): a symlink `/private/tmp/hw-…-link` → a folder in the user's home was listed as an
 * hw copy; its `test-results/` child (listed through the link by `readdir`) was 10 days old, so a pass
 * trashed the user's `outside-repo/test-results`. Every string check passed, because the STRING was under
 * /private/tmp — the directory was not.
 *
 * Two places use this: the listing marks any entry reached through a link (the entry itself or any
 * component above it), and `remove`/`trash` re-check at the moment of removal with `lstat` + `realpath`.
 */

const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p)

export interface LinkState {
  /** The entry is a symlink, or a component above it is: its real location is not its name. */
  link: boolean
  /** Where it really is (null when it could not be resolved). */
  real: string | null
}

export async function linkState(path: string): Promise<LinkState> {
  let isLink = false
  try { isLink = (await lstat(path)).isSymbolicLink() } catch { return { link: false, real: null } }
  let real: string | null = null
  try { real = await realpath(path) } catch { /* dangling link */ }
  return { link: isLink || real === null || real !== norm(path), real }
}

/**
 * The last word before anything is deleted or trashed: `path` must exist as itself (not a link, no link
 * above it) and its real location must be inside one of `roots` (each root resolved too). Throws otherwise.
 */
export async function assertRealUnder(path: string, roots: readonly string[]): Promise<void> {
  let st
  try { st = await lstat(path) } catch (err) { throw new Error(`refusing: cannot lstat ${path}: ${(err as Error).message}`) }
  if (st.isSymbolicLink()) throw new Error(`refusing to delete a symbolic link: ${path}`)
  const real = await realpath(path).catch(() => null)
  if (real === null) throw new Error(`refusing: cannot resolve ${path}`)
  if (real !== norm(path)) throw new Error(`refusing: ${path} is reached through a link (really ${real})`)
  const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => null)))
  if (!realRoots.some((r) => r !== null && isUnder(real, r) && real !== r)) throw new Error(`refusing: ${real} is not inside a scratch root`)
}
