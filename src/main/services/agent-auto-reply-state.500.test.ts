import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { ensureAutoReplySchema, recordReplyBegin, recordReplyFinish, noteReplyHandover, noteExplicitReply, captureReplyTurn, pendingAutoReplies } from './agent-auto-reply-state'

const worker = { paneId: 'worker', sessionId: 'worker-old', title: 'Worker' }
const sender = { paneId: 'sender', sessionId: 'sender-old', title: 'Sender' }
let db: Database.Database, dir: string, path: string
const item = (id = 'request', extra: Partial<AgentInteraction> = {}): AgentInteraction => ({ id, source: sender, target: worker, at: 1, updatedAt: 1, kind: 'message', status: 'pending', text: 'Question', truncated: false, ...extra })
const begin = (i = item()) => db.transaction(() => recordReplyBegin(db, i))()
const finish = (i = item(), status: AgentInteraction['status'] = 'delivered') => db.transaction(() => recordReplyFinish(db, { ...i, status, confirmation: 'hook' }))()
const end = (text = 'Final answer', at = 20) => db.transaction(() => captureReplyTurn(db, { from: worker, text, at }))()
// The cases test transactions and reopening, not crash durability. A full fsync per commit made the paging case
// take about 12 s on an ext4 disk (34 ms on tmpfs), near the 15 s budget, so it timed out under load.
const open = (file: string) => { const d = new Database(file); d.pragma('synchronous = OFF'); return d }
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-500-sql-')); path = join(dir, 'interactions.sqlite'); db = open(path); ensureAutoReplySchema(db) })
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

it.each(['message', 'delegation', 'review'] as const)('captures one answer for an ordinary %s and retains it after reopening', kind => {
  const original = item('request', { kind }); begin(original); noteReplyHandover(db, original.id, 10); finish(original); end()
  db.close(); db = open(path); ensureAutoReplySchema(db)
  end('Later answer', 30)
  expect(pendingAutoReplies(db)).toEqual([{ original, text: 'Final answer', capturedAt: 20 }])
})
it('holds a fast answer until finish confirms delivery, atomically with the receipt transaction', () => {
  begin(); noteReplyHandover(db, 'request', 10); end()
  expect(pendingAutoReplies(db)).toEqual([])
  expect(() => db.transaction(() => { recordReplyFinish(db, { ...item(), status: 'delivered', confirmation: 'hook' }); throw new Error('crash') })()).toThrow('crash')
  expect(pendingAutoReplies(db)).toEqual([])
  finish()
  expect(pendingAutoReplies(db)[0]?.text).toBe('Final answer')
})
it('an explicit reply suppresses only its sender, across restart', () => {
  const other = item('other', { source: { ...sender, paneId: 'other', sessionId: 'other' } })
  begin(); begin(other); noteReplyHandover(db, 'request', 10); noteReplyHandover(db, 'other', 10)
  noteExplicitReply(db, { paneId: 'worker', sessionId: 'worker-new' }, { paneId: 'sender', sessionId: 'sender-new' })
  db.close(); db = open(path)
  finish(); finish(other); end()
  expect(pendingAutoReplies(db).map(x => x.original.id)).toEqual(['other'])
})
it('an automatic reply cannot create a loop; sender-gone keeps the same captured answer ready', () => {
  begin(); noteReplyHandover(db, 'request', 10); finish(); end()
  const reply = item('automatic', { source: worker, target: sender, kind: 'reply', automaticReply: true, replyTo: 'request' })
  begin(reply)
  expect(pendingAutoReplies(db)).toEqual([{ original: item(), text: 'Final answer', capturedAt: 20, replyId: 'automatic' }])
  noteReplyHandover(db, 'automatic', 25); finish(reply); captureReplyTurn(db, { from: sender, text: 'No loop', at: 30 })
  expect(pendingAutoReplies(db)).toEqual([])
})
it('a failed outgoing reply remains retryable; only confirmed delivery completes it', () => {
  begin(); noteReplyHandover(db, 'request', 10); finish(); end()
  const reply = item('automatic', { source: worker, target: sender, kind: 'reply', automaticReply: true, replyTo: 'request' })
  begin(reply); finish(reply, 'failed')
  expect(pendingAutoReplies(db)[0]?.replyId).toBe('automatic')
  recordReplyFinish(db, { ...reply, status: 'delivered', confirmation: 'unconfirmed' })
  expect(pendingAutoReplies(db)).toHaveLength(0) // uncertain typing must never be replayed blindly
  expect(db.prepare('SELECT captured_text FROM auto_reply_state WHERE request_id=?').get('request')).toEqual({ captured_text: 'Final answer' })
  finish(reply)
  db.close(); db = open(path)
  expect(pendingAutoReplies(db)).toEqual([])
})
it('a message handed after capture waits for its answer; later human keystrokes do not cancel it', () => {
  begin(); end('Old turn', 10); noteReplyHandover(db, 'request', 10); finish()
  expect(pendingAutoReplies(db)).toEqual([])
  end('Right answer', 20)
  expect(pendingAutoReplies(db)[0]?.text).toBe('Right answer')
  const next = item('human'); begin(next); noteReplyHandover(db, 'human', 30); finish(next)
  captureReplyTurn(db, { from: worker, text: 'Human answer', at: 40, humanKeyAt: 35 })
  expect(pendingAutoReplies(db).map(x => x.original.id)).toEqual(['request', 'human'])
})
it('begin and reply-state insertion rollback together', () => {
  expect(() => db.transaction(() => { recordReplyBegin(db, item()); throw new Error('rollback') })()).toThrow('rollback')
  expect(db.prepare('SELECT count(*) AS n FROM auto_reply_state').get()).toEqual({ n: 0 })
  begin(); noteReplyHandover(db, 'request', 10); finish(); end()
  expect(pendingAutoReplies(db)).toHaveLength(1)
})
it('keeps the full captured answer and pages past absent senders', () => {
  const full = 'answer'.repeat(5000)
  for (let n = 0; n < 205; n++) { const i = item(`r-${String(n).padStart(3, '0')}`); begin(i); noteReplyHandover(db, i.id, 10); finish(i) }
  end(full)
  const first = pendingAutoReplies(db)
  expect(first).toHaveLength(200)
  expect(first[0].text).toBe(full)
  const last = first[first.length - 1]
  expect(pendingAutoReplies(db, 200, { capturedAt: last.capturedAt, requestId: last.original.id }).map(x => x.original.id))
    .toEqual(['r-200', 'r-201', 'r-202', 'r-203', 'r-204'])
})
it('supports legacy endpoints with a pane id but no session', () => {
  const original = item('legacy', { source: { paneId: 'sender', title: 'Sender' } as AgentInteraction['source'], target: { paneId: 'worker', title: 'Worker' } as AgentInteraction['target'] })
  begin(original); noteReplyHandover(db, original.id, 10); finish(original); end()
  expect(pendingAutoReplies(db)[0]?.original).toEqual(original)
})
