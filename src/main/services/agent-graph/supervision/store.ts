import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { fsyncFile } from '../../durable-fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface Owner { paneId: string; ptyId: string; provider: 'claude' | 'codex'; providerSessionId: string }
export const sameOwner = (a: Owner, b: Owner) => a.paneId === b.paneId && a.ptyId === b.ptyId && a.provider === b.provider && a.providerSessionId === b.providerSessionId
export interface Notice {
  id: string; key: string; sequence: number; at: number; runId: string; nodeId?: string
  parentRunId?: string; parentNodeId?: string; owner?: Owner
  type: 'completed' | 'failed' | 'question'; audience: 'lead' | 'human'
  action: string; evidence: string; evidenceSnapshotId?: string; deliveries: number; acknowledgedAt?: number
}
export interface Batch { id: string; ids: string[]; leaseUntil: number; uncertain: boolean }
interface Recipient { owner: Owner; mode: 'waiting' | 'handling' | 'paused'; reason: string; batch?: Batch; consecutive: number }
interface Data { schema: 1; events: Notice[]; recipients: Record<string, Recipient> }
export type Drain = { status: string; reason?: string; batch?: Batch; events?: Array<Omit<Notice, 'evidence'>>; pending: number }
export interface Limits { coalesceMs: number; maxEvents: number; maxBytes: number; leaseMs: number; maxDeliveries: number; maxBatches: number }
const defaults: Limits = { coalesceMs: 100, maxEvents: 16, maxBytes: 12000, leaseMs: 120000, maxDeliveries: 3, maxBatches: 4 }

/** Single main-process writer. All transitions are synchronous atomic snapshots;
 * tool responses are outside the transaction, and never count as acknowledgement.
 * There is deliberately no PTY writer in this module. */
export class SupervisorStore {
  private data: Data
  private listeners = new Map<string, Set<() => void>>()
  readonly limits: Limits
  constructor(private file: string, private now = Date.now, limits: Partial<Limits> = {}) {
    this.limits = { ...defaults, ...limits }
    try {
      this.data = JSON.parse(readFileSync(file, 'utf8'))
      validateData(this.data)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.data = { schema: 1, events: [], recipients: {} }
    }
    // A lost response cannot prove receipt. Preserve the same batch/id for replay.
    for (const recipient of Object.values(this.data.recipients)) {
      if (recipient.batch) recipient.batch.uncertain = true
      if (recipient.mode === 'waiting') recipient.reason = 'runtime_disconnected: explicit tool wait required'
    }
  }
  private commit(edit: (data: Data) => void) {
    const next = structuredClone(this.data)
    edit(next)
    validateData(next)
    const bytes = JSON.stringify(next)
    if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) throw new Error('Supervisor capacity reached; evidence retained')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp`
    writeFileSync(temp, bytes, { mode: 0o600 })
    fsyncFile(temp) // durable-fs: a write handle on Windows (549, #125)
    renameSync(temp, this.file)
    this.data = next
  }
  private signal(paneId?: string) { if (paneId) for (const callback of this.listeners.get(paneId) ?? []) callback() }
  publish(input: Omit<Notice, 'id' | 'sequence' | 'at' | 'deliveries' | 'acknowledgedAt'>): Notice {
    input = structuredClone(input)
    const prior = this.data.events.find(e => e.key === input.key)
    if (prior) {
      const payload = ({ id: _id, sequence: _seq, at: _at, deliveries: _d, acknowledgedAt: _ack, ...rest }: Notice) => rest
      if (JSON.stringify(payload(prior)) !== JSON.stringify(input)) throw new Error('Event key reused with different evidence')
      return structuredClone(prior)
    }
    if (input.evidence.length > 64000 || input.action.length > 600 || input.key.length > 500) throw new Error('Event payload exceeds budget')
    const event = { ...input, id: randomUUID(), sequence: this.data.events.length + 1, at: this.now(), deliveries: 0 }
    this.commit(d => { if (d.events.length >= 10000) throw new Error('Supervisor event capacity reached'); d.events.push(event) })
    this.signal(input.owner?.paneId)
    return structuredClone(event)
  }
  private recipient(owner: Owner): Recipient | undefined {
    const recipient = this.data.recipients[owner.paneId]
    if (recipient && !sameOwner(recipient.owner, owner)) throw new Error('stale_session: explicit ownership migration required')
    return recipient
  }
  register(owner: Owner, resume = false) {
    const existing = this.recipient(owner)
    if (existing?.mode === 'paused' && !resume) return
    this.commit(d => {
      const r = d.recipients[owner.paneId] ??= { owner: structuredClone(owner), mode: 'waiting', reason: 'tool_wait', consecutive: 0 }
      if (resume) r.consecutive = 0
      r.mode = r.batch ? 'handling' : 'waiting'; r.reason = 'tool_wait'
    })
  }
  pause(owner: Owner, reason = 'cancelled') {
    this.recipient(owner)
    this.commit(d => {
      const r = d.recipients[owner.paneId] ??= { owner: structuredClone(owner), mode: 'paused', reason, consecutive: 0 }
      r.mode = 'paused'; r.reason = reason
      if (r.batch) r.batch.uncertain = true
    })
    this.signal(owner.paneId)
  }
  humanInput(ptyId: string) {
    for (const r of Object.values(this.data.recipients)) if (r.owner.ptyId === ptyId && r.mode !== 'paused') this.pause(r.owner, 'handling_user: explicit resume required; composer state unknown')
  }
  status(owner: Owner): Drain {
    const r = this.recipient(owner)
    const events = this.data.events.filter(e => e.owner?.paneId === owner.paneId && e.acknowledgedAt === undefined)
    const stale = events.some(e => e.owner && !sameOwner(e.owner, owner))
    return { status: stale ? 'stale_session' : r?.mode ?? 'pending', reason: stale ? 'Recorded provider/PTY owner differs; no automatic rebind' : r?.reason ?? 'no_active_tool_wait: native idle wake unsupported', pending: events.length, batch: r?.batch && structuredClone(r.batch) }
  }
  evidence(owner: Owner, id: string): Notice {
    const event = this.data.events.find(e => e.id === id && e.owner && sameOwner(e.owner, owner))
    if (!event) throw new Error('Unknown event for owner')
    return structuredClone(event)
  }
  acknowledge(owner: Owner, batchId: string, ids: string[]) {
    const r = this.recipient(owner)
    // Retrying a lost ack is safe, even after the next batch has begun.
    if (ids.length && ids.every(id => this.data.events.some(e => e.id === id && e.owner && sameOwner(e.owner, owner) && e.acknowledgedAt !== undefined))) return
    if (!r?.batch || r.batch.id !== batchId || ids.some(id => !r.batch!.ids.includes(id))) throw new Error('Acknowledgement must name events from the active batch')
    this.commit(d => {
      const recipient = d.recipients[owner.paneId]
      for (const event of d.events) if (ids.includes(event.id)) event.acknowledgedAt ??= this.now()
      if (recipient.batch!.ids.every(id => d.events.find(e => e.id === id)?.acknowledgedAt !== undefined)) {
        delete recipient.batch
        if (recipient.mode !== 'paused') recipient.mode = 'waiting'
      }
    })
    this.signal(owner.paneId)
  }
  drain(owner: Owner): Drain {
    const status = this.status(owner), r = this.recipient(owner)
    if (!r || r.mode === 'paused' || status.status === 'stale_session') return status
    if (r.batch && r.batch.leaseUntil > this.now()) return { ...status, status: 'in_flight' }
    if (r.consecutive >= this.limits.maxBatches && !r.batch) {
      this.pause(owner, 'fairness_yield: handle other work, then explicitly resume')
      return this.status(owner)
    }
    const pending = this.data.events.filter(e => e.owner && sameOwner(e.owner, owner) && e.audience === 'lead' && e.acknowledgedAt === undefined)
    if (!pending.length) {
      if (r.consecutive) this.commit(d => { d.recipients[owner.paneId].consecutive = 0 })
      return { ...status, status: 'waiting' }
    }
    // FIFO preserves independently meaningful failures/questions and cannot starve
    // old work under an urgent storm. The short coalescing deadline is fixed by
    // the oldest event; newer arrivals never extend it.
    if (!r.batch && this.now() < pending[0].at + this.limits.coalesceMs) return { ...status, status: 'coalescing' }
    const candidates = r.batch ? pending.filter(e => r.batch!.ids.includes(e.id)) : pending
    const selected: Notice[] = []
    const batchId = r.batch?.id ?? randomUUID()
    const leaseUntil = this.now() + this.limits.leaseMs
    for (const event of candidates) {
      if (event.deliveries >= this.limits.maxDeliveries) return { ...status, status: 'uncertain', reason: 'delivery_retry_budget_exhausted: inspect and acknowledge retained batch' }
      const proposed = [...selected, event]
      const response: Drain = { status: 'batch', pending: pending.length, batch: { id: batchId, ids: proposed.map(e => e.id), leaseUntil, uncertain: !!r.batch }, events: proposed.map(({ evidence: _e, ...e }) => ({ ...e, deliveries: e.deliveries + 1 })) }
      if (Buffer.byteLength(JSON.stringify(response)) > this.limits.maxBytes || selected.length >= this.limits.maxEvents) break
      selected.push(event)
    }
    if (!selected.length) return { ...status, status: 'blocked', reason: 'event_summary_exceeds_byte_budget; evidence retained' }
    const batch: Batch = { id: batchId, ids: selected.map(e => e.id), leaseUntil, uncertain: !!r.batch }
    this.commit(d => {
      const recipient = d.recipients[owner.paneId]
      if (!recipient.batch) recipient.consecutive++
      recipient.batch = batch; recipient.mode = 'handling'; recipient.reason = 'tool_response_reserved: acknowledgement required'
      for (const event of d.events) if (batch.ids.includes(event.id)) event.deliveries++
    })
    return structuredClone({ status: 'batch', pending: pending.length, batch, events: selected.map(({ evidence: _e, ...event }) => ({ ...event, deliveries: event.deliveries + 1 })) })
  }
  /** Event-driven long wait. Subscribe before recheck, one consumer per pane.
   * The only timer is the bounded coalescing/transport deadline; no LLM polling. */
  async wait(owner: Owner, signal: AbortSignal, validate: () => string | undefined, timeoutMs = 25000): Promise<Drain> {
    if (this.listeners.has(owner.paneId)) return { ...this.status(owner), status: 'consumer_exists' }
    const callbacks = new Set<() => void>()
    this.listeners.set(owner.paneId, callbacks)
    const deadline = this.now() + timeoutMs
    try {
      this.register(owner)
      for (;;) {
        if (signal.aborted) { this.pause(owner, 'cancelled: explicit resume required'); return this.status(owner) }
        const invalid = validate()
        if (invalid) { this.pause(owner, invalid); return this.status(owner) }
        const next = this.drain(owner)
        if (!['waiting', 'coalescing'].includes(next.status)) return next
        const remaining = deadline - this.now()
        if (remaining <= 0) return { ...next, status: 'waiting', reason: 'transport_renewal' }
        await new Promise<void>(resolve => {
          let timer: ReturnType<typeof setTimeout>
          const wake = () => { clearTimeout(timer); callbacks.delete(wake); signal.removeEventListener('abort', wake); resolve() }
          callbacks.add(wake); signal.addEventListener('abort', wake, { once: true })
          const oldest = this.data.events.find(e => e.owner && sameOwner(e.owner, owner) && e.audience === 'lead' && e.acknowledgedAt === undefined)
          const coalesceRemaining = oldest ? Math.max(1, oldest.at + this.limits.coalesceMs - this.now()) : remaining
          timer = setTimeout(wake, Math.min(remaining, next.status === 'coalescing' ? coalesceRemaining : remaining))
          // No await occurs between empty read and subscription in this JS turn.
        })
      }
    } finally { this.listeners.delete(owner.paneId) }
  }
  /** Recheck at the response boundary. Human input after this boundary remains
   * governed by native provider ordering; no interruption claim is made. */
  response(owner: Owner, result: Drain): Drain {
    const current = this.status(owner)
    if (result.status === 'batch' && (current.status === 'paused' || current.status === 'stale_session')) return current
    return result
  }
  summaryForRun(runId: string) {
    return this.data.events.filter(e => e.runId === runId).map(e => ({ id: e.id, type: e.type, audience: e.audience, deliveries: e.deliveries, acknowledgedAt: e.acknowledgedAt,
      reason: !e.owner ? 'owner_mapping_unavailable: no inferred supervisor' : e.audience === 'human' ? 'human_escalation_pending: no automatic human delivery channel' : this.status(e.owner).reason,
    }))
  }
  hasEvent(key: string) { return this.data.events.some(e => e.key === key) }
  unresolved() { return structuredClone(this.data.events.filter(e => !e.owner || e.audience === 'human')) }
}

function validateData(value: Data) {
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
  const owner = (v: Owner) => v && [v.paneId, v.ptyId, v.providerSessionId].every(text) && ['claude', 'codex'].includes(v.provider)
  if (!value || value.schema !== 1 || !Array.isArray(value.events) || !value.recipients || typeof value.recipients !== 'object') throw new Error('Invalid supervisor store')
  const ids = new Set<string>(), keys = new Set<string>()
  for (const e of value.events) {
    if (!e || ![e.id, e.key, e.runId, e.action, e.evidence].every(text) || ids.has(e.id) || keys.has(e.key) || !Number.isSafeInteger(e.sequence) || !Number.isSafeInteger(e.at) || !Number.isSafeInteger(e.deliveries) || e.deliveries < 0 || !['completed', 'failed', 'question'].includes(e.type) || !['human', 'lead'].includes(e.audience) || (e.owner !== undefined && !owner(e.owner)) || (e.acknowledgedAt !== undefined && !Number.isSafeInteger(e.acknowledgedAt))) throw new Error('Invalid supervisor event')
    ids.add(e.id); keys.add(e.key)
  }
  for (const [paneId, r] of Object.entries(value.recipients)) {
    if (!r || !owner(r.owner) || r.owner.paneId !== paneId || !['waiting', 'handling', 'paused'].includes(r.mode) || !Number.isSafeInteger(r.consecutive) || typeof r.reason !== 'string') throw new Error('Invalid supervisor recipient')
    if (r.batch && (!text(r.batch.id) || !Array.isArray(r.batch.ids) || !r.batch.ids.length || new Set(r.batch.ids).size !== r.batch.ids.length || !Number.isSafeInteger(r.batch.leaseUntil) || typeof r.batch.uncertain !== 'boolean' || r.batch.ids.some(id => !value.events.some(e => e.id === id && e.owner && sameOwner(e.owner, r.owner))))) throw new Error('Invalid supervisor batch')
  }
}
