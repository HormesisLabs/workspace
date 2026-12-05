import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { mkdir, rename, writeFile } from 'fs/promises'
import { dirname } from 'path'
import type { OwnerStatus } from './policy'

/**
 * The SESSION LEDGER (brief addendum item 1): every Claude/Codex session
 * Workspace started, and when it ended. A scratchpad whose session id is
 * not here was not started by Workspace — the founder's own terminals — and
 * is `foreign`: reported, never deleted. Session ids churn on restart and
 * resume; each id is its own row, ended when its pane is closed, archived,
 * retired, or when a fresh scan finds it neither on a pane nor in a process.
 * Small atomic JSON in userData; rows fall off 90 days after they end.
 */

export interface SessionRow {
  sessionId: string
  paneId: string | null
  startedAt: number
  endedAt: number | null
  endReason: string | null
}

interface FileShape { version: 1; sessions: Record<string, SessionRow> }

export const LEDGER_RETAIN_MS = 90 * 24 * 3_600_000

export class SessionLedger {
  private data: FileShape | null = null
  constructor(private readonly file: string | null, private readonly now: () => number = Date.now) {}

  private load(): FileShape {
    if (this.data) return this.data
    let parsed: FileShape = { version: 1, sessions: {} }
    try {
      if (this.file && existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FileShape>
        if (raw.version === 1 && raw.sessions && typeof raw.sessions === 'object') parsed = { version: 1, sessions: raw.sessions as FileShape['sessions'] }
      }
    } catch { /* start empty */ }
    this.data = parsed
    return parsed
  }

  private save(): void {
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.load()), 'utf8')
      renameSync(`${this.file}.tmp`, this.file)
    } catch { /* the ledger is advisory; the next save retries */ }
  }

  /** A session seen on a pane (live or archived): started, and ended when the pane says so. */
  observe(sessionId: string, pane: { paneId: string | null; endedAt?: number | null; endReason?: string | null }): void {
    this.apply(sessionId, pane)
    this.save()
  }

  /**
   * QA-19: one scan's worth of panes in ONE write. `observe()` rewrote the whole file (1,193 rows, 256 KB on the founder's
   * Mac) synchronously per pane — ~1 ms each, 607 ms for 600 panes, on the main thread every scan. This applies every
   * pane and the reconcile in memory, then writes once, asynchronously and atomically. Returns the ids just ended.
   */
  async observeAllAndReconcile(panes: Array<{ sessionId: string; paneId: string | null; endedAt?: number | null; endReason?: string | null }>, live: ReadonlySet<string>): Promise<string[]> {
    const seen = new Set<string>()
    for (const p of panes) { this.apply(p.sessionId, p); seen.add(p.sessionId.toLowerCase()) }
    const ended = this.reconcileInMemory(seen, live)
    await this.saveAsync()
    return ended
  }

  private apply(sessionId: string, pane: { paneId: string | null; endedAt?: number | null; endReason?: string | null }): void {
    const id = sessionId.toLowerCase()
    const d = this.load()
    const row = d.sessions[id] ?? (d.sessions[id] = { sessionId: id, paneId: pane.paneId, startedAt: this.now(), endedAt: null, endReason: null })
    if (pane.paneId) row.paneId = pane.paneId
    if (pane.endedAt != null) { if (row.endedAt === null) { row.endedAt = pane.endedAt; row.endReason = pane.endReason ?? 'pane-archived' } }
    else if (row.endedAt !== null) { row.endedAt = null; row.endReason = null } // woken / resumed: alive again
  }

  private writing: Promise<void> = Promise.resolve()
  /** Atomic like save(), without blocking: writes are chained so an older snapshot never lands after a newer one. */
  private saveAsync(): Promise<void> {
    const file = this.file
    if (!file) return Promise.resolve()
    const body = JSON.stringify(this.load())
    this.writing = this.writing.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, body, 'utf8')
        await rename(`${file}.tmp`, file)
      } catch { /* the ledger is advisory; the next save retries */ }
    })
    return this.writing
  }

  /** Every known-but-unseen session is over as of now. Returns the ids just ended. */
  reconcile(seen: ReadonlySet<string>, live: ReadonlySet<string>): string[] {
    const ended = this.reconcileInMemory(seen, live)
    this.save()
    return ended
  }

  private reconcileInMemory(seen: ReadonlySet<string>, live: ReadonlySet<string>): string[] {
    const d = this.load()
    const ended: string[] = []
    const now = this.now()
    for (const row of Object.values(d.sessions)) {
      if (row.endedAt === null && !seen.has(row.sessionId) && !live.has(row.sessionId)) { row.endedAt = now; row.endReason = 'gone'; ended.push(row.sessionId) }
      if (row.endedAt !== null && now - row.endedAt > LEDGER_RETAIN_MS) delete d.sessions[row.sessionId]
    }
    return ended
  }

  status(sessionId: string, live: ReadonlySet<string>, current: ReadonlySet<string>): OwnerStatus {
    const id = sessionId.toLowerCase()
    if (current.has(id)) return { kind: 'current' }
    if (live.has(id)) return { kind: 'live' }
    const row = this.load().sessions[id]
    if (!row) return { kind: 'foreign' }
    return row.endedAt === null ? { kind: 'live' } : { kind: 'ended', endedAt: row.endedAt }
  }

  paneId(sessionId: string): string | null { return this.load().sessions[sessionId.toLowerCase()]?.paneId ?? null }

  size(): number { return Object.keys(this.load().sessions).length }
}
