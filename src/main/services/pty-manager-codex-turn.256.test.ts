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
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { paneKind: 'codex', codexSessionId: 'conversation', cwd: '/test' } }) } }))
import { readAgentLastMessage } from './agent-last-message'
import { ptyManager } from './pty-manager'


// Timing from Growth PM's measured rollout, 29 Sep; messages/commands omitted.
const END = Date.parse('2026-09-29T11:06:44.983Z')
const START = Date.parse('2026-09-29T10:58:37.331Z')
const NOW = END + 1000
const internal = ptyManager as any
const ids: string[] = []
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
function pane() {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' }); ids.push(id)
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: START - 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: START, lastOutputAt: END, lastAgentOutputAt: END })
  return { id, s }
}
function evidence(state: 'working' | 'idle', at = state === 'idle' ? END : START) {
  return { found: true as const, conversationId: 'conversation', text: null, timestamp: null, turnStartedAt: START, turnEnded: state === 'idle', fromCurrentTurn: null, truncated: false, totalChars: 0,
    codexTurn: { state, at, turnId: 'turn' } }
}
async function refresh(msg = evidence('idle')) {
  vi.mocked(readAgentLastMessage).mockResolvedValue(msg)
  ptyManager.getAgentStates(); await flush()
}
afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks() })

it('recorded Growth PM completion settles the final POST even when stop notify is missing', async () => {
  const { id } = pane()
  vi.setSystemTime(Date.parse('2026-09-29T11:06:39.586Z'))
  ptyManager.setCodexLifecycle(id, 'working', { event: 'PostToolUse', toolUseId: 'last-call' })
  vi.setSystemTime(NOW)
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  await refresh()
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  expect(ptyManager.getAgentActivity().get(id)?.state).toBe('idle')
  expect(ptyManager.getAgentStateCounts().running).toBe(0)
  expect(ptyManager.getBusyClaudeSessionIds()).not.toContain(id)
})

it.each(['idle', 'awaiting', 'no-hook'] as const)('a new quiet reasoning turn supersedes %s without a start hook', async previous => {
  const { id, s } = pane()
  vi.setSystemTime(START - 500)
  if (previous !== 'no-hook') ptyManager.setCodexLifecycle(id, previous)
  s.lastOutputAt = s.lastAgentOutputAt = START
  vi.setSystemTime(NOW)
  await refresh(evidence('working'))
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  expect(ptyManager.getAgentStateCounts().running).toBe(1)
  expect(ptyManager.getBusyClaudeSessionIds()).toContain(id)
})

it.each(['blocked', 'awaiting'] as const)('rollout never retires a pending native %s obligation', async state => {
  const { id } = pane()
  vi.setSystemTime(END - 100)
  ptyManager.setCodexLifecycle(id, state, { event: state === 'blocked' ? 'PermissionRequest' : 'PreToolUse', toolUseId: 'pending' })
  vi.setSystemTime(NOW)
  await refresh()
  expect(ptyManager.getAgentStates()[id]).toBe(state)
  expect(ptyManager.getCodexPendingRequests(id)).toEqual(['call:pending'])
})

it.each(['input','same-ms-input','hook','conversation','generation','stale','future','old-run','output'] as const)('rejects %s completion evidence', async guard => {
  const { id, s } = pane()
  vi.setSystemTime(END - 100); ptyManager.setCodexLifecycle(id, 'working'); vi.setSystemTime(NOW)
  await refresh()
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  if (guard === 'input') s.lastBriefTypedAt = NOW
  if (guard === 'same-ms-input') s.lastHumanInputAt = END
  if (guard === 'hook') ptyManager.setCodexLifecycle(id, 'working')
  if (guard === 'conversation') s.codexTurnEvidence.conversationId = 'other'
  if (guard === 'generation') s.residentGeneration = (s.residentGeneration ?? 0) + 1
  if (guard === 'stale') { vi.setSystemTime(NOW + 16000); vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(() => {})) }
  if (guard === 'future') s.codexTurnEvidence.at = NOW + 1000
  if (guard === 'old-run') s.agentStartedAt = NOW
  if (guard === 'output') s.pty.onData.mock.calls[0][0]('autonomous output')
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it('output during an in-flight read invalidates even a same-ms completion and cannot be rearmed', async () => {
  const { id, s } = pane()
  vi.setSystemTime(END - 100); ptyManager.setCodexLifecycle(id, 'working'); vi.setSystemTime(NOW)
  let finish!: (v: any) => void
  vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(r => { finish = r }))
  ptyManager.getAgentStates(); await flush()
  s.pty.onData.mock.calls[0][0]('new work')
  finish(evidence('idle')); await flush()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
  vi.setSystemTime(NOW + 6000); await refresh()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})


it('missing, unreadable, or wrong-conversation refresh cannot settle a working hook', async () => {
  const { id, s } = pane()
  vi.setSystemTime(END - 100); ptyManager.setCodexLifecycle(id, 'working'); vi.setSystemTime(NOW)
  await refresh()
  expect(ptyManager.getAgentStates()[id]).toBe('idle')
  for (const mode of ['missing', 'throw', 'wrong']) {
    vi.setSystemTime(Date.now() + 6000)
    if (mode === 'throw') vi.mocked(readAgentLastMessage).mockRejectedValue(new Error('unreadable'))
    else vi.mocked(readAgentLastMessage).mockResolvedValue(mode === 'missing'
      ? { found: false, conversationId: 'conversation', reason: 'missing' }
      : { ...evidence('idle'), conversationId: 'different' })
    ptyManager.getAgentStates(); await flush()
    expect(s.codexTurnEvidence).toBeUndefined()
    expect(ptyManager.getAgentStates()[id]).toBe('working')
  }
})

it('active rollout evidence also corrects unknown before prompt readiness was latched', async () => {
  const { id, s } = pane()
  s.lastOutputAt = s.lastAgentOutputAt = START
  s.promptReadyAt = undefined; s.sawAgentPaint = false
  await refresh(evidence('working'))
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})

it.each(['deferred','suspended','no-start'])('does not probe a %s Codex pane', async mode => {
  const { s } = pane()
  if (mode === 'deferred') s.pendingAutoCommand = 'codex resume conversation'
  if (mode === 'suspended') s.suspendedUntilReveal = true
  if (mode === 'no-start') s.agentStartedAt = undefined
  await refresh()
  expect(readAgentLastMessage).not.toHaveBeenCalled()
})

it('coalesces pending reads and rejects a response from before restart', async () => {
  const { id, s } = pane()
  vi.setSystemTime(END - 100); ptyManager.setCodexLifecycle(id, 'working'); vi.setSystemTime(NOW)
  let finish!: (v: any) => void
  vi.mocked(readAgentLastMessage).mockImplementation(() => new Promise(r => { finish = r }))
  ptyManager.getAgentStates(); ptyManager.getAgentActivity(); ptyManager.getAgentStateCounts(); await flush()
  expect(readAgentLastMessage).toHaveBeenCalledTimes(1)
  s.residentGeneration = (s.residentGeneration ?? 0) + 1
  finish(evidence('idle')); await flush()
  expect(s.codexTurnEvidence).toBeUndefined()
  expect(ptyManager.getAgentStates()[id]).toBe('working')
})


it.each([false, true])('completion preserves a final question only until a newer turn starts (new turn=%s)', async newerTurn => {
  const { id } = pane()
  vi.setSystemTime(newerTurn ? START - 500 : END - 100)
  ptyManager.setCodexLifecycle(id, 'awaiting') // notify says the completed turn asked a question
  vi.setSystemTime(NOW)
  await refresh(evidence('idle'))
  expect(ptyManager.getAgentStates()[id]).toBe(newerTurn ? 'idle' : 'awaiting')
})


// the agent's P1: a missed start hook while Codex redraws its Working timer.
// Poll through two five-second refreshes, including every interval between them.
it.each(['idle', 'awaiting', 'no-hook'] as const)('P1 animated turn stays working in all 24 samples after %s', async previous => {
  const { id, s } = pane()
  vi.setSystemTime(START - 500)
  if (previous !== 'no-hook') ptyManager.setCodexLifecycle(id, previous)
  s.lastOutputAt = s.lastAgentOutputAt = START
  vi.mocked(readAgentLastMessage).mockResolvedValue(evidence('working', NOW - 200))
  const states: string[] = []
  for (let elapsed = 0; elapsed < 12_000; elapsed += 500) {
    vi.setSystemTime(NOW + elapsed)
    s.pty.onData.mock.calls[0][0]('\x1b[2K• Working (' + elapsed / 1000 + 's • esc to interrupt)')
    ptyManager.getAgentStates(); await flush()
    states.push(ptyManager.getAgentStates()[id])
  }
  expect(states).toEqual(Array(24).fill('working'))
})
