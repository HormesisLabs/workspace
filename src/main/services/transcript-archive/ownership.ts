import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { randomUUID } from 'crypto'

/** EPERM means alive but outside our permission boundary; only ESRCH proves dead. */
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH' }
}
export function externalLiveSessions(roots: readonly string[]): Set<string> {
  const live = new Set<string>()
  for (const root of roots) {
    const dir = join(dirname(root), 'sessions')
    let names: string[]
    try { names = readdirSync(dir) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e }
    for (const name of names) {
      if (!/^\d+\.json$/.test(name)) continue
      const pid = Number(name.slice(0, -5))
      if (!Number.isSafeInteger(pid) || pid <= 0 || !pidAlive(pid)) continue
      const file = join(dir, name)
      try {
        // Read only Claude's small PID registry, never credentials or transcript text.
        const st = lstatSync(file)
        if (!st.isFile() || st.isSymbolicLink() || st.size > 64 * 1024) throw new Error(`Unreadable live Claude registry: ${file}`)
        const r = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; sessionId?: unknown }
        if (r.pid !== pid || typeof r.sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.sessionId)) throw new Error(`Invalid live Claude registry: ${file}`)
        live.add(r.sessionId)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
        // A live writer whose session cannot be identified makes this pass unsafe.
        throw e
      }
    }
  }
  return live
}

/** Exclusive per-root ownership for a complete maintenance pass. Never steal from a live PID.
 * Unknown/part-written locks are retained (fail closed), not guessed stale. */
export function lockArchiveRoot(root: string): (() => void) | null {
  if (!existsSync(root)) return null
  return lockFile(join(root, '.hw-transcript-archive.lock'))
}

/** Shared by ALL transcript mutations, including synchronous restore in another
 * Workspace process. Canonicalize the parent so account/root aliases share ownership.
 * The root worker lock only serializes workers; it cannot protect interactive restore. */
export function lockTranscript(path: string, { waitMs = 0 }: { waitMs?: number } = {}): (() => void) | null {
  const file = join(realpathSync(dirname(path)), basename(path) + '.hw-lock')
  const deadline = performance.now() + (Number.isFinite(waitMs) ? Math.max(0, Math.min(3000, waitMs)) : 0)
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  do {
    const release = lockFile(file)
    if (release) return release
    const remaining = deadline - performance.now()
    if (remaining <= 0) return null
    Atomics.wait(sleeper, 0, 0, Math.min(25, remaining))
  } while (true)
}

/** Only stale transcript locks, never a live owner's or an unknown partial file. */
export function sweepTranscriptLock(path: string, now = Date.now()): void {
  const file = path + '.hw-lock'
  try {
    const st = lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink() || now - st.mtimeMs <= 600000) return
    const owner = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number }
    if (!Number.isSafeInteger(owner.pid) || owner.pid! <= 0 || pidAlive(owner.pid!)) return
    // Reuse serialized reclamation; a changed/live holder will never be removed.
    lockTranscript(path)?.()
  } catch { /* keep unknown ownership fail-closed */ }
}

function lockFile(file: string): (() => void) | null {
  const token = randomUUID()
  const acquire = () => {
    const fd = openSync(file, 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() })); fsyncSync(fd) } finally { closeSync(fd) }
  }
  try { acquire() } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    // Serialize stale reclamation too: two reclaimers must not unlink a newly acquired lock.
    const reclaim = file + '.reclaim'
    let fd: number
    try { fd = openSync(reclaim, 'wx', 0o600) } catch { return null }
    try {
      const st = lstatSync(file)
      if (!st.isFile() || st.isSymbolicLink()) return null
      const owner = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number }
      if (!Number.isSafeInteger(owner.pid) || owner.pid! <= 0 || pidAlive(owner.pid!)) return null
      unlinkSync(file)
      try { acquire() } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null; throw error }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
      return null
    } finally { closeSync(fd); unlinkSync(reclaim) }
  }
  return () => {
    try { if (JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file) } catch { /* never remove a replacement lock */ }
  }
}
