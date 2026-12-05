import { constants, copyFileSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'

/** APFS clonefile on macOS: independent inodes sharing blocks until written.
 * Never silently allocate a byte copy on a Mac whose filesystem cannot clone.
 * Other supported platforms attempt reflinks and retain copy compatibility. */
export function cloneFileSync(source: string, destination: string): void {
  if (process.platform === 'darwin') {
    // Node/libuv on macOS can return ENOSYS for COPYFILE_FICLONE_FORCE.
    // The system cp exposes clonefile directly; no shell or byte-copy retry.
    if (existsSync(destination)) throw new Error(`clone destination already exists: ${destination}`)
    execFileSync('/bin/cp', ['-c', source, destination], { stdio: 'pipe' })
  } else {
    copyFileSync(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  }
}
