import type Database from 'better-sqlite3'
import type { SerialInboxItem } from './draft-inbox'

export interface SavedCodexBrief { seq: number; paneId?: string; sessionId: string; item: SerialInboxItem }
export function ensureCodexInboxSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS codex_brief_inbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, pane_id TEXT, session_id TEXT NOT NULL,
    interaction_id TEXT, dispatched_at INTEGER, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS codex_brief_pane ON codex_brief_inbox(pane_id,seq);
    CREATE INDEX IF NOT EXISTS codex_brief_session ON codex_brief_inbox(session_id,seq);
    CREATE INDEX IF NOT EXISTS codex_brief_receipt ON codex_brief_inbox(interaction_id,dispatched_at);`)
}
export function saveCodexBrief(db: Database.Database, paneId: string | undefined, sessionId: string, item: SerialInboxItem): void {
  db.prepare(`INSERT INTO codex_brief_inbox(id,pane_id,session_id,interaction_id,dispatched_at,payload) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET pane_id=excluded.pane_id,session_id=excluded.session_id,
      dispatched_at=excluded.dispatched_at,payload=excluded.payload`)
    .run(item.id, paneId ?? null, sessionId, item.interactionId ?? null, item.dispatchedAt ?? null, JSON.stringify(item))
}
export function pendingCodexBriefs(db: Database.Database, after = 0, target?: { paneId?: string; sessionId: string }): SavedCodexBrief[] {
  const where = target ? ' AND (pane_id=? OR (pane_id IS NULL AND session_id=?))' : ''
  const rows = db.prepare(`SELECT seq,pane_id,session_id,payload FROM codex_brief_inbox WHERE seq>?${where} ORDER BY seq LIMIT 200`).all(after, ...(target ? [target.paneId ?? null, target.sessionId] : [])) as {seq: number; pane_id: string | null; session_id: string; payload: string}[]
  return rows.map(row => ({ seq: row.seq, paneId: row.pane_id ?? undefined, sessionId: row.session_id, item: JSON.parse(row.payload) }))
}
