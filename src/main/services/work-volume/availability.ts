import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from 'fs'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'path'
import { externalVolumeOf } from '../../../shared/work-volume'
export function mountedVolume(volume: string): boolean {
  try { return lstatSync(volume).isDirectory() && realpathSync(volume) === volume && statSync(volume).dev !== statSync(dirname(volume)).dev } catch { return false }
}
/** The kernel's own limit (MAXSYMLINKS, 32 on macOS): a chain the system can open, the walk follows to its end. */
const MAX_LINKS = 32
/** Where a missing path's links lead: a /Volumes drive, a real missing folder off any drive, or nowhere known. */
export type LinkWalk = { volume: string } | { internal: true } | { unresolved: string }
/** 528: the external volume a missing path lives on THROUGH its links (~/Work/proj → /Volumes/<drive>/proj): each
 *  existing component that is a link is replaced by its target, read without following it, so a link that dangles
 *  because the drive is unplugged still names that drive. 528 r1 (Reviewer R3): only a walk that reaches a component
 *  that does not exist proves the path is off every drive; a loop, a chain past the limit or a read that fails is
 *  `unresolved`, never taken for an internal folder. */
export function walkLinks(path: string): LinkWalk {
  if (!isAbsolute(path)) return { internal: true }
  const segments = (p: string) => { const { root } = parse(p); return { root, parts: p.slice(root.length).split(sep).filter(Boolean) } }
  let { root: at, parts } = segments(path)
  let links = 0
  for (let i = 0; i < parts.length; i++) {
    const next = join(at, parts[i])
    let link = false
    try { link = lstatSync(next).isSymbolicLink() } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return { internal: true }
      return { unresolved: `${next} could not be read (${code ?? (err instanceof Error ? err.message : String(err))})` }
    }
    if (!link) { at = next; continue }
    if (++links > MAX_LINKS) return { unresolved: `more than ${MAX_LINKS} links (a loop, or a chain the system cannot open)` }
    let target: string
    try { target = resolve(at, readlinkSync(next)) } catch (err) {
      return { unresolved: `the link ${next} could not be read (${(err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err))})` }
    }
    const volume = externalVolumeOf(target)
    if (volume) return { volume }
    const into = segments(target)
    parts = [...into.parts, ...parts.slice(i + 1)]
    at = into.root
    i = -1
  }
  return { internal: true }
}
export function externalPathIssue(path: string | null | undefined, deps = { mounted: mountedVolume, exists: existsSync }): string | null {
  // A path that exists needs no walk; a missing one may be a link onto an unplugged drive (528).
  let volume = externalVolumeOf(path)
  if (!volume && path && !deps.exists(path)) {
    const walk = walkLinks(path)
    if ('unresolved' in walk) return 'Project folder unreachable: ' + path + ' goes through links that could not be followed (' + walk.unresolved + '). Fix the link and retry; its saved path is unchanged.'
    if ('volume' in walk) volume = walk.volume
  }
  if (!volume) return null
  if (!deps.mounted(volume)) return 'Drive not connected: ' + volume + '. Reconnect it and retry; your project and panes are kept.'
  if (!deps.exists(path!)) return 'Project folder unavailable on ' + volume + '. Restore the folder and retry; its saved path is unchanged.'
  return null
}
