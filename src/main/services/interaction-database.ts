import Database from 'better-sqlite3'
import { createReadStream, existsSync, mkdirSync } from 'fs'
import { readFile, rename } from 'fs/promises'
import { dirname } from 'path'
import { createInterface } from 'readline'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { ensureCodexInboxSchema } from './codex-inbox-state'
import { ensureRetainedInboxSchema } from './retained-inbox-state'
import { ensureAutoReplySchema } from './agent-auto-reply-state'

export function interactionSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  db.pragma('foreign_keys = ON')
  // A successful receipt/notice commit must survive loss of power, not only process death.
  db.pragma('synchronous = FULL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS interactions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      task_id TEXT, kind TEXT NOT NULL, source_key TEXT NOT NULL, target_key TEXT NOT NULL,
      status TEXT NOT NULL, at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      reply_to TEXT, closed INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      normalized_text TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS interactions_status ON interactions(status, at);
    CREATE INDEX IF NOT EXISTS interactions_status_page ON interactions(status, seq);
    CREATE INDEX IF NOT EXISTS interactions_target ON interactions(target_key, seq);
    CREATE INDEX IF NOT EXISTS interactions_task ON interactions(task_id, seq);
    CREATE INDEX IF NOT EXISTS interactions_archive_page ON interactions(archived, seq);
    CREATE INDEX IF NOT EXISTS interactions_at ON interactions(at);
    CREATE INDEX IF NOT EXISTS interactions_updated ON interactions(updated_at);
    CREATE INDEX IF NOT EXISTS interactions_reply ON interactions(reply_to, status);
    CREATE UNIQUE INDEX IF NOT EXISTS interactions_automatic_reply ON interactions(reply_to)
      WHERE json_extract(payload, '$.automaticReply') = 1;
    CREATE INDEX IF NOT EXISTS interactions_unconfirmed_auto ON interactions(at)
      WHERE status='delivered' AND json_extract(payload, '$.automaticReply')=1 AND json_extract(payload, '$.confirmation')='unconfirmed';
    CREATE INDEX IF NOT EXISTS interactions_open_review_targets ON interactions(target_key)
      WHERE kind='review' AND closed=0 AND status NOT IN ('failed','withdrawn');
    CREATE INDEX IF NOT EXISTS interactions_retry ON interactions(source_key, target_key, kind, normalized_text);
    CREATE TABLE IF NOT EXISTS interaction_notices (
      interaction_id TEXT PRIMARY KEY REFERENCES interactions(id),
      payload TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1, uncertain INTEGER NOT NULL DEFAULT 0, acknowledged_at INTEGER,
      created_at INTEGER NOT NULL, sender_delivered_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS interaction_notices_retry ON interaction_notices(sender_delivered_at, next_attempt_at, interaction_id);
    CREATE TABLE IF NOT EXISTS interaction_imported (id TEXT PRIMARY KEY REFERENCES interactions(id));
    CREATE TABLE IF NOT EXISTS interaction_migrations (path TEXT PRIMARY KEY, completed_at INTEGER NOT NULL);
  `)
  if (!(db.pragma('table_info(interaction_notices)') as { name: string }[]).some(c => c.name === 'acknowledged_at')) db.exec('ALTER TABLE interaction_notices ADD COLUMN acknowledged_at INTEGER')
  db.exec(`CREATE INDEX IF NOT EXISTS interaction_notices_active ON interaction_notices(acknowledged_at, interaction_id);
    CREATE INDEX IF NOT EXISTS interaction_notices_due ON interaction_notices(acknowledged_at, sender_delivered_at, next_attempt_at, interaction_id);`)
  ensureAutoReplySchema(db)
  ensureCodexInboxSchema(db)
  ensureRetainedInboxSchema(db)
}

export const endpointKey = (a: AgentInteraction['source']) => a.paneId ?? a.sessionId ?? ''
export const normalizedText = (text: string) => text.replace(/\s+/g, ' ').trim()
/** 607: how many row writes this connection has made to the interactions table. saveInteraction is the table's only
 *  writer (`interactions-writer.guard.test.ts`), so a reader that saw the same count has nothing new to read
 *  (`InteractionStore.historySince`). Counted before the write: a write that fails costs one extra read, never a stale one. */
const interactionWriteCounts = new WeakMap<Database.Database, number>()
export const interactionWrites = (db: Database.Database): number => interactionWriteCounts.get(db) ?? 0

/** 632: which rows those writes named, oldest first: `ids[n]` is write number `base + n + 1`. A reader that kept a read
 *  at count `c` re-reads only the ids written after it instead of scanning the table (`historySince`). Bounded: past
 *  INTERACTION_WRITE_LOG_MAX the oldest half is dropped, and a reader further back than the log scans once. */
export const INTERACTION_WRITE_LOG_MAX = 4096
const interactionWriteLogs = new WeakMap<Database.Database, { base: number; ids: string[] }>()
/** 632: the distinct ids written on this connection after write number `from`; undefined when the log does not reach
 *  back that far (the caller must read the table). A logged id whose write failed or rolled back is re-read unchanged. */
export function interactionIdsWrittenSince(db: Database.Database, from: number): string[] | undefined {
  const count = interactionWrites(db)
  if (from === count) return []
  const log = interactionWriteLogs.get(db)
  if (!log || from < log.base || from > count) return undefined
  return [...new Set(log.ids.slice(from - log.base))]
}

export function saveInteraction(db: Database.Database, item: AgentInteraction, archived = false): void {
  const count = interactionWrites(db)
  interactionWriteCounts.set(db, count + 1)
  let log = interactionWriteLogs.get(db)
  if (!log) interactionWriteLogs.set(db, log = { base: count, ids: [] })
  log.ids.push(item.id)
  if (log.ids.length > INTERACTION_WRITE_LOG_MAX) {
    const drop = log.ids.length >> 1
    log.ids.splice(0, drop)
    log.base += drop
  }
  db.prepare(`INSERT INTO interactions
    (id, task_id, kind, source_key, target_key, status, at, updated_at, reply_to, closed, archived, normalized_text, payload)
    VALUES (@id,@task,@kind,@source,@target,@status,@at,@updated,@reply,@closed,@archived,@normalized,@payload)
    ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id, kind=excluded.kind, source_key=excluded.source_key,
      target_key=excluded.target_key, status=excluded.status, at=excluded.at, updated_at=excluded.updated_at,
      reply_to=excluded.reply_to, closed=excluded.closed, normalized_text=excluded.normalized_text, payload=excluded.payload
  `).run({ id: item.id, task: item.taskId ?? null, kind: item.kind ?? 'message', source: endpointKey(item.source), target: endpointKey(item.target),
    status: item.status, at: item.at, updated: item.updatedAt ?? item.at, reply: item.replyTo ?? null, closed: +!!item.closed,
    archived: +archived, normalized: normalizedText(item.text), payload: JSON.stringify(item) })
}

export function openInteractionDatabase(path: string): Database.Database {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  interactionSchema(db)
  return db
}

/** Batches are replayable until the completion marker commits. No app writer runs until import completes.
 * The old files are retained byte-for-byte. A crash before/after the marker or either rename is safe. */
const migrations = new Map<string, Promise<void>>()
export function migrateInteractions(db: Database.Database, path: string, archivePath: string): Promise<void> {
  const key = `${db.name}\0${path}`
  const work = (migrations.get(key) ?? Promise.resolve()).catch(() => {}).then(() => importInteractions(db, path, archivePath))
  migrations.set(key, work)
  return work.finally(() => { if (migrations.get(key) === work) migrations.delete(key) })
}
async function importInteractions(db: Database.Database, path: string, archivePath: string): Promise<void> {
  if (!db.prepare('SELECT 1 FROM interaction_migrations WHERE path=?').get(path)) {
    const importBatch = db.transaction((items: AgentInteraction[], archived: boolean) => {
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || typeof item.text !== 'string' || !item.source || !item.target || !Number.isFinite(item.at)) throw new Error(`Invalid interaction in ${path}`)
        const previous = db.prepare('SELECT updated_at, status FROM interactions WHERE id=?').get(item.id) as { updated_at: number; status: string } | undefined
        const updated = item.updatedAt ?? item.at
        // Newest wins. On equal timestamps a terminal outcome beats pending; live wins other ties.
        if (previous && (previous.updated_at > updated || (previous.updated_at === updated && previous.status !== 'pending' && item.status === 'pending'))) continue
        saveInteraction(db, item, archived)
        db.prepare('INSERT OR IGNORE INTO interaction_imported(id) VALUES (?)').run(item.id)
      }
    })
    if (existsSync(archivePath)) {
      const lines = createInterface({ input: createReadStream(archivePath), crlfDelay: Infinity })
      let batch: AgentInteraction[] = []
      let malformed = 0
      for await (const line of lines) {
        if (!line.trim()) continue
        let item: AgentInteraction
        try { item = JSON.parse(line) } catch { malformed++; continue }
        batch.push(item)
        if (batch.length === 100) { importBatch(batch, true); batch = [] }
      }
      if (batch.length) importBatch(batch, true)
      if (malformed) console.warn(`[interactions] ${archivePath}: ${malformed} torn/invalid lines retained in original file`)
    }
    if (existsSync(path)) {
      const data = JSON.parse(await readFile(path, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.items)) throw new Error(`Invalid interaction history: ${path}`)
      for (let i = 0; i < data.items.length; i += 100) {
        importBatch(data.items.slice(i, i + 100), false)
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    db.prepare('INSERT OR IGNORE INTO interaction_migrations VALUES (?,?)').run(path, Date.now())
  }
  for (const original of [path, archivePath]) {
    // Never overwrite an earlier backup, even if an older application recreated the source file.
    if (existsSync(original) && !existsSync(original + '.migrated')) {
      try { await rename(original, original + '.migrated') }
      catch (e) { console.warn(`[interactions] committed migration; original retained at ${original}: ${String(e)}`) }
    }
  }
}
