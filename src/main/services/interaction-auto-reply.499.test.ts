import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'

it('commits reply associations, fast answers, receipts and consumption with the interaction transaction', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-auto-reply-')))
  const path = join(dir, 'history.json')
  const store = new InteractionStore(path)
  const source = { paneId: 'a', sessionId: 'a', title: 'A' }, target = { paneId: 'b', sessionId: 'b', title: 'B' }
  const original = await store.begin({ source, target, kind: 'message', text: 'question' })
  await store.noteReplyHandover(original.id, 10)
  await store.captureReplyTurn({ from: target, at: 20, text: 'answer before receipt' })
  expect(await store.pendingAutoReplies()).toEqual([])
  await store.finish(original.id, 'delivered', undefined, 'unconfirmed')
  await store.upgradeConfirmation(original.id, 'transcript')
  const restart = new InteractionStore(path)
  expect(await restart.pendingAutoReplies()).toEqual([expect.objectContaining({ text: 'answer before receipt', original: expect.objectContaining({ id: original.id }) })])
  const db = new Database(path + '.sqlite')
  db.exec("CREATE TRIGGER fail_reply BEFORE UPDATE OF reply_id ON auto_reply_state BEGIN SELECT RAISE(ABORT, 'atomic reply test'); END")
  const reply = { source: target, target: source, kind: 'reply' as const, replyTo: original.id, automaticReply: true as const, text: 'answer before receipt' }
  await expect(restart.begin(reply)).rejects.toThrow('atomic reply test')
  expect((await restart.stats()).live).toBe(1)
  db.exec('DROP TRIGGER fail_reply')
  const result = await restart.begin(reply)
  await restart.finish(result.id, 'failed', 'sender gone')
  expect((await new InteractionStore(path).pendingAutoReplies())[0]).toMatchObject({ replyId: result.id, text: 'answer before receipt' })
  expect((await restart.begin(reply)).id).toBe(result.id)
  await restart.finish(result.id, 'delivered', undefined, 'hook')
  expect(await new InteractionStore(path).pendingAutoReplies()).toEqual([])
  db.close()
})

it('surfaces a crashed uncertain automatic dispatch without replaying its retained answer', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-auto-uncertain-')))
  const path = join(dir, 'history.json')
  const store = new InteractionStore(path, () => 1000)
  const source = { paneId: 'a', sessionId: 'a', title: 'A' }, target = { paneId: 'b', sessionId: 'b', title: 'B' }
  const original = await store.begin({ source, target, kind: 'message', text: 'question' })
  await store.noteReplyHandover(original.id, 10)
  await store.captureReplyTurn({ from: target, at: 20, text: 'answer'.repeat(5000) })
  await store.finish(original.id, 'delivered', undefined, 'hook')
  const reply = await store.begin({ source: target, target: source, kind: 'reply', replyTo: original.id, automaticReply: true, text: 'answer'.repeat(5000) })
  await store.finish(reply.id, 'delivered', undefined, 'unconfirmed')
  await store.dispose() // Simulates a crash after dispatch reservation but before its callback.
  const restart = new InteractionStore(path, () => 3000)
  await restart.expireOrphans(2000)
  expect(await restart.get(reply.id)).toMatchObject({ status: 'failed', confirmation: 'unconfirmed', text: reply.text })
  expect((await restart.notices())[0].item.error).toContain('uncertain')
  expect(await restart.stats()).toMatchObject({ unresolvedNotices: 1, uncertainNotices: 1 })
  expect(await restart.pendingAutoReplies()).toEqual([])
  await restart.finish(reply.id, 'delivered', undefined, 'transcript')
  await restart.expireOrphans(2000)
  expect(await restart.get(reply.id)).toMatchObject({ status: 'delivered', confirmation: 'transcript' })
  expect(await restart.get(original.id)).toMatchObject({ status: 'delivered', confirmation: 'hook' })
  await restart.dispose()
})
