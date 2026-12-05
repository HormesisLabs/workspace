import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { InteractionNoticePump } from './interaction-notices'
import { DraftInbox, type InboxDeliveryResult } from './draft-inbox'
import { hookCaller } from './hook-inbox-routes'
import { stopReminder, hookSender } from './hook-envelope'
import { queueInputOutcome, parkedResponse } from './queue-input-confirm'
import { InteractionStore } from './agent-interactions'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { FEATURES } from '../../shared/feature-flags'

const mocks = vi.hoisted(() => ({
  store: null as unknown as InteractionStore,
  humanKeyAt: vi.fn(() => 0), queue: vi.fn(), getSession: vi.fn(), panes: vi.fn(), archived: vi.fn(), log: vi.fn(),
}))
vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('./agent-interactions', async importOriginal => ({ ...await importOriginal<typeof import('./agent-interactions')>(), interactions: () => mocks.store }))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: mocks.queue, getSession: mocks.getSession,
  agentExitedNow: async () => false, getAssignedClaudeSessionId: () => undefined, humanKeyAt: mocks.humanKeyAt }, sanitizePasteBody: (s: string) => s }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: mocks.panes, listArchivedAgentPanes: mocks.archived,
  // P2: the real store answers these from one leaf walk; here they read the same mocked rows as the lists.
  findAgentPaneRow: (id: string) => [...(mocks.panes() ?? []), ...(mocks.archived() ?? [])].find((p: { sessionId?: string; paneId?: string }) => p.sessionId === id || p.paneId === id),
  hasArchivedAgentPane: ({ paneId, sessionId }: { paneId?: string; sessionId?: string }) =>
    (mocks.archived() ?? []).some((p: { sessionId?: string; paneId?: string }) => paneId ? p.paneId === paneId : p.sessionId === sessionId) } }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: mocks.log }) }))
import { sendAutomaticReply, autoReplyStop, autoReplyMemory, finalTextRoutes, unroutedNotice } from './agent-auto-reply-host'
import { AgentAutoReply, setAutoReplies, autoReplies } from './agent-auto-reply'
import { UNROUTED_TURN } from './agent-auto-reply-state'

/** 547: the pane under test ('worker') is the sender's lead: the message came up from its own worker. */
const leadWorker = () => mocks.panes.mockReturnValue([{ paneId: 'sender', sessionId: 'sender-live', title: 'Sender', kind: 'claude', spawnedByPaneId: 'worker' }, { paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', fleetRole: 'chief' }])
const routerFlush = async () => { await autoReplies()?.settled(); await mocks.store.settled() }
let dir: string, original: AgentInteraction
const makeStore = () => new InteractionStore(join(dir, 'interactions.json'))
const makeRouter = (send = sendAutomaticReply) => {
  const router = new AgentAutoReply({ state: mocks.store, send, log: mocks.log, finalTextRoutes, unroutedNotice })
  setAutoReplies(router)
  return router
}
beforeEach(async () => {
  vi.clearAllMocks()
  mocks.humanKeyAt.mockReturnValue(0)
  dir = await mkdtemp(join(tmpdir(), 'auto-reply-500-'))
  mocks.store = makeStore()
  mocks.getSession.mockReturnValue({ id: 'sender-live' })
  mocks.panes.mockReturnValue([{ paneId: 'sender', sessionId: 'sender-live', title: 'Sender', kind: 'claude' }, { paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', spawnedByPaneId: 'sender' }])
  mocks.archived.mockReturnValue([])
  mocks.queue.mockReturnValue({ decided: Promise.resolve({ parked: true }), delivery: new Promise(() => {}) })
  original = await mocks.store.begin({ source: { paneId: 'sender', sessionId: 'sender-old', title: 'Sender' },
    target: { paneId: 'worker', sessionId: 'worker-old', title: 'Worker' }, text: 'Question', kind: 'message' })
  await mocks.store.noteReplyHandover(original.id, 10)
  await mocks.store.finish(original.id, 'delivered', undefined, 'hook')
})
afterEach(async () => { vi.restoreAllMocks(); setAutoReplies(undefined); await mocks.store.dispose(); await rm(dir, { recursive: true, force: true }) })

it('Claude Stop resolves the live pane and points a capped hook tail to lastMessage', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  autoReplyStop('worker-live', 'x'.repeat(8000))
  await router.settled()
  expect(send).toHaveBeenCalledWith(original, expect.stringContaining("workspace.agents.lastMessage({ paneId: 'worker' })"))
})
it('a successful memory publish suppresses the same sender', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  autoReplyMemory('worker-live', { recipientId: 'pane:sender' } as import('./memory/context-delivery').ContextUpdate)
  autoReplyStop('worker-live', 'Final')
  await router.settled()
  expect(send).not.toHaveBeenCalled()
})
it('records replyTo, labels the answering agent, and uses current session with draft-safe queueInput', async () => {
  await sendAutomaticReply(original, 'Answer')
  const reply = (await mocks.store.list()).find(i => i.replyTo === original.id)!
  expect(reply).toMatchObject({ kind: 'reply', automaticReply: true, source: original.target, target: original.source, text: 'Answer', status: 'delivered', confirmation: 'unconfirmed' })
  expect(mocks.queue).toHaveBeenCalledWith('sender-live', expect.stringContaining('From Worker'), expect.objectContaining({ from: { sessionId: 'worker-live', kind: 'reply' } }))
})
it('closed sender retains the full linked answer across restart and reuses its receipt when reopened', async () => {
  mocks.getSession.mockReturnValue(undefined)
  const router = makeRouter(), answer = 'A'.repeat(30000)
  await router.ended({ from: original.target, text: answer, at: 20 })
  expect(mocks.queue).not.toHaveBeenCalled()
  const [saved] = await mocks.store.pendingAutoReplies()
  expect(saved).toMatchObject({ text: answer, replyId: expect.any(String) })
  await mocks.store.dispose(); mocks.store = makeStore()
  expect((await mocks.store.pendingAutoReplies())[0]).toEqual(saved)
  mocks.getSession.mockReturnValue({ id: 'sender-live' })
  await makeRouter().retry()
  expect(mocks.queue).toHaveBeenCalledTimes(1)
  expect(mocks.queue.mock.calls[0][1]).toContain(`stored reply ${saved.replyId}`)
  expect(mocks.queue.mock.calls[0][1].length).toBeLessThan(12500)
  expect((await mocks.store.list()).filter(i => i.replyTo === original.id)).toHaveLength(1)
})
it('concurrent duplicate turn events create and send only one linked reply', async () => {
  const router = makeRouter(), turn = { from: original.target, text: 'Answer', at: 20 }
  await Promise.all([router.ended(turn), router.ended(turn)])
  expect(mocks.queue).toHaveBeenCalledTimes(1)
  expect((await mocks.store.list()).filter(i => i.replyTo === original.id)).toHaveLength(1)
})
it('a queue exception retains the full answer and uncertainty without blindly replaying', async () => {
  mocks.queue.mockImplementationOnce(() => { throw new Error('closed during queue') })
  await makeRouter().ended({ from: original.target, text: 'Retained', at: 20 })
  expect(await mocks.store.pendingAutoReplies()).toEqual([])
  expect((await mocks.store.list()).find(i => i.replyTo === original.id)).toMatchObject({ text: 'Retained', status: 'failed', confirmation: 'unconfirmed' })
})
it('a successful hook delivery settles the linked receipt and durable reply state', async () => {
  mocks.queue.mockReturnValue({ delivery: Promise.resolve({ typed: false, submitted: false, method: 'hook' }) })
  await makeRouter().ended({ from: original.target, text: 'Answer', at: 20 })
  await vi.waitFor(async () => { expect(await mocks.store.pendingAutoReplies()).toEqual([]) })
  expect((await mocks.store.list()).find(i => i.replyTo === original.id)).toMatchObject({ status: 'delivered', confirmation: 'hook' })
})
it('typed but unsubmitted text does not get blindly retried after router restart', async () => {
  mocks.queue.mockReturnValue({ delivery: Promise.resolve({ typed: true, submitted: false, method: 'raw' }) })
  await makeRouter().ended({ from: original.target, text: 'Uncertain', at: 20 })
  await vi.waitFor(async () => { expect(await mocks.store.pendingAutoReplies()).toEqual([]) })
  await mocks.store.dispose(); mocks.store = makeStore()
  await makeRouter().retry()
  expect(mocks.queue).toHaveBeenCalledTimes(1)
  expect((await mocks.store.list()).find(i => i.replyTo === original.id)).toMatchObject({ text: 'Uncertain', confirmation: 'left-in-composer' })
})

it('a restart while the queue callback is outstanding never types the same answer again', async () => {
  await makeRouter().ended({ from: original.target, text: 'Captured before dispatch', at: 20 })
  await mocks.store.dispose(); mocks.store = makeStore()
  await makeRouter().retry()
  expect(mocks.queue).toHaveBeenCalledTimes(1)
  expect((await mocks.store.list()).find(i => i.replyTo === original.id)).toMatchObject({ text: 'Captured before dispatch', confirmation: 'unconfirmed' })
})

/** Execute the complete production toast route, with real SQLite/router and only external ports replaced. */
function stopRoute(take: () => Record<string, unknown> | null = () => null) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const script = ts.transpileModule(source.slice(start, source.indexOf('  // ── Projects', start)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  let handler: (req: unknown, res: unknown) => Promise<void>
  const bindings = {
    app: { post: (_path: string, _auth: unknown, h: typeof handler) => { handler = h } }, requireAuth: vi.fn(),
    hookCaller, autoReplyStop, callerSession: () => 'worker-live', graphStopSuppressed: vi.fn(),
    ptyManager: { hookIsForeign: async (_id: string, _event: string, caller: { sessionId?: string }) => caller?.sessionId === 'foreign',
      takeInboxForHook: take, setAgentHookState: vi.fn(), getSession: () => ({}), getSpawnedAt: () => 1 },
    finalMessageAsksQuestion: () => false, isQuestionNotification: () => false, isBlockingNotification: () => false,
    graphStatus: () => [], clearNativePermissionSlot: vi.fn(), settleCoordinatorPermission: vi.fn(), resolvePaneQuestion: vi.fn(),
    graphAgentStopped: vi.fn(), applyCodexLifecycle: vi.fn(), isResumeIdleNudge: () => false,
    notificationContext: () => ({}), resolveAgentPane: () => ({ tabId: 'worker-tab' }),
    tabStore: { findLeafBySession: () => ({ tabId: 'worker-tab' }), getTabDomainId: () => undefined },
    pushAttributedAgentToast: vi.fn(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return async (text: string, extra: Record<string, unknown> = {}) => {
    const json = vi.fn().mockReturnThis(), status = vi.fn().mockReturnThis()
    await handler!({ body: { title: 'Done', kind: 'stop', paneId: 'worker-live', agent: 'claude', lastMessage: text, ...extra }, header: () => undefined }, { json, status })
    expect(status).not.toHaveBeenCalledWith(500)
    return json.mock.calls.at(-1)?.[0]
  }
}
it('R1 route: a Stop continued by a reminder waits for the final Stop', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const take = vi.fn((): Record<string, unknown> | null => null)
    .mockReturnValueOnce({ additionalContext: stopReminder(1, ['Sender']) })
  const post = stopRoute(take)
  expect(await post('F1: finished earlier work')).toHaveProperty('additionalContext')
  await router.settled(); expect(send).not.toHaveBeenCalled()
  await post('F2: answer to Sender', { stopHookActive: true }); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'F2: answer to Sender')
})
it('R1 route: foreign Claude and Codex Stops never capture; a notice-only owned Stop does', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const post = stopRoute(vi.fn(() => ({ systemMessage: 'Delivery notice only' })))
  await post('Foreign', { claudeSessionId: 'foreign' })
  await post('Codex', { agent: 'codex' })
  await router.settled(); expect(send).not.toHaveBeenCalled()
  await post('Owned final'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Owned final')
})
it('R2: unsent human keystrokes while answering do not silently cancel the reply', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  mocks.humanKeyAt.mockReturnValue(15)
  await stopRoute()('Answer while the human has a draft')
  await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Answer while the human has a draft')
})
it.each(['close', 'quit'])('R3: %s while only queued retains a retryable answer across startup recovery', async action => {
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, draft: true, reason: 'human draft' }),
    deliver: vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const })) })
  try {
    mocks.queue.mockImplementation((id, text, meta) => inbox.submit(id, text, meta))
    await makeRouter().ended({ from: original.target, text: 'Still owed', at: 20 })
    expect(inbox.pending('sender-live')).toBe(1)
    if (action === 'quit') await inbox.failAll('quitting')
    else await inbox.dropPane('sender-live', 'closed')
    await routerFlush()
    expect(await mocks.store.pendingAutoReplies()).toHaveLength(1)
    const [saved] = await mocks.store.pendingAutoReplies()
    await mocks.store.dispose(); mocks.store = makeStore()
    expect(await mocks.store.expireOrphans(Date.now() + 1000)).toEqual([])
    expect(await mocks.store.notices({})).toEqual([])
    expect((await mocks.store.pendingAutoReplies())[0]).toMatchObject({ text: 'Still owed', replyId: saved.replyId })
    expect((await mocks.store.get(saved.replyId!))?.confirmation).toBeUndefined()
    mocks.queue.mockReturnValue({ delivery: new Promise(() => {}) })
    await makeRouter().retry()
    expect(mocks.queue).toHaveBeenCalledTimes(2)
    expect((await mocks.store.list()).filter(i => i.replyTo === original.id)).toHaveLength(1)
  } finally { inbox.dispose() }
})
it.each(['hook', 'wake', 'typing', 'returned hook'])('R3: %s dispatch remains uncertain after quit and restart', async kind => {
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => kind === 'typing' ? { hold: false } : { hold: true, reason: 'wait' },
    deliver: vi.fn(() => new Promise<InboxDeliveryResult>(() => {})) })
  try {
    mocks.queue.mockImplementation((id, text, meta) => inbox.submit(id, text, meta))
    await makeRouter().ended({ from: original.target, text: 'Possibly sent', at: 20 })
    if (kind === 'hook' || kind === 'returned hook') inbox.takeForHook('sender-live', 'Stop', 'h')
    if (kind === 'returned hook') inbox.settleHook('sender-live', 'h', false)
    if (kind === 'wake') inbox.takeForWake('sender-live')
    await inbox.failAll('quitting')
    await vi.waitFor(async () => expect((await mocks.store.list()).find(i => i.replyTo === original.id)?.status).toBe('failed'))
    await mocks.store.dispose(); mocks.store = makeStore()
    await mocks.store.expireOrphans(Date.now() + 1000)
    await makeRouter().retry()
    expect(mocks.queue).toHaveBeenCalledTimes(1)
    expect(await mocks.store.pendingAutoReplies()).toEqual([])
    expect((await mocks.store.list()).find(i => i.replyTo === original.id)?.confirmation).toBe('unconfirmed')
  } finally { inbox.dispose() }
})

it.each(['parked', 'hook', 'submitted', 'rejected'])('route explicit queueInput %s suppresses only accepted replies before the final Stop', async mode => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const script = ts.transpileModule(source.slice(start, source.indexOf("app.get('/api/agents/interactions'", start)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  let handler: (req: unknown, res: unknown) => Promise<void>
  const bindings = {
    app: { post: (_p: string, _auth: unknown, h: typeof handler) => { handler = h } }, requireAuth: vi.fn(),
    autoReplies, interactions: () => mocks.store, callerSession: () => 'worker-live', hookSender, queueInputOutcome, parkedResponse,
    tabStore: { listActiveAgentPanes: mocks.panes }, transcriptTargetForPane: () => null, sanitizePasteBody: (s: string) => s,
    ptyManager: { getAssignedClaudeSessionId: () => undefined, queueInput: () => {
      if (mode === 'rejected') throw new Error('not accepted')
      return { itemId: 'explicit', decided: Promise.resolve({ parked: mode === 'parked', waiting: 1 }),
        delivery: mode === 'parked' ? new Promise(() => {}) : Promise.resolve({ typed: mode === 'submitted', submitted: mode === 'submitted', method: mode === 'hook' ? 'hook' : 'raw' }) }
    } }, AgentNotReadyError: class extends Error {}, tellSender: vi.fn(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { statusCode: 200, body: {} as Record<string, unknown>, writableEnded: false,
    status(c: number) { this.statusCode = c; return this }, json(b: Record<string, unknown>) { this.body = b; this.writableEnded = true; return this } }
  await handler!({ body: { sessionId: 'sender-live', prompt: 'Explicit answer', replyTo: original.id }, headers: {} }, res)
  expect(res.statusCode).toBe(mode === 'parked' ? 202 : mode === 'rejected' ? 500 : 200)
  await stopRoute()('Final answer'); await router.settled()
  expect(send).toHaveBeenCalledTimes(mode === 'rejected' ? 1 : 0)
})
it.each([true, false])('route memory publish accepted=%s suppresses only successful publishes', async accepted => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/memory'")
  const script = ts.transpileModule(source.slice(start, source.indexOf("app.get('/api/graph/templates'", start)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  let handler: (req: unknown, res: unknown) => Promise<void>
  const bindings = { app: { post: (_p: string, _auth: unknown, h: typeof handler) => { handler = h } }, requireAuth: vi.fn(),
    autoReplyMemory, callerSession: () => 'worker-live', settleBeforeAcknowledge: async () => {},
    memoryRequest: async () => { if (!accepted) throw new Error('publish failed'); return { recipientId: 'pane:sender' } },
    deliverPublishedUpdate: vi.fn(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this }, json: vi.fn() }
  await handler!({ body: { action: 'publishUpdate' } }, res)
  expect(res.statusCode).toBe(accepted ? 200 : 400)
  await stopRoute()('Final answer'); await router.settled()
  expect(send).toHaveBeenCalledTimes(accepted ? 0 : 1)
})

it('R3: quitting retries a queued tail behind a typing head, but keeps the head uncertain', async () => {
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }),
    deliver: vi.fn(() => new Promise<InboxDeliveryResult>(() => {})) })
  try {
    mocks.queue.mockImplementation((id, text, meta) => inbox.submit(id, text, meta))
    const second = await mocks.store.begin({ source: original.source, target: original.target, text: 'Second question', kind: 'message' })
    await mocks.store.noteReplyHandover(second.id, 11)
    await mocks.store.finish(second.id, 'delivered', undefined, 'hook')
    await makeRouter().ended({ from: original.target, text: 'Answer to both', at: 20 })
    await inbox.failAll('quitting'); await routerFlush()
    const [head, tail] = [original.id, second.id].sort() // capture ties are ordered by request id
    expect((await mocks.store.pendingAutoReplies()).map(p => p.original.id)).toEqual([tail])
    expect((await mocks.store.list()).find(i => i.replyTo === head)?.confirmation).toBe('unconfirmed')
  } finally { inbox.dispose() }
})

it('R3: a typing attempt stopped before bytes by the human guard is still retryable', async () => {
  let hold = false
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => hold ? { hold: true, draft: true, reason: 'draft' } : { hold: false },
    deliver: vi.fn(async () => { hold = true; return { typed: false, submitted: false, method: 'raw' as const, heldForHuman: true } }) })
  try {
    mocks.queue.mockImplementation((id, text, meta) => inbox.submit(id, text, meta))
    await makeRouter().ended({ from: original.target, text: 'Owed', at: 20 })
    await vi.waitFor(() => expect(hold).toBe(true))
    await inbox.failAll('quit'); await routerFlush()
    expect((await mocks.store.pendingAutoReplies())[0]?.text).toBe('Owed')
  } finally { inbox.dispose() }
})
it('R3 reset cannot erase confirmed delivery or reset a normal interaction', async () => {
  expect(await mocks.store.retryUndispatchedAutomaticReply(original.id)).toBe(false)
  await sendAutomaticReply(original, 'Answer')
  const reply = (await mocks.store.list()).find(i => i.replyTo === original.id)!
  await mocks.store.finish(reply.id, 'delivered', undefined, 'hook')
  expect(await mocks.store.retryUndispatchedAutomaticReply(reply.id)).toBe(false)
  expect((await mocks.store.get(reply.id))?.confirmation).toBe('hook')
})

// X5 (review r2). A Stop that HANDS A NEW message (from Other) continues the turn for that message, not for the
// earlier one. The earlier message's answer is this Stop's text F1; F2 answers Other. At ab552406 the route captured
// before the take (F1 → Sender); at 593962c4 any additionalContext defers, so Sender gets F2 (Other's answer).
it('X5 a Stop that hands a new message still routes its own text to the earlier message', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const other = await mocks.store.begin({ source: { paneId: 'other', sessionId: 'other-live', title: 'Other' },
    target: { paneId: 'worker', sessionId: 'worker-old', title: 'Worker' }, text: 'Second question', kind: 'delegation' })
  const take = vi.fn((): Record<string, unknown> | null => null).mockImplementationOnce(() => {
    void router.handed(other, Date.now()) // DraftInbox.takeForHook → onHandover, synchronously inside the take
    return { additionalContext: 'HW-MESSAGES … Second question …', systemMessage: 'from Other', handoverId: 'h1' }
  })
  const post = stopRoute(take)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100) // old capture and new handover have exactly the same timestamp
  await post('F1: answer to Sender')
  await router.settled()
  await mocks.store.finish(other.id, 'delivered', undefined, 'hook')
  await post('F2: answer to Other', { stopHookActive: true })
  await router.settled(); await router.retry()
  const byOriginal = Object.fromEntries(send.mock.calls.map(([o, t]) => [(o as AgentInteraction).id, t]))
  console.log('X5 routed', JSON.stringify({ sender: byOriginal[original.id], other: byOriginal[other.id] }))
  expect(byOriginal[original.id]).toBe('F1: answer to Sender')
  expect(byOriginal[other.id]).toBe('F2: answer to Other')
  clock.mockRestore()
})

/** Production owned-UserPromptSubmit implementation, without native PTY/process side effects. */
function humanTurnStart(pending?: number, foreign = false, wake = false) {
  const source = ts.createSourceFile('pty-manager.ts', readFileSync(resolve('src/main/services/pty-manager.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  let methods = ''
  const visit = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && ['noteTurnStart', 'noteHumanReplyTurn', 'recordHumanPrompt'].includes(node.name.getText(source))) methods += node.getText(source) + '\n'
    ts.forEachChild(node, visit)
  }
  visit(source)
  const script = ts.transpileModule('class Probe {' + methods + '} return Probe;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  // ALIGN r2: recordHumanPrompt reads FEATURES (a public build keeps no prompt text); the owed-reply boundary does not.
  const Probe = new Function('autoReplies', 'tabStore', 'noteWork', 'FEATURES', script)(autoReplies, { findPaneBySessionId: () => ({ leaf: { id: 'worker' } }) }, () => {}, FEATURES)
  const p = new Probe()
  Object.assign(p, { sessions: new Map([['worker-live', { id: 'worker-live', kind: 'claude', submitPendingAt: pending, replyHumanSubmitAt: pending }]]),
    hookFromPane: () => !foreign, noteHookSeen: () => {}, confirmSubmit: () => {}, hookWake: { turnStarted: () => {} }, wakeNotices: new Map(wake ? [['worker-live', { shown: false, text: 'agent wake' }]] : []), noticeDue: new Map() })
  p.noteTurnStart('worker-live')
}
it('a missed reply is closed visibly when the next turn starts from a human prompt, never sent human text', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  humanTurnStart(15)
  await stopRoute()('Answer written for the human'); await router.settled()
  expect(send).not.toHaveBeenCalled()
  expect(await mocks.store.pendingAutoReplies()).toEqual([])
  const notices = await mocks.store.notices()
  expect(notices).toHaveLength(1)
  const deliver = vi.fn(async (_session: string, _text: string) => true)
  const pump = new InteractionNoticePump(mocks.store, { paneExists: () => true, sessionForPane: () => 'sender-live', deliver, log: vi.fn() })
  await pump.tick()
  expect(deliver).toHaveBeenCalledWith('sender-live', expect.stringContaining("no reply captured: the agent's next turn was started by the human"))
  expect(deliver.mock.calls[0][1]).not.toContain('Answer written for the human')
  expect(notices[0].item).toMatchObject({ id: original.id, source: original.source,
    error: "no reply captured: the agent's next turn was started by the human" })
  await mocks.store.dispose(); mocks.store = makeStore()
  expect((await mocks.store.notices())[0].item.error).toBe(notices[0].item.error)
})
it.each(['draft', 'foreign', 'agent wake'])('%s input cannot close an owed reply as human-started', async kind => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  humanTurnStart(kind === 'draft' ? undefined : 15, kind === 'foreign', kind === 'agent wake')
  await stopRoute()('Answer to Sender'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Answer to Sender')
  expect(await mocks.store.notices()).toEqual([])
})

it('a new handover after the human boundary still gets its own answer, including a timestamp tie', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const next = await mocks.store.begin({ source: { ...original.source, paneId: 'next' }, target: original.target, kind: 'delegation', text: 'Next' })
  humanTurnStart(15)
  void router.handed(next, 15)
  await mocks.store.finish(next.id, 'delivered', undefined, 'hook')
  await stopRoute()('Answer to Next'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(next, 'Answer to Next')
  expect((await mocks.store.notices()).map(n => n.interactionId)).toEqual([original.id])
})

it.each([['worker', false], ['lead', true]] as const)('547: an agent-woken %s still reminds a new mid-turn batch; only a worker\'s final answer routes', async (_who, lead) => {
  if (lead) leadWorker()
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const source = ts.createSourceFile('pty-manager.ts', readFileSync(resolve('src/main/services/pty-manager.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  let method = ''
  const visit = (node: ts.Node) => { if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'takeInboxForHook') method = node.getText(source); ts.forEachChild(node, visit) }
  visit(source)
  const script = ts.transpileModule('class Probe {' + method + '} return Probe;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const Probe = new Function('randomUUID', 'stopReminder', script)(() => 'handover', stopReminder)
  const p = new Probe()
  Object.assign(p, { sessions: new Map([['worker-live', { id: 'worker-live', kind: 'claude' }]]), hookFromPane: () => true,
    hookProved: () => true, draftInbox: { takeForHook: () => [] }, midTurnHanded: new Map([['worker-live', ['Sender']]]),
    hookWake: { turnEnded: vi.fn() }, noticeDue: new Map() })
  const post = stopRoute(p.takeInboxForHook.bind(p))
  // An async agent wake already continued a Stop, so Claude sends this flag on the first Stop of the busy turn.
  expect(await post('PRELIM', { stopHookActive: true })).toHaveProperty('additionalContext')
  await router.settled(); expect(send).not.toHaveBeenCalled()
  expect(await post('ACK final answer', { stopHookActive: true })).not.toHaveProperty('additionalContext')
  await router.settled()
  if (!lead) expect(send).toHaveBeenCalledExactlyOnceWith(original, 'ACK final answer')
  else {
    expect(send).not.toHaveBeenCalled()
    expect(await mocks.store.notices()).toEqual([])
  }
})

const sender = { paneId: 'sender', sessionId: 'sender-old', title: 'Sender' }, worker = { paneId: 'worker', sessionId: 'worker-old', title: 'Worker' }
const openRows = async () => ((await (mocks.store as unknown as { db(): Promise<{ prepare(sql: string): { get(): { n: number } } }> }).db()).prepare('SELECT count(*) n FROM auto_reply_state WHERE done=0').get()).n
const handed = async (input: { text: string; kind: AgentInteraction['kind']; noReply?: true; replyTo?: string }, at = 11) => {
  const item = await mocks.store.begin({ source: sender, target: worker, ...input })
  await mocks.store.noteReplyHandover(item.id, at)
  await mocks.store.finish(item.id, 'delivered', undefined, 'hook')
  return item
}

/** A fresh store holding one handed request of this kind, in place of the message from beforeEach. */
const onlyRow = async (kind: AgentInteraction['kind']) => {
  await mocks.store.dispose(); dir = await mkdtemp(join(tmpdir(), 'auto-reply-547-')); mocks.store = makeStore()
  const asked = await mocks.store.begin({ source: sender, target: worker, text: 'Question', kind })
  await mocks.store.noteReplyHandover(asked.id, 10); await mocks.store.finish(asked.id, 'delivered', undefined, 'hook')
  return asked
}

it('547 P1: a context update and a reply open no owed reply', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await handed({ text: '[context update] from X', kind: 'message', noReply: true })
  const asked = await mocks.store.begin({ source: worker, target: sender, text: 'Any news?', kind: 'message' })
  await handed({ text: 'Thanks, noted', kind: 'reply', replyTo: asked.id })
  await stopRoute()('Final'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Final')
})

it('547 P2: a lead\'s founder-facing turn never reaches a worker who asked for a review, who gets one line', async () => {
  leadWorker()
  await onlyRow('review')
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Founder text'); await router.settled(); await routerFlush()
  expect(send).not.toHaveBeenCalled()
  expect(await mocks.store.pendingAutoReplies()).toEqual([])
  const typed: string[] = []
  const pump = new InteractionNoticePump(mocks.store, { sessionForPane: () => 'sender-live', deliver: async (_s, text) => { typed.push(text); return true }, log: () => {} })
  await pump.tick()
  expect(typed).toEqual([`[workspace] Worker ${UNROUTED_TURN}.`])
})

it('547 r3: a plain message from a worker closes with no line, so it costs that worker no turn', async () => {
  leadWorker()
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Founder text'); await router.settled(); await routerFlush()
  expect(send).not.toHaveBeenCalled()
  expect(await mocks.store.notices()).toEqual([])
  expect(await openRows()).toBe(0)
})

it('547 r3: a sleeping sender gets no line, and nothing piles up for its wake', async () => {
  mocks.panes.mockReturnValue([{ paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', fleetRole: 'chief' }])
  mocks.archived.mockReturnValue([{ paneId: 'sender', sessionId: 'sender-old', title: 'Sender', kind: 'claude', spawnedByPaneId: 'worker', archived: true }])
  await onlyRow('review')
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Founder text'); await router.settled(); await routerFlush()
  expect(send).not.toHaveBeenCalled()
  expect(await mocks.store.notices()).toEqual([])
  expect(await openRows()).toBe(0)
})

it('547 r3: a report to a sleeping lead is kept for it, through a sleeping middle pane', async () => {
  mocks.panes.mockReturnValue([{ paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', spawnedByPaneId: 'helper' }])
  mocks.archived.mockReturnValue([{ paneId: 'helper', sessionId: 'helper-old', title: 'Helper', kind: 'claude', spawnedByPaneId: 'sender', archived: true },
    { paneId: 'sender', sessionId: 'sender-old', title: 'Sender', kind: 'claude', fleetRole: 'chief', archived: true }])
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Report'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Report')
})

it('547 r3: a sender no list knows gets the text', async () => {
  mocks.panes.mockReturnValue([{ paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude' }])
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Report'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Report')
})

it('547 P2: a lead that already replied gets no notice, and its row closes', async () => {
  leadWorker()
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await router.replied(worker, sender)
  await stopRoute()('Founder text'); await router.settled(); await routerFlush()
  expect(send).not.toHaveBeenCalled()
  expect(await mocks.store.notices()).toEqual([])
  expect(await openRows()).toBe(0)
})

it.each([['open', false], ['replied', true]] as const)('547 P3: a Codex lead\'s turn routes nothing (%s row)', async (_row, replied) => {
  leadWorker()
  await onlyRow('review')
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  if (replied) await router.replied(worker, sender)
  const msg = { found: true, conversationId: 'c', codexTurnStarts: [100], codexCompletedTurns: [{ startedAt: 100, at: 110, text: 'Founder text' }], codexHistoryComplete: true }
  await router.codexObserved(Promise.resolve(msg as never), { paneId: 'worker', sessionId: 'worker-live' }, 0); await routerFlush()
  expect(send).not.toHaveBeenCalled()
  expect((await mocks.store.notices()).map(n => n.item.error)).toEqual(replied ? [] : [UNROUTED_TURN])
  expect(await openRows()).toBe(0)
})

it('547 P4: a worker\'s final report on a delegation still reaches its lead, once', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await router.replied(worker, sender) // the question from beforeEach is answered
  const brief = await handed({ text: 'Do the work', kind: 'delegation' })
  await stopRoute()('DELIVERED: done'); await router.settled()
  await stopRoute()('Later turn'); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(brief, 'DELIVERED: done')
})

it('547: fix 3 was not taken: a worker\'s turn still answers every message it was handed', async () => {
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  const second = await handed({ text: 'Also this', kind: 'message' })
  await stopRoute()('Final'); await router.settled()
  expect(send.mock.calls.map(c => c[0].id).sort()).toEqual([original.id, second.id].sort())
})

it.each([
  ['a Lead-group consultant its asking lead spawned', { group: 'Lead', spawnedByPaneId: 'sender' }, 'message', true],
  ['a sub-lead, to its parent', { fleetRole: 'chief', spawnedByPaneId: 'sender' }, 'message', true],
  ['a card poster in the Lead group, to whoever delegated to it', { group: 'Lead' }, 'delegation', true],
  ['a peer', {}, 'message', false],
  ['a peer in the Lead group', { group: 'Lead' }, 'message', false],
] as const)('547 r2: %s', async (_name, pane, kind, routes) => {
  mocks.panes.mockReturnValue([{ paneId: 'sender', sessionId: 'sender-live', title: 'Sender', kind: 'claude' }, { paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', ...pane }])
  await onlyRow(kind)
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Final'); await router.settled(); await routerFlush()
  expect(send).toHaveBeenCalledTimes(routes ? 1 : 0)
  expect(await mocks.store.notices()).toEqual([])
  expect(await openRows()).toBe(routes ? 1 : 0)
})

it('547 r2: a delegation that comes UP from a pane\'s own worker still does not get its final text', async () => {
  leadWorker()
  await onlyRow('review')
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Founder text'); await router.settled(); await routerFlush()
  expect(send).not.toHaveBeenCalled()
})

it('547 r2: one turn, two senders: the one up the chain gets the text, the worker gets the line', async () => {
  mocks.panes.mockReturnValue([{ paneId: 'sender', sessionId: 'sender-live', title: 'Sender', kind: 'claude' }, { paneId: 'worker', sessionId: 'worker-live', title: 'Worker', kind: 'claude', spawnedByPaneId: 'sender' }, { paneId: 'sub', sessionId: 'sub-live', title: 'Sub', kind: 'claude', spawnedByPaneId: 'worker' }])
  const below = await mocks.store.begin({ source: { paneId: 'sub', sessionId: 'sub-live', title: 'Sub' }, target: worker, text: 'Report', kind: 'review' })
  await mocks.store.noteReplyHandover(below.id, 11); await mocks.store.finish(below.id, 'delivered', undefined, 'hook')
  const send = vi.fn(async (_original: AgentInteraction, _text: string) => true), router = makeRouter(send)
  await stopRoute()('Final'); await router.settled(); await routerFlush()
  expect(send).toHaveBeenCalledExactlyOnceWith(original, 'Final')
  expect((await mocks.store.notices()).map(n => n.item.id)).toEqual([below.id])
})
