import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { AgentAutoReply, type AutoReplyStateStore } from './agent-auto-reply'
import * as state from './agent-auto-reply-state'

const worker = { paneId: 'worker', sessionId: 'worker-session', title: 'Worker' }
const sender = { paneId: 'sender', sessionId: 'sender-session', title: 'Sender' }
const original: AgentInteraction = { id: 'request', source: sender, target: worker, kind: 'message', status: 'pending', at: 1, updatedAt: 1, text: 'Question', truncated: false }
let db: Database.Database
let ports: AutoReplyStateStore
beforeEach(() => {
  db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  ports = {
    noteReplyHandover: async (id, at) => { state.noteReplyHandover(db, id, at) },
    noteExplicitReply: async (from, to) => { state.noteExplicitReply(db, from, to) },
    captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) },
    pendingAutoReplies: async (limit, cursor) => state.pendingAutoReplies(db, limit, cursor),
  }
  state.recordReplyBegin(db, original)
})
afterEach(() => db.close())
const confirmed = (item = original) => state.recordReplyFinish(db, { ...item, status: 'delivered', confirmation: 'hook' })

it('captures a fast turn, releases it only after the store confirms the receipt, and never double queues live input', async () => {
  const send = vi.fn(async () => true), router = new AgentAutoReply({ state: ports, send, log: vi.fn() })
  await router.handed(original, 10)
  await router.ended({ from: worker, text: 'Fast answer', at: 20 })
  expect(send).not.toHaveBeenCalled()
  confirmed(); await router.retry(); await router.retry()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Fast answer')
})
it('accepted explicit reply before the late receipt suppresses the automatic reply', async () => {
  const send = vi.fn(async () => true), router = new AgentAutoReply({ state: ports, send, log: vi.fn() })
  await router.handed(original, 10); await router.replied(worker, sender)
  confirmed(); await router.ended({ from: worker, text: 'Final', at: 20 })
  expect(send).not.toHaveBeenCalled()
})
it('a closed sender or throwing transport keeps the captured answer in SQL for another router instance', async () => {
  const send = vi.fn(async () => false), router = new AgentAutoReply({ state: ports, send, log: vi.fn() })
  await router.handed(original, 10); confirmed(); await router.ended({ from: worker, text: 'Saved answer', at: 20 })
  send.mockRejectedValueOnce(new Error('transport failed'))
  await router.retry()
  const next = new AgentAutoReply({ state: ports, send, log: vi.fn() })
  await next.retry()
  expect(send).toHaveBeenCalledTimes(3)
  expect(send).toHaveBeenLastCalledWith(original, 'Saved answer')
})
it('rotates past 200 unavailable senders instead of starving later captures', async () => {
  const send = vi.fn(async () => false), router = new AgentAutoReply({ state: ports, send, log: vi.fn() })
  for (let n = 0; n < 205; n++) {
    const item = { ...original, id: `r-${String(n).padStart(3, '0')}` }
    state.recordReplyBegin(db, item); state.noteReplyHandover(db, item.id, 10); confirmed(item)
  }
  await router.ended({ from: worker, text: 'Final', at: 20 })
  expect(send).toHaveBeenCalledTimes(200)
  await router.retry()
  expect(send).toHaveBeenCalledTimes(205)
  expect(send.mock.calls[204]).toEqual([{ ...original, id: 'r-204' }, 'Final'])
})
