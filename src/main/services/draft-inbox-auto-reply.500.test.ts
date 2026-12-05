import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'
import { AgentAutoReply } from './agent-auto-reply'
import Database from 'better-sqlite3'
import * as state from './agent-auto-reply-state'
import type { AgentInteraction } from '../../shared/agent-interactions'

const worker = { paneId: 'worker', sessionId: 'worker-pty', title: 'Worker' }
const item: AgentInteraction = { id: 'original', source: { paneId: 'sender', sessionId: 'sender-pty', title: 'Sender' },
  target: worker, kind: 'message', text: 'Question', at: 1, updatedAt: 1, status: 'pending', truncated: false }
let inbox: DraftInbox | undefined
let db: Database.Database | undefined
afterEach(() => { inbox?.dispose(); db?.close(); vi.useRealTimers() })

it.each(['Stop', 'PostToolUse', 'wake'])('real inbox %s handover captures a fast answer before its receipt', async boundary => {
  vi.useFakeTimers()
  let now = 10
  db = new Database(':memory:'); state.ensureAutoReplySchema(db); state.recordReplyBegin(db, item)
  const send = vi.fn(async () => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async (id, at) => { state.noteReplyHandover(db!, id, at) },
    noteExplicitReply: async (from, to) => { state.noteExplicitReply(db!, from, to) },
    captureReplyTurn: async turn => { state.captureReplyTurn(db!, turn) },
    pendingAutoReplies: async (limit, after) => state.pendingAutoReplies(db!, limit, after),
  } })
  inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, draft: true, reason: 'human draft' }),
    deliver: vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const })) })
  const handle = inbox.submit('worker-pty', 'Question', { onHandover: () => router.handed(item, now) })
  await handle.decided
  if (boundary === 'Stop') await router.ended({ from: worker, text: 'Previous work', at: now })
  if (boundary === 'wake') inbox.takeForWake('worker-pty')
  else inbox.takeForHook('worker-pty', boundary, 'handover')
  now = 20
  await router.ended({ from: worker, text: 'Fast answer', at: now })
  expect(send).not.toHaveBeenCalled()
  if (boundary === 'wake') inbox.settleWake('worker-pty', true)
  else inbox.settleHook('worker-pty', 'handover', true)
  await handle.delivery
  state.recordReplyFinish(db, { ...item, status: 'delivered', confirmation: 'hook' })
  await router.retry()
  expect(send).toHaveBeenCalledExactlyOnceWith(item, 'Fast answer')
  await router.ended({ from: worker, text: 'Later answer', at: 40 })
  expect(send).toHaveBeenCalledTimes(1)
})
