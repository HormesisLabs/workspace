import type Database from 'better-sqlite3'
import { neverReached, type AgentInteraction } from '../../shared/agent-interactions'
import { redactSecrets } from './secrets/redactor'

export interface ReplyEndpoint { paneId?: string; sessionId?: string }
export interface ReplyTurnInput { from: ReplyEndpoint; text?: string | null; at: number; humanKeyAt?: number; after?: number; handedBefore?: number; handedAfter?: number }
export interface AutoReplyCursor { capturedAt: number; requestId: string }
export interface PendingAutoReply { original: AgentInteraction; text: string; capturedAt: number; replyId?: string }

export function ensureAutoReplySchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS auto_reply_state (
    request_id TEXT PRIMARY KEY, original TEXT NOT NULL,
    source_pane TEXT, source_session TEXT NOT NULL, target_pane TEXT, target_session TEXT NOT NULL,
    handed_at INTEGER, confirmed INTEGER NOT NULL DEFAULT 0, suppressed INTEGER NOT NULL DEFAULT 0,
    captured_at INTEGER, captured_text TEXT, reply_id TEXT, done INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS auto_reply_fences (request_id TEXT PRIMARY KEY, before_turn INTEGER NOT NULL, reason TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS auto_reply_handed ON auto_reply_state(handed_at) WHERE done=0 AND captured_at IS NULL;
  CREATE INDEX IF NOT EXISTS auto_reply_session_handed ON auto_reply_state(target_session,handed_at) WHERE done=0 AND captured_at IS NULL;
  CREATE INDEX IF NOT EXISTS auto_reply_pane_handed ON auto_reply_state(target_pane,handed_at) WHERE done=0 AND captured_at IS NULL;
  CREATE INDEX IF NOT EXISTS auto_reply_target ON auto_reply_state(target_pane, target_session) WHERE done=0;
  CREATE INDEX IF NOT EXISTS auto_reply_target_session ON auto_reply_state(target_session) WHERE done=0;
  CREATE INDEX IF NOT EXISTS auto_reply_receipt ON auto_reply_state(reply_id) WHERE reply_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS auto_reply_ready ON auto_reply_state(captured_at, request_id) WHERE done=0 AND confirmed=1 AND suppressed=0;`)
  if (!(db.pragma('table_info(auto_reply_state)') as { name: string }[]).some(c => c.name === 'closed_at')) db.exec('ALTER TABLE auto_reply_state ADD COLUMN closed_at INTEGER')
  db.exec(`CREATE INDEX IF NOT EXISTS auto_reply_closed_age ON auto_reply_state(closed_at,request_id) WHERE done=1;
    CREATE TRIGGER IF NOT EXISTS auto_reply_close_time AFTER UPDATE OF done ON auto_reply_state
    WHEN NEW.done != OLD.done BEGIN
      UPDATE auto_reply_state SET closed_at=CASE WHEN NEW.done=1 THEN CAST(strftime('%s','now') AS INTEGER)*1000 ELSE NULL END WHERE request_id=NEW.request_id;
    END;
    CREATE TRIGGER IF NOT EXISTS auto_reply_insert_closed AFTER INSERT ON auto_reply_state
    WHEN NEW.done=1 AND NEW.closed_at IS NULL BEGIN
      UPDATE auto_reply_state SET closed_at=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE request_id=NEW.request_id;
    END;`)
}
/** Called inside the receipt INSERT transaction. An automatic reply stays owed until its delivery confirms. */
export function recordReplyBegin(db: Database.Database, item: AgentInteraction): void {
  if (item.automaticReply) {
    if (item.replyTo) db.prepare('UPDATE auto_reply_state SET reply_id=COALESCE(reply_id,?) WHERE request_id=?').run(item.id, item.replyTo)
    return
  }
  // 547: 54 % of three days' automatic replies answered one of these, which ask for nothing.
  if (item.kind === 'reply' || item.noReply) return
  const sourceSession = item.source.sessionId ?? item.source.paneId, targetSession = item.target.sessionId ?? item.target.paneId
  if (!sourceSession || !targetSession || sourceSession === 'external' || same(item.source, item.target)) return
  db.prepare(`INSERT OR IGNORE INTO auto_reply_state
    (request_id,original,source_pane,source_session,target_pane,target_session) VALUES (?,?,?,?,?,?)`)
    .run(item.id, JSON.stringify(item), item.source.paneId ?? null, sourceSession, item.target.paneId ?? null, targetSession)
}

/** Called inside finish/upgradeConfirmation's transaction. Bytes typed are not delivery evidence. */
export function recordReplyFinish(db: Database.Database, item: AgentInteraction): void {
  const confirmed = item.status === 'delivered' && (item.confirmation === 'hook' || item.confirmation === 'transcript')
  if (item.automaticReply) {
    if (confirmed) db.prepare('UPDATE auto_reply_state SET done=1 WHERE reply_id=?').run(item.id)
    // 2 = retained but uncertain: bytes may already have reached the model/composer. Never replay them blindly.
    else if (item.confirmation && ['unconfirmed', 'unsupported', 'left-in-composer', 'mismatch'].includes(item.confirmation)) {
      db.prepare('UPDATE auto_reply_state SET done=2 WHERE reply_id=?').run(item.id)
    } else if (item.status === 'failed' || item.status === 'pending') db.prepare('UPDATE auto_reply_state SET done=0 WHERE reply_id=?').run(item.id)
  } else if (confirmed) {
    db.prepare('UPDATE auto_reply_state SET confirmed=1 WHERE request_id=? AND done=0').run(item.id)
  } else if (neverReached(item.status)) { // 524: a withdrawn request, like a failed one, never reached anyone to answer it
    db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=?').run(item.id)
  }
}

/** A retry of an unconfirmed handover replaces its provisional turn, but never revokes an explicit reply. */
export function noteReplyHandover(db: Database.Database, id: string, at: number): void {
  db.prepare(`DELETE FROM auto_reply_fences WHERE request_id=? AND EXISTS (SELECT 1 FROM auto_reply_state
    WHERE request_id=? AND (confirmed=0 OR handed_at IS NULL) AND done=0)`).run(id, id)
  db.prepare(`UPDATE auto_reply_state SET handed_at=?,captured_at=NULL,captured_text=NULL
    WHERE request_id=? AND (confirmed=0 OR handed_at IS NULL) AND done=0`).run(at, id)
}

function same(a: ReplyEndpoint, b: ReplyEndpoint): boolean {
  return a.paneId && b.paneId ? a.paneId === b.paneId : !!a.sessionId && a.sessionId === b.sessionId
}
interface Row { request_id: string; original: string; captured_at: number; captured_text: string; reply_id: string | null }
// Column names below are fixed source code, never caller input. Stable pane identity wins over a stale PTY id.
const matches = (side: 'source' | 'target') => `(${side}_pane=? OR ((${side}_pane IS NULL OR ? IS NULL) AND ${side}_session=?))`
const endpointArgs = (ref: ReplyEndpoint) => [ref.paneId ?? null, ref.paneId ?? null, ref.sessionId ?? ref.paneId ?? null]

/** Set-based updates: even a pane with a huge backlog materializes no payloads in JavaScript. */
export function noteExplicitReply(db: Database.Database, from: ReplyEndpoint, to: ReplyEndpoint): void {
  db.prepare(`UPDATE auto_reply_state SET suppressed=1 WHERE done=0 AND handed_at IS NOT NULL
    AND captured_at IS NULL AND ${matches('target')} AND ${matches('source')}`)
    .run(...endpointArgs(from), ...endpointArgs(to))
}

/** Only a completed turn is captured. Human keystrokes are drafts, not evidence that an owed reply was cancelled. */
export function captureReplyTurn(db: Database.Database, input: ReplyTurnInput): void {
  const text = redactSecrets(input.text ?? '')
  db.prepare(`UPDATE auto_reply_state SET captured_at=?,captured_text=?,
    done=CASE WHEN suppressed=1 OR ?=1 THEN 1 ELSE 0 END
    WHERE done=0 AND handed_at IS NOT NULL AND handed_at<=? AND (? IS NULL OR handed_at>?) AND (? IS NULL OR handed_at>=?) AND captured_at IS NULL AND NOT EXISTS (SELECT 1 FROM auto_reply_fences f WHERE f.request_id=auto_reply_state.request_id AND ?>=f.before_turn) AND ${matches('target')}`)
    .run(input.at, text, text.trim() ? 0 : 1, input.handedBefore ?? input.at, input.handedAfter ?? null, input.handedAfter ?? null, input.after ?? null, input.after ?? null, input.handedBefore ?? input.at, ...endpointArgs(input.from))
}

/** Bounded reads, never a bounded store. The cursor lets a retry pass move past closed senders. */
export function pendingAutoReplies(db: Database.Database, limit = 200, after?: AutoReplyCursor): PendingAutoReply[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('reply limit must be 1–1000')
  const cursor = after ? ' AND (captured_at>? OR (captured_at=? AND request_id>?))' : ''
  const rows = db.prepare(`SELECT original,captured_text,captured_at,reply_id FROM auto_reply_state
    WHERE done=0 AND confirmed=1 AND suppressed=0 AND captured_at IS NOT NULL${cursor}
    ORDER BY captured_at,request_id LIMIT ?`).all(...(after ? [after.capturedAt, after.capturedAt, after.requestId] : []), limit) as Row[]
  return rows.map(row => ({ original: JSON.parse(row.original) as AgentInteraction, text: row.captured_text,
    capturedAt: row.captured_at, ...(row.reply_id ? { replyId: row.reply_id } : {}) }))
}

export const NO_REPLY_CAPTURED = "no reply captured: the agent's next turn was started by the human"

/** A bounded batch, called repeatedly inside the store transaction before later handovers can be recorded. */
export function closeMissedReplies(db: Database.Database, from: ReplyEndpoint, before?: number): string[] {
  const rows = db.prepare(`SELECT request_id FROM auto_reply_state WHERE done=0 AND suppressed=0
    AND handed_at IS NOT NULL AND (? IS NULL OR handed_at<?) AND captured_at IS NULL AND ${matches('target')} LIMIT 200`)
    .all(before ?? null, before ?? null, ...endpointArgs(from)) as { request_id: string }[]
  const close = db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=?')
  for (const row of rows) close.run(row.request_id)
  return rows.map(row => row.request_id)
}

export interface MissedReplyTurn {
  from: ReplyEndpoint; handedBefore: number; handedAfter?: number; after?: number; reason: string
}
export const NO_TURN_REPLY = "no reply captured: the agent's first turn ended without a final answer"
/** 547: a sender this pane's final text is not for (not up its chain) never gets the text; one who delegated is told this. */
export const UNROUTED_TURN = 'ended a turn without replying to you; it has your message'

/** Same two-sided ownership interval as capture, bounded in memory and atomic with its sender notice. */
export function closeReplyWindow(db: Database.Database, input: MissedReplyTurn, fence = true): string[] {
  // Even a row preceding the read window must never later consume this known unanswered/human turn.
  if (fence) db.prepare(`INSERT INTO auto_reply_fences(request_id,before_turn,reason)
    SELECT request_id,?,? FROM auto_reply_state WHERE done=0 AND captured_at IS NULL
      AND handed_at<=? AND (? IS NULL OR handed_at>?) AND ${matches('target')}
    ON CONFLICT(request_id) DO UPDATE SET before_turn=excluded.before_turn,reason=excluded.reason
      WHERE excluded.before_turn<auto_reply_fences.before_turn`)
    .run(input.handedBefore, input.reason, input.handedBefore, input.handedAfter ?? null, input.handedAfter ?? null, ...endpointArgs(input.from))
  const rows = db.prepare(`SELECT request_id FROM auto_reply_state WHERE done=0 AND suppressed=0 AND captured_at IS NULL
    AND handed_at<=? AND (? IS NULL OR handed_at>?) AND (? IS NULL OR handed_at>=?) AND ${matches('target')} LIMIT 200`)
    .all(input.handedBefore, input.handedAfter ?? null, input.handedAfter ?? null, input.after ?? null, input.after ?? null, ...endpointArgs(input.from)) as { request_id: string }[]
  const close = db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=?')
  for (const row of rows) close.run(row.request_id)
  return rows.map(row => row.request_id)
}

/** 547: the open rows of one turn's window; one pane's, and the caller reads each. */
export function openReplyWindow(db: Database.Database, input: MissedReplyTurn): string[] {
  const rows = db.prepare(`SELECT request_id FROM auto_reply_state WHERE done=0 AND suppressed=0 AND captured_at IS NULL
    AND handed_at<=? AND (? IS NULL OR handed_at>?) AND (? IS NULL OR handed_at>=?) AND ${matches('target')}`)
    .all(input.handedBefore, input.handedAfter ?? null, input.handedAfter ?? null, input.after ?? null, input.after ?? null, ...endpointArgs(input.from)) as { request_id: string }[]
  return rows.map(row => row.request_id)
}
export function closeReply(db: Database.Database, id: string): void {
  db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=?').run(id)
}

/** A wider later read can resolve a previously fenced interval, even after restart/latch changes. */
export function closeFencedReplies(db: Database.Database, input: ReplyTurnInput): { id: string; reason: string }[] {
  const rows = db.prepare(`SELECT request_id AS id,reason FROM auto_reply_state s JOIN auto_reply_fences f USING(request_id)
    WHERE done=0 AND suppressed=0 AND captured_at IS NULL AND handed_at<=? AND (? IS NULL OR handed_at>?)
      AND (? IS NULL OR handed_at>=?) AND ?>=before_turn AND ${matches('target')} LIMIT 200`)
    .all(input.handedBefore ?? input.at, input.handedAfter ?? null, input.handedAfter ?? null, input.after ?? null, input.after ?? null,
      input.handedBefore ?? input.at, ...endpointArgs(input.from)) as { id: string; reason: string }[]
  const close = db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id=?')
  for (const row of rows) close.run(row.id)
  return rows
}

export interface CodexReplyObservation {
  from: ReplyEndpoint; after?: number
  windows: { start: number; previous?: number; at?: number; text?: string; reason?: string }[]
}
/** One indexed batch per changed rollout, not one transaction/full-table plan per historical start. */
export function captureCodexReplyTurns(db: Database.Database, input: CodexReplyObservation,
  closed: (rows: { id: string; reason: string }[]) => void = () => {}): void {
  const windows = JSON.stringify(input.windows.map(w => ({ ...w, ...(w.text != null ? { text: redactSecrets(w.text) } : {}) })))
  const position = `s.handed_at<=json_extract(w.value,'$.start') AND
    (json_extract(w.value,'$.previous') IS NULL OR s.handed_at>json_extract(w.value,'$.previous'))`
  const target = `(s.target_pane=? OR ((s.target_pane IS NULL OR ? IS NULL) AND s.target_session=?))`
  const fences = db.prepare(`INSERT INTO auto_reply_fences(request_id,before_turn,reason)
    SELECT s.request_id,json_extract(w.value,'$.start'),json_extract(w.value,'$.reason')
    FROM json_each(?) w JOIN auto_reply_state s ON ${position}
    WHERE s.done=0 AND s.captured_at IS NULL AND ${target} AND json_extract(w.value,'$.reason') IS NOT NULL
    ON CONFLICT(request_id) DO UPDATE SET before_turn=excluded.before_turn,reason=excluded.reason
      WHERE excluded.before_turn<auto_reply_fences.before_turn`)
  const capture = db.prepare(`UPDATE auto_reply_state AS s SET captured_at=json_extract(w.value,'$.at'),
    captured_text=json_extract(w.value,'$.text'),done=CASE WHEN suppressed=1 OR length(trim(json_extract(w.value,'$.text')))=0 THEN 1 ELSE 0 END
    FROM json_each(?) w WHERE s.done=0 AND s.captured_at IS NULL AND ${position} AND ${target}
    AND (? IS NULL OR s.handed_at>=?) AND json_extract(w.value,'$.text') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM auto_reply_fences f WHERE f.request_id=s.request_id AND json_extract(w.value,'$.start')>=f.before_turn)`)
  const missed = db.prepare(`SELECT s.request_id AS id,f.reason FROM json_each(?) w
    JOIN auto_reply_state s ON ${position} JOIN auto_reply_fences f ON f.request_id=s.request_id
    WHERE s.done=0 AND s.suppressed=0 AND s.captured_at IS NULL AND ${target}
    AND (? IS NULL OR s.handed_at>=?) AND json_extract(w.value,'$.start')>=f.before_turn LIMIT 200`)
  const finish = db.prepare('UPDATE auto_reply_state SET done=1 WHERE request_id IN (SELECT json_extract(value,\'$.id\') FROM json_each(?))')
  const args = endpointArgs(input.from)
  fences.run(windows, ...args)
  capture.run(windows, ...args, input.after ?? null, input.after ?? null)
  for (;;) {
    const rows = missed.all(windows, ...args, input.after ?? null, input.after ?? null) as { id: string; reason: string }[]
    if (!rows.length) break
    finish.run(JSON.stringify(rows)); closed(rows)
    if (rows.length < 200) break
  }
}
