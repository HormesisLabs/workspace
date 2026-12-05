import type Database from 'better-sqlite3'
import type { BroadcastLead, BroadcastSend, BroadcastSnapshot, FounderBroadcast } from '../../shared/founder-broadcast'
import type { SubmitHandle } from './draft-inbox'

export class BroadcastInputError extends Error {}

export interface BroadcastTarget extends BroadcastLead { sessionId: string }
interface Ports {
  leads(): BroadcastTarget[]
  queue(sessionId: string, text: string): SubmitHandle
  retry(sessionId: string): void
  reason(sessionId: string, itemId: string): string | undefined
  report?(error: unknown): void
  now?: () => number
}

/** Renderer-only outbox. Save before sending; never replay on restart or on a repeated IPC request. */
export class FounderBroadcasts {
  private readonly live = new Map<string, { sessionId: string; itemId: string }>()
  private readonly now: () => number
  constructor(private readonly db: Database.Database, private readonly ports: Ports) {
    this.now = ports.now ?? Date.now
    db.exec('CREATE TABLE IF NOT EXISTS founder_broadcasts (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, payload TEXT NOT NULL)')
    // A crash between receipt and persistence cannot prove non-delivery. Require a conversation check, never replay.
    db.transaction(() => {
      for (const { payload } of db.prepare('SELECT payload FROM founder_broadcasts').all() as { payload: string }[]) {
        const b = JSON.parse(payload) as FounderBroadcast
        let changed = false
        for (const r of b.receipts) if (r.status === 'parked') {
          r.status = 'uncertain'; r.reason = 'The app restarted before delivery was confirmed. This message may still arrive. Check this lead’s conversation and waiting messages before sending again.'
          r.updatedAt = this.now(); changed = true
        }
        if (changed) this.save(b)
      }
    })()
  }
  private read(id: string): FounderBroadcast | undefined {
    const r = this.db.prepare('SELECT payload FROM founder_broadcasts WHERE id=?').get(id) as { payload: string } | undefined
    return r ? JSON.parse(r.payload) : undefined
  }
  private save(b: FounderBroadcast): void {
    this.db.prepare('INSERT INTO founder_broadcasts VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(b.id, b.createdAt, JSON.stringify(b))
  }
  snapshot(): BroadcastSnapshot {
    const messages = (this.db.prepare('SELECT payload FROM founder_broadcasts ORDER BY created_at DESC LIMIT 50').all() as { payload: string }[])
      .map(r => JSON.parse(r.payload) as FounderBroadcast)
    for (const b of messages) for (const r of b.receipts) {
      const live = this.live.get(`${b.id}:${r.paneId}`)
      if (r.status === 'parked' && live) r.reason = this.ports.reason(live.sessionId, live.itemId) ?? r.reason
    }
    return { leads: this.ports.leads().map(({ sessionId: _session, ...lead }) => lead), messages }
  }
  send(input: BroadcastSend): BroadcastSnapshot {
    if (!input || typeof input.id !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(input.id)
      || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 20_000
      || !Array.isArray(input.paneIds) || !input.paneIds.length || input.paneIds.length > 100
      || input.paneIds.some(p => typeof p !== 'string')) throw new BroadcastInputError('Choose 1–100 leads and write a message of at most 20,000 characters.')
    const ids = [...new Set(input.paneIds)]
    const old = this.read(input.id)
    if (old) {
      if (old.text !== input.text || JSON.stringify(old.receipts.map(r => r.paneId).sort()) !== JSON.stringify([...ids].sort())) throw new BroadcastInputError('This send was already recorded with different content. Start a new message.')
      return this.snapshot()
    }
    const leads = this.ports.leads()
    const selected = ids.map(id => leads.find(l => l.paneId === id))
    if (selected.some(l => !l)) throw new BroadcastInputError('The lead list changed. Refresh it and choose the recipients again.')
    const b: FounderBroadcast = { id: input.id, text: input.text, createdAt: this.now(), receipts: selected.map(l => ({
      paneId: l!.paneId, name: l!.name, project: l!.project, status: 'parked', reason: 'Waiting for this lead to receive the message.', updatedAt: this.now(),
    })) }
    this.save(b)
    for (const l of selected as BroadcastTarget[]) {
      const key = `${b.id}:${l.paneId}`
      try {
        const handle = this.ports.queue(l.sessionId, b.text)
        this.live.set(key, { sessionId: l.sessionId, itemId: handle.itemId })
        void handle.decided.then(d => {
          this.update(b.id, l.paneId, 'parked', d.reason ?? 'Waiting for delivery confirmation.')
        }, () => { /* delivery carries the same error */ }).catch(e => this.ports.report?.(e))
        void handle.delivery.then(r => {
          // A confirmed hook does not press Enter: DraftInbox deliberately returns submitted:false.
          if (r.method === 'hook' || (r.typed && r.submitted)) this.update(b.id, l.paneId, 'delivered', 'Received by this lead. This does not mean the work is done.')
          else this.update(b.id, l.paneId, 'uncertain', 'Delivery could not be confirmed. This message may still arrive. Check this lead’s conversation and waiting messages before sending again.')
          this.live.delete(key)
        }, e => { this.update(b.id, l.paneId, 'failed', String(e instanceof Error ? e.message : e)); this.live.delete(key) }).catch(e => this.ports.report?.(e))
      } catch (e) { this.update(b.id, l.paneId, 'failed', String(e instanceof Error ? e.message : e)) }
    }
    return this.snapshot()
  }
  private update(id: string, paneId: string, status: FounderBroadcast['receipts'][number]['status'], reason: string): void {
    const b = this.read(id)
    const r = b?.receipts.find(r => r.paneId === paneId)
    if (!b || !r || r.status !== 'parked') return
    Object.assign(r, { status, reason: reason.slice(0, 500), updatedAt: this.now() })
    this.save(b)
  }
  retry(id: string, paneId: string): BroadcastSnapshot {
    const b = this.read(id)
    const r = b?.receipts.find(r => r.paneId === paneId)
    if (!r) throw new Error('This message could not be found. Refresh the list.')
    if (r.status !== 'parked') return this.snapshot()
    const live = this.live.get(`${id}:${paneId}`)
    const current = this.ports.leads().find(l => l.paneId === paneId)
    if (!live || current?.sessionId !== live.sessionId) throw new Error('This lead’s session changed. Check its conversation before sending again.')
    // Same inbox item, never another send. A click racing the receipt is harmless.
    this.ports.retry(live.sessionId)
    return this.snapshot()
  }
}
