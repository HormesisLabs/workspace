import { constants as fsConstants, copyFileSync, mkdirSync, realpathSync, statSync } from 'fs'
import { homedir } from 'os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'path'
import { checkArtifactPath } from './judge-artifact-policy'

/**
 * Admit and snapshot a local file for a human-facing surface (judge cards,
 * agent surfaces). One fence for both (judge-store-r2 R3): symlinks resolved
 * first, then the policy in judge-artifact-policy — real path under the
 * posting agent's project / cwd / repo, regular file, no exec bit, credential
 * deny list — then the size cap. The copy reads the REAL path, so a symlink
 * swapped after the check still copies what was checked.
 */

export class ArtifactError extends Error {}

/** Where a post may read from: the posting agent's project, cwd and repo
 *  (real paths). Empty = every file refused. */
export interface ArtifactScope {
  roots: string[]
  home?: string
  userData: string
  /** 520: the posting pane's registered worker trees and its project's judge-assets folder,
   *  the only userData folders a post may read from (judge-artifact-policy). */
  ownTrees?: string[]
  assetDirs?: string[]
}

export function admitArtifact(given: string, scope: ArtifactScope, maxBytes: number): { real: string; size: number } {
  let real: string
  try { real = realpathSync(given) } catch { throw new ArtifactError(`artifact not found: ${given}`) }
  let st
  try { st = statSync(real) } catch { throw new ArtifactError(`artifact not found: ${given}`) }
  // Roots, home and userData are compared as REAL paths too (/var → /private/var
  // on macOS), otherwise a fence line could be crossed by spelling.
  const realOf = (p: string) => { try { return realpathSync(p) } catch { return p } }
  // 520 r2: a userData grant keeps its identity through canonicalisation. Its real path must be the real userData plus
  // the SAME relative path, so a tree or asset folder that is (or sits under) a symlink to another one grants nothing;
  // a symlinked common ancestor (/var → /private/var) still canonicalises with userData itself.
  const realUserData = realOf(scope.userData)
  const grant = (p: string): string[] => {
    const rel = relative(resolve(scope.userData), resolve(p))
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return []
    const r = realOf(p)
    return r === join(realUserData, rel) ? [r] : []
  }
  const verdict = checkArtifactPath({
    given, real, isFile: st.isFile(), userExec: (st.mode & 0o100) !== 0, links: st.nlink,
    roots: scope.roots.map(realOf),
    home: realOf(scope.home ?? homedir()), userData: realUserData,
    ownTrees: (scope.ownTrees ?? []).flatMap(grant), assetDirs: (scope.assetDirs ?? []).flatMap(grant),
  })
  if (!verdict.ok) throw new ArtifactError(verdict.error)
  if (st.size > maxBytes) throw new ArtifactError(`artifact too large (${st.size} bytes, cap ${maxBytes}): ${given}`)
  return { real, size: st.size }
}

/** Copy one admitted artifact into `dir` under a slot-prefixed, sanitised name. */
export function snapshotArtifact(given: string, scope: ArtifactScope, maxBytes: number, dir: string, slot: string): string {
  const { real } = admitArtifact(given, scope, maxBytes)
  mkdirSync(dir, { recursive: true })
  const name = `${slot}-${basename(given, extname(given)).replace(/[^\w.-]+/g, '_').slice(0, 60)}${extname(given).toLowerCase()}`
  const dest = join(dir, name)
  // 563: a copy-on-write clone where the volume can (APFS): a 200 MB video snapshots without blocking main on 200 MB of
  // I/O. Falls back to a byte copy elsewhere; either way later edits to the source never reach the snapshot.
  copyFileSync(real, dest, fsConstants.COPYFILE_FICLONE)
  return dest
}
