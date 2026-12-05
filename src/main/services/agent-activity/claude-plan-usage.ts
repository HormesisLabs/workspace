import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Request, Response } from 'express'
import type { ClaudePlanUsageQuota, ClaudePlanWindowKind } from '../../../shared/claude-plan-usage'

/**
 * Newest Claude plan-usage reading per Claude session, fed by the opt-in
 * statusLine transport (POST /api/claude-plan-usage).
 *
 * Per session, never pooled: two sessions may be on different accounts, and a
 * newer reading from one says nothing about the other. The newest reading
 * REPLACES the previous one for its session (a window Claude Code stopped
 * reporting disappears), and an older reading arriving late is ignored.
 *
 * Durable cache: at most MAX_SESSIONS readings, session ids stored only as
 * sha256 hashes, numeric windows and a hashed reporting directory, atomic
 * write debounced after a change. Legacy readings have no account provenance
 * and are not used for account-wide quota.
 */
export const STALE_AFTER_MS = 10 * 60_000
/** Past a week even the seven-day window says nothing current. */
export const RETAIN_MS = 8 * 24 * 60 * 60_000
export const MAX_SESSIONS = 64
const MAX_FUTURE_SKEW_MS = 60_000
const MAX_FILE_BYTES = 256 * 1024
const WINDOWS: Array<{ field: 'fiveHour' | 'sevenDay'; kind: ClaudePlanWindowKind; minutes: number }> = [
  { field: 'fiveHour', kind: 'five_hour', minutes: 300 },
  { field: 'sevenDay', kind: 'seven_day', minutes: 7 * 24 * 60 },
]

interface StoredWindow { kind: ClaudePlanWindowKind; usedPercent: number; resetsAt: number | null }
interface Reading { observedAt: number; windows: StoredWindow[]; accountKey?: string }

type Obj = Record<string, unknown>
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x)
const onlyKeys = (o: Obj, allowed: string[]): boolean => Object.keys(o).every(k => allowed.includes(k))
const percent = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100
const epochSeconds = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0
const hash = (sessionId: string): string => createHash('sha256').update('claude\0' + sessionId).digest('hex')

/** Strict: unknown fields reject the whole body, so nothing else can ride along. */
export function parseReadingBody(body: unknown, now: number): { sessionId: string; reading: Reading } | null {
  if (!isObj(body) || !onlyKeys(body, ['sessionId', 'observedAt', 'windows', 'accountKey'])) return null
  const { sessionId, observedAt, windows, accountKey } = body
  if (accountKey !== undefined && (typeof accountKey !== 'string' || !/^[a-f0-9]{64}$/.test(accountKey))) return null
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 512) return null
  if (typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0 ||
    observedAt > now + MAX_FUTURE_SKEW_MS || observedAt < now - RETAIN_MS) return null
  if (!isObj(windows) || !onlyKeys(windows, WINDOWS.map(w => w.field))) return null
  const parsed: StoredWindow[] = []
  for (const w of WINDOWS) {
    const raw = windows[w.field]
    if (raw === undefined) continue
    if (!isObj(raw) || !onlyKeys(raw, ['usedPercentage', 'resetsAt']) || !percent(raw.usedPercentage) ||
      !(raw.resetsAt === null || raw.resetsAt === undefined || epochSeconds(raw.resetsAt))) return null
    parsed.push({ kind: w.kind, usedPercent: raw.usedPercentage, resetsAt: raw.resetsAt ?? null })
  }
  if (!parsed.length) return null
  return { sessionId, reading: { observedAt: Math.min(observedAt, now), windows: parsed, ...(accountKey ? { accountKey: accountKey as string } : {}) } }
}

export class ClaudePlanUsageStore {
  private readings = new Map<string, Reading>()
  private loading: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> = Promise.resolve()
  persistence: 'memory' | 'ready' | 'error' = 'memory'

  constructor(private opts: { filePath?: () => Promise<string> | string; flushDelayMs?: number } = {}) {}

  /** Load the durable cache once. Live readings recorded meanwhile win if newer. */
  load(now = Date.now()): Promise<void> {
    if (!this.loading) this.loading = this.readCache(now)
    return this.loading
  }

  record(body: unknown, now = Date.now()): 'stored' | 'older' | 'invalid' {
    void this.load(now)
    const parsed = parseReadingBody(body, now)
    if (!parsed) return 'invalid'
    const id = hash(parsed.sessionId)
    const prior = this.readings.get(id)
    if (prior && prior.observedAt > parsed.reading.observedAt) return 'older'
    this.readings.delete(id)
    this.readings.set(id, parsed.reading)
    this.prune(now)
    this.schedule()
    return 'stored'
  }

  /** The newest reading for ONE Claude session, or null. Synchronous for snapshot assembly. */
  quota(sessionId: string, now = Date.now()): ClaudePlanUsageQuota | null {
    void this.load(now)
    const reading = this.readings.get(hash(sessionId))
    if (!reading || now - reading.observedAt > RETAIN_MS) return null
    const windows = reading.windows.map(w => ({
      kind: w.kind,
      windowMinutes: WINDOWS.find(x => x.kind === w.kind)!.minutes,
      usedPercent: w.usedPercent,
      resetsAt: w.resetsAt,
      expired: w.resetsAt !== null && w.resetsAt * 1000 <= now,
    }))
    return { source: 'claude-statusline', sessionId, observedAt: reading.observedAt, ...(reading.accountKey ? { accountKey: reading.accountKey } : {}),
      stale: now - reading.observedAt > STALE_AFTER_MS || windows.some(w => w.expired), windows }
  }

  /** Opt-out: forget everything, in memory and on disk. */
  async clear(): Promise<void> {
    // Let an in-flight cache load finish first, or it would re-add what we drop.
    await this.load()
    this.readings.clear()
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    await this.writing
    const path = await this.path()
    if (path) await unlink(path).catch(() => {})
  }

  /** Write now (tests, shutdown). */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.writing = this.writing.then(() => this.write())
    await this.writing
  }

  private prune(now: number): void {
    for (const [id, r] of this.readings) if (now - r.observedAt > RETAIN_MS) this.readings.delete(id)
    while (this.readings.size > MAX_SESSIONS) this.readings.delete(this.readings.keys().next().value!)
  }

  private schedule(): void {
    if (!this.opts.filePath || this.timer) return
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, this.opts.flushDelayMs ?? 5_000)
    this.timer.unref?.()
  }

  private async path(): Promise<string | null> {
    return this.opts.filePath ? await this.opts.filePath() : null
  }

  private async write(): Promise<void> {
    const path = await this.path()
    if (!path) return
    try {
      const data = JSON.stringify({ version: 1, entries: [...this.readings] })
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path + '.tmp', data, { mode: 0o600 })
      await rename(path + '.tmp', path)
      this.persistence = 'ready'
    } catch { this.persistence = 'error' }
  }

  private async readCache(now: number): Promise<void> {
    const path = await this.path().catch(() => null)
    if (!path) return
    try {
      const text = await readFile(path, 'utf8')
      if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error('size')
      const data = JSON.parse(text) as { version?: unknown; entries?: unknown }
      if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_SESSIONS) throw new Error('schema')
      for (const entry of data.entries as unknown[]) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !/^[a-f0-9]{64}$/.test(entry[0])) throw new Error('identity')
        const r = entry[1] as Reading
        const windows = Array.isArray(r?.windows) ? r.windows : []
        if (r?.accountKey !== undefined && (typeof r.accountKey !== 'string' || !/^[a-f0-9]{64}$/.test(r.accountKey))) throw new Error('account provenance')
        if (!Number.isSafeInteger(r?.observedAt) || r.observedAt > now + MAX_FUTURE_SKEW_MS || !windows.length || windows.length > WINDOWS.length ||
          !windows.every(w => WINDOWS.some(x => x.kind === w?.kind) && percent(w.usedPercent) && (w.resetsAt === null || epochSeconds(w.resetsAt)))) throw new Error('reading')
        if (now - r.observedAt > RETAIN_MS) continue
        const live = this.readings.get(entry[0])
        if (live && live.observedAt >= r.observedAt) continue
        this.readings.set(entry[0], { observedAt: r.observedAt, ...(r.accountKey ? { accountKey: r.accountKey } : {}), windows: windows.map(w => ({ kind: w.kind, usedPercent: w.usedPercent, resetsAt: w.resetsAt })) })
      }
      this.prune(now)
      this.persistence = 'ready'
    } catch (err) {
      // A corrupt cache is only a cache: start empty, overwrite on next reading.
      this.persistence = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'ready' : 'error'
    }
  }
}

export const claudePlanUsage = new ClaudePlanUsageStore({
  filePath: async () => {
    const { app } = await import('electron')
    const { join } = await import('node:path')
    return join(app.getPath('userData'), 'claude-plan-usage-v1.json')
  },
})

/**
 * The quota source for the agent-activity snapshot: newest statusLine reading
 * for this exact Claude session. Callers attach it per pane; never pick one
 * session's reading to stand for a provider or account.
 */
export function claudePlanUsageQuota(sessionId: string | null, now = Date.now()): ClaudePlanUsageQuota | null {
  return sessionId ? claudePlanUsage.quota(sessionId, now) : null
}

/** POST /api/claude-plan-usage. Auth is the router's job; `enabled` is the opt-in setting. */
export function createClaudePlanUsageHandler(store: Pick<ClaudePlanUsageStore, 'record'>, enabled: () => boolean, onStored?: () => void) {
  return (req: Request, res: Response): Response => {
    // A Claude session that has not reloaded settings yet may still run the
    // statusLine after opt-out; its readings are dropped, not stored.
    if (!enabled()) return res.status(409).json({ error: 'claude plan usage is disabled' })
    const result = store.record(req.body)
    if (result === 'invalid') return res.status(400).json({ error: 'invalid claude plan usage reading' })
    if (result === 'stored') onStored?.()
    return res.json({ ok: true, stored: result === 'stored' })
  }
}
