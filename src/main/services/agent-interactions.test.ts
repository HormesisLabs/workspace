import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })
const source = { sessionId: 's1', paneId: 'p1', projectId: 'workspace', title: 'Workspace lead' }
const target = { sessionId: 's2', paneId: 'p2', projectId: 'birdbite', title: 'BirdBite lead' }
it('persists cross-project delivery and links an explicit reply across restored PTY identities', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const path = join(dir, 'history.json'), store = new InteractionStore(path)
  const request = await store.begin({ source, target, text: 'Review the fix', kind: 'review' })
  await store.finish(request.id, 'delivered')
  const restored = new InteractionStore(path)
  const reply = await restored.begin({ source: { ...target, sessionId: 'new2' }, target: { ...source, sessionId: 'new1' }, kind: 'reply', replyTo: request.id, text: 'Found a bug' })
  await restored.finish(reply.id, 'delivered')
  expect(await restored.list()).toEqual([expect.objectContaining({ id: request.id, status: 'delivered' }), expect.objectContaining({ replyTo: request.id, status: 'delivered' })])
  await expect(restored.begin({ source, target, kind: 'reply', replyTo: request.id, text: 'Wrong direction' })).rejects.toThrow('Reply must link')
})
it('retains pending/failed receipts and serializes concurrent appends without loss', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const path = join(dir, 'history.json'), store = new InteractionStore(path)
  const rows = await Promise.all(Array.from({ length: 12 }, (_, i) => store.begin({ source, target, kind: 'message', text: String(i) })))
  await store.finish(rows[0].id, 'failed', 'Agent not ready')
  const restored = await new InteractionStore(path).list()
  expect(restored).toHaveLength(12)
  expect(restored[0]).toMatchObject({ status: 'failed', error: 'Agent not ready' })
  expect(restored[1].status).toBe('pending')
})
it('records the queueInput receipt so Workspace Health can tell unconfirmed from confirmed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const path = join(dir, 'history.json'), store = new InteractionStore(path)
  const a = await store.begin({ source, target, kind: 'delegation', text: 'Build it' })
  const b = await store.begin({ source, target, kind: 'message', text: 'ping' })
  await store.finish(a.id, 'delivered', undefined, 'unconfirmed')
  await store.finish(b.id, 'delivered')
  const [ra, rb] = await new InteractionStore(path).list()
  expect(ra).toMatchObject({ status: 'delivered', confirmation: 'unconfirmed' })
  expect(rb.confirmation).toBeUndefined()
})

it('lane 201: an acknowledgement verdict never touches delivery status or the delivery time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'history.json'))
  const row = await store.begin({ source, target, kind: 'delegation', text: 'Do the thing' })
  await store.finish(row.id, 'delivered', undefined, 'unconfirmed')
  const [delivered] = await store.list()
  await store.markAcknowledgement(row.id, { state: 'unacknowledged', at: 1, evidence: 'silent' })
  const [flagged] = await store.list()
  expect(flagged).toMatchObject({ status: 'delivered', updatedAt: delivered.updatedAt, acknowledgement: { state: 'unacknowledged' } })
  await store.markAcknowledgement(row.id, { state: 'acknowledged', at: 2, evidence: 'agent output' })
  expect((await store.list())[0]).toMatchObject({ status: 'delivered', updatedAt: delivered.updatedAt, acknowledgement: { state: 'acknowledged' } })
})

it('lane 201: a late transcript receipt upgrades only an unconfirmed row, keeping the delivery time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'history.json'))
  const a = await store.begin({ source, target, kind: 'delegation', text: 'late' })
  const b = await store.begin({ source, target, kind: 'delegation', text: 'mismatched' })
  await store.finish(a.id, 'delivered', undefined, 'unconfirmed')
  await store.finish(b.id, 'failed', 'truncated', 'mismatch')
  const before = await store.list()
  expect(await store.upgradeConfirmation(a.id, 'transcript')).toBe(true)
  expect(await store.upgradeConfirmation(b.id, 'transcript')).toBe(false)
  const after = await store.list()
  expect(after[0]).toMatchObject({ confirmation: 'transcript', status: 'delivered', updatedAt: before[0].updatedAt })
  expect(after[1]).toMatchObject({ confirmation: 'mismatch', status: 'failed' })
})

it('538: review priority follows open assignments and clears synchronously on close or failed delivery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hw-interactions-')); dirs.push(dir)
  const store = new InteractionStore(join(dir, 'history.json'))
  expect(store.openReviewTargetsSync()).toEqual([])
  const review = await store.begin({ source, target, text: 'Review the candidate', kind: 'review' })
  await store.begin({ source, target: { ...target, paneId: 'ordinary' }, text: 'Ordinary message', kind: 'message' })
  expect(await store.openReviewTargets()).toEqual([target])
  await store.close([{ id: review.id, closed: { at: Date.now(), by: 'sender' } }])
  expect(store.openReviewTargetsSync()).toEqual([])
  const failed = await store.begin({ source, target, text: 'Another review', kind: 'review' })
  await store.finish(failed.id, 'failed', 'not delivered')
  expect(store.openReviewTargetsSync()).toEqual([])
  await store.dispose()
})
