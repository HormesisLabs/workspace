/** 414 on the delivery path: the brief the agent receives ends with its task line (the ledger keeps the brief as
 *  sent), the receipt gets its delivery mode, and a delivered task brief asks the close host for explicit replacements. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { taskLine } from '../../shared/task-id'

const h = vi.hoisted(() => ({
  begin: vi.fn(async (input: { kind: string }) => ({ id: 'int-1', ...(input.kind === 'delegation' || input.kind === 'review' ? { taskId: 'T-4F2A9K' } : {}) })),
  finish: vi.fn(async () => {}),
  noteDelivery: vi.fn(async () => true),
  followUps: vi.fn(async () => []),
  handedAtStop: vi.fn(),
  result: { typed: true, submitted: true, method: 'bracketed-paste' } as { typed: boolean; submitted: boolean; method: 'bracketed-paste' | 'raw' | 'hook'; boundary?: 'PostToolUse' | 'Stop' | 'wake' },
  typedText: [] as string[],
  confirmed: [] as string[],
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ begin: h.begin, finish: h.finish, noteDelivery: h.noteDelivery }) }))
vi.mock('./delegation-close-host', () => ({ delegationCloses: () => ({ followUps: h.followUps, handedAtStop: h.handedAtStop }) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    getAssignedClaudeSessionId: () => null,
    queueInput: (_id: string, text: string, meta: { beforeDeliver?: () => Promise<void> }) => {
      h.typedText.push(text)
      const delivery = (async () => { await meta.beforeDeliver?.(); return h.result })()
      return { itemId: 'inbox-1', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery }
    },
  },
  sanitizePasteBody: (s: string) => s,
}))
vi.mock('./tab-store', () => ({
  tabStore: { listActiveAgentPanes: () => [
    { sessionId: 'lead', paneId: 'lead-pane', tabId: 'lt', domainId: 'proj', title: 'Orchestrator', tabTitle: 'Orch', cwd: '/w', kind: 'claude', claudeSessionId: 'c-lead' },
    { sessionId: 's1', paneId: 'p1', tabId: 't1', domainId: 'proj', title: 'Ada', tabTitle: 'Ada', cwd: '/w', kind: 'claude', claudeSessionId: 'c-ada' },
  ] },
}))
vi.mock('./toast', () => ({ pushToast: vi.fn() }))
vi.mock('./agent-receipt', async (orig) => ({
  ...(await orig<typeof import('./agent-receipt')>()),
  watchAgentTranscript: vi.fn(async () => ({ confirm: async (text: string) => { h.confirmed.push(text); return { status: 'confirmed', receivedChars: text.length } } })),
}))

const { deliverQueueInput } = await import('./queue-input-deliver')
beforeEach(() => { vi.clearAllMocks(); h.typedText = []; h.confirmed = []; h.result = { typed: true, submitted: true, method: 'bracketed-paste' } })

describe('414: a delegation is delivered with its task line', () => {
  it('the agent gets the brief plus the line; the ledger gets the brief as sent; the receipt is checked against what was typed', async () => {
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Implement the parser.', kind: 'delegation' })
    expect(h.begin).toHaveBeenCalledWith(expect.objectContaining({ kind: 'delegation', text: 'Implement the parser.' }))
    expect(h.typedText).toEqual([`Implement the parser.\n\n${taskLine('T-4F2A9K')}`])
    expect(h.confirmed).toEqual(h.typedText)
  })
  it('a typed and submitted brief is noted as the start of a turn, and replacements are closed at once', async () => {
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Implement the parser.', kind: 'delegation' })
    expect(h.finish).toHaveBeenCalledWith('int-1', 'delivered', undefined, 'transcript')
    expect(h.noteDelivery).toHaveBeenCalledWith('int-1', { mode: 'turn-start' })
    expect(h.followUps).toHaveBeenCalledTimes(1)
  })
  it('a brief handed over at a tool boundary is noted as mid-turn; at a Stop, as the start of the next turn', async () => {
    h.result = { typed: false, submitted: false, method: 'hook', boundary: 'PostToolUse' }
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Then the export.', kind: 'delegation' })
    expect(h.noteDelivery).toHaveBeenLastCalledWith('int-1', { mode: 'mid-turn' })
    expect(h.handedAtStop, 'a tool boundary is not a Stop').not.toHaveBeenCalled()
    h.result = { typed: false, submitted: false, method: 'hook', boundary: 'Stop' }
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Then the docs.', kind: 'review' })
    expect(h.noteDelivery).toHaveBeenLastCalledWith('int-1', { mode: 'turn-start', atStop: true })
    expect(h.handedAtStop, 'r2: the host records the order of an at-Stop handover').toHaveBeenCalledWith('int-1')
  })
  it('r2: a retry names the task it continues, and Health\'s resend does so with the original id', async () => {
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Implement the parser.', kind: 'delegation', continuesTask: 'T-4F2A9K' })
    expect(h.begin).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: 'T-4F2A9K' }))
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Implement the parser.', kind: 'delegation' })
    expect(h.begin.mock.calls.at(-1)![0]).not.toHaveProperty('taskId')
    const { createHealthActions } = await import('./workspace-health/actions')
    const original = { id: 'int-0', kind: 'delegation', status: 'delivered', at: 1, text: 'Implement the parser.', taskId: 'T-4F2A9K', source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 's1', paneId: 'p1', title: 'Ada' } }
    const actions = createHealthActions({ findInteraction: async () => original, findPane: () => ({ paneId: 'p1', sessionId: 's1' }), paneActivity: () => ({ lastHumanInputAt: 0, state: 'idle' }), deliver: deliverQueueInput } as never)
    await (actions.resendInput as (id: string, apply: boolean) => Promise<unknown>)('int-0', true)
    expect(h.begin).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: 'T-4F2A9K', text: expect.stringContaining('Resent by Workspace Health') }))
    expect(h.typedText.at(-1)!.split('\n').at(-1)).toBe(taskLine('T-4F2A9K'))
  })
  it('a plain message has no task: nothing is added to it and nothing is noted', async () => {
    await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'fyi: the build is green', kind: 'message' })
    expect(h.typedText).toEqual(['fyi: the build is green'])
    expect(h.noteDelivery).not.toHaveBeenCalled()
    expect(h.followUps).not.toHaveBeenCalled()
  })
})
