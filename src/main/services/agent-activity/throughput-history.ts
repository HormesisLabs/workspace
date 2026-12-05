import { makeInstrument, type InstrumentProfile } from './instrument'
import { createHash } from 'node:crypto'
import { mkdir, open, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ThroughputBucket } from '../../../shared/agent-throughput'
import { RETENTION_MS, summarize, type ThroughputState } from './throughput'
const MAX_BYTES = 4 * 1024 * 1024
const MAX_SESSIONS = 128
const optionalFields = ['inputTokens', 'inputSamples', 'freshInputTokens', 'freshInputSamples', 'inputAt', 'outputAt'] as const
const fields: Array<keyof ThroughputBucket> = ['minute', 'outputTokens', 'usageSamples', 'completedTurns', 'durationSamples', 'turnDurationMs', 'pairedSamples', 'pairedOutputTokens', 'pairedElapsedMs']
type Entry = { provider: 'claude' | 'codex'; state: ThroughputState }
/** At most one rewrite of the file this often, and one at quit (R3-F5): at 30 s it was a new ~87 KB file twice a
 *  minute, 170 MB on 13 Oct. A crash loses at most this much throughput history; nothing acts on it but the meters. */
export const FLUSH_EVERY_MS = 5 * 60_000
/** The history that owns the file, for the quit flush. */
let persisted: ThroughputHistory | null = null
const nonnegative = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
/** Aggregate-only, bounded, atomic checkpoint. No raw records, prompts, account IDs or credentials. */
export class ThroughputHistory {
  private entries = new Map<string, Entry>()
  private dirty = false
  private lastWrite = -Infinity
  private writing: Promise<void> = Promise.resolve()
  persistence: 'memory' | 'ready' | 'error' = 'memory'
  constructor(private path?: string) { if (path) persisted = this }
  private key(provider: string, session: string): string { return createHash('sha256').update(provider + '\0' + session).digest('hex') }
  async load(now = Date.now()): Promise<void> {
    if (!this.path) return
    try {
      const f = await open(this.path, 'r')
      let text: string
      try {
        const size = (await f.stat()).size
        if (size > MAX_BYTES) throw new Error('history-size')
        const buffer = Buffer.alloc(size)
        let offset = 0
        while (offset < size) { const { bytesRead } = await f.read(buffer, offset, size - offset, offset); if (!bytesRead) break; offset += bytesRead }
        text = buffer.subarray(0, offset).toString('utf8')
      } finally { await f.close() }
      const data = JSON.parse(text)
      if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_SESSIONS) throw new Error('history-schema')
      const restored = new Map<string, Entry>()
      for (const [id, entry] of data.entries) {
        if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !['claude', 'codex'].includes(entry.provider)) throw new Error('history-identity')
        const s = entry.state
        if (!nonnegative(s.watermark) || s.watermark > now || !(s.total === null || nonnegative(s.total)) || !(s.lastEvidenceAt === null || (nonnegative(s.lastEvidenceAt) && s.lastEvidenceAt <= s.watermark)) || !Array.isArray(s.buckets) || s.buckets.length > 61) throw new Error('history-state')
        const buckets: ThroughputBucket[] = []
        for (const b of s.buckets) {
          if (!fields.every(k => nonnegative(b[k])) || b.minute % 60_000 !== 0 || b.minute > now) throw new Error('history-bucket')
          if (!optionalFields.every(k => b[k] === undefined || nonnegative(b[k]))) throw new Error('history-input')
          if (b.minute >= now - RETENTION_MS) buckets.push(Object.fromEntries([...fields, ...optionalFields.filter(k => b[k] !== undefined)].map(k => [k, b[k]])) as unknown as ThroughputBucket)
        }
        if (s.inputTotal !== undefined && s.inputTotal !== null && !nonnegative(s.inputTotal)) throw new Error('history-input')
        if (s.freshInputTotal !== undefined && s.freshInputTotal !== null && !nonnegative(s.freshInputTotal)) throw new Error('history-input')
        const pairs = (list: unknown): Array<[string, number]> => {
          if (list === undefined) return []
          if (!Array.isArray(list) || list.length > 64) throw new Error('history-input')
          return list.map(pair => {
            if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !/^[a-f0-9]{64}$/.test(pair[0]) || !nonnegative(pair[1])) throw new Error('history-input')
            return [pair[0], pair[1]] as [string, number]
          })
        }
        const inputUsage = pairs(s.inputUsage), freshInputUsage = pairs(s.freshInputUsage)
        const claudeUsage: Array<[string, number]> = []
        if (s.claudeUsage !== undefined) {
          if (!Array.isArray(s.claudeUsage) || s.claudeUsage.length > 64) throw new Error('history-usage')
          for (const pair of s.claudeUsage) {
            if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !/^[a-f0-9]{64}$/.test(pair[0]) || !nonnegative(pair[1])) throw new Error('history-usage')
            claudeUsage.push([pair[0], pair[1]])
          }
        }
        if (s.watermark >= now - RETENTION_MS) restored.set(id, { provider: entry.provider, state: { buckets, inputTotal: s.inputTotal ?? null, inputUsage, freshInputTotal: s.freshInputTotal ?? null, freshInputUsage, watermark: s.watermark, total: s.total, lastEvidenceAt: s.lastEvidenceAt, ...(entry.provider === 'claude' ? { claudeUsage } : {}) } })
      }
      this.entries = restored; this.persistence = 'ready'
    } catch (e) { this.persistence = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'ready' : 'error' }
  }
  get(provider: 'claude' | 'codex', session: string): ThroughputState | undefined { return this.entries.get(this.key(provider, session))?.state }
  update(provider: 'claude' | 'codex', session: string, state: ThroughputState, now = Date.now()): void {
    const id = this.key(provider, session), prior = this.entries.get(id)
    if (state.lastEvidenceAt !== null && JSON.stringify(prior?.state) !== JSON.stringify(state)) {
      this.entries.delete(id); this.entries.set(id, { provider, state }); this.dirty = true
    }
    for (const [k, e] of this.entries) if (e.state.watermark < now - RETENTION_MS) { this.entries.delete(k); this.dirty = true }
    while (this.entries.size > MAX_SESSIONS) { this.entries.delete(this.entries.keys().next().value!); this.dirty = true }
  }
  snapshot(provider: 'claude' | 'codex', now = Date.now()) {
    const rows = [...this.entries.values()].filter(e => e.provider === provider)
    const last = rows.reduce<number | null>((a, e) => e.state.lastEvidenceAt === null ? a : Math.max(a ?? 0, e.state.lastEvidenceAt), null)
    return summarize(provider, rows.flatMap(e => e.state.buckets), last, now)
  }
  instrument(provider: 'claude' | 'codex', now: number, activeWorkers: number, profile: InstrumentProfile | null = null, sessions?: string[]) {
    const keys = sessions ? new Set(sessions.map(s => this.key(provider, s))) : null
    const rows = [...this.entries].filter(([key, e]) => e.provider === provider && (!keys || keys.has(key))).map(([, e]) => e)
    const last = rows.reduce<number | null>((a, e) => e.state.lastEvidenceAt === null ? a : Math.max(a ?? 0, e.state.lastEvidenceAt), null)
    return makeInstrument(provider, rows.flatMap(e => e.state.buckets), last, now, activeWorkers, profile)
  }
  /** Writes when dirty and FLUSH_EVERY_MS since the last write; `force` (quit) skips the wait. One write at a time:
   *  the quit flush can meet a poll's flush on the same `.tmp`, and first waits for it (the poll marks the history
   *  clean before its file is in place; a failed write marks it dirty again, and quit retries it). */
  async flush(now = Date.now(), force = false): Promise<void> {
    if (force) await this.writing
    if (!this.path) return
    // `this.writing`: a poll may have started a write while quit waited; it is not on disk yet.
    if (!this.dirty) return force ? this.writing : undefined
    if (!force && now - this.lastWrite < FLUSH_EVERY_MS) return
    this.lastWrite = now
    const path = this.path
    const write = this.writing.then(async () => {
      try {
        const data = JSON.stringify({ version: 1, entries: [...this.entries] })
        if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('history-size')
        this.dirty = false
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path + '.tmp', data, { mode: 0o600 })
        await rename(path + '.tmp', path)
        this.persistence = 'ready'
      } catch { this.dirty = true; this.persistence = 'error' }
    })
    this.writing = write
    await write
  }
}

/** Quit: write what the last FLUSH_EVERY_MS gathered. */
export function flushThroughputHistoryOnQuit(): Promise<void> {
  return persisted?.flush(Date.now(), true) ?? Promise.resolve()
}
