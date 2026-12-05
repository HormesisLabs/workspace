import { pruneReplyHistory, type RetainedPanes } from './auto-reply-retention'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import type Database from 'better-sqlite3'
import { redactSecrets } from './secrets/redactor'
import type { AgentInteraction, InteractionAcknowledgement, InteractionClose, InteractionDelivery } from '../../shared/agent-interactions'
import { mintTaskId } from '../../shared/task-id'
import { getSqlite } from './database'
import { endpointKey, normalizedText, interactionIdsWrittenSince, interactionSchema, interactionWrites, migrateInteractions, openInteractionDatabase, saveInteraction } from './interaction-database'
import * as codexInbox from './codex-inbox-state'
import * as retained from './retained-inbox-state'
import type { SerialInboxItem } from './draft-inbox'
import * as autoReply from './agent-auto-reply-state'

/** Compatibility constants: these are warning thresholds, never admission limits. */
export const INTERACTION_CAP = 5000
export const INTERACTION_KEEP = 4000
export const INTERACTION_ARCHIVE_MIN_AGE_MS = 7 * 24 * 60 * 60_000
/** Kept for old callers; SQLite never needs to move rows to admit a message. */
export function archivableIndexes(items: readonly AgentInteraction[], now: number, keep = INTERACTION_KEEP, minAgeMs = INTERACTION_ARCHIVE_MIN_AGE_MS): number[] {
  return items.map((item, index) => ({ item, index })).filter(({ item }) => item.status !== 'pending' && now - (item.updatedAt ?? item.at) >= minAgeMs)
    .sort((a, b) => a.item.at - b.item.at).slice(0, Math.max(0, items.length - keep)).map(x => x.index)
}
export interface InteractionQuery {
  limit?: number; before?: string; taskId?: string; target?: string; status?: AgentInteraction['status']; archived?: boolean
  /** C1 r3 (357): only records from this sender (`source_key`, its pane id or else its session id), in SQL before the
   *  limit. */
  source?: string
}
export interface InteractionNotice { interactionId: string; revision: number; createdAt: number; senderDeliveredAt: number | null; attempts: number; nextAttemptAt: number; item: AgentInteraction; currentStatus: AgentInteraction['status'] }
const decode = (r: unknown): AgentInteraction | undefined => r ? JSON.parse((r as { payload: string }).payload) : undefined
/** 524 (RC327 R1): the cancellation a restart honours (codex-inbox-host.ts recovery). Terminal and immutable in this store;
 *  the `withdrawn` marker counts even where an older build overwrote the status. */
export const isWithdrawn = (i: Pick<AgentInteraction, 'status' | 'withdrawn'>): boolean => i.status === 'withdrawn' || !!i.withdrawn
const limitOf = (limit = 200) => Math.max(1, Math.min(1000, Math.floor(limit) || 200))

/** 532 item 9: how far before a horizon a record may have been sent and still close or report inside it (historySince). */
export const HISTORY_DEEP_MS = 30 * 24 * 3_600_000
/** 632: how often the kept history read drops the rows no caller's horizon reaches any more (rebaseHistory). */
export const HISTORY_REBASE_MS = 3_600_000
/** 607: historySince's SQL and its filter as one predicate. A close or report time inside the horizon implies the
 *  `closed` column or the `"reported"` key the SQL checks, so the two together reduce to this. Monotone in `since`. */
const inHistory = (i: AgentInteraction, since: number): boolean => i.at >= since || i.updatedAt >= since
  || (i.at >= since - HISTORY_DEEP_MS && ((i.closed?.at ?? 0) >= since || (i.reported?.at ?? 0) >= since))

export class InteractionStore {
  private queue: Promise<unknown> = Promise.resolve()
  private database?: Database.Database
  private ready?: Promise<void>
  constructor(private path: string, private now: () => number = Date.now, private connection?: () => Database.Database) {}
  get archivePath() { return this.path.replace(/\.json$/, '') + '-archive.jsonl' }
  private async db(): Promise<Database.Database> {
    if (!this.ready) this.ready = (async () => {
      this.database ??= this.connection ? this.connection() : openInteractionDatabase(this.path + '.sqlite')
      interactionSchema(this.database)
      await migrateInteractions(this.database, this.path, this.archivePath)
    })().catch(e => { this.ready = undefined; throw e })
    await this.ready
    return this.database!
  }
  private enqueue<T>(fn: (db: Database.Database) => T): Promise<T> {
    const work = this.queue.then(async () => { const db = await this.db(); return db.transaction(() => fn(db)).immediate() })
    this.queue = work.catch(() => {})
    return work
  }
  /** Existing mutators load only their named rows, never the history. 524 (RC327 R1): a withdrawn receipt is never
   *  changed by any of them (a late delivery, failure, confirmation, note or close); only `withdraw` itself (`withdrawing`)
   *  may add its missing reason. */
  private transaction<T>(ids: readonly string[], fn: (items: AgentInteraction[]) => T, opts: { withdrawing?: boolean } = {}): Promise<T> {
    return this.enqueue(db => {
      const items = [...new Set(ids)].map(id => decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(id))).filter((r): r is AgentInteraction => !!r)
      const before = items.map(r => JSON.stringify(r))
      const result = fn(items)
      for (let i = 0; i < items.length; i++) if (JSON.stringify(items[i]) !== before[i]) {
        const previous = JSON.parse(before[i]) as AgentInteraction
        if (isWithdrawn(previous) && !opts.withdrawing) { items[i] = previous; continue }
        saveInteraction(db, items[i])
        autoReply.recordReplyFinish(db, items[i])
        if (items[i].status === 'failed' && (previous.status !== 'failed' || previous.error !== items[i].error || previous.updatedAt !== items[i].updatedAt)) this.addNotice(db, items[i])
      }
      return result
    })
  }
  private addNotice(db: Database.Database, item: AgentInteraction) {
    db.prepare(`INSERT INTO interaction_notices (interaction_id, created_at, payload, uncertain) VALUES (?,?,?,?)
      ON CONFLICT(interaction_id) DO UPDATE SET payload=excluded.payload, uncertain=excluded.uncertain, revision=interaction_notices.revision+1, created_at=excluded.created_at, sender_delivered_at=NULL, acknowledged_at=NULL, next_attempt_at=0`).run(item.id, this.now(), JSON.stringify(item), +(!!item.automaticReply && item.confirmation === 'unconfirmed'))
  }
  /** Final input fence: undefined means the receipt is not available, never permission to submit. */
  isWithdrawnSync(id: string): boolean | undefined {
    const item = this.database && decode(this.database.prepare('SELECT payload FROM interactions WHERE id=?').get(id))
    return item ? isWithdrawn(item) : undefined
  }
  async get(id: string): Promise<AgentInteraction | undefined> {
    await this.queue
    return decode((await this.db()).prepare('SELECT payload FROM interactions WHERE id=?').get(id))
  }
  private replyPruneCursor = { claimSeq: 0, fenceId: '' }
  pruneReplyHistory(live: RetainedPanes, now = this.now(), limit?: number) {
    return this.enqueue(db => pruneReplyHistory(db, live, now, this.replyPruneCursor, limit))
      .then(cursor => { this.replyPruneCursor = cursor })
  }
  saveCodexBrief(paneId: string | undefined, sessionId: string, item: SerialInboxItem) {
    // 532 R1 (Kip's X6): a kept message re-queued into a Codex pane moves journals in ONE transaction: the Codex journal
    // takes it and the retained row (same id) goes, so a failed separate delete can never leave two owners.
    return this.enqueue(db => db.transaction(() => {
      codexInbox.saveCodexBrief(db, paneId, sessionId, item)
      retained.removeRetained(db, item.id)
    })())
  }
  removeCodexBrief(id: string) { return this.enqueue(db => { db.prepare('DELETE FROM codex_brief_inbox WHERE id=?').run(id) }) }
  /** 532 item 4: a parked message kept across a quit, by pane (retained-inbox-state.ts). */
  retainParked(paneId: string | undefined, sessionId: string, item: retained.RetainedInboxItem) { return this.enqueue(db => retained.saveRetained(db, paneId, sessionId, item, this.now())) }
  retainedParked(after = 0) { return this.enqueue(db => retained.listRetained(db, after)) }
  removeRetained(id: string) { return this.enqueue(db => retained.removeRetained(db, id)) }
  noticeCodexBrief(paneId: string | undefined, sessionId: string, item: SerialInboxItem, reason: string, close = false, remove = false) {
    return this.enqueue(db => {
      if (!db.prepare('SELECT 1 FROM codex_brief_inbox WHERE id=?').get(item.id)) return
      const original = item.interactionId ? decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(item.interactionId)) : undefined
      if (original) {
        this.addNotice(db, { ...original, error: reason })
        if (close) db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=? AND captured_at IS NULL').run(original.id)
      }
      if (remove) db.prepare('DELETE FROM codex_brief_inbox WHERE id=?').run(item.id)
      else codexInbox.saveCodexBrief(db, paneId, sessionId, item)
    })
  }
  pendingCodexBriefs(after = 0, target?: { paneId?: string; sessionId: string }) { return this.enqueue(db => codexInbox.pendingCodexBriefs(db, after, target)) }
  noteReplyHandover(id: string, at: number) { return this.enqueue(db => autoReply.noteReplyHandover(db, id, at)) }
  noteExplicitReply(from: autoReply.ReplyEndpoint, to: autoReply.ReplyEndpoint) { return this.enqueue(db => autoReply.noteExplicitReply(db, from, to)) }
  noteHumanReplyTurn(from: autoReply.ReplyEndpoint, before?: number): Promise<void> {
    return this.enqueue(db => {
      for (;;) {
        const ids = autoReply.closeMissedReplies(db, from, before)
        for (const id of ids) {
          const item = decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(id))
          if (item) this.addNotice(db, { ...item, error: autoReply.NO_REPLY_CAPTURED })
        }
        if (ids.length < 200) break
      }
    })
  }
  noteMissedReplyTurn(input: autoReply.MissedReplyTurn): Promise<void> {
    return this.enqueue(db => {
      let fence = true // One set-based fence write, then bounded closure batches.
      for (;;) {
        const ids = autoReply.closeReplyWindow(db, input, fence)
        fence = false
        for (const id of ids) {
          const item = decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(id))
          if (item) this.addNotice(db, { ...item, error: input.reason })
        }
        if (ids.length < 200) break
      }
    })
  }
  /** 547: a turn's text is not for these senders (`routes`). Each closes, with a notice if `notify`; capture takes the rest. */
  noteUnroutedReplyTurn(turn: autoReply.ReplyTurnInput, routes: (sender: AgentInteraction) => boolean, notify: (sender: AgentInteraction) => boolean = () => true): Promise<void> {
    const input = { from: turn.from, handedBefore: turn.handedBefore ?? turn.at, handedAfter: turn.handedAfter, after: turn.after, reason: autoReply.UNROUTED_TURN }
    return this.enqueue(db => {
      for (const id of autoReply.openReplyWindow(db, input)) {
        const item = decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(id))
        if (!item || routes(item)) continue
        autoReply.closeReply(db, id)
        if (notify(item)) this.addNotice(db, { ...item, error: input.reason })
      }
    })
  }
  captureCodexReplyTurns(input: autoReply.CodexReplyObservation) {
    return this.enqueue(db => {
      const notice = db.prepare(`INSERT INTO interaction_notices(interaction_id,created_at,payload,uncertain)
        SELECT i.id,?,json_set(i.payload,'$.error',json_extract(r.value,'$.reason')),0
        FROM json_each(?) r JOIN interactions i ON i.id=json_extract(r.value,'$.id')
        WHERE 1 ON CONFLICT(interaction_id) DO UPDATE SET payload=excluded.payload,uncertain=0,
          revision=interaction_notices.revision+1,created_at=excluded.created_at,sender_delivered_at=NULL,acknowledged_at=NULL,next_attempt_at=0`)
      autoReply.captureCodexReplyTurns(db, input, rows => { notice.run(this.now(), JSON.stringify(rows)) })
    })
  }
  captureReplyTurn(input: autoReply.ReplyTurnInput) {
    return this.enqueue(db => {
      autoReply.captureReplyTurn(db, input)
      for (;;) {
        const rows = autoReply.closeFencedReplies(db, input)
        for (const { id, reason } of rows) {
          const item = decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(id))
          if (item) this.addNotice(db, { ...item, error: reason })
        }
        if (rows.length < 200) break
      }
    })
  }
  pendingAutoReplies(limit = 200, after?: autoReply.AutoReplyCursor) { return this.enqueue(db => autoReply.pendingAutoReplies(db, limit, after)) }
  async list(query: InteractionQuery = {}): Promise<AgentInteraction[]> {
    await this.queue
    const db = await this.db(), where: string[] = [], args: (string | number)[] = []
    if (query.before) { where.push('seq < COALESCE((SELECT seq FROM interactions WHERE id=?),0)'); args.push(query.before) }
    if (query.taskId) { where.push('task_id=?'); args.push(query.taskId) }
    if (query.target) { where.push('target_key=?'); args.push(query.target) }
    if (query.status) { where.push('status=?'); args.push(query.status) }
    if (query.archived) where.push('archived=1')
    if (query.source) { where.push('source_key=?'); args.push(query.source) }
    return db.prepare(`SELECT payload FROM interactions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY seq DESC LIMIT ?`)
      .all(...args, limitOf(query.limit)).map(r => decode(r)!).reverse()
  }
  /** 580: what Home reads. The newest `floor` receipts (the Work rail and the message list read them), and when those all fall
   *  inside the window, every receipt since `since`, however many: time decides what leaves the map, never a count. */
  async recent(since: number, floor = 200): Promise<AgentInteraction[]> {
    const newest = await this.list({ limit: floor })
    if (!newest.length || newest[0].at < since) return newest
    await this.queue
    const db = await this.db()
    return (db.prepare('SELECT payload FROM interactions WHERE at >= ? ORDER BY seq').all(since) as unknown[]).map(r => decode(r)!)
  }
  archived(limit = 200) { return this.list({ archived: true, limit }) }
  /** 607: the last history read, kept while only this connection writes the table. 632: a row write on this connection
   *  (`interactionWrites`) is merged into it row by row; a commit by another connection (`data_version`) or a horizon
   *  before `since` reads the table again. `rows` is in `seq` order (`seqs`: id to seq), as the scan returns them. */
  private history?: { writes: number; data: unknown; since: number; rows: AgentInteraction[]; seqs: Map<string, number>; floor: number; rebasedAt: number }
  /** 532 item 9: every record sent, changed, closed or reported on since `since` (archived history too): Agent GC's,
   *  the hand-off waits' and Health's open-hand-off horizon. A record closed or reported inside it but sent before is
   *  found if it was sent within HISTORY_DEEP_MS of `since` (the JSON flags are read only there).
   *  607: SQLite can answer this query only by scanning the whole table (133 MB, 0.16–1.8 s on the main thread for the
   *  founder, every 15 s). With no write since the kept read, a horizon at or after the kept one is that read filtered:
   *  `inHistory` is monotone in `since`, so the result is the one a scan would return. The records are shared between
   *  callers: read-only.
   *  632: on release334 half of the 15 s ticks followed a write (agents messaging), so the scan still ran about three
   *  times a minute, 0.5–1.4 s each. `saveInteraction` is the table's only writer and logs the ids it writes
   *  (`interactionIdsWrittenSince`): after a write the kept read re-reads those rows by id and is otherwise unchanged,
   *  which is what a scan would return (a row not written is the same row; `inHistory` decides membership either way). */
  async historySince(since: number): Promise<AgentInteraction[]> {
    await this.queue
    const db = await this.db()
    // Read with the query, in the same synchronous step: no write can land between the count and the rows.
    const writes = interactionWrites(db)
    const data = db.pragma('data_version', { simple: true })
    let kept = this.history
    if (kept && kept.data === data && since >= kept.since) {
      if (kept.writes !== writes) {
        const ids = interactionIdsWrittenSince(db, kept.writes)
        // A merge that throws (a failed read) may be half applied: the kept read is dropped with it, the next read scans.
        if (ids) try { this.mergeWritten(db, kept, ids, writes) } catch (e) { this.history = undefined; throw e }
        else kept = undefined // the write log no longer reaches the kept read: scan
      }
      if (kept) {
        this.rebaseHistory(kept, since)
        return kept.rows.filter(i => inHistory(i, since))
      }
    }
    const read = (db.prepare(`SELECT seq, payload FROM interactions WHERE at >= ? OR updated_at >= ?
        OR (at >= ? AND (closed = 1 OR instr(payload, '"reported"') > 0)) ORDER BY seq`).all(since, since, since - HISTORY_DEEP_MS) as Array<{ seq: number; payload: string }>)
      .map(r => ({ seq: r.seq, item: decode(r)! })).filter(r => inHistory(r.item, since))
    const rows = read.map(r => r.item)
    this.history = { writes, data, since, rows, seqs: new Map(read.map(r => [r.item.id, r.seq])), floor: since, rebasedAt: this.now() }
    return rows.slice()
  }
  /** 632: bring the kept read up to write number `writes`: each written row as it is in the table now, in or out by
   *  `inHistory` at the kept horizon. Rows are replaced, never changed in place (callers hold the old objects). */
  private mergeWritten(db: Database.Database, kept: NonNullable<InteractionStore['history']>, ids: readonly string[], writes: number): void {
    const get = db.prepare('SELECT seq, payload FROM interactions WHERE id=?')
    const now = new Map<string, AgentInteraction | null>()
    let added = false
    for (const id of ids) {
      const row = get.get(id) as { seq: number; payload: string } | undefined
      const item = row ? decode(row)! : undefined
      if (item && row && inHistory(item, kept.since)) {
        now.set(id, item)
        if (!kept.seqs.has(id)) added = true
        kept.seqs.set(id, row.seq)
      } else now.set(id, null)
    }
    const rows: AgentInteraction[] = []
    for (const r of kept.rows) {
      const next = now.get(r.id)
      if (next === undefined) rows.push(r)
      else if (next) { rows.push(next); now.delete(r.id) }
      else kept.seqs.delete(r.id)
    }
    if (added) {
      for (const item of now.values()) if (item) rows.push(item)
      // A row can enter from anywhere in the table (an old record closed now), not only at the end.
      rows.sort((a, b) => kept.seqs.get(a.id)! - kept.seqs.get(b.id)!)
    }
    kept.rows = rows
    kept.writes = writes
  }
  /** 632: the kept read no longer ends at the next write, so rows that left every caller's horizon are dropped here:
   *  once per HISTORY_REBASE_MS, down to the earliest horizon asked in that time (Agent GC's 72 h, not the hand-off
   *  waits' 24 h, or GC would scan on every pass). The call being answered counts among them (r2, Codex r1: a 72 h
   *  read arriving first at the hour was answered from rows just cut to 24 h), and so does the read that started the
   *  kept one: the kept horizon never passes `since`. An earlier horizon later is a scan, as before. */
  private rebaseHistory(kept: NonNullable<InteractionStore['history']>, since: number): void {
    const now = this.now()
    if (now - kept.rebasedAt >= HISTORY_REBASE_MS) {
      const floor = Math.min(kept.floor, since)
      if (floor > kept.since) {
        kept.rows = kept.rows.filter(i => inHistory(i, floor) || (kept.seqs.delete(i.id), false))
        kept.since = floor
      }
      kept.floor = Infinity
      kept.rebasedAt = now
    }
    kept.floor = Math.min(kept.floor, since)
  }
  /** 624: the last open-review read, kept until the interactions table changes (the 607 version). */
  private reviewTargets?: { version: string; rows: Array<{ paneId?: string; sessionId: string }> }
  /** Active review assignments only; no history cap can hide an older open review.
   *  624: the live-slot queue asks this on every ordering, which runs on every inbox read of a queued pane; with no
   *  write since the kept read, the kept rows are the answer (shared between callers: read-only). */
  openReviewTargetsSync(): Array<{ paneId?: string; sessionId: string }> {
    const db = this.database
    if (!db) return []
    const version = `${interactionWrites(db)}:${db.pragma('data_version', { simple: true })}`
    if (this.reviewTargets?.version === version) return this.reviewTargets.rows
    const rows = db.prepare("SELECT DISTINCT json_extract(payload, '$.target') AS target FROM interactions WHERE kind='review' AND closed=0 AND status NOT IN ('failed','withdrawn')")
      .all().map(r => JSON.parse((r as { target: string }).target) as { paneId?: string; sessionId: string })
    this.reviewTargets = { version, rows }
    return rows
  }
  async openReviewTargets(): Promise<Array<{ paneId?: string; sessionId: string }>> {
    await this.queue
    await this.db()
    return this.openReviewTargetsSync()
  }
  async stats() {
    await this.queue
    const db = await this.db()
    const counts = db.prepare('SELECT status, count(*) n FROM interactions GROUP BY status').all() as { status: string; n: number }[]
    const count = (status: string) => counts.find(r => r.status === status)?.n ?? 0
    const oldest = db.prepare("SELECT min(at) at FROM interactions WHERE status='pending'").get() as { at: number | null }
    const notices = db.prepare('SELECT count(*) n, coalesce(sum(uncertain),0) uncertain, min(created_at) oldest FROM interaction_notices WHERE acknowledged_at IS NULL').get() as { n: number; uncertain: number; oldest: number | null }
    return { live: counts.reduce((n, r) => n + r.n, 0), cap: INTERACTION_CAP, pending: count('pending'), delivered: count('delivered'), failed: count('failed'), uncertain: count('uncertain'), withdrawn: count('withdrawn'), oldestPendingAt: oldest.at ?? undefined, unresolvedNotices: notices.n, uncertainNotices: notices.uncertain, oldestNoticeAt: notices.oldest ?? undefined, path: this.connection ? 'workspace.db/interactions' : this.path + '.sqlite' }
  }
  async notices(options: { limit?: number; after?: string; due?: boolean } = {}): Promise<InteractionNotice[]> {
    await this.queue
    return (await this.db()).prepare(`SELECT n.*, i.status current_status FROM interaction_notices n JOIN interactions i ON i.id=n.interaction_id
      WHERE n.acknowledged_at IS NULL AND n.interaction_id > ? ${options.due ? 'AND n.sender_delivered_at IS NULL AND n.next_attempt_at <= ?' : ''}
      ORDER BY ${options.due ? 'n.next_attempt_at,' : ''} n.interaction_id LIMIT ?`).all(options.after ?? '', ...(options.due ? [this.now()] : []), limitOf(options.limit)).map(r => {
        const row = r as { interaction_id: string; revision: number; created_at: number; sender_delivered_at: number | null; attempts: number; next_attempt_at: number; payload: string; current_status: AgentInteraction['status'] }
        return { interactionId: row.interaction_id, revision: row.revision, createdAt: row.created_at, senderDeliveredAt: row.sender_delivered_at, attempts: row.attempts, nextAttemptAt: row.next_attempt_at, item: JSON.parse(row.payload), currentStatus: row.current_status }
      })
  }
  noticeAttempt(id: string) { return this.enqueue(db => { db.prepare('UPDATE interaction_notices SET attempts=attempts+1, next_attempt_at=? WHERE interaction_id=?').run(this.now() + 60000, id) }) }
  noticeDelivered(id: string, revision: number) { return this.enqueue(db => { db.prepare('UPDATE interaction_notices SET sender_delivered_at=? WHERE interaction_id=? AND revision=?').run(this.now(), id, revision) }) }
  /** Acknowledgement retires the notice, never the message; revisions survive retirement. */
  acknowledgeNotice(id: string, revision?: number) { return this.enqueue(db => {
    const row = db.prepare('SELECT revision FROM interaction_notices WHERE interaction_id=? AND acknowledged_at IS NULL').get(id) as { revision: number } | undefined
    if (!row) return true
    if (revision !== undefined && row.revision !== revision) return false
    db.prepare('UPDATE interaction_notices SET acknowledged_at=? WHERE interaction_id=?').run(this.now(), id)
    return true
  }) }
  async noticeReviewBatch(uncertain: boolean): Promise<{ id: string; revision: number }[]> {
    await this.queue
    return (await this.db()).prepare('SELECT interaction_id id, revision FROM interaction_notices WHERE acknowledged_at IS NULL AND uncertain=? ORDER BY interaction_id LIMIT 100').all(+uncertain) as { id: string; revision: number }[]
  }
  acknowledgeNotices(refs: { id: string; revision: number }[]) { return this.enqueue(db => {
    const update = db.prepare('UPDATE interaction_notices SET acknowledged_at=? WHERE interaction_id=? AND revision=? AND acknowledged_at IS NULL')
    return refs.slice(0, 100).reduce((n, ref) => n + update.run(this.now(), ref.id, ref.revision).changes, 0)
  }) }
  /** Bounded batches; compare pending status inside each write transaction, never from a stale scan. */
  async expireOrphans(bootAt: number): Promise<AgentInteraction[]> {
    const sample: AgentInteraction[] = []
    for (;;) {
      const batch = await this.enqueue(db => {
        // An automatic receipt with a retryable durable outbox row is not an orphan (including a queued-only quit).
        // 326.1 (RC 327 X10, 524 x 532): nor is a message kept across a quit (retained_inbox, 532 item 4): it was never
        // dispatched (the journal holds only those), and the retained recovery after start-up delivers it, waits for its
        // pane, or drops it with a notice. Only `pending` receipts are exempt here, so a withdrawn one stays terminal, and
        // the uncertain-delivery query below is unchanged.
        const rows = db.prepare(`SELECT payload FROM interactions WHERE status='pending' AND at < ?
          AND NOT EXISTS (SELECT 1 FROM codex_brief_inbox c WHERE c.interaction_id=interactions.id AND c.dispatched_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM retained_inbox r WHERE r.interaction_id=interactions.id)
          AND NOT EXISTS (SELECT 1 FROM auto_reply_state a WHERE a.reply_id=interactions.id AND a.done=0
            AND json_extract(interactions.payload, '$.automaticReply')=1)
          ORDER BY at LIMIT 100`).all(bootAt).map(r => decode(r)!)
        // Lane 500 reserves uncertainty before dispatch. A crash there must surface the answer for inspection,
        // without blindly replaying bytes that might already have reached the model.
        if (rows.length < 100) rows.push(...db.prepare(`SELECT payload FROM interactions
          WHERE status='delivered' AND json_extract(payload, '$.automaticReply')=1 AND json_extract(payload, '$.confirmation')='unconfirmed'
          AND at < ? AND NOT EXISTS (SELECT 1 FROM codex_brief_inbox c WHERE c.interaction_id=interactions.id AND c.dispatched_at IS NULL) ORDER BY at LIMIT ?`).all(bootAt, 100 - rows.length).map(r => decode(r)!))
        const expiredRows: AgentInteraction[] = []
        for (const item of rows) {
          const expired = { ...item, status: 'failed' as const, updatedAt: this.now(), error: item.status === 'delivered'
            ? 'expired: Workspace restarted while automatic reply delivery was uncertain; full answer retained, inspect before resending'
            : 'expired: Workspace restarted before this message was confirmed delivered; resend if still needed' }
          saveInteraction(db, expired)
          // Migration is historical evidence, not a new delivery incident for the sender.
          if (db.prepare('SELECT 1 FROM interactions WHERE id=? AND archived=0 AND NOT EXISTS (SELECT 1 FROM interaction_imported WHERE interaction_imported.id=interactions.id)').get(item.id)) this.addNotice(db, expired)
          autoReply.recordReplyFinish(db, expired)
          expiredRows.push(expired)
        }
        return expiredRows
      })
      for (const item of batch) if (sample.length < 200) sample.push(item)
      if (batch.length < 100) break
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    return sample
  }
  async settled(): Promise<void> { let q: Promise<unknown>; do { q = this.queue; await q } while (q !== this.queue) }
  async dispose(): Promise<void> { await this.settled(); if (!this.connection) this.database?.close() }
  begin(input: Omit<AgentInteraction, 'id' | 'at' | 'updatedAt' | 'status' | 'truncated'>) {
    return this.enqueue(db => {
      if (input.replyTo) {
        const original = decode(db.prepare('SELECT payload FROM interactions WHERE id=?').get(input.replyTo))
        if (!original || endpointKey(original.target) !== endpointKey(input.source) || endpointKey(original.source) !== endpointKey(input.target)) throw new Error('Reply must link the original recipient to its sender')
        if ('automaticReply' in input && input.automaticReply === true) {
          const existing = decode(db.prepare("SELECT payload FROM interactions WHERE reply_to=? AND json_extract(payload, '$.automaticReply')=1").get(input.replyTo))
          if (existing) return existing
        }
      }
      const text = redactSecrets(input.text)
      let taskId: string | undefined
      if (input.kind === 'delegation' || input.kind === 'review') {
        const active = `NOT EXISTS (SELECT 1 FROM interactions ended WHERE ended.task_id=i.task_id AND (ended.closed=1 OR EXISTS (SELECT 1 FROM interactions reply WHERE reply.reply_to=ended.id AND reply.status='delivered')))`
        const base = `SELECT i.task_id FROM interactions i WHERE i.source_key=? AND i.target_key=? AND i.kind=? AND i.task_id IS NOT NULL AND ${active}`
        const args = [endpointKey(input.source), endpointKey(input.target), input.kind]
        const named = input.taskId ? db.prepare(base + ' AND i.task_id=? LIMIT 1').get(...args, input.taskId) : undefined
        const same = named ?? (normalizedText(text) ? db.prepare(base + ' AND i.normalized_text=? ORDER BY i.seq DESC LIMIT 1').get(...args, normalizedText(text)) : undefined)
        taskId = (same as { task_id: string } | undefined)?.task_id ?? mintTaskId(randomUUID, id => !!db.prepare('SELECT 1 FROM interactions WHERE task_id=? LIMIT 1').get(id))
      }
      const { taskId: _named, founderRelay: relayIn, ...rest } = input
      // Verified founder relay: only the verified sentences, their time and the opaque reference are kept, and the
      // sentences pass the same secret redaction as the text (the route already refused any that would change).
      const founderRelay = relayIn ? { quote: redactSecrets(relayIn.quote), at: relayIn.at, ref: relayIn.ref } : undefined
      const item: AgentInteraction = { ...rest, ...(founderRelay ? { founderRelay } : {}), id: randomUUID(), at: this.now(), updatedAt: this.now(), status: 'pending', text, truncated: false, ...(taskId ? { taskId } : {}) }
      saveInteraction(db, item)
      autoReply.recordReplyBegin(db, item)
      return item
    })
  }
  /** True when this outcome was recorded. False for a withdrawn receipt (524, RC327 R1): a late outcome for a message its
   *  sender took back changes nothing, so its caller does not tell that sender "not delivered, resend it". */
  finish(id: string, status: 'delivered' | 'failed' | 'withdrawn', error?: string, confirmation?: AgentInteraction['confirmation'], withdrawnBy?: NonNullable<AgentInteraction['withdrawn']>['by']): Promise<boolean> {
    if (status === 'withdrawn') return this.withdraw(id, withdrawnBy ?? 'workspace')
    return this.transaction([id], items => {
      const item = items.find(i => i.id === id)
      if (!item) throw new Error('Unknown interaction')
      if (isWithdrawn(item)) return false
      items[items.indexOf(item)] = { ...item, status, updatedAt: this.now(), error: error?.slice(0, 1000), ...(confirmation ? { confirmation } : {}) }
      return true
    })
  }
  /** 524: a pending message taken back before it reached the agent. Only a pending one: a settled receipt stays. The
   *  delivery's own settle and the withdrawing route both record it; whichever is second adds only a missing reason.
   *  Once withdrawn, the receipt is terminal: nothing else may change it (transaction). */
  withdraw(id: string, by: NonNullable<AgentInteraction['withdrawn']>['by'], reason?: string) {
    return this.transaction([id], items => {
      const item = items.find(i => i.id === id)
      if (!item) throw new Error('Unknown interaction')
      if (item.status === 'withdrawn' && item.withdrawn && reason && !item.withdrawn.reason) {
        items[items.indexOf(item)] = { ...item, withdrawn: { ...item.withdrawn, reason: reason.slice(0, 200) } }
        return true
      }
      if (item.status === 'withdrawn') return true // already recorded: the cancellation stands
      if (item.status !== 'pending') return false
      items[items.indexOf(item)] = { ...item, status: 'withdrawn', updatedAt: this.now(), withdrawn: { at: this.now(), by, ...(reason ? { reason: reason.slice(0, 200) } : {}) } }
      return true
    }, { withdrawing: true })
  }
  /** Only the inbox's proven-never-dispatched rejection may undo the pre-dispatch reservation.
   * Confirmed/typed/otherwise uncertain outcomes are never cleared by this path. Receipt and outbox update together. */
  retryUndispatchedAutomaticReply(id: string) {
    return this.transaction([id], items => {
      const item = items[0]
      if (!item?.automaticReply || item.status !== 'delivered' || item.confirmation !== 'unconfirmed') return false
      const { confirmation: _confirmation, error: _error, ...rest } = item
      items[0] = { ...rest, status: 'pending', updatedAt: this.now() }
      return true
    })
  }
  /** 414: how a DELIVERED task brief reached the agent (the turn it started, or the turn it landed in), stamped with
   *  its delivery time. Written once, right after `finish`; a receipt that is not a delivered task brief is left alone. */
  noteDelivery(id: string, delivery: Pick<InteractionDelivery, 'mode' | 'atStop'>) {
    return this.transaction([id], items => {
      const i = items.findIndex(x => x.id === id)
      if (i < 0 || !items[i].taskId || items[i].status !== 'delivered' || items[i].delivery) return false
      items[i] = { ...items[i], delivery: { ...delivery, at: items[i].updatedAt } }
      return true
    })
  }
  /** 414: write or remove the "reported, not marked done" note on OPEN receipts. Never a close; a closed receipt is left alone. */
  noteReported(notes: ReadonlyArray<{ id: string; reported?: { at: number; line: string } }>) {
    if (!notes.length) return Promise.resolve([] as string[])
    return this.transaction(notes.map(n => n.id), items => {
      const done: string[] = []
      for (const n of notes) {
        const i = items.findIndex(x => x.id === n.id)
        if (i < 0 || items[i].closed || (!n.reported && !items[i].reported)) continue
        const { reported: _old, ...rest } = items[i]
        items[i] = n.reported ? { ...rest, reported: n.reported } : rest
        done.push(n.id)
      }
      return done
    })
  }
  /** Lane 201: a transcript receipt that arrived after the response went out.
   *  Upgrades only an 'unconfirmed' receipt, and leaves updatedAt (the
   *  delivery time) alone. */
  upgradeConfirmation(id: string, confirmation: 'transcript') {
    return this.transaction([id], items => {
      const item = items.find(i => i.id === id)
      if (!item || item.confirmation !== 'unconfirmed') return false
      items[items.indexOf(item)] = { ...item, confirmation }
      return true
    })
  }
  /** 213: record that hand-offs are finished. The first close wins, so a later signal never rewrites when or why;
   *  an id the file no longer holds is skipped. Returns the ids actually closed. */
  close(decisions: ReadonlyArray<{ id: string; closed: InteractionClose }>) {
    if (!decisions.length) return Promise.resolve([] as string[])
    return this.transaction(decisions.map(d => d.id), items => {
      const done: string[] = []
      for (const d of decisions) {
        const i = items.findIndex(x => x.id === d.id)
        if (i < 0 || items[i].closed) continue
        items[i] = { ...items[i], closed: d.closed }
        done.push(d.id)
      }
      return done
    })
  }
  /** Lane 201: record the acknowledgement verdict. Leaves `status` and
   *  `updatedAt` alone: updatedAt is the delivery time the deadline counts from,
   *  and a delegation the target is working on was delivered, not failed. */
  markAcknowledgement(id: string, acknowledgement: InteractionAcknowledgement) {
    return this.transaction([id], items => {
      const item = items.find(i => i.id === id)
      if (!item) throw new Error('Unknown interaction')
      items[items.indexOf(item)] = { ...item, acknowledgement }
    })
  }
}
let store: InteractionStore | undefined
export function interactions() { return store ??= new InteractionStore(join(app.getPath('userData'), 'agent-interactions.json'), Date.now, getSqlite) }
export async function flushInteractions(): Promise<void> { await store?.settled() }
