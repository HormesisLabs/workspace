import { activeDaysSince, localDay } from './active-days'
import { lstat, readdir, readFile } from 'fs/promises'
import { existsSync, lstatSync, unlinkSync } from 'fs'
import { join, relative, basename, sep } from 'path'
import { archiveFile, planArchive, restoreTranscriptSync, splitMergeCount } from './core'
import { externalLiveSessions, lockArchiveRoot, lockTranscript, sweepTranscriptLock } from './ownership'
import type { TranscriptArchivePolicy, TranscriptArchiveStatus } from '../../../shared/transcript-archive'

export interface ArchiveWorkerDeps {
  eligible?(sessionId: string): boolean
  activeDays(): readonly string[]; roots(): string[]; live(): ReadonlySet<string>; pressure(): boolean; policy(): TranscriptArchivePolicy
  save(status: TranscriptArchiveStatus): void; log(text: string): void
}
export class TranscriptArchiveWorker {
  readonly status: TranscriptArchiveStatus = { archivedBytes: 0, storedBytes: 0, savedBytes: 0, files: 0, failures: 0, mergedSplits: 0, lastRun: null, lastError: null, running: false, paused: false }
  private stopped = false
  private lastMergeCount = splitMergeCount()
  private timer?: ReturnType<typeof setInterval>
  private first?: ReturnType<typeof setTimeout>
  constructor(private d: ArchiveWorkerDeps) {}
  private live() { return new Set([...this.d.live(), ...externalLiveSessions(this.d.roots())]) }
  private usedToday() { return this.d.activeDays().includes(localDay(Date.now())) }
  private oldEnough(mtime: number) { return activeDaysSince(mtime, this.d.activeDays(), Date.now()) >= (this.d.policy().afterActiveDays ?? 7) }
  async dryRun() {
    if (!this.d.policy().enabled) return []
    const candidates = await planArchive(this.d.roots(), { ...this.d.policy(), afterHours: 1 }, this.live())
    return candidates.filter(c => this.oldEnough(c.mtimeMs) && this.d.eligible?.(c.sessionId) !== false).map(c => ({ ...c, idleActiveDays: activeDaysSince(c.mtimeMs, this.d.activeDays(), Date.now()) }))
  }
  start(): void {
    if (this.timer || !this.d.policy().enabled) return
    this.stopped = false
    this.timer = setInterval(() => void this.run(), 3600000); this.timer.unref?.()
    this.first = setTimeout(() => void this.run(), 60000); this.first.unref?.()
  }
  stop(): void { this.stopped = true; clearInterval(this.timer); clearTimeout(this.first); this.timer = undefined }
  async inventory(): Promise<void> {
    let archivedBytes = 0, storedBytes = 0, files = 0
    const walk = async (dir: string): Promise<void> => {
      if (!(await lstat(dir).catch(() => null))?.isDirectory()) return
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, e.name)
        if (e.isDirectory()) await walk(path)
        else if (e.isFile() && e.name.endsWith('.jsonl.gz.hw.json')) {
          const gz = path.slice(0, -8), original = gz.slice(0, -3)
          // A crash survivor with both representations is not disk space saved.
          if (await lstat(original).catch(() => null)) continue
          const st = await lstat(gz).catch(() => null)
          if (!st?.isFile()) continue
          const meta = JSON.parse(await readFile(path, 'utf8')) as { bytes?: number; version?: number }
          if (meta.version !== 1 || !Number.isSafeInteger(meta.bytes) || meta.bytes! < 0) continue
          archivedBytes += meta.bytes!; storedBytes += st.size; files++
        }
      }
    }
    for (const root of this.d.roots()) await walk(root)
    this.status.mergedSplits = (this.status.mergedSplits ?? 0) + splitMergeCount() - this.lastMergeCount
    this.lastMergeCount = splitMergeCount()
    Object.assign(this.status, { archivedBytes, storedBytes, savedBytes: Math.max(0, archivedBytes - storedBytes), files })
    this.d.save(this.status)
  }
  async run(): Promise<void> {
    if (this.stopped || this.status.running || !this.d.policy().enabled || !this.usedToday()) return
    this.status.activeDaysRecorded = this.d.activeDays().length
    this.status.paused = this.d.pressure()
    if (this.status.paused) { this.d.save(this.status); return }
    this.status.running = true; this.status.lastRun = Date.now()
    const locked = new Map<string, () => void>()
    try {
      for (const root of this.d.roots()) {
        try { const release = lockArchiveRoot(root); if (release) locked.set(root, release) } catch (e) { this.fail(e) }
      }
      for (const root of locked.keys()) await this.maintenance(root, root)
      const candidates = await this.dryRun()
      for (const candidate of candidates) {
        if (![...locked.keys()].some(root => { const p = relative(root, candidate.path); return p && p !== '..' && !p.startsWith('..' + sep) && !p.startsWith(sep) })) continue
        if (this.stopped || this.d.pressure() || !this.d.policy().enabled) { this.status.paused = true; break }
        try {
          const result = await archiveFile(candidate, () => !this.stopped && !this.d.pressure() && this.d.policy().enabled && this.usedToday() && this.oldEnough(candidate.mtimeMs) && Date.now() - candidate.mtimeMs > 3600000 && (candidate.level === 6 || Date.now() - candidate.mtimeMs > this.d.policy().maximumAfterDays * 86400000) && !this.live().has(candidate.sessionId) && this.d.eligible?.(candidate.sessionId) !== false)
          if (result === 'archived') this.d.log(`archived ${candidate.path}: ${candidate.bytes} bytes, gzip -${candidate.level}`)
        } catch (e) { this.fail(e) }
        // Yield to interaction/restore requests between files.
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      await this.inventory()
    } catch (e) { this.fail(e) }
    finally { for (const release of locked.values()) release(); this.status.running = false; this.d.save(this.status) }
  }
  /** Cleanup/reconciliation only under a root lock, with per-file failure isolation. */
  private async maintenance(root: string, dir: string): Promise<void> {
    const st = await lstat(dir).catch(() => null)
    if (!st?.isDirectory() || st.isSymbolicLink()) return
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (this.stopped || this.d.pressure() || !this.d.policy().enabled || !this.usedToday()) return
      const path = join(dir, entry.name)
      try {
        if (entry.isDirectory()) { await this.maintenance(root, path); continue }
        if (!entry.isFile()) continue
        if (entry.name.endsWith('.jsonl.hw-lock')) { sweepTranscriptLock(path.slice(0, -'.hw-lock'.length)); continue }
        const st = lstatSync(path)
        if (st.nlink !== 1) continue
        const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
        const temporary = new RegExp(`(?:\\.jsonl\\.gz(?:\\.hw\\.json)?\\.${uuid}\\.tmp|\\.jsonl\\.${uuid}\\.restore\\.tmp)$`, 'i')
        if (temporary.test(entry.name)) {
          if (Date.now() - st.mtimeMs > 3600000) {
            const original = path.replace(new RegExp(`(?:\\.gz(?:\\.hw\\.json)?\\.${uuid}\\.tmp|\\.${uuid}\\.restore\\.tmp)$`, 'i'), '')
            const release = lockTranscript(original)
            if (release) { try { unlinkSync(path) } finally { release() } }
          }
          continue
        }
        if (!entry.name.endsWith('.jsonl.gz.hw.json')) continue
        const original = path.slice(0, -'.gz.hw.json'.length), gz = original + '.gz'
        const session = relative(root, original).split(/[\\/]/)[1]?.replace(/\.jsonl$/, '')
        const live = this.live()
        if (live.has(session) || live.has(basename(original, '.jsonl')) || this.d.eligible?.(session) === false) continue
        if (existsSync(original) && Date.now() - lstatSync(original).mtimeMs <= 3600000) continue
        if (!existsSync(gz)) {
          // Original must survive before an orphan's evidence is removed.
          const release = lockTranscript(original)
          if (release) {
            try {
              // Re-check after shared ownership: restore may have published while we waited.
              if (!existsSync(gz) && existsSync(original) && lstatSync(original).isFile() && !lstatSync(original).isSymbolicLink() && !existsSync(original + '.hw-merge.json')) unlinkSync(path)
            } finally { release() }
          }
        } else if (existsSync(original) || existsSync(original + '.hw-merge.json')) restoreTranscriptSync(original)
      } catch (e) { this.fail(e) }
    }
  }
  private fail(error: unknown) { this.status.failures++; this.status.lastError = String(error); this.d.log(String(error)) }
}
