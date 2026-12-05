import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { randomBytes } from 'crypto'
import { fsyncDir, fsyncFile } from '../durable-fs'

/** Write temp → flush → rename, mode 0600 (the link's records, key and mailboxes). Windows-safe flushes (549 #125). */
export function writeFileAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, data, { mode: 0o600 })
  try { chmodSync(tmp, 0o600) } catch { /* Windows: mode bits are advisory; the profile folder's ACL holds */ }
  fsyncFile(tmp)
  renameSync(tmp, path)
  fsyncDir(dirname(path))
}
