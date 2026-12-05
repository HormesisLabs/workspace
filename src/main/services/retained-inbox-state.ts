import type Database from 'better-sqlite3'
import type { BriefSender } from './brief-cover'

/**
 * 532 item 4: a message still waiting in a pane's inbox when Workspace quits is kept here, keyed by the pane (its PTY
 * session id changes at every restart), and delivered to that pane after the restart. Only messages with a receipt
 * (an interaction id) and never dispatched: nothing here was typed or handed to a hook. Codex briefs keep their own
 * journal (codex-inbox-state.ts).
 */
export interface RetainedInboxItem {
  id: string; text: string; createdAt: number; interactionId: string
  source?: string; sender?: BriefSender; replaceKey?: string
  /** 669 r2: a run handed it to the receiver at this time (`typed`: pasted with its Enter about to follow; `hook`: given to
   *  the agent's hook) and had not recorded the receipt yet. The next start reads the conversation since then before it
   *  ever sends it again (`RetainedInbox`). Absent: never handed over, or known not to have reached a turn. */
  handedAt?: number
  handedVia?: 'typed' | 'hook'
}
export interface SavedRetained { seq: number; paneId?: string; sessionId: string; retainedAt: number; item: RetainedInboxItem }

export function ensureRetainedInboxSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS retained_inbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, pane_id TEXT, session_id TEXT NOT NULL,
    interaction_id TEXT NOT NULL, retained_at INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS retained_inbox_pane ON retained_inbox(pane_id,seq);
    CREATE INDEX IF NOT EXISTS retained_inbox_receipt ON retained_inbox(interaction_id);`)
}
/** One row per message (its id) AND per receipt (532 R1): a newer copy of the same interaction replaces any older row in
 *  the same transaction, so the replacement is durable before the old copy goes. */
export function saveRetained(db: Database.Database, paneId: string | undefined, sessionId: string, item: RetainedInboxItem, at: number): void {
  db.transaction(() => {
    db.prepare(`INSERT INTO retained_inbox(id,pane_id,session_id,interaction_id,retained_at,payload) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET pane_id=excluded.pane_id,session_id=excluded.session_id,retained_at=excluded.retained_at,payload=excluded.payload`)
      .run(item.id, paneId ?? null, sessionId, item.interactionId, at, JSON.stringify(item))
    db.prepare('DELETE FROM retained_inbox WHERE interaction_id=? AND id<>?').run(item.interactionId, item.id)
  })()
}
export function listRetained(db: Database.Database, after = 0): SavedRetained[] {
  const rows = db.prepare('SELECT seq,pane_id,session_id,retained_at,payload FROM retained_inbox WHERE seq>? ORDER BY seq LIMIT 200').all(after) as
    { seq: number; pane_id: string | null; session_id: string; retained_at: number; payload: string }[]
  return rows.map(row => ({ seq: row.seq, paneId: row.pane_id ?? undefined, sessionId: row.session_id, retainedAt: row.retained_at, item: JSON.parse(row.payload) }))
}
export function removeRetained(db: Database.Database, id: string): void {
  db.prepare('DELETE FROM retained_inbox WHERE id=?').run(id)
}
