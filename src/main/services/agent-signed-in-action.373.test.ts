import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * 373 r5 (PM ruling C): when Workspace cannot learn from the CLI that the human signed in (its status command gives no
 * answer) and nothing is queued, there was no way out of "Needs you · sign in". The sign-in item now carries its own
 * action, "I've signed in": a human click is positive evidence. The real notice and the real wiring, their ports mocked.
 */
const h = vi.hoisted(() => ({ toasts: [] as any[], resolved: [] as string[], said: [] as string[], answer: { ok: true } as { ok: true } | { ok: false; why: string }, dialog: null as any, listener: undefined as any }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [], getAssignedClaudeSessionId: () => null, queueInput: vi.fn(), agentLivenessFacts: async () => null,
  humanKeyAt: () => undefined, forgetAgentDialog: () => null,
  setUnexpectedExitListener: () => {}, setAgentExitedProbe: () => {},
  setDialogListener: (l: unknown) => { h.listener = l },
  agentDialog: () => h.dialog,
  humanSaysSignedIn: (id: string) => { h.said.push(id); return h.answer },
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [],
  findPaneBySessionId: (id: string) => id === 'pty-nora' ? { tabId: 'tab-nora', leaf: { id: 'pane-nora', paneKind: 'codex', cwd: '/p', agentIdentity: { name: 'Nora C.' } } } : undefined,
  getTabDisplayName: () => 'Nora', getTabDomainId: () => 'sample',
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./toast', () => ({
  pushToast: (t: any) => { h.toasts.push(t) },
  resolveIncidentNotice: (paneId: string, incidentId: string) => { h.resolved.push(`${paneId} ${incidentId}`) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '' }))
vi.mock('./agent-runtime-capability', async original => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { startAgentLiveness, stopAgentLiveness } from './agent-liveness-wiring'
import { dispatchToastAction } from './toast-actions'

const LOGIN = { kind: 'login', label: 'sign in', since: 1 }
beforeEach(() => { h.toasts = []; h.resolved = []; h.said = []; h.answer = { ok: true }; h.dialog = LOGIN; startAgentLiveness() })
afterEach(() => { stopAgentLiveness() })
/** The registry runs a handler on the next microtask. */
const click = () => new Promise((r) => setTimeout(r, 0))
const item = () => h.toasts.find((t) => t.agentNotice?.incidentId === 'dialog:pty-nora:login')

it('the sign-in item carries "I\'ve signed in"; its click reaches the pane it belongs to', async () => {
  h.listener({ id: 'pty-nora', opened: LOGIN })
  expect(item()).toMatchObject({ title: 'Codex asks you to sign in', ttlMs: 0 })
  expect(item().detail).toBe("Sign in, then click I've signed in to deliver queued messages.")
  expect(item().actions).toEqual([{ label: "I've signed in", action: 'agent-signed-in:pty-nora' }])
  expect(dispatchToastAction('agent-signed-in:pty-nora', 'toast-1')).toBe(true)
  await click()
  expect(h.said).toEqual(['pty-nora'])
  // Accepted: the pane manager closes the dialog and the listener resolves the item; nothing more is shown here.
  expect(h.toasts).toHaveLength(1)
})

it('refused because the pane still shows a sign-in screen: he is told, and the item (gone from the stack with the click) is raised again', async () => {
  h.listener({ id: 'pty-nora', opened: LOGIN })
  h.answer = { ok: false, why: 'screen-up' }
  dispatchToastAction('agent-signed-in:pty-nora', 'toast-1'); await click()
  expect(h.toasts.map((t) => t.title)).toEqual(['Codex asks you to sign in', 'The pane still shows a sign-in screen', 'Codex asks you to sign in'])
  expect(h.toasts[2].actions).toEqual([{ label: "I've signed in", action: 'agent-signed-in:pty-nora' }])
})

it('a click on an item whose sign-in is already over does nothing', async () => {
  h.answer = { ok: false, why: 'not-pending' }
  dispatchToastAction('agent-signed-in:pty-nora', 'toast-1'); await click()
  expect(h.said).toEqual(['pty-nora'])
  expect(h.toasts).toEqual([])
})

it('the other dialogs\' items have no such action', () => {
  h.listener({ id: 'pty-nora', opened: { kind: 'trust', label: 'trust this folder', since: 1 } })
  expect(h.toasts[0].title).toBe('Codex asks to trust /p')
  expect(h.toasts[0].actions).toBeUndefined()
})

it('after the app stops listening, the action is no longer handled', () => {
  stopAgentLiveness()
  expect(dispatchToastAction('agent-signed-in:pty-nora', 'toast-1')).toBe(false)
})
