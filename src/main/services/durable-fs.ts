import { closeSync, fsyncSync, openSync } from 'fs'

/**
 * Flush a file, or the folder holding a rename, to disk: the "write temp, flush, rename" saves (follow-up
 * obligations, supervision notices and evidence, scheduled-run snapshots, transcript archives) go through here.
 *
 * 549 (#125): Windows flushes a file only through a handle opened for WRITING (FlushFileBuffers), and never a folder.
 * Measured on Windows 11 with Node: fsync on a file opened 'r' → EPERM, opened 'r+' → ok, on a directory → EPERM. Every
 * follow-up save failed there ("EPERM: operation not permitted, fsync"), and Follow-up tracking with it.
 *   - fsyncFile: 'r+' on Windows. Elsewhere 'r', as before: POSIX flushes through any descriptor, and a file kept at
 *     a read-only mode (an archive keeps its transcript's) still flushes. A read-only file on Windows cannot be
 *     opened for writing at all; its flush is skipped (the rename is still atomic), never turned into a failed save.
 *   - fsyncDir: nothing on Windows (NTFS journals the rename's metadata itself); 'r' elsewhere.
 */
export function fsyncFile(path: string): void {
  let fd: number
  if (process.platform !== 'win32') fd = openSync(path, 'r')
  else {
    try {
      fd = openSync(path, 'r+')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') return
      throw err
    }
  }
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function fsyncDir(path: string): void {
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
