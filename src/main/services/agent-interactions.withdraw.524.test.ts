/** 524: the interaction store's side of a withdrawal (sqlite pool: `src/test/sqlite-pool.ts` sqliteTests). */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import Database from 'better-sqlite3'
import { InteractionStore, isWithdrawn } from './agent-interactions'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })
const source = { sessionId: 's-lead', paneId: 'p-lead', projectId: 'hw', title: 'Lead' }
const target = { sessionId: 's-node', paneId: 'p-node', projectId: 'bb', title: 'Node' }

it('524: the store records it once: pending → withdrawn with who and why; a settled receipt never changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-524-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'history.json'))
  const a = await store.begin({ source, target, text: 'Stale brief', kind: 'message' })
  expect(store.isWithdrawnSync(a.id)).toBe(false)
  await store.finish(a.id, 'withdrawn', undefined, undefined, 'sender') // the delivery's own settle, first
  expect(store.isWithdrawnSync(a.id)).toBe(true)
  expect(store.isWithdrawnSync('missing')).toBeUndefined()
  expect(await store.withdraw(a.id, 'sender', 'superseded by r2')).toBe(true) // the route adds its reason
  expect(await store.get(a.id)).toMatchObject({ status: 'withdrawn', withdrawn: { by: 'sender', reason: 'superseded by r2' } })
  const b = await store.begin({ source, target, text: 'Delivered', kind: 'message' })
  await store.finish(b.id, 'delivered', undefined, 'transcript')
  expect(await store.withdraw(b.id, 'sender')).toBe(false)
  expect((await store.get(b.id))?.status).toBe('delivered')
})

it('524: a withdrawn request owes no automatic reply: its auto-reply row closes, as a failed one does (else it lingers open)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-524-')); dirs.push(dir)
  const path = join(dir, 'history.json'), store = new InteractionStore(path)
  const asked = await store.begin({ source, target, text: 'Question', kind: 'message' })
  const failed = await store.begin({ source, target, text: 'Question', kind: 'message' })
  await store.withdraw(asked.id, 'sender')
  await store.finish(failed.id, 'failed', 'closed')
  const db = new Database(path + '.sqlite')
  try {
    const done = (id: string) => (db.prepare('SELECT done FROM auto_reply_state WHERE request_id=?').get(id) as { done: number } | undefined)?.done
    expect([done(asked.id), done(failed.id)]).toEqual([1, 1])
  } finally { db.close() }
})

it('RC327 R1: a withdrawn receipt is terminal: every finish and settle path leaves it unchanged, and raises no failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-524-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'history.json'))
  const a = await store.begin({ source, target, text: 'Cancelled brief', kind: 'delegation' })
  expect(await store.withdraw(a.id, 'sender', 'superseded')).toBe(true)
  const withdrawn = await store.get(a.id)
  expect(await store.finish(a.id, 'failed', 'SQLITE_IOERR — not delivered')).toBe(false) // the late rejection callback
  expect(await store.finish(a.id, 'delivered', undefined, 'transcript')).toBe(false)
  await store.upgradeConfirmation(a.id, 'transcript')
  await store.noteDelivery(a.id, { mode: 'turn-start' })
  await store.noteReported([{ id: a.id, reported: { at: 5, line: 'done' } }])
  await store.close([{ id: a.id, closed: { at: 6, by: 'delivered' } }])
  await store.markAcknowledgement(a.id, { state: 'unacknowledged', at: 7 })
  await store.retryUndispatchedAutomaticReply(a.id)
  await store.expireOrphans(Date.now() + 60_000)
  expect(await store.finish(a.id, 'withdrawn', undefined, undefined, 'workspace')).toBe(true) // the cancellation stands
  expect(await store.withdraw(a.id, 'human', 'another reason')).toBe(true)
  expect(await store.get(a.id)).toEqual(withdrawn) // status, marker (by its sender, its first reason) and updatedAt
  expect((await store.notices()).filter(n => n.interactionId === a.id)).toEqual([])
  expect(isWithdrawn({ status: 'failed', withdrawn: { at: 1, by: 'sender' } })).toBe(true) // an older build's overwrite still counts
})
