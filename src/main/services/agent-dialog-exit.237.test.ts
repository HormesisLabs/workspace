import { beforeEach, expect, it, vi } from 'vitest'

/**
 * 237 (QA-26, reproduced on 232 and 233): a Claude that exits FROM the folder-trust dialog (Esc = "No, exit") kept its
 * dialog:…:trust Needs-you — the card said "Needs you · answer", the Work list an empty "<name> asks:", the project ✋1 —
 * while the status bar said exited. And the stopped item's reason was the shell prompt line
 * ("stopped: /private/tm/hw-232-q/u/sa/harbour-tides ✔ 3m 24s base 08:40:37"). The real wiring, with its ports mocked.
 */
const h = vi.hoisted(() => ({ events: [] as string[], toasts: [] as any[], dialog: null as any, listener: undefined as any }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [], getAssignedClaudeSessionId: () => null, queueInput: vi.fn(), agentLivenessFacts: async () => null,
  humanKeyAt: () => undefined,
  forgetAgentDialog: () => { const d = h.dialog; h.dialog = null; return d },
  setUnexpectedExitListener: (l: unknown) => { h.listener = l }, setDialogListener: () => {}, setAgentExitedProbe: () => {},
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [],
  findPaneBySessionId: (id: string) => id === 'pty-nora' ? { tabId: 'tab-nora', leaf: { id: 'pane-nora', agentIdentity: { name: 'Nora C.' } } } : undefined,
  getTabDisplayName: () => 'Nora', getTabDomainId: () => 'sample',
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./toast', () => ({
  pushToast: (t: any) => { h.events.push(`raise ${t.agentNotice?.incidentId}`); h.toasts.push(t) },
  resolveIncidentNotice: (paneId: string, incidentId: string) => { h.events.push(`resolve ${paneId} ${incidentId}`) },
}))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
// The pane's journal after "No, exit": the shell prompt. It must never become the reason.
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '/private/tm/hw-232-q/u/sa/harbour-tides \u2714 3m 24s base 08:40:37\r\n' }))
vi.mock('./agent-runtime-capability', async original => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { agentLivenessHost, exitWhy, startAgentLiveness, stopAgentLiveness } from './agent-liveness-wiring'

const flush = () => new Promise(r => setTimeout(r, 0))
const notifyExited = () => (agentLivenessHost() as any).ports.notify({ severity: 'warn', title: 'Nora C.: the agent exited', detail: 'the agent process is gone', sessionId: 'pty-nora', stopped: true })
beforeEach(() => { h.events = []; h.toasts = []; h.dialog = null })

it('QA-26: liveness "exited" retires the pane\'s trust item BEFORE the stopped item, and says why in plain words', async () => {
  h.dialog = { kind: 'trust', label: 'trust this folder', since: 1 }
  notifyExited()
  await flush(); await flush()
  expect(h.events[0]).toBe('resolve pane-nora dialog:pty-nora:trust')
  expect(h.events.at(-1)).toBe('raise stopped:pty-nora')
  expect(h.toasts.at(-1).detail).toBe('Nora C. stopped: Claude exited at the trust prompt')
})

it('every dialog kind is retired, even when the dialog watch had already let go (its item may still be open)', async () => {
  notifyExited()
  await flush(); await flush()
  const resolved = h.events.filter(e => e.startsWith('resolve'))
  expect(resolved).toEqual(['trust', 'theme', 'login', 'api-key', 'bypass', 'terms', 'codex-update'].map(k => `resolve pane-nora dialog:pty-nora:${k}`))
  expect(h.toasts.at(-1).detail).toBe('Nora C. stopped: Claude exited') // never the scraped prompt line
})

it('a terminal that exits on its own retires the dialog items too', async () => {
  startAgentLiveness()
  h.events = []
  h.listener({ id: 'pty-nora', kind: 'claude', exitCode: 0 })
  await flush(); await flush()
  expect(h.events).toContain('resolve pane-nora dialog:pty-nora:trust')
  expect(h.toasts.at(-1).detail).toBe('Nora C. stopped: its terminal exited (code 0)')
  stopAgentLiveness()
})

it('exitWhy: plain words for each case', () => {
  expect(exitWhy(null)).toBe('Claude exited')
  expect(exitWhy({ kind: 'trust', label: 'trust this folder' })).toBe('Claude exited at the trust prompt')
  expect(exitWhy({ kind: 'login', label: 'sign in' })).toBe('Claude exited at its "sign in" screen')
})
