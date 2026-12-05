import { externalPathIssue } from './availability'
import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'fs'
import { statfs } from 'fs/promises'
import { dirname, join, relative, sep } from 'path'
import { founderWorkRoots, SSD_ROOT, SSD_VOLUME, type VolumeFacts } from './core'

/** Never mistake an empty mountpoint on the internal disk for the external drive. */
export function ssdMounted(): boolean {
  if (!founderWorkRoots().length) return false // B-8: every probe of the drive starts here
  try { return lstatSync(SSD_VOLUME).isDirectory() && realpathSync(SSD_VOLUME) === SSD_VOLUME &&
    statSync(SSD_VOLUME).dev !== statSync(dirname(SSD_VOLUME)).dev } catch { return false }
}
export function isSsdWorkPath(path: string): boolean { return path === SSD_ROOT || path.startsWith(SSD_ROOT + sep) }

/** Check every existing ancestor: neither new work nor cleanup follows redirected roots. */
export function safeWorkPath(path: string): boolean {
  if (!isSsdWorkPath(path) || !ssdMounted()) return false
  let at = SSD_VOLUME
  try {
    for (const part of relative(SSD_VOLUME, path).split(sep)) {
      at = join(at, part)
      try { if (!lstatSync(at).isDirectory() || realpathSync(at) !== at) return false }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false }
    }
    return true
  } catch { return false }
}
export async function ssdFacts(): Promise<VolumeFacts> {
  const mounted = ssdMounted(), safe = mounted && safeWorkPath(SSD_ROOT)
  let writable = false, freeBytes: number | null = null
  if (safe) {
    try {
      accessSync(existsSync(SSD_ROOT) ? SSD_ROOT : SSD_VOLUME, constants.W_OK)
      writable = true
      const fs = await statfs(SSD_VOLUME)
      freeBytes = Number(fs.bavail) * Number(fs.bsize)
    } catch { /* fail closed */ }
  }
  return { mounted: mounted && ssdMounted(), safe, writable, freeBytes }
}
export function assertWorkDriveConnected(cwd: string | null | undefined): void {
  const issue = externalPathIssue(cwd)
  if (issue) throw new Error(issue)
}
