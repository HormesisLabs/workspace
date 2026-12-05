import { createReadStream, existsSync, lstatSync, openSync, closeSync, readSync, writeSync, writeFileSync, readFileSync, unlinkSync, chmodSync, utimesSync, readdirSync, linkSync, renameSync } from 'fs'
import { fsyncDir, fsyncFile } from '../durable-fs'
import { readdir, lstat } from 'fs/promises'
import { dirname, join, relative, basename } from 'path'
import { createHash, randomUUID } from 'crypto'
import { createGunzip } from 'zlib'
import { pipeline } from 'stream/promises'
import { spawn, execFileSync } from 'child_process'
import { lockTranscript } from './ownership'
import { archivePolicy, type TranscriptArchiveCandidate, type TranscriptArchivePolicy } from '../../../shared/transcript-archive'

const HOUR = 3600000
const reservations = new Map<string, number>()
export class TranscriptRestoreError extends Error {}
export function reserveTranscript(path: string): void { reservations.set(path, Date.now() + HOUR) }
export function isReserved(path: string): boolean {
  const until = reservations.get(path) ?? 0
  if (until <= Date.now()) { reservations.delete(path); return false }
  return true
}
const fingerprint = (s: NonNullable<ReturnType<typeof lstatSync>>) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
const metaPath = (path: string) => path + '.gz.hw.json'
function regular(path: string) {
  const s = lstatSync(path)
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw new Error(`Not an independent regular transcript: ${path}`)
  return s
}
// durable-fs: Windows flushes a file only through a write handle and never a folder (549, #125).
const syncFile = fsyncFile
function syncDir(path: string): void { fsyncDir(dirname(path)) }
function removeTemp(path: string): void { try { unlinkSync(path) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e } }
type Digest = { bytes: number; lines: number; sha256: string }
type Metadata = Digest & { version: 1; mtimeMs: number; mode: number; level: number }
function counter() {
  const hash = createHash('sha256'); let bytes = 0, lines = 0
  return {
    add(b: Buffer) { bytes += b.length; for (let at = b.indexOf(10); at !== -1; at = b.indexOf(10, at + 1)) lines++; hash.update(b) },
    end(): Digest { return { bytes, lines, sha256: hash.digest('hex') } },
  }
}
class ArchiveCancelled extends Error {}
async function digest(path: string, gzip = false, allowed = () => true): Promise<Digest> {
  const count = counter(), input = createReadStream(path)
  const stream = gzip ? input.pipe(createGunzip()) : input
  if (gzip) input.on('error', e => stream.destroy(e))
  try {
    for await (const chunk of stream) { if (!allowed()) throw new ArchiveCancelled(); count.add(chunk as Buffer) }
    return count.end()
  } finally { input.destroy(); stream.destroy() }
}
function digestSync(path: string, limit = Infinity, start = 0): Digest {
  const count = counter(), fd = openSync(path, 'r'), b = Buffer.allocUnsafe(1024 * 1024)
  try { let n: number, remaining = limit, position = start; while (remaining > 0 && (n = readSync(fd, b, 0, Math.min(b.length, remaining), position))) { count.add(b.subarray(0, n)); remaining -= n; position += n } } finally { closeSync(fd) }
  return count.end()
}
const equal = (a: Digest, b: Digest) => a.bytes === b.bytes && a.lines === b.lines && a.sha256 === b.sha256

/** Metadata only; symlinks are never traversed. Subagents inherit their parent session's live exclusion. */
export async function planArchive(roots: string[], input: TranscriptArchivePolicy, live: ReadonlySet<string>, now = Date.now()): Promise<TranscriptArchiveCandidate[]> {
  const policy = archivePolicy(input), out: TranscriptArchiveCandidate[] = []
  if (!policy.enabled) return out
  async function walk(root: string, dir: string): Promise<void> {
    let entries: string[]
    try { if (!(await lstat(dir)).isDirectory() || (await lstat(dir)).isSymbolicLink()) return; entries = await readdir(dir) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e }
    for (const name of entries) {
      const path = join(dir, name), s = await lstat(path).catch(() => null)
      if (!s || s.isSymbolicLink()) continue
      if (s.isDirectory()) { await walk(root, path); continue }
      const recompress = name.endsWith('.jsonl.gz')
      if (!s.isFile() || s.nlink !== 1 || (!name.endsWith('.jsonl') && !recompress)) continue
      const parts = relative(root, path).split(/[\\/]/), sessionId = parts[1]?.replace(/\.jsonl(?:\.gz)?$/, '')
      const age = now - s.mtimeMs
      if (!sessionId || live.has(sessionId) || live.has(basename(path).replace(/\.jsonl(?:\.gz)?$/, '')) || age <= HOUR || age <= policy.afterHours * HOUR || isReserved(path)) continue
      if (recompress) {
        if (age <= policy.maximumAfterDays * 24 * HOUR || existsSync(path.slice(0, -3)) || isReserved(path.slice(0, -3))) continue
        let meta: Metadata
        try { meta = JSON.parse(readFileSync(path + '.hw.json', 'utf8')) as Metadata } catch { continue }
        if (meta.version !== 1 || meta.level !== 6) continue
        out.push({ path: path.slice(0, -3), sessionId, bytes: meta.bytes, mtimeMs: s.mtimeMs, level: 9, recompress: true })
      } else out.push({ path, sessionId, bytes: s.size, mtimeMs: s.mtimeMs, level: age > policy.maximumAfterDays * 24 * HOUR ? 9 : 6 })
    }
  }
  for (const root of [...new Set(roots)]) await walk(root, root)
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs)
}

async function compress(path: string, tmp: string, level: number, mode: number, allowed: () => boolean, fromGzip = false): Promise<void> {
  const fd = openSync(tmp, 'wx', mode)
  let aborted = false
  try {
    const args = [`-${level}`, '-c', ...(fromGzip ? [] : [path])]
    const child = process.platform === 'win32' ? spawn('gzip', args, { stdio: [fromGzip ? 'pipe' : 'ignore', fd, 'pipe'] })
      : spawn('/usr/bin/nice', ['-n', '10', 'gzip', ...args], { stdio: [fromGzip ? 'pipe' : 'ignore', fd, 'pipe'] })
    const timer = setInterval(() => { try { if (allowed()) return } catch { /* fail closed on an unreadable live registry */ } aborted = true; child.kill() }, 250)
    let errorText = ''
    child.stderr?.on('data', b => { errorText = (errorText + String(b)).slice(-2048) })
    const finished = new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error(`gzip failed: ${code}: ${errorText}`))) })
    try {
      await Promise.all([finished, ...(fromGzip ? [pipeline(createReadStream(path), createGunzip(), child.stdin!)] : [])])
    } catch (e) { child.kill(); await finished.catch(() => {}); if (aborted) throw new ArchiveCancelled(); throw e }
    finally { clearInterval(timer) }
  } finally { closeSync(fd) }
}

/** Upgrade an existing verified gzip without ever needing a plaintext intermediate.
 * If interrupted, the old verified gzip survives until atomic replacement. Metadata's
 * integrity fields are unchanged; a crash before its level update merely retries. */
async function recompressArchive(candidate: TranscriptArchiveCandidate, permitted: () => boolean): Promise<'archived' | 'skipped'> {
  const path = candidate.path, gz = path + '.gz', meta = metaPath(path)
  if (!permitted() || existsSync(path)) return 'skipped'
  const before = regular(gz)
  if (before.mtimeMs !== candidate.mtimeMs || Date.now() - before.mtimeMs <= HOUR) return 'skipped'
  regular(meta)
  const metadata = JSON.parse(readFileSync(meta, 'utf8')) as Metadata
  if (metadata.version !== 1 || metadata.level !== 6) return 'skipped'
  const tmp = `${gz}.${randomUUID()}.tmp`, tmpMeta = `${meta}.${randomUUID()}.tmp`
  try {
    await compress(gz, tmp, 9, before.mode & 0o777, permitted, true)
    if (!equal(metadata, await digest(tmp, true, permitted))) throw new Error('Recompression verification failed')
    if (!permitted() || existsSync(path) || fingerprint(regular(gz)) !== fingerprint(before)) return 'skipped'
    writeFileSync(tmpMeta, JSON.stringify({ ...metadata, level: 9 }), { flag: 'wx', mode: 0o600 })
    utimesSync(tmp, before.atimeMs / 1000, before.mtimeMs / 1000); syncFile(tmp); syncFile(tmpMeta)
    const release = lockTranscript(path)
    if (!release) return 'skipped'
    try {
      if (!permitted() || existsSync(path) || !existsSync(gz) || fingerprint(regular(gz)) !== fingerprint(before)) return 'skipped'
      renameSync(tmp, gz); syncDir(gz); renameSync(tmpMeta, meta); syncDir(meta)
      return 'archived'
    } finally { release() }
  } catch (e) { if (e instanceof ArchiveCancelled) return 'skipped'; throw e }
  finally { removeTemp(tmp); removeTemp(tmpMeta) }
}

/** Compression runs in a low-priority child, bounded streams, one file per caller.
 * CRC/trailer validation by gunzip plus exact hash/size/newline verification precedes publication.
 * Archive and metadata are fsynced before the only removal of the original. */
export async function archiveFile(candidate: TranscriptArchiveCandidate, allowed: () => boolean, hooks?: { afterPublish?(): void }): Promise<'archived' | 'skipped'> {
  const path = candidate.path, gz = path + '.gz', meta = metaPath(path)
  const permitted = () => allowed() && !isReserved(path)
  if (candidate.recompress) return recompressArchive(candidate, permitted)
  if (!permitted() || existsSync(gz)) return 'skipped'
  // Publication can stop between metadata and gzip. Original remains canonical.
  if (existsSync(meta)) {
    const release = lockTranscript(path)
    if (!release) return 'skipped'
    try {
      if (!permitted() || existsSync(gz)) return 'skipped'
      if (existsSync(meta)) { regular(path); recoverPublicationLinks(meta); regular(meta); unlinkSync(meta); syncDir(meta) }
    } finally { release() }
  }
  const before = regular(path)
  if (before.mtimeMs !== candidate.mtimeMs || before.size !== candidate.bytes || Date.now() - before.mtimeMs <= HOUR) return 'skipped'
  const tmp = `${gz}.${randomUUID()}.tmp`, tmpMeta = `${meta}.${randomUUID()}.tmp`
  try {
    const original = await digest(path, false, permitted)
    if (!permitted() || fingerprint(regular(path)) !== fingerprint(before)) return 'skipped'
    await compress(path, tmp, candidate.level, before.mode & 0o777, permitted)
    if (!permitted()) return 'skipped'
    const verified = await digest(tmp, true, permitted) // gunzip checks its CRC and length trailer too
    if (!equal(original, verified)) throw new Error('Archive verification failed: hash, byte or line count mismatch')
    if (!permitted() || fingerprint(regular(path)) !== fingerprint(before)) return 'skipped'
    const metadata: Metadata = { ...original, version: 1, mtimeMs: before.mtimeMs, mode: before.mode & 0o777, level: candidate.level }
    writeFileSync(tmpMeta, JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
    utimesSync(tmp, before.atimeMs / 1000, before.mtimeMs / 1000)
    syncFile(tmp); syncFile(tmpMeta)
    // Only publication/unlink is locked; compression never blocks a resume.
    const release = lockTranscript(path)
    if (!release) return 'skipped'
    try {
      if (!permitted() || existsSync(gz) || existsSync(meta) || fingerprint(regular(path)) !== fingerprint(before)) return 'skipped'
      // link publishes without overwriting an archive another writer created.
      linkSync(tmpMeta, meta); removeTemp(tmpMeta)
      linkSync(tmp, gz); removeTemp(tmp); syncDir(gz)
      hooks?.afterPublish?.() // deterministic inter-process test barrier; unset in production
      if (!permitted() || fingerprint(regular(path)) !== fingerprint(before)) return 'skipped'
      unlinkSync(path); syncDir(gz)
      return 'archived'
    } finally { release() }
  } catch (e) { if (e instanceof ArchiveCancelled) return 'skipped'; throw e }
  finally { removeTemp(tmp); removeTemp(tmpMeta) }
}

/** Synchronous because existing boot/unarchive spawn preparation is synchronous.
 * gzip streams into a file descriptor, never a Buffer of the full transcript.
 * A failed restore throws through spawn preparation; callers must not start fresh. */
let mergedSplits = 0
export const splitMergeCount = () => mergedSplits
function metadataFor(path: string): Metadata {
  regular(metaPath(path))
  const meta = JSON.parse(readFileSync(metaPath(path), 'utf8')) as Metadata
  if (meta.version !== 1 || !Number.isFinite(meta.mtimeMs) || !Number.isSafeInteger(meta.bytes) || meta.bytes < 0 || !Number.isSafeInteger(meta.lines) || meta.lines < 0 || !Number.isInteger(meta.mode) || meta.mode < 0 || meta.mode > 0o777 || ![6, 9].includes(meta.level) || !/^[a-f0-9]{64}$/.test(meta.sha256)) throw new Error('Archive metadata is invalid')
  return meta
}
function appendVerified(source: string, target: string): Digest {
  const input = openSync(source, 'r'), output = openSync(target, 'a'), buffer = Buffer.allocUnsafe(1024 * 1024), count = counter()
  try {
    let n: number
    while ((n = readSync(input, buffer, 0, buffer.length, null))) {
      const chunk = buffer.subarray(0, n); count.add(chunk)
      let offset = 0
      while (offset < n) offset += writeSync(output, chunk, offset, n - offset)
    }
  } finally { closeSync(input); closeSync(output) }
  return count.end()
}

/** A crash immediately after link can leave its own publication temp as a second
 * hard link. Only same-inode temps from our exact naming scheme may be removed. */
function recoverPublicationLinks(path: string): void {
  if (!existsSync(path)) return
  const st = lstatSync(path)
  if (!st.isFile() || st.isSymbolicLink() || st.nlink === 1) return
  const prefix = basename(path) + '.'
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(prefix) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.restore)?\.tmp$/i.test(name.slice(prefix.length))) continue
    const tmp = join(dirname(path), name), other = lstatSync(tmp)
    if (other.isFile() && !other.isSymbolicLink() && other.ino === st.ino && other.dev === st.dev) unlinkSync(tmp)
  }
}

export function restoreTranscriptSync(path: string, options?: { waitMs?: number; hooks?: { beforeRelease?(): void } }): boolean {
  reserveTranscript(path) // cancel this process's pending archive before refusing a busy restore
  if (!existsSync(dirname(path))) return false
  let release: (() => void) | null
  try { release = lockTranscript(path, { waitMs: options?.waitMs ?? 3000 }) }
  catch (error) { throw new TranscriptRestoreError(`Could not acquire transcript ownership ${path}: ${String(error)}`) }
  if (!release) throw new TranscriptRestoreError('Another process is archiving or restoring this conversation; retry in a moment')
  try {
    const result = restoreTranscriptOwnedSync(path)
    options?.hooks?.beforeRelease?.() // test-only scheduling barrier
    return result
  } finally { release() }
}

function restoreTranscriptOwnedSync(path: string): boolean {
  const gz = path + '.gz', journal = path + '.hw-merge.json'
  recoverPublicationLinks(path); recoverPublicationLinks(gz); recoverPublicationLinks(metaPath(path))
  if (!existsSync(gz)) {
    if (existsSync(journal)) {
      try {
        regular(journal); regular(path)
        const state = JSON.parse(readFileSync(journal, 'utf8')) as { merged?: Digest }
        if (!state.merged || !Number.isSafeInteger(state.merged.bytes) || state.merged.bytes! < 0 || !equal(state.merged, digestSync(path, state.merged.bytes))) throw new Error('Incomplete split transcript recovery')
        removeTemp(metaPath(path)); removeTemp(journal); syncDir(path)
      } catch (e) { throw new TranscriptRestoreError(`Could not finish split transcript recovery ${path}: ${String(e)}`) }
    }
    if (existsSync(path)) regular(path)
    return false
  }
  const tmp = `${path}.${randomUUID()}.restore.tmp`
  let preserveTemp = false
  try {
    const before = regular(gz), meta = metadataFor(path)
    const plain = existsSync(path) ? regular(path) : null
    if (plain && existsSync(journal)) {
      regular(journal)
      const pending = JSON.parse(readFileSync(journal, 'utf8')) as { tail?: string; merged?: Digest }
      if (pending.merged && pending.tail && basename(pending.tail) === pending.tail && pending.tail.startsWith(basename(path) + '.hw-tail-')) {
        const backup = join(dirname(path), pending.tail)
        if (existsSync(backup) && (!equal(pending.merged, digestSync(path, pending.merged.bytes)) || !equal(digestSync(backup), digestSync(path, Infinity, meta.bytes)))) throw new Error('Split recovery changed after publication; retained all copies')
      }
    }
    // A verified complete plaintext (possibly with newer lines) is canonical.
    if (plain && plain.size >= meta.bytes && equal(meta, digestSync(path, meta.bytes))) {
      if (fingerprint(regular(path)) !== fingerprint(plain) || fingerprint(regular(gz)) !== fingerprint(before)) throw new Error('Transcript changed during reconciliation')
      unlinkSync(gz); unlinkSync(metaPath(path)); removeTemp(journal); syncDir(path)
      return false
    }
    let tail = plain ? path : null, backup: string | null = null
    if (existsSync(journal)) {
      regular(journal)
      const state = JSON.parse(readFileSync(journal, 'utf8')) as { tail?: string }
      if (typeof state.tail !== 'string' || !state.tail.startsWith(basename(path) + '.hw-tail-') || basename(state.tail) !== state.tail) throw new Error('Invalid split recovery journal')
      backup = join(dirname(path), state.tail)
      if (existsSync(backup)) {
        if (plain) throw new Error('New plaintext appeared during pending split recovery; retained all copies')
        tail = backup
      } else if (!plain) throw new Error('Split recovery tail is missing')
    }
    const tailBefore = tail ? regular(tail) : null
    let tailDigest: Digest | null = null
    const fd = openSync(tmp, 'wx', 0o600)
    try { execFileSync('gzip', ['-dc', gz], { stdio: ['ignore', fd, 'pipe'] }) } finally { closeSync(fd) }
    if (!equal(meta, digestSync(tmp))) throw new Error('Restored transcript does not match its archived hash/size/line count')
    if (tail) {
      const expected = digestSync(tail), copied = appendVerified(tail, tmp)
      tailDigest = expected
      if (!equal(expected, copied) || fingerprint(regular(tail)) !== fingerprint(tailBefore!)) throw new Error('Split tail changed during recovery')
      if (!equal(meta, digestSync(tmp, meta.bytes)) || !equal(expected, digestSync(tmp, Infinity, meta.bytes))) throw new Error('Merged transcript verification failed')
    }
    if (fingerprint(regular(gz)) !== fingerprint(before)) throw new Error('Archive changed during restore')
    chmodSync(tmp, meta.mode & 0o777)
    utimesSync(tmp, Date.now() / 1000, (tailBefore?.mtimeMs ?? meta.mtimeMs) / 1000); syncFile(tmp)
    if (tail === path) {
      backup ??= `${path}.hw-tail-${Date.now()}-${randomUUID()}`
      // Journal precedes the rename; retry recovers even if the process dies before publication.
      if (!existsSync(journal)) { writeFileSync(journal, JSON.stringify({ tail: basename(backup), merged: digestSync(tmp) }), { flag: 'wx', mode: 0o600 }); syncFile(journal); syncDir(journal) }
      if (fingerprint(regular(path)) !== fingerprint(tailBefore!)) throw new Error('Split tail changed before publication')
      preserveTemp = true
      renameSync(path, backup); syncDir(path)
      // Detect writes through an old descriptor after the rename; keep every copy on failure.
      if (!equal(digestSync(backup), tailDigest!)) throw new Error('Split tail changed')
    }
    // Never overwrite a concurrent restore/writer. The tail backup is never deleted.
    linkSync(tmp, path); removeTemp(tmp); syncDir(path)
    if (backup && tailDigest && !equal(digestSync(backup), tailDigest)) throw new Error('Split tail changed after publication; retained all copies')
    unlinkSync(gz); unlinkSync(metaPath(path)); removeTemp(journal); syncDir(path)
    preserveTemp = false
    if (tail) { mergedSplits++; console.info(`[transcript-archive] split transcript merged: ${path}; tail retained at ${backup}`) }
    else console.info(`[transcript-archive] restored ${path} (${meta.bytes} bytes)`)
    return true
  } catch (error) { throw new TranscriptRestoreError(`Could not restore transcript ${path}: ${String(error)}`) }
  finally { if (!preserveTemp) removeTemp(tmp) }
}

export function restoreSessionInRootSync(root: string, sessionId: string, folders?: readonly string[]): number {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) throw new TranscriptRestoreError('Invalid session id')
  let count = 0
  if (!existsSync(root)) return count
  const restoreChildren = (dir: string) => {
    if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) restoreChildren(join(dir, e.name))
      else if (e.isFile() && e.name.endsWith('.jsonl.gz')) count += Number(restoreTranscriptSync(join(dir, e.name.slice(0, -3))))
    }
  }
  for (const folder of folders ?? readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)) {
    if (basename(folder) !== folder || folder === '.' || folder === '..') throw new TranscriptRestoreError('Invalid project folder')
    const folderPath = join(root, folder)
    if (!existsSync(folderPath) || lstatSync(folderPath).isSymbolicLink()) continue
    const path = join(folderPath, `${sessionId}.jsonl`)
    if (existsSync(path) || existsSync(path + '.gz')) count += Number(restoreTranscriptSync(path))
    restoreChildren(join(root, folder, sessionId))
  }
  return count
}
