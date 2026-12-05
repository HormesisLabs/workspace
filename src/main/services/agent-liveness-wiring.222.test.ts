import { expect, it, vi } from 'vitest'

/** 222 item 4, at the wiring: the liveness sweep's "the agent exited" becomes a sticky founder item, not a 12 s toast. */
const h = vi.hoisted(() => ({ toasts: [] as any[], typedAt: undefined as number | undefined, listener: undefined as any }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [], getAssignedClaudeSessionId: () => null, queueInput: vi.fn(),
  agentLivenessFacts: async () => null, humanKeyAt: () => h.typedAt,
  setUnexpectedExitListener: (l: unknown) => { h.listener = l },
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [],
  findPaneBySessionId: (id: string) => id === 'pty-nils' ? { tabId: 'tab-nils', leaf: { id: 'pane-nils', agentIdentity: { name: 'Nils L.' } } } : undefined,
  getTabDisplayName: () => 'Nils', getTabDomainId: () => 'birdbite',
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./toast', () => ({ pushToast: (t: unknown) => h.toasts.push(t) }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => 'Writing fe/rows/03.png\r\n' }))
vi.mock('./agent-runtime-capability', async original => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { agentLivenessHost, startAgentLiveness, stopAgentLiveness } from './agent-liveness-wiring'

const flush = () => new Promise(r => setTimeout(r, 0))
const notify = (n: Record<string, unknown>) => (agentLivenessHost() as any).ports.notify(n)

it('an exited agent is a sticky Needs-you item — 237: with a plain reason, never the pane\'s last line', async () => {
  h.toasts = []; h.typedAt = undefined
  notify({ severity: 'warn', title: 'Nils L.: the agent exited', detail: 'the agent process is gone', sessionId: 'pty-nils', stopped: true })
  await flush(); await flush()
  expect(h.toasts).toHaveLength(1)
  expect(h.toasts[0]).toMatchObject({ ttlMs: 0, detail: 'Nils L. stopped: Claude exited', agentNotice: { humanRequest: { basis: 'explicit-escalation' } } })
})

it('the founder\'s own /exit keeps the passing toast', async () => {
  h.toasts = []; h.typedAt = Date.now() - 3_000
  notify({ severity: 'warn', title: 'Nils L.: the agent exited', detail: 'the agent process is gone', sessionId: 'pty-nils', stopped: true })
  await flush(); await flush()
  expect(h.toasts).toHaveLength(1)
  expect(h.toasts[0].ttlMs).toBe(12_000)
  expect(h.toasts[0].agentNotice).toBeUndefined()
})

it('a terminal that exits on its own raises the same item; the listener is removed at stop', async () => {
  h.toasts = []; h.typedAt = undefined
  startAgentLiveness()
  expect(typeof h.listener).toBe('function')
  h.listener({ id: 'pty-nils', kind: 'claude', exitCode: 1 })
  await flush(); await flush()
  expect(h.toasts.at(-1)).toMatchObject({ ttlMs: 0, agentNotice: { incidentId: 'stopped:pty-nils' } })
  stopAgentLiveness()
  expect(h.listener).toBeNull()
})
