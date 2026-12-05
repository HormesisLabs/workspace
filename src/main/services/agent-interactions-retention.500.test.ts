import { expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { InteractionStore } from './agent-interactions'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('prunes expired closed state, orphan fences and closed-pane claims in bounded batches; keeps owed and uncertain text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-retention-')), path = join(dir, 'history.json')
  const now = Date.now(), retention = 30 * 24 * 60 * 60_000
  const store = new InteractionStore(path, () => now)
  let db: Database.Database | undefined
  try {
    for (let i = 0; i < 8; i++) {
      const item = await store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { sessionId: 'worker', title: 'Worker' }, kind: 'message', text: `question ${i}` })
      if (i < 5) await store.finish(item.id, 'failed', 'closed')
    }
    db = new Database(path + '.sqlite')
    const rows = db.prepare('SELECT request_id FROM auto_reply_state ORDER BY rowid').all() as {request_id: string}[]
    db.prepare('UPDATE auto_reply_state SET done=2,captured_text=? WHERE request_id=?').run('uncertain answer retained', rows[5].request_id)
    db.prepare('UPDATE auto_reply_state SET done=1,closed_at=? WHERE request_id=?').run(now + retention + 999, rows[7].request_id)
    db.prepare('UPDATE auto_reply_state SET closed_at=? WHERE request_id=?').run(now + retention + 999, rows[7].request_id) // trigger marks closure first; this is a recent closure at maintenance time
    db.prepare('INSERT INTO auto_reply_fences VALUES (?,?,?)').run(rows[6].request_id, now, 'active fence retained')
    for (let i = 0; i < 5; i++) {
      db.prepare('INSERT INTO auto_reply_fences VALUES (?,?,?)').run('orphan'+i, now, 'orphan')
      await store.saveCodexBrief('closed-pane', 'closed-session', { id: 'claim'+i, text: 'old dispatched', createdAt: now, dispatchedAt: now })
    }
    await store.saveCodexBrief('live-pane', 'live-session', { id: 'live', text: 'keep live claim', createdAt: now, dispatchedAt: now })
    await store.saveCodexBrief('closed-pane', 'closed-session', { id: 'owed', text: 'keep untyped', createdAt: now })
    const count = (table: string) => (db!.prepare(`SELECT count(*) n FROM ${table}`).get() as {n:number}).n
    // Optional invocation proves the base's missing maintenance as retained rows, not an import error.
    await (store as any).pruneReplyHistory?.({ paneIds: ['live-pane'], sessionIds: ['live-session'] }, now + retention + 1000, 2)
    expect(count('auto_reply_state')).toBe(6)
    expect(count('codex_brief_inbox')).toBeGreaterThanOrEqual(5)
    for (let i = 0; i < 12; i++) await (store as any).pruneReplyHistory?.({ paneIds: ['live-pane'], sessionIds: ['live-session'] }, now + retention + 1000, 2)
    expect(count('auto_reply_state')).toBe(3)
    expect(db.prepare('SELECT captured_text FROM auto_reply_state WHERE done=2').get()).toEqual({ captured_text: 'uncertain answer retained' })
    expect(count('auto_reply_fences')).toBe(1)
    expect(db.prepare('SELECT id FROM codex_brief_inbox ORDER BY id').all()).toEqual([{id:'live'}, {id:'owed'}])
    expect((await store.list()).length).toBe(8) // public full receipts/text are not retention caches
  } finally { db?.close(); await store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})
