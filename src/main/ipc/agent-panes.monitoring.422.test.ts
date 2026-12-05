import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { visibleAgentStatus } from '../../shared/agent-visible-status'

// 422: the real agentPanes registration (as agent-panes.test.ts runs it): a monitoring pane's row says what it waits
// on, in main's fixed vocabulary; a pane in any other state says nothing, whatever the tracker still remembers.
const source = readFileSync('src/main/ipc/handlers.ts', 'utf8')
const start = source.indexOf('const agentPaneRows = async () => {')
const registration = source.slice(start, source.indexOf('  ipcMain.on(IPC.TERMINAL_NUDGE_REPAINT', start))

it('a monitoring pane carries monitoringOn; other states never do', async () => {
  const pane = (id: string) => ({ kind: 'claude', sessionId: `${id}-pty`, paneId: `${id}-pane`, tabId: `${id}-tab`, domainId: null, tabTitle: id })
  const panes = ['sched', 'task', 'unknownWait', 'idle'].map(pane)
  const waits: Record<string, string | null> = { 'sched-pty': 'scheduled-check', 'task-pty': 'background-task', 'unknownWait-pty': null, 'idle-pty': 'scheduled-check' }
  const handlers: Record<string, () => unknown> = {}
  new Function('ipcMain', 'IPC', 'ptyManager', 'tabStore', 'agentActivity', 'restartResume', 'packAgentPanes', 'accountStore', 'DEFAULT_CLAUDE_ACCOUNT_ID', 'pendingMoveOf', 'visibleAgentStatus', 'agentLivenessHost', 'contextCaps', 'paneWaitOf', 'handoffWaitsFor', ts.transpileModule(registration, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(
    { handle: (channel: string, fn: () => unknown) => { handlers[channel] = fn } }, { TERMINAL_AGENT_PANES: 'terminal:agent-panes', TERMINAL_AGENT_PANES_POLL: 'terminal:agent-panes-poll' },
    { getAgentStates: () => ({ 'sched-pty': 'monitoring', 'task-pty': 'monitoring', 'unknownWait-pty': 'monitoring', 'idle-pty': 'idle' }), getAgentLastOutput: () => ({}),
      getSession: vi.fn(() => ({ agentStartedAt: 1, hookSeenAt: 1 })), monitoringWaitOf: (id: string) => waits[id] },
    { listActiveAgentPanes: vi.fn(() => panes), listActiveClaudePanes: vi.fn(() => panes) }, { poll: async () => new Map() },
    () => ({ list: () => [] }), (rows: unknown) => ({ packed: rows }),
    () => ({ snapshot: () => ({ profiles: [{ id: 'acct_default_claude', label: 'Default' }] }) }), 'acct_default_claude', () => null,
    visibleAgentStatus, () => ({ livenessOf: () => ({ liveness: 'live', observedAt: Date.now() }) }), () => ({ last: () => null }), () => null, async () => new Map(),
  )
  const rows = await handlers['terminal:agent-panes']() as Array<{ paneId: string; state: string; monitoringOn?: string }>
  const on = (id: string) => rows.find(r => r.paneId === `${id}-pane`)
  expect(on('sched')).toMatchObject({ state: 'monitoring', monitoringOn: 'scheduled-check' })
  expect(on('task')).toMatchObject({ state: 'monitoring', monitoringOn: 'background-task' })
  expect(on('unknownWait')!.state).toBe('monitoring')
  expect('monitoringOn' in on('unknownWait')!).toBe(false)
  expect('monitoringOn' in on('idle')!).toBe(false)
})
