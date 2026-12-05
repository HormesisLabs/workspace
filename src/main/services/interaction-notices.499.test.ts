import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { InteractionNoticePump } from './interaction-notices'

it('a late delivery acknowledgement cannot consume a newer failure obligation', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-notice-version-')))
  const store = new InteractionStore(join(dir, 'history.json'))
  const item = await store.begin({ kind: 'message', text: 'original', source: { paneId: 'a', sessionId: 'a', title: 'A' }, target: { paneId: 'b', sessionId: 'b', title: 'B' } })
  await store.finish(item.id, 'failed', 'first failure')
  const first = (await store.notices())[0]
  await store.finish(item.id, 'failed', 'second failure')
  await store.noticeDelivered(item.id, first.revision)
  expect((await store.notices())[0]).toMatchObject({ senderDeliveredAt: null, item: { error: 'second failure' } })
})

it('unavailable senders cannot starve notice obligations after the first page', async () => {
  let now = Date.now()
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-notice-page-')))
  const store = new InteractionStore(join(dir, 'history.json'), () => now)
  for (let i = 0; i < 201; i++) {
    const item = await store.begin({ kind: 'message', text: `original ${i}`, source: { paneId: 'a', sessionId: 'a', title: 'A' }, target: { paneId: 'b', sessionId: 'b', title: 'B' } })
    await store.finish(item.id, 'failed', 'sender offline')
  }
  const pump = new InteractionNoticePump(store, { sessionForPane: () => undefined, deliver: async () => false, log: () => {} })
  for (let i = 0; i < 3; i++) { await pump.tick(); now += 60001 }
  expect((await store.notices({ limit: 1000 })).every(n => n.attempts > 0)).toBe(true)
})

it('retains parked notice obligations through another restart and retries against the current pane session', async () => {
  let now = Date.now()
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-notice-')))
  const path = join(dir, 'history.json')
  const store = new InteractionStore(path, () => now)
  const item = await store.begin({ kind: 'message', text: 'original', source: { paneId: 'a', sessionId: 'old', title: 'A' }, target: { paneId: 'b', sessionId: 'b', title: 'B' } })
  await store.finish(item.id, 'failed', 'normal quit')
  let delivered!: (ok: boolean) => void
  const send = vi.fn(() => new Promise<boolean>(r => { delivered = r }))
  const pump = new InteractionNoticePump(store, { sessionForPane: () => 'current-session', deliver: send, log: () => {} })
  await pump.tick()
  expect(send).toHaveBeenCalledWith('current-session', expect.stringContaining(item.id))
  await pump.tick()
  expect(send).toHaveBeenCalledTimes(1)
  expect((await store.notices())[0].senderDeliveredAt).toBeNull()
  // A parked handle fails during shutdown; the persisted obligation remains.
  delivered(false)
  await new Promise(r => setImmediate(r))
  const restart = new InteractionStore(path, () => now)
  now += 60001
  const resend = vi.fn(async () => true)
  await new InteractionNoticePump(restart, { sessionForPane: () => 'restored-session', deliver: resend, log: () => {} }).tick()
  await new Promise(r => setImmediate(r))
  await restart.settled()
  expect(resend).toHaveBeenCalledTimes(1)
  expect((await restart.notices())[0].senderDeliveredAt).toBe(now)
  // Human obligation stays visible even after sender delivery.
  expect((await restart.stats()).unresolvedNotices).toBe(1)
  expect(await restart.acknowledgeNotice(item.id)).toBe(true)
  expect(await restart.notices()).toEqual([])
})
