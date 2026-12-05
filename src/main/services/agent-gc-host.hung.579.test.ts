import { expect, it, vi } from 'vitest'

/**
 * 579: the last link from a human's Dismiss to the budget. `agent-gc.ts` keeps a hung pane out as live; only a pane a human has
 * released reaches it as idle. Same harness shape as agent-gc-host.account.308.test.ts.
 */
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: vi.fn(() => ({ 'pty-held': 'hung', 'pty-released': 'hung', 'pty-busy': 'working' })),
  hungReleased: vi.fn((id: string) => id === 'pty-released' || id === 'pty-busy'),
  getSuspensionSnapshot: vi.fn(() => []),
  listSessions: vi.fn(() => []),
} }))
const LEAVES = ['held', 'released', 'busy'].map((id) => ({ id, cwd: '/repo', paneKind: 'claude', claudeSessionId: `conv-${id}` }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: vi.fn(() => LEAVES.map((l) => ({ paneId: l.id, sessionId: `pty-${l.id}`, tabId: 't', kind: 'claude', displayName: l.id, domainId: 'p', group: null }))),
  findPaneById: vi.fn((id: string) => { const leaf = LEAVES.find((l) => l.id === id); return leaf ? { tabId: 't', leaf } : undefined }),
  get: vi.fn(() => ({ cwd: '/repo' })),
  findPaneBySessionId: vi.fn(() => null),
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: vi.fn(async () => []) }) }))
vi.mock('./agent-graph/runner', () => ({ restoreRunHistory: vi.fn(async () => {}), getRunStatus: vi.fn(() => []) }))
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: vi.fn(() => ({ ledger: { snapshot: () => ({ assignments: [], obligations: [] }) } })) }))
vi.mock('./claude-discovery', () => ({ findResumableSessionFromCwd: vi.fn(async () => null), ensureSessionResumableFromCwd: vi.fn() }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn(() => null) }))
vi.mock('./pane-archive-host', () => ({ gatherArchive: vi.fn(), checkAndArchiveNow: vi.fn(), liveArchiveDeps: {} }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => undefined }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ profileForClaudeSession: () => null, projectsDirFor: () => '/accounts/default/projects' }) }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn(async () => null) }))

const { liveGcSnapshot } = await import('./agent-gc-host')

it('a hung pane reaches GC as hung until a human released it, then as idle; a release means nothing to any other state', async () => {
  const snap = await liveGcSnapshot()
  const state = (id: string) => snap.panes.find((p) => p.paneId === id)?.state
  expect(state('held')).toBe('hung')
  expect(state('released')).toBe('idle')
  expect(state('busy')).toBe('working')
})
