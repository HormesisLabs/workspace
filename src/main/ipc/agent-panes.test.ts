import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { visibleAgentStatus } from '../../shared/agent-visible-status'

// Execute the real IPC registration, not a simulated replacement of its result.
const source = readFileSync('src/main/ipc/handlers.ts', 'utf8')
const start = source.indexOf('const agentPaneRows = async () => {')
const registration = source.slice(start, source.indexOf('  ipcMain.on(IPC.TERMINAL_NUDGE_REPAINT', start))
it('exposes working Codex and waiting Claude panes to Home, using their actual PTY states', async () => {
  const codex = { kind: 'codex', sessionId: 'codex-pty', paneId: 'codex-pane', tabId: 'codex-tab', domainId: null, tabTitle: 'Codex QA', displayName: 'Sam B. — Integration Specialist', agentIdentity: { name: 'Sam B. — Integration Specialist', role: 'Integration Specialist', source: 'automatic' } }
  const claude = { kind: 'claude', sessionId: 'claude-pty', paneId: 'claude-pane', tabId: 'claude-tab', domainId: null, tabTitle: 'Claude lead' }
  const tabStore = { listActiveAgentPanes: vi.fn(() => [codex, claude]), listActiveClaudePanes: vi.fn(() => [claude]) }
  const handlers: Record<string, () => unknown> = {}
  // The extracted registration needs the same projection and explicit process
  // evidence ports as the real module; keep the projection itself real.
  const getSession = vi.fn(() => ({ agentStartedAt: 1, hookSeenAt: 1 }))
  let codexDialog: { kind: string; since: number } | null = null
  const agentDialog = (id: string) => id === codex.sessionId ? codexDialog : null
  let runtimeUnavailable = false
  const wait = { on: 'Ava V.', onPaneId: 'ada', since: 5, undelivered: false, more: 0 }
  const handoffWaitsFor = vi.fn(async () => new Map([['codex-pane', wait]]))
  const livenessOf = vi.fn(() => ({
    liveness: 'live', observedAt: Date.now(),
    ...(runtimeUnavailable ? { capability: { state: 'runtime-unavailable', checkedAt: Date.now() } } : {}),
  }))
  new Function('ipcMain', 'IPC', 'ptyManager', 'tabStore', 'agentActivity', 'restartResume', 'packAgentPanesDelta', 'accountStore', 'DEFAULT_CLAUDE_ACCOUNT_ID', 'pendingMoveOf', 'visibleAgentStatus', 'agentLivenessHost', 'contextCaps', 'paneWaitOf', 'handoffWaitsFor', ts.transpileModule(registration, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(
    { handle: (channel: string, fn: () => unknown) => { handlers[channel] = fn } }, { TERMINAL_AGENT_PANES: 'terminal:agent-panes', TERMINAL_AGENT_PANES_POLL: 'terminal:agent-panes-poll' },
    { getAgentStates: () => ({ 'codex-pty': 'working', 'claude-pty': 'awaiting' }), getAgentLastOutput: () => ({}), getSession, agentDialog }, tabStore, { poll: async () => new Map([['codex-pty', { latest: { toolId: 'native-call', sessionId: 'native-session', status: 'started' } }]]) },
    // Restart-resume (D38): nothing interrupted here.
    () => ({ list: () => [] }),
    (rows: unknown) => ({ reply: { packed: rows }, sent: {} }),
    // Accounts (move-when-idle): one labelled account, nothing pending.
    () => ({ snapshot: () => ({ profiles: [{ id: 'acct_default_claude', label: 'Default' }] }) }), 'acct_default_claude', () => null,
    visibleAgentStatus, () => ({ livenessOf }), () => ({ last: () => null }),
    // 192: both panes have a wait on record; only the one that IS parked may show it.
    (id: string) => ({ kind: 'go-ahead', on: 'Lena T.', who: 'owner', since: 5, why: id }),
    // 434 B: main's hand-off waits, computed from every pane's live state and name; one rides on its pane's row.
    handoffWaitsFor,
  )
  const handler = handlers['terminal:agent-panes']
  expect(await handler()).toEqual([
    expect.objectContaining({ paneId: 'codex-pane', title: 'Codex QA', displayName: codex.displayName, agentIdentity: codex.agentIdentity, state: 'working', activity: { latest: { toolId: 'native-call', sessionId: 'native-session', status: 'started' } } }),
    expect.objectContaining({ paneId: 'claude-pane', title: 'Claude lead', state: 'awaiting' }),
  ])
  // A Claude pane carries its account's label (default when unpinned); a Codex pane none.
  const rows = await handler() as Array<{ paneId: string; accountLabel?: string | null; pendingMove?: unknown }>
  expect(rows.find((r) => r.paneId === 'claude-pane')?.accountLabel).toBe('Default')
  expect(rows.find((r) => r.paneId === 'codex-pane')?.accountLabel).toBeUndefined()
  expect(rows.every((r) => r.pendingMove === undefined)).toBe(true)
  // 192: the parked Claude pane says whom it waits on; the working Codex pane's stale record shows nothing.
  expect((rows.find((r) => r.paneId === 'claude-pane') as { waitingOn?: unknown }).waitingOn).toEqual({ kind: 'go-ahead', on: 'Lena T.', who: 'owner', since: 5, why: 'claude-pty', denial: undefined })
  expect((rows.find((r) => r.paneId === 'codex-pane') as { waitingOn?: unknown }).waitingOn).toBeUndefined()
  expect(tabStore.listActiveClaudePanes).not.toHaveBeenCalled()
  // 434 B: the hand-off wait is asked with the live states and names, and rides only on its own pane's row.
  expect(handoffWaitsFor).toHaveBeenLastCalledWith([
    { paneId: 'codex-pane', sessionId: 'codex-pty', state: 'working', name: codex.displayName, lastAgentOutputAt: 0 },
    { paneId: 'claude-pane', sessionId: 'claude-pty', state: 'awaiting', name: 'Claude lead', lastAgentOutputAt: 0 },
  ])
  expect((rows.find((r) => r.paneId === 'codex-pane') as { handoffWait?: unknown }).handoffWait).toEqual(wait)
  expect('handoffWait' in rows.find((r) => r.paneId === 'claude-pane')!).toBe(false)
  // The release rig targets the exact classified dialog occurrence, even when a session draws it again.
  codexDialog = { kind: 'codex-restricted', since: 123 }
  expect(await handler()).toContainEqual(expect.objectContaining({ sessionId: codex.sessionId, dialog: 'codex-restricted', dialogSince: 123 }))
  // The 2 s poll packs the same rows (shared/agent-panes-wire).
  expect(await handlers['terminal:agent-panes-poll']()).toEqual({ packed: await handler() })
  for (const sessionId of ['codex-pty', 'claude-pty']) {
    expect(getSession).toHaveBeenCalledWith(sessionId)
    expect(livenessOf).toHaveBeenCalledWith(sessionId)
  }
  // Corroborated unavailability must reach Home through the real projection;
  // the same evidence must preserve Claude's outstanding input obligation.
  runtimeUnavailable = true
  expect(await handler()).toEqual([
    expect.objectContaining({ paneId: 'codex-pane', state: 'unknown', availability: 'runtime-unavailable' }),
    expect.objectContaining({ paneId: 'claude-pane', state: 'awaiting' }),
  ])
})
