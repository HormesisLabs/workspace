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
import { setAutoReplies } from './agent-auto-reply'


const internal = ptyManager as any
let id: string | undefined
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
import { DraftInbox } from './draft-inbox'

// X12a (review r8). Any human Enter in a Codex pane sets codexHumanPendingAt (not only one that sends a prompt):
// "/status", an empty-composer Enter, or Enter accepting a completion popup start no turn. Only a later task_started,
// a UserPromptSubmit hook or the submit guard clear it. Nothing bounds it.
it('X12a a human Enter that starts no Codex turn does not leave the human-pending latch set indefinitely', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000, lastOutputAt: 2000, lastAgentOutputAt: 2000 })
  vi.mocked(readAgentLastMessage).mockResolvedValue({ found: true, conversationId: 'conversation', truncated: false, totalChars: 0,
    ...extractCodexLastMessage([JSON.stringify({ timestamp: new Date(1500).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 'old' } }),
      JSON.stringify({ timestamp: new Date(1900).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'old', last_agent_message: 'done' } })], true) })
  ptyManager.write(id, '/status'); ptyManager.write(id, '\r')   // a slash command: Codex prints status, starts no task
  const setAt = s.codexHumanPendingAt
  for (let t = 1; t <= 4; t++) {                                   // 20 minutes of idle rollout polls, no new task_started
    vi.setSystemTime(100_000 + t * 5 * 60_000)
    internal.refreshCodexTurnEvidence(Date.now()); await flush()
  }
  console.log('X12a latch set at', setAt, 'after 20 min', s.codexHumanPendingAt)
  expect(setAt).toBe(100_000)
  expect(s.codexHumanPendingAt).toBeUndefined()
})

// X12b. While that latch holds, a brief gets the 15-minute notice telling the human to use Deliver now, but a fresh
// Deliver now after the limit still parks it: humanPending is excluded from the override.
it('X12b after the hold limit a fresh Deliver now delivers a brief held only by a stale human-pending latch', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const notice = vi.fn(async (_session: string, _item: unknown, _reason: string) => {})
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, humanPending: () => true, notice, save: async () => {}, remove: async () => {} } } as any, () => Date.now())
  try {
    const brief = inbox.submit('codex', 'agent brief'); await brief.decided
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    await inbox.deliverNowChecked('codex'); await vi.advanceTimersByTimeAsync(1_000)
    console.log('X12b notices', JSON.stringify(notice.mock.calls.map(c => c[2])), 'delivered', deliver.mock.calls.length, 'chip', JSON.stringify(inbox.waiting('codex')[0]?.reason))
    expect(deliver).toHaveBeenCalledTimes(1)
  } finally { inbox.dispose() }
})

afterEach(() => { if (id) ptyManager.kill(id); id = undefined; setAutoReplies(undefined); vi.useRealTimers(); vi.resetAllMocks() })

it('idle evidence waits for the short window, while working or unreadable evidence keeps the human hold', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
  const s = internal.sessions.get(id)
  Object.assign(s, { agentStartedAt: 1000, bootSettled: true, sawAgentPaint: true, promptReadyAt: 1000 })
  ptyManager.write(id, '\r')
  const result = { found: true as const, conversationId: 'conversation', truncated: false, totalChars: 0, text: null,
    timestamp: 1900, turnStartedAt: 1500, turnEnded: true, fromCurrentTurn: true, codexTurnStarts: [1500], codexTurn: { state: 'idle' as const, at: 1900 } }
  const read = async (at: number, value: any) => { vi.setSystemTime(at); vi.mocked(readAgentLastMessage).mockResolvedValue(value); internal.refreshCodexTurnEvidence(Date.now(), id); await flush() }
  await read(129_000, result); expect(s.codexHumanPendingAt).toBe(100_000)
  await read(131_000, { ...result, codexTurn: { state: 'working', at: 1900 } }); expect(s.codexHumanPendingAt).toBe(100_000)
  await read(132_000, { found: false }); expect(s.codexHumanPendingAt).toBe(100_000)
  await read(133_000, result); expect(s.codexHumanPendingAt).toBeUndefined()
})

it('a stale human latch override needs a fresh click and a clear composer', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  let draft = true
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => draft ? { hold: true, draft: true, reason: 'human draft' } : { hold: false }, deliver,
    serial: { enabled: () => true, humanPending: () => true, notice: async () => {}, save: async () => {}, remove: async () => {} } })
  try {
    await inbox.submit('codex', 'brief').decided
    await inbox.deliverNowChecked('codex')
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(deliver).not.toHaveBeenCalled()
    await inbox.deliverNowChecked('codex'); expect(deliver).not.toHaveBeenCalled()
    draft = false; await vi.advanceTimersByTimeAsync(1000); expect(deliver).not.toHaveBeenCalled()
    await inbox.deliverNowChecked('codex'); expect(deliver).toHaveBeenCalledTimes(1)
  } finally { inbox.dispose() }
})
