import { describe, expect, it, vi } from 'vitest'

/**
 * 640: the GC side of "slots held by agents doing nothing" (founder, 14 Nov). Measured on his fleet: a pane stopped at its
 * weekly limit read `blocked` (Claude's limit menu reports it), a hard `live-state` keep no lead could get past; and ~10
 * panes of graph runs that had already failed sat at an empty prompt with no conversation, kept for good by
 * `not-resumable`. Same harness shape as agent-gc-host.hung.579.test.ts.
 */
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
const STOP_AT = 1_794_565_384_068
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: vi.fn(() => ({ 'pty-stopped': 'blocked', 'pty-asking': 'blocked', 'pty-node': 'idle', 'pty-briefed': 'idle', 'pty-live-run': 'idle', 'pty-written': 'idle' })),
  hungReleased: vi.fn(() => false),
  capacityStopOf: vi.fn((id: string) => (id === 'pty-stopped' ? { kind: 'usage', at: STOP_AT } : null)),
  getSuspensionSnapshot: vi.fn(() => []),
  listSessions: vi.fn(() => []),
} }))
// node: a node of a run that is over and never briefed it; briefed: the same run shape, but its brief reached it;
// live-run: never briefed, but its run is still going; written: over and never briefed, but a conversation exists.
const GRAPH: Record<string, { id: string; nodeId: string } | undefined> = {
  't-node': { id: 'r-over', nodeId: 'capture' }, 't-briefed': { id: 'r-briefed', nodeId: 'check' },
  't-live-run': { id: 'r-live', nodeId: 'check' }, 't-written': { id: 'r-over', nodeId: 'check' },
}
const LEAVES = ['stopped', 'asking', 'node', 'briefed', 'live-run', 'written'].map((id) => ({ id, cwd: '/repo', paneKind: 'claude', claudeSessionId: `conv-${id}` }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: vi.fn(() => LEAVES.map((l) => ({ paneId: l.id, sessionId: `pty-${l.id}`, tabId: `t-${l.id}`, kind: 'claude', claudeSessionId: l.claudeSessionId, displayName: l.id, domainId: 'p', group: null }))),
  findPaneById: vi.fn((id: string) => { const leaf = LEAVES.find((l) => l.id === id); return leaf ? { tabId: `t-${leaf.id}`, leaf } : undefined }),
  get: vi.fn((tabId: string) => ({ cwd: '/repo', graphRun: GRAPH[tabId] })),
  findPaneBySessionId: vi.fn(() => null),
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: vi.fn(async () => []) }) }))
vi.mock('./agent-graph/runner', () => ({
  restoreRunHistory: vi.fn(async () => {}),
  getRunStatus: vi.fn(() => []),
  graphNodeFacts: vi.fn((runId: string, nodeId: string) => (
    runId === 'r-over' ? { runId, nodeId, over: true, archived: false, briefed: false }
      : runId === 'r-briefed' ? { runId, nodeId, over: true, archived: false, briefed: true }
        : runId === 'r-live' ? { runId, nodeId, over: false, archived: false, briefed: false } : null)),
}))
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: vi.fn(() => ({ ledger: { snapshot: () => ({ assignments: [], obligations: [] }) } })) }))
vi.mock('./claude-discovery', () => ({ findResumableSessionFromCwd: vi.fn(async () => null), ensureSessionResumableFromCwd: vi.fn() }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn(() => null) }))
vi.mock('./pane-archive-host', () => ({ gatherArchive: vi.fn(), checkAndArchiveNow: vi.fn(), liveArchiveDeps: {} }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => ({ liveness: 'live' }) }) }))
// Only `conv-written` was ever written to disk (a pre-assigned id nothing wrote reads as no conversation, 193).
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ profileForClaudeSession: (id: string) => (id === 'conv-written' ? { id: 'acct' } : null), projectsDirFor: () => '/accounts/default/projects' }) }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn(async () => null) }))

const { liveGcSnapshot } = await import('./agent-gc-host')
const { evaluatePane, resumableOrNothingToLose } = await import('./agent-gc')

describe('640: GC reads what the budget now reads', () => {
  it('a pane stopped at its usage limit reaches GC as idle (no live-state keep); a real prompt stays blocked', async () => {
    const snap = await liveGcSnapshot()
    const state = (id: string) => snap.panes.find((p) => p.paneId === id)?.state
    expect(state('stopped')).toBe('idle')
    expect(state('asking')).toBe('blocked')
    const codes = (id: string) => evaluatePane(snap, snap.panes.find((p) => p.paneId === id)!, { action: 'suspend', olderThanMs: 0 }).exclusions.map((e) => e.code)
    expect(codes('stopped')).not.toContain('live-state')
    expect(codes('asking')).toContain('live-state')
  })

  it('a node pane its over run never briefed, holding no conversation, has nothing to lose: not-resumable no longer keeps it', async () => {
    const snap = await liveGcSnapshot()
    const pane = (id: string) => snap.panes.find((p) => p.paneId === id)!
    expect(snap.neverStarted?.(pane('node'))).toBe(true)
    // Briefed, a run still going, or a conversation on disk: kept as before.
    expect(snap.neverStarted?.(pane('briefed'))).toBe(false)
    expect(snap.neverStarted?.(pane('live-run'))).toBe(false)
    expect(snap.neverStarted?.(pane('written'))).toBe(false)
    // The one gate `not-resumable` stands on (agent-gc evaluatePane): nothing to lose now for the never-briefed node only.
    expect(resumableOrNothingToLose(snap, pane('node'))).toBe(true)
    expect(resumableOrNothingToLose(snap, pane('briefed'))).toBe(false)
    expect(resumableOrNothingToLose(snap, pane('written'))).toBe(false)
  })
})
