import { it, expect, vi, afterEach } from 'vitest'

// Same stubs as pty-manager-shell.test.ts: enough for create() under Node.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    // The gate reads ownership WITH its observation time; tests drive the
    // ownership answer through agentOwnsForeground and observe it "now".
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({
      owned: await agentOwnsForeground(pid, agent),
      takenAt: Date.now(),
    })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { id: 'worker', paneKind: 'codex', codexSessionId: 'conversation', cwd: '/test' } }) } }))
import { readAgentLastMessage, extractCodexLastMessage } from './agent-last-message'
import { ptyManager } from './pty-manager'
import { AgentAutoReply, setAutoReplies } from './agent-auto-reply'
import type { AgentInteraction } from '../../shared/agent-interactions'


const internal = ptyManager as any
let id: string | undefined
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
afterEach(() => { if (id) ptyManager.kill(id); id = undefined; setAutoReplies(undefined); vi.useRealTimers(); vi.resetAllMocks() })

it('the real Codex rollout probe forwards its completed turn once and ignores working text', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 2000, lastAgentOutputAt: 2000 })
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const item: AgentInteraction = { id: 'request', source: { sessionId: 'sender', title: 'Sender' }, target: { sessionId: id, title: 'Worker' }, kind: 'message', status: 'delivered', at: 2000, updatedAt: 2000, text: 'Question', truncated: false }
  let captured: import('./agent-auto-reply-state').PendingAutoReply[] = []
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    captureReplyTurn: async turn => { captured = [{ original: item, text: turn.text!, capturedAt: turn.at }] },
    pendingAutoReplies: async () => captured,
  } }); setAutoReplies(router)
  const result = { found: true as const, conversationId: 'conversation', text: 'Still working', timestamp: 3000, turnStartedAt: 2001, turnEnded: false, fromCurrentTurn: true, truncated: false, totalChars: 13, codexTurn: { state: 'working' as 'working' | 'idle', at: 3000, turnId: 'turn' } }
  vi.mocked(readAgentLastMessage).mockResolvedValue(result)
  internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
  expect(send).not.toHaveBeenCalled()
  vi.setSystemTime(106_000)
  const aborted = extractCodexLastMessage([
    { timestamp: new Date(2001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
    { timestamp: new Date(3000).toISOString(), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Still working' }] } },
    { timestamp: new Date(3500).toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'turn' } },
  ].map(row => JSON.stringify(row)), true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ ...result, ...aborted })
  internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
  expect(send).not.toHaveBeenCalled()
  vi.setSystemTime(112_000)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ ...result, codexTurnStarts: [2001], codexHistoryComplete: true, codexCompletedTurns: [{ at: 4000, startedAt: 2001, turnId: 'turn', text: 'Final answer' }], text: 'Final answer', turnEnded: true, codexTurn: { state: 'idle', at: 4000, turnId: 'turn' } })
  internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
  expect(send).toHaveBeenCalledExactlyOnceWith(item, 'Final answer')
  vi.setSystemTime(118_000)
  internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
  expect(send).toHaveBeenCalledTimes(1)
})

it.each(['claude', 'codex'] as const)('real human Enter plus owned %s prompt start closes old replies; draft and Stop alone do not', async kind => {
  vi.useFakeTimers(); vi.setSystemTime(200000)
  id = ptyManager.create({ cwd: process.cwd(), kind })
  const session = internal.sessions.get(id)
  Object.assign(session, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 1000, lastAgentOutputAt: 1000 })
  const humanStarted = vi.fn()
  const router = new AgentAutoReply({ send: vi.fn(async () => true), log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    noteHumanReplyTurn: humanStarted, noteMissedReplyTurn: humanStarted, captureReplyTurn: async () => {}, pendingAutoReplies: async () => [],
  } }); setAutoReplies(router)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
    ...extractCodexLastMessage([JSON.stringify({ timestamp: new Date(201000).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'human' } })], true) })
  const own = vi.spyOn(internal, 'hookFromPane').mockReturnValue(true)
  const start = () => kind === 'claude' ? ptyManager.noteTurnStart(id!) : ptyManager.setCodexLifecycle(id!, 'working', { event: 'UserPromptSubmit' })
  try {
    ptyManager.write(id, 'my prompt')
    start()
    expect(humanStarted).not.toHaveBeenCalled()
    ptyManager.write(id, '\r')
    vi.setSystemTime(201000)
    ptyManager.setAgentHookState(id, 'stop') // clears the composer latch, but is not proof of a human turn start
    expect(humanStarted).not.toHaveBeenCalled()
    start(); await flush(); await router.settled()
    expect(humanStarted).toHaveBeenCalledTimes(1)
    start(); await flush(); await router.settled()
    expect(humanStarted).toHaveBeenCalledTimes(1)
  } finally { own.mockRestore() }
})

// X6 (review r3). Codex worker busy on A's typed brief M; the human queues a follow-up (real Enter) mid-turn.
// Codex finishes turn N (the answer to M) and at once starts N+1 from the queued prompt; its UserPromptSubmit hook
// reaches setCodexLifecycle before the ≥5 s rollout probe has seen N's completion. The new closure then closes M
// with "no reply captured" although turn N answered it. Real SQLite state helpers, real router, real PTY manager.
import Database from 'better-sqlite3'
import * as state from './agent-auto-reply-state'
it('X6 a human prompt queued into a busy Codex does not close the reply its current turn wrote', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 2000, lastAgentOutputAt: 2000 })
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const item: AgentInteraction = { id: 'M', source: { paneId: 'sender', sessionId: 'sender', title: 'Sender' }, target: { paneId: 'worker', sessionId: id, title: 'Worker' }, kind: 'message', status: 'delivered', at: 100_000, updatedAt: 100_000, text: 'Question M', truncated: false }
  state.recordReplyBegin(db, item)
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async (rid, at) => { state.noteReplyHandover(db, rid, at) },
    noteExplicitReply: async (f, t) => { state.noteExplicitReply(db, f, t) },
    noteHumanReplyTurn: async (from, before) => { state.closeMissedReplies(db, from, before) },
    captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) },
    pendingAutoReplies: async (limit, after) => state.pendingAutoReplies(db, limit, after),
  } }); setAutoReplies(router)
  try {
    s.lastBriefTypedAt = 100_000                     // M typed into the idle Codex (beforeDeliver → handover)
    await router.handed(item, 100_000)
    state.recordReplyFinish(db, { ...item, confirmation: 'transcript' }) // rollout receipt
    vi.setSystemTime(101_000)
    ptyManager.write(id, 'also check the docs'); ptyManager.write(id, '\r') // human queues a follow-up mid-turn
    vi.setSystemTime(103_000)                        // turn N task_complete ("Answer to M"), N+1 starts at once
    ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
    await flush(); await router.settled()
    vi.setSystemTime(106_000)                        // first rollout probe after N: N+1 is working
    vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', text: 'Answer to M', timestamp: 103_000, turnStartedAt: 103_001, turnEnded: false, fromCurrentTurn: false, truncated: false, totalChars: 11, codexTurn: { state: 'working', at: 103_001, turnId: 'n1' } } as any)
    internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
    const row = db.prepare('SELECT done, captured_text FROM auto_reply_state WHERE request_id=?').get('M')
    console.log('X6 row', JSON.stringify(row), 'sends', send.mock.calls.length)
    expect(row).not.toMatchObject({ done: 1, captured_text: null })
  } finally { db.close() }
})

const codexHistory = () => ({ found: true as const, conversationId: 'conversation', truncated: false, totalChars: 20,
  ...extractCodexLastMessage([
    { timestamp: new Date(100_001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'n' } },
    { timestamp: new Date(103_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'n', last_agent_message: 'Answer to M' } },
    { timestamp: new Date(103_001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'n1' } },
    { timestamp: new Date(104_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'n1', last_agent_message: 'Next turn text' } },
  ].map(row => JSON.stringify(row)), true),
})

it.each(['human-hook', 'human-poll', 'agent'] as const)('R3c completed Codex turn survives a queued %s turn before polling', async mode => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 2000, lastAgentOutputAt: 2000 })
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const item: AgentInteraction = { id: 'M', source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'worker', sessionId: id, title: 'Worker' }, kind: 'message', status: 'delivered', at: 100_000, updatedAt: 100_000, text: 'Question M', truncated: false }
  state.recordReplyBegin(db, item)
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const close = vi.fn(async (from: state.ReplyEndpoint, before?: number) => { state.closeMissedReplies(db, from, before) })
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async (rid, at) => { state.noteReplyHandover(db, rid, at) }, noteExplicitReply: async () => {},
    noteHumanReplyTurn: close, captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) },
    pendingAutoReplies: async (limit, after) => state.pendingAutoReplies(db, limit, after),
  } }); setAutoReplies(router)
  try {
    s.lastBriefTypedAt = 100_000
    await router.handed(item, 100_000); state.recordReplyFinish(db, { ...item, confirmation: 'transcript' })
    vi.setSystemTime(101_000)
    if (mode !== 'agent') { ptyManager.write(id, 'human follow-up'); ptyManager.write(id, '\r') }
    else {
      s.lastBriefTypedAt = 101_000 // another agent's prompt is queued while N is busy
      const next = { ...item, id: 'next', source: { sessionId: 'other', title: 'Other' } }
      state.recordReplyBegin(db, next); await router.handed(next, 101_000)
      state.recordReplyFinish(db, { ...next, confirmation: 'transcript' })
    }
    const late = { ...item, id: 'late' }
    state.recordReplyBegin(db, late); await router.handed(late, 104_001)
    vi.mocked(readAgentLastMessage).mockResolvedValue(codexHistory())
    vi.setSystemTime(106_000)
    if (mode === 'human-hook') ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
    internal.refreshCodexTurnEvidence(Date.now())
    if (mode === 'agent') s.residentGeneration++ // new turn paints while the historical read is in flight
    await flush(); await router.settled()
    expect(send).toHaveBeenCalledWith(item, 'Answer to M')
    expect(send).toHaveBeenCalledTimes(mode === 'agent' ? 2 : 1)
    if (mode === 'agent') expect(send.mock.calls[1]).toEqual([expect.objectContaining({ id: 'next' }), 'Next turn text'])
    expect(db.prepare('SELECT captured_text FROM auto_reply_state WHERE request_id=?').get('M')).toEqual({ captured_text: 'Answer to M' })
    expect(db.prepare('SELECT done FROM auto_reply_state WHERE request_id=?').get('M')).toEqual({ done: 0 })
    expect(db.prepare('SELECT done,captured_text FROM auto_reply_state WHERE request_id=?').get('late')).toEqual({ done: 0, captured_text: null })
  } finally { db.close() }
})

it.each(['claude', 'codex'] as const)('R3-M2b %s agent brief at or after stale Enter exempts its own row', async kind => {
  vi.useFakeTimers(); vi.setSystemTime(200_000)
  id = ptyManager.create({ cwd: process.cwd(), kind })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000 })
  const humanStarted = vi.fn()
  const router = new AgentAutoReply({ send: vi.fn(async () => true), log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    noteHumanReplyTurn: humanStarted, noteMissedReplyTurn: humanStarted, captureReplyTurn: async () => {}, pendingAutoReplies: async () => [],
  } }); setAutoReplies(router)
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
    ...extractCodexLastMessage([JSON.stringify({ timestamp: new Date(201000).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'human' } })], true) })
  const own = vi.spyOn(internal, 'hookFromPane').mockReturnValue(true)
  try {
    ptyManager.write(id, 'old human text'); ptyManager.write(id, '\r')
    s.lastBriefTypedAt = 200_000
    if (kind === 'claude') ptyManager.noteTurnStart(id)
    else ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
    await flush(); await router.settled()
    expect(humanStarted).not.toHaveBeenCalled()
    expect(s.replyHumanSubmitAt).toBeUndefined()
  } finally { own.mockRestore() }
})

it.each(['missing', 'throws', 'partial', 'unlocated'] as const)('Codex %s rollout keeps an unprovable row owed and fenced', async mode => {
  vi.useFakeTimers(); vi.setSystemTime(200000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, replyHumanSubmitAt: 101000 })
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const item: AgentInteraction = { id: 'M', source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'worker', sessionId: id, title: 'Worker' }, kind: 'message', status: 'delivered', at: 100000, updatedAt: 100000, text: 'M', truncated: false }
  state.recordReplyBegin(db, item); state.noteReplyHandover(db, item.id, 100000); state.recordReplyFinish(db, { ...item, confirmation: 'transcript' })
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    noteMissedReplyTurn: async input => { state.closeReplyWindow(db, input) },
    captureReplyTurn: async input => { state.captureReplyTurn(db, input) }, pendingAutoReplies: async () => state.pendingAutoReplies(db),
  } }); setAutoReplies(router)
  try {
    if (mode === 'throws') vi.mocked(readAgentLastMessage).mockRejectedValue(new Error('unreadable'))
    else if (mode === 'missing') vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: 'conversation', reason: 'missing' })
    else if (mode === 'unlocated') vi.mocked(readAgentLastMessage).mockResolvedValue({ ...codexHistory(), codexCompletedTurns: [{ at: 103000, turnId: 'unknown', text: 'Answer with no start record' }] })
    else vi.mocked(readAgentLastMessage).mockResolvedValue({ ...codexHistory(), codexHistoryComplete: false })
    ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
    await flush(); await router.settled()
    expect(send).not.toHaveBeenCalled()
    expect(db.prepare('SELECT done,captured_text FROM auto_reply_state').get()).toEqual({ done: 0, captured_text: null })
  } finally { db.close() }
})

it('a truncated Codex window cannot give an older owed row the later turn text', async () => {
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const item: AgentInteraction = { id: 'older', source: { sessionId: 'sender', title: 'Sender' }, target: { sessionId: 'worker', title: 'Worker' }, kind: 'message', status: 'delivered', at: 100, updatedAt: 100, text: 'older question', truncated: false }
  state.recordReplyBegin(db, item); state.noteReplyHandover(db, item.id, 100); state.recordReplyFinish(db, { ...item, confirmation: 'transcript' })
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) }, pendingAutoReplies: async () => state.pendingAutoReplies(db),
  } })
  try {
    await router.codexObserved(Promise.resolve({ ...codexHistory(), codexHistoryComplete: false }), { sessionId: 'worker' }, 0)
    expect(send).not.toHaveBeenCalled()
    expect(db.prepare('SELECT done,captured_text FROM auto_reply_state').get()).toEqual({ done: 0, captured_text: null })
  } finally { db.close() }
})

// X7 (review r4). Long Codex rollout (> the 1 MB first tail window, so codexHistoryComplete=false; the window still
// covers M's handover). The human interrupts M's turn (turn_aborted, no task_complete) and types P1; T2 answers P1.
// The r4 probe rightly keeps M owed (history incomplete). Then the latch moves on: either the human's next Enter (P2)
// overwrites replyHumanSubmitAt, or an agent brief Q clears it. The next probe's first loop now treats T2 (the
// human's P1 turn) as "completed before the boundary" and captures it for M: A receives the answer to P1.
const rows = (extra: object[]) => extractCodexLastMessage([
  { timestamp: new Date(99_000).toISOString(), type: 'event_msg', payload: { type: 'token_count' } },
  { timestamp: new Date(100_001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
  { timestamp: new Date(100_500).toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 't1' } },
  { timestamp: new Date(101_001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
  { timestamp: new Date(102_000).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't2', last_agent_message: 'Answer to human P1' } },
  ...extra,
].map(row => JSON.stringify(row)), true)
const read = (extra: object[]) => ({ found: true as const, conversationId: 'conversation', truncated: false, totalChars: 20, ...rows(extra), codexHistoryComplete: false })

it.each(['human-P2', 'agent-Q'] as const)('X7 an owed row kept open by incomplete history does not later take the human turn text (%s)', async mode => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 2000, lastAgentOutputAt: 2000 })
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const item: AgentInteraction = { id: 'M', source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'worker', sessionId: id, title: 'Worker' }, kind: 'message', status: 'delivered', at: 100_000, updatedAt: 100_000, text: 'Question M', truncated: false }
  state.recordReplyBegin(db, item)
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async (rid, at) => { state.noteReplyHandover(db, rid, at) }, noteExplicitReply: async () => {},
    noteHumanReplyTurn: async (from, before) => { state.closeMissedReplies(db, from, before) },
    captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) },
    pendingAutoReplies: async (limit, after) => state.pendingAutoReplies(db, limit, after),
  } }); setAutoReplies(router)
  try {
    s.lastBriefTypedAt = 100_000
    await router.handed(item, 100_000); state.recordReplyFinish(db, { ...item, confirmation: 'transcript' })
    vi.setSystemTime(101_000)
    ptyManager.write(id, 'stop, do P1 instead'); ptyManager.write(id, '\r')   // human interrupts and redirects
    vi.mocked(readAgentLastMessage).mockResolvedValue(read([]))
    vi.setSystemTime(106_000)
    internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
    const kept = db.prepare('SELECT done, captured_text FROM auto_reply_state WHERE request_id=?').get('M')
    vi.setSystemTime(107_000)
    if (mode === 'human-P2') { ptyManager.write(id, 'now P2'); ptyManager.write(id, '\r') }
    else {
      s.lastBriefTypedAt = 107_000
      const q = { ...item, id: 'Q', source: { sessionId: 'other', title: 'Other' } }
      state.recordReplyBegin(db, q); await router.handed(q, 107_000); state.recordReplyFinish(db, { ...q, confirmation: 'transcript' })
    }
    vi.mocked(readAgentLastMessage).mockResolvedValue(read([
      { timestamp: new Date(107_001).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't3' } },
    ]))
    vi.setSystemTime(112_000)
    internal.refreshCodexTurnEvidence(Date.now()); await flush(); await router.settled()
    console.log('X7', mode, 'after P1 probe', JSON.stringify(kept), 'sends', JSON.stringify(send.mock.calls.map(c => [(c[0] as AgentInteraction).id, c[1]])))
    expect(kept).toEqual({ done: 0, captured_text: null })
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'M' }), 'Answer to human P1')
  } finally { db.close() }
})

// X8 (review r4, not a regression). M's turn ends without a final answer (Esc → turn_aborted, or task_complete with
// last_agent_message null); then B's brief Q runs. Both owed rows match Q's turn (handed_at <= task_started): A gets B's answer.
it.each(['aborted', 'null-message'] as const)('X8 an unanswered M does not take the next agent brief answer (%s)', async mode => {
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const mk = (rid: string, src: string, at: number): AgentInteraction => ({ id: rid, source: { sessionId: src, title: src }, target: { sessionId: 'worker', title: 'Worker' }, kind: 'message', status: 'delivered', at, updatedAt: at, text: rid, truncated: false })
  for (const [rid, src, at] of [['M', 'A', 100], ['Q', 'B', 200]] as const) { const it = mk(rid, src, at); state.recordReplyBegin(db, it); state.noteReplyHandover(db, rid, at); state.recordReplyFinish(db, { ...it, confirmation: 'transcript' }) }
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const router = new AgentAutoReply({ send, log: vi.fn(), state: {
    noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
    captureReplyTurn: async turn => { state.captureReplyTurn(db, turn) }, pendingAutoReplies: async () => state.pendingAutoReplies(db),
  } })
  const end = mode === 'aborted' ? { type: 'turn_aborted', turn_id: 't1' } : { type: 'task_complete', turn_id: 't1', last_agent_message: null }
  const msg = { found: true as const, conversationId: 'c', truncated: false, totalChars: 1, ...extractCodexLastMessage([
    { timestamp: new Date(101).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    { timestamp: new Date(150).toISOString(), type: 'event_msg', payload: end },
    { timestamp: new Date(201).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
    { timestamp: new Date(250).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't2', last_agent_message: 'Answer to Q' } },
  ].map(r => JSON.stringify(r)), true) }
  try {
    await router.codexObserved(Promise.resolve(msg), { sessionId: 'worker' }, 0)
    console.log('X8', mode, JSON.stringify(send.mock.calls.map(c => [(c[0] as AgentInteraction).id, c[1]])))
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'M' }), 'Answer to Q')
  } finally { db.close() }
})

import { InteractionStore } from './agent-interactions'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
it.each(['aborted', 'null-message', 'human'] as const)('R4a first-turn ownership and notice survive restart (%s)', async mode => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-turn-owner-')), path = join(dir, 'history.json')
  let store = new InteractionStore(path, () => 500)
  const from = { paneId: 'worker', sessionId: 'worker', title: 'Worker' }
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  try {
    const m = await store.begin({ source: { paneId: 'A', sessionId: 'A', title: 'A' }, target: from, kind: 'message', text: 'M' })
    const q = await store.begin({ source: { paneId: 'B', sessionId: 'B', title: 'B' }, target: from, kind: 'message', text: 'Q' })
    const old = await store.begin({ source: { paneId: 'old', sessionId: 'old', title: 'old' }, target: from, kind: 'message', text: 'outside window' })
    for (const [item, at] of [[old, 50], [m, 100], [q, 200]] as const) { await store.noteReplyHandover(item.id, at); await store.finish(item.id, 'delivered', undefined, 'transcript') }
    const end = mode === 'aborted' ? { type: 'turn_aborted', turn_id: 't1' } : { type: 'task_complete', turn_id: 't1', last_agent_message: mode === 'human' ? 'human-only text' : null }
    const msg = { found: true as const, conversationId: 'c', truncated: false, totalChars: 1, ...extractCodexLastMessage([
      { timestamp: new Date(90).toISOString(), type: 'event_msg', payload: { type: 'token_count' } },
      { timestamp: new Date(101).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
      { timestamp: new Date(150).toISOString(), type: 'event_msg', payload: end },
      { timestamp: new Date(201).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
      { timestamp: new Date(250).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't2', last_agent_message: 'Answer to Q' } },
    ].map(r => JSON.stringify(r)), true), codexHistoryComplete: false }
    const router = new AgentAutoReply({ send, log: vi.fn(), state: store })
    await router.codexObserved(Promise.resolve(msg), from, 0, mode === 'human' ? 100 : undefined)
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: q.id }), 'Answer to Q')
    expect(await store.notices()).toEqual([expect.objectContaining({ interactionId: m.id, item: expect.objectContaining({ error: expect.stringContaining('no reply captured:') }) })])
    expect(await store.get(m.id)).toMatchObject({ status: 'delivered' })
    await store.dispose(); store = new InteractionStore(path, () => 600)
    send.mockClear()
    const restarted = new AgentAutoReply({ send, log: vi.fn(), state: store })
    await restarted.codexObserved(Promise.resolve(msg), from, 0) // human latch gone after restart
    expect(send.mock.calls.every(([item]) => item.id === q.id)).toBe(true)
    expect(await store.notices()).toHaveLength(1)
    // A later wider read must not undo the fence when the transient human latch is gone.
    await restarted.codexObserved(Promise.resolve({ ...msg, codexHistoryComplete: true }), from, 0)
    expect(send.mock.calls.every(([item]) => item.id === q.id)).toBe(true)
    expect(await store.notices()).toHaveLength(2)
    const db = new Database(path + '.sqlite')
    expect(db.prepare('SELECT done,captured_text FROM auto_reply_state WHERE request_id=?').get(old.id)).toEqual({ done: 1, captured_text: null })
    db.close()
  } finally { await store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('a handover exactly at the previous start cannot borrow the next turn answer', async () => {
  const db = new Database(':memory:'); state.ensureAutoReplySchema(db)
  const send = vi.fn(async (_item: AgentInteraction, _text: string) => true)
  const from = { sessionId: 'worker' }
  try {
    for (const at of [100, 101, 102]) {
      const item: AgentInteraction = { id: String(at), source: { sessionId: 'sender', title: 'Sender' }, target: { ...from, title: 'Worker' }, kind: 'message', status: 'delivered', at, updatedAt: at, text: 'question', truncated: false }
      state.recordReplyBegin(db, item); state.noteReplyHandover(db, item.id, at); state.recordReplyFinish(db, { ...item, confirmation: 'transcript' })
    }
    const router = new AgentAutoReply({ send, log: vi.fn(), state: { noteReplyHandover: async () => {}, noteExplicitReply: async () => {},
      captureReplyTurn: async input => { state.captureReplyTurn(db, input) }, pendingAutoReplies: async () => state.pendingAutoReplies(db) } })
    await router.codexObserved(Promise.resolve({ found: true, conversationId: 'c', truncated: false, totalChars: 1, ...extractCodexLastMessage([
      { timestamp: new Date(101).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
      { timestamp: new Date(150).toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 't1' } },
      { timestamp: new Date(201).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
      { timestamp: new Date(250).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't2', last_agent_message: 'Only for 102' } },
    ].map(row => JSON.stringify(row)), true) }), from, 0)
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '102' }), 'Only for 102')
  } finally { db.close() }
})

it.each(['task_complete', 'turn_aborted', 'idle'] as const)('real PTY Codex %s releases the next brief only after the submitted turn', async mode => {
  vi.useFakeTimers(); vi.setSystemTime(200000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const session = internal.sessions.get(id)
  Object.assign(session, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 1000, lastAgentOutputAt: 1000 })
  ptyManager.setSerialInboxPersistence({ save: async () => {}, remove: async () => {} })
  const hold = vi.spyOn(internal, 'inboxQuickHold').mockReturnValue({ hold: false })
  const deliver = vi.spyOn(internal, 'deliverFromInbox').mockResolvedValue({ typed: true, submitted: true, method: 'raw' })
  try {
    await ptyManager.queueInput(id, 'first').delivery
    const second = ptyManager.queueInput(id, 'second'); await second.decided
    expect(deliver).toHaveBeenCalledTimes(1)
    const observe = async (startedAt: number, at: number) => {
      vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
        text: null, timestamp: at, turnStartedAt: startedAt, turnEnded: true, fromCurrentTurn: true,
        codexCompletedTurns: [{ startedAt, at, turnId: 'turn', text: null, aborted: mode === 'turn_aborted' }] })
      internal.refreshCodexTurnEvidence(Date.now(), id); await flush()
    }
    await observe(100000, 200100) // older busy turn, not the submitted brief
    expect(deliver).toHaveBeenCalledTimes(1)
    vi.setSystemTime(201000)
    if (mode === 'idle') {
      ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
      vi.setSystemTime(202000); ptyManager.setCodexLifecycle(id, 'idle', { event: 'Stop' }); await flush()
    } else await observe(200500, 201000)
    await second.delivery
    expect(deliver.mock.calls.map(c => c[1])).toEqual(['first', 'second'])
  } finally { hold.mockRestore(); deliver.mockRestore(); ptyManager.setSerialInboxPersistence(undefined) }
})

it.each(['rollout', 'hook'] as const)('real PTY holds an automatic brief behind a submitted human prompt until its %s start', async evidence => {
  vi.useFakeTimers(); vi.setSystemTime(200000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const session = internal.sessions.get(id)
  Object.assign(session, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 1000, lastAgentOutputAt: 1000 })
  ptyManager.setSerialInboxPersistence({ save: async () => {}, remove: async () => {} })
  const hold = vi.spyOn(internal, 'inboxQuickHold').mockReturnValue({ hold: false })
  const deliver = vi.spyOn(internal, 'deliverFromInbox').mockResolvedValue({ typed: true, submitted: true, method: 'raw' })
  try {
    ptyManager.write(id, 'human follow-up'); ptyManager.write(id, '\r')
    const brief = ptyManager.queueInput(id, 'automatic brief'); await brief.decided
    expect(deliver).not.toHaveBeenCalled()
    vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
      text: null, timestamp: 200100, turnStartedAt: 100000, turnEnded: true, fromCurrentTurn: true,
      codexTurnStarts: [100000], codexCompletedTurns: [{ startedAt: 100000, at: 200100, turnId: 'older', text: null }] })
    internal.refreshCodexTurnEvidence(Date.now(), id); await flush()
    await internal.draftInbox.deliverNowChecked(id)
    expect(deliver).not.toHaveBeenCalled() // older busy turn ending is not the pending human starting
    vi.setSystemTime(201000)
    if (evidence === 'hook') ptyManager.setCodexLifecycle(id, 'working', { event: 'UserPromptSubmit' })
    else {
      vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
        text: null, timestamp: 200500, turnStartedAt: 200500, turnEnded: false, fromCurrentTurn: true, codexTurnStarts: [100000, 200500] })
      internal.refreshCodexTurnEvidence(Date.now(), id); await flush()
    }
    await internal.draftInbox.deliverNowChecked(id); await brief.delivery
    expect(deliver).toHaveBeenCalledTimes(1)
  } finally { hold.mockRestore(); deliver.mockRestore(); ptyManager.setSerialInboxPersistence(undefined) }
})
