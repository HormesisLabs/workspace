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
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { paneKind: 'claude', claudeSessionId: 'conversation', cwd: '/test' } }) } }))
import { readAgentLastMessage, extractClaudeLastMessage } from './agent-last-message'
import * as busy from '../../shared/agent-busy'
import { ptyManager } from './pty-manager'


const NOW = 1_800_000_000_000
const ids: string[] = []
const internal = ptyManager as any
const transcript = (ended = true, at = NOW - 1000) => extractClaudeLastMessage([
  JSON.stringify({ type: 'user', timestamp: new Date(at - 1000).toISOString(), message: { content: 'continue' } }),
  JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'text', text: 'Ready for the next instruction.' }], stop_reason: ended ? 'end_turn' : null } }),
])
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
function pane() {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' }); ids.push(id)
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: NOW - 10000, bootSettled: true, sawAgentPaint: true, promptReadyAt: NOW - 9000, lastOutputAt: NOW, lastAgentOutputAt: NOW })
  return { id, s }
}
afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks() })

it('QA-33: a read confirming the final paint settles sidebar, card source, tally and quit guard', async () => {
  const { id, s } = pane()
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 })
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  await flush()
  s.lastAgentOutputAt = NOW // the output already covered by the completed read
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  expect(ptyManager.getAgentActivity().get(id)?.state).toBe('idle')
  expect(ptyManager.getAgentStateCounts().running).toBe(0)
  expect(ptyManager.getBusyClaudeSessionIds()).not.toContain(id)
})

it.each(['open', 'missing', 'old', 'new-input', 'blocked', 'awaiting'])('does not let ended history override %s evidence', async kind => {
  const { id, s } = pane()
  const msg = transcript(kind !== 'open', kind === 'old' ? NOW - 20000 : NOW - 1000)
  vi.mocked(readAgentLastMessage).mockResolvedValue(kind === 'missing' ? { found: false, conversationId: 'conversation', reason: 'unreadable' } : { found: true, conversationId: 'conversation', ...msg, truncated: false, totalChars: 1 })
  if (kind === 'new-input') s.lastBriefTypedAt = NOW
  if (kind === 'blocked') ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
  if (kind === 'awaiting') ptyManager.setAgentHookState(id, 'stop', undefined, true)
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe(kind === 'blocked' ? 'blocked' : kind === 'awaiting' ? 'awaiting' : 'working')
})

it('a later prompt reopens the turn; cached end cannot hide newly delivered input', async () => {
  const { id, s } = pane()
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  s.lastBriefTypedAt = NOW; s.lastAgentOutputAt = NOW
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  vi.setSystemTime(NOW + 6000); s.lastAgentOutputAt = NOW + 6000
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(false, NOW + 5000), truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})


it('a read finishing after input or a new agent generation cannot settle that new work', async () => {
  const { id, s } = pane()
  let resolve!: (value: Awaited<ReturnType<typeof readAgentLastMessage>>) => void
  vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(r => { resolve = r }))
  ptyManager.getAgentStates(); await flush()
  s.lastBriefTypedAt = NOW
  resolve({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 }); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  vi.setSystemTime(NOW + 6000); s.lastAgentOutputAt = NOW + 6000
  ptyManager.getAgentStates(); await flush()
  s.residentGeneration = (s.residentGeneration ?? 0) + 1
  resolve({ found: true, conversationId: 'conversation', ...transcript(true, NOW + 5000), truncated: false, totalChars: 1 }); await flush()
  expect(s.claudeTurnEnd?.at).not.toBe(NOW + 5000)
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it.each(['deferred', 'suspended', 'no-start'])('does not probe a %s pane', async mode => {
  const { s } = pane()
  if (mode === 'deferred') s.pendingAutoCommand = 'claude --resume conversation'
  if (mode === 'suspended') s.suspendedUntilReveal = true
  if (mode === 'no-start') s.agentStartedAt = undefined
  ptyManager.getAgentStates(); await flush()
  expect(readAgentLastMessage).not.toHaveBeenCalled()
})

it('unreadable refresh removes old evidence and repeated state reads coalesce', async () => {
  const { id, s } = pane()
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); ptyManager.getAgentStates(); await flush()
  expect(readAgentLastMessage).toHaveBeenCalledTimes(1)
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  vi.setSystemTime(NOW + 6000); s.lastAgentOutputAt = NOW + 6000
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: false, conversationId: 'conversation', reason: 'unreadable' })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})


const settled = async () => {
  const p = pane()
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[p.id]).toBe('idle')
  return p
}
const output = (s: any, text = 'autonomous turn output') => s.pty.onData.mock.calls[0][0](text)

it('R1: autonomous output invalidates completion synchronously, even in the same millisecond', async () => {
  const { id, s } = await settled()
  output(s)
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  expect(ptyManager.getAgentStateCounts().running).toBe(1)
  expect(ptyManager.getBusyClaudeSessionIds()).toContain(id)
  // Until a newer completion is read, a cached old final answer cannot re-arm the mask.
  for (let t = 1000; t <= 7000; t += 1000) {
    vi.setSystemTime(NOW + t); output(s)
    expect(ptyManager.getAgentStates()[id]).toBe('working')
    await flush()
    expect(ptyManager.getAgentStates()[id]).toBe('working')
  }
  vi.setSystemTime(NOW + 12000); output(s, 'new turn finished')
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(true, NOW + 11000), truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
})

it('R1: newer output stamps also prevent stale completion from masking work', async () => {
  const { id, s } = await settled()
  vi.setSystemTime(NOW + 1000)
  s.lastOutputAt = s.lastAgentOutputAt = NOW + 1000
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it('Q1: a keystroke alone invalidates the completed answer before any echo', async () => {
  const { id, s } = await settled()
  vi.setSystemTime(NOW + 500)
  // Isolate this timestamp from write()'s separate resident-generation guard.
  s.lastHumanInputAt = NOW + 500
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it('Q3: a tool hook alone invalidates the completed answer before any output', async () => {
  const { id } = await settled()
  vi.setSystemTime(NOW + 500)
  ptyManager.clearAgentBlockedOnToolUse(id)
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it('Q4: another conversation cannot supply this pane completion', async () => {
  const { id, s } = await settled()
  s.claudeTurnEnd.conversationId = 'other-conversation'
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it('Q5: at 16 seconds stale evidence stops masking raw classifier facts while a refresh is pending', async () => {
  const { id } = await settled()
  vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(() => {}))
  const classify = vi.spyOn(busy, 'classifyAgentPane')
  vi.setSystemTime(NOW + 16000)
  ptyManager.getAgentStates()
  // Output is now quiet either way; inspect the actual classifier facts to isolate expiry
  // from the independent output invalidator. An expired read must no longer zero the stamp.
  expect(classify.mock.calls.at(-1)?.[0].lastOutputAt).toBe(NOW)
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
})

it('Q7: a final answer from a previous turn cannot settle this turn', async () => {
  const { id } = pane()
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...transcript(), fromCurrentTurn: false, truncated: false, totalChars: 1 })
  ptyManager.getAgentStates(); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})


it('transcript growth starting an autonomous turn clears the cached end without input or tool hooks', async () => {
  const { s } = await settled()
  const grown = extractClaudeLastMessage([
    JSON.stringify({ type: 'assistant', timestamp: new Date(NOW - 1000).toISOString(), message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }),
    JSON.stringify({ type: 'user', timestamp: new Date(NOW + 1000).toISOString(), origin: { kind: 'task-notification' }, message: { content: '<task-notification>wake up</task-notification>' } }),
  ])
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', ...grown, truncated: false, totalChars: 1 })
  vi.setSystemTime(NOW + 5000)
  ptyManager.getAgentStates(); await flush()
  expect(s.claudeTurnEnd).toBeUndefined()
})


it('R1: output while a refresh is pending cannot be hidden by that late completion', async () => {
  const { id, s } = await settled()
  let finish!: (v: Awaited<ReturnType<typeof readAgentLastMessage>>) => void
  vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(r => { finish = r }))
  vi.setSystemTime(NOW + 5000)
  ptyManager.getAgentStates(); await flush()
  output(s)
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  finish({ found: true, conversationId: 'conversation', ...transcript(), truncated: false, totalChars: 1 })
  await flush()
  expect(s.claudeTurnEnd).toBeUndefined()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})
