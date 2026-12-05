/** Maintenance only: bounded keyset scans, never the five-second rollout/typing path. */
import type Database from 'better-sqlite3'
export const AUTO_REPLY_RETENTION_MS = 30 * 24 * 60 * 60_000
export const AUTO_REPLY_PRUNE_BATCH = 200
export interface ReplyPruneCursor { claimSeq: number; fenceId: string }
export interface RetainedPanes { paneIds: string[]; sessionIds: string[] }

export function pruneReplyHistory(db: Database.Database, live: RetainedPanes, now: number, cursor: ReplyPruneCursor, limit = AUTO_REPLY_PRUNE_BATCH): ReplyPruneCursor {
  const batch = Math.max(1, Math.min(AUTO_REPLY_PRUNE_BATCH, Math.floor(limit)))
  const cutoff = now - AUTO_REPLY_RETENTION_MS
  // Migration of legacy closed rows is also bounded. Unknown closure time gets a full retention window.
  db.prepare(`UPDATE auto_reply_state SET closed_at=? WHERE request_id IN
    (SELECT request_id FROM auto_reply_state WHERE done=1 AND closed_at IS NULL LIMIT ?)`).run(now, batch)
  const expired = db.prepare('SELECT request_id FROM auto_reply_state WHERE done=1 AND closed_at<? ORDER BY closed_at,request_id LIMIT ?').all(cutoff, batch) as {request_id: string}[]
  const ids = JSON.stringify(expired.map(r => r.request_id))
  db.prepare('DELETE FROM auto_reply_fences WHERE request_id IN (SELECT value FROM json_each(?))').run(ids)
  db.prepare('DELETE FROM auto_reply_state WHERE request_id IN (SELECT value FROM json_each(?))').run(ids)
  // Scan at most one page, even when every old fence is still required by an owed row.
  const fences = db.prepare(`SELECT f.request_id,f.before_turn,EXISTS(SELECT 1 FROM auto_reply_state s WHERE s.request_id=f.request_id) AS needed
    FROM auto_reply_fences f WHERE f.request_id>? ORDER BY f.request_id LIMIT ?`).all(cursor.fenceId, batch) as {request_id: string; before_turn: number; needed: number}[]
  db.prepare('DELETE FROM auto_reply_fences WHERE request_id IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify(fences.filter(f => !f.needed && f.before_turn < cutoff).map(f => f.request_id)))
  const claims = db.prepare('SELECT seq,id,pane_id,session_id,dispatched_at FROM codex_brief_inbox WHERE seq>? ORDER BY seq LIMIT ?')
    .all(cursor.claimSeq, batch) as {seq:number; id:string; pane_id:string|null; session_id:string; dispatched_at:number|null}[]
  const panes = new Set(live.paneIds), sessions = new Set(live.sessionIds)
  const gone = claims.filter(c => c.dispatched_at != null && c.dispatched_at < cutoff && !(c.pane_id ? panes.has(c.pane_id) : sessions.has(c.session_id)))
  db.prepare('DELETE FROM codex_brief_inbox WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(gone.map(c => c.id)))
  return { claimSeq: claims.length === batch ? claims[claims.length - 1].seq : 0, fenceId: fences.length === batch ? fences[fences.length - 1].request_id : '' }
}
