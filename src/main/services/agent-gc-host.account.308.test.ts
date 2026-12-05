import { describe, expect, it, vi } from 'vitest'

/**
 * 308 (3 Oct, 60/60 with 53 of 60 live agents idle): the budget's archive passes refused `not-resumable=18` of 23
 * offered, every time. The picker (tab-store leafResumable) reads the pane's OWN account's transcripts; the archive's
 * recheck (agent-gc-host isResumable) read only ~/.claude/projects, so every idle agent on another account — most of
 * the fleet runs on "Default Claude (previous account)", acct_q7m2k9xz — was "not resumable" and never slept, and a
 * waiting spawn could never be admitted. Same harness shape as agent-gc-host.test.ts.
 */
const ACCT_DIR = '/accounts/acct_q7m2k9xz/projects'
const DEFAULT_DIR = '/accounts/default/projects'
/** Transcripts that exist, as `<projects dir>|<conversation>`. */
const onDisk = new Set([`${ACCT_DIR}|conv-other-account`, `${DEFAULT_DIR}|conv-default`])

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: vi.fn(() => ({})),
  getSuspensionSnapshot: vi.fn(() => []),
  listSessions: vi.fn(() => []),
} }))
const LEAVES: Record<string, { id: string; cwd: string; paneKind: string; claudeSessionId: string; accountProfileId?: string }> = {
  other: { id: 'other', cwd: '/repo', paneKind: 'claude', claudeSessionId: 'conv-other-account', accountProfileId: 'acct_q7m2k9xz' },
  dflt: { id: 'dflt', cwd: '/repo', paneKind: 'claude', claudeSessionId: 'conv-default' },
  gone: { id: 'gone', cwd: '/repo', paneKind: 'claude', claudeSessionId: 'conv-nowhere', accountProfileId: 'acct_q7m2k9xz' },
  unknownAccount: { id: 'unknownAccount', cwd: '/repo', paneKind: 'claude', claudeSessionId: 'conv-other-account', accountProfileId: 'acct_deleted' },
}
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: vi.fn(() => Object.values(LEAVES).map(l => ({ paneId: l.id, sessionId: `pty-${l.id}`, tabId: 't', kind: 'claude', displayName: l.id, domainId: 'p', group: null, claudeSessionId: l.claudeSessionId, codexSessionId: null }))),
  findPaneById: vi.fn((id: string) => (LEAVES[id] ? { tabId: 't', leaf: LEAVES[id] } : undefined)),
  get: vi.fn(() => ({ cwd: '/repo' })),
  findPaneBySessionId: vi.fn(() => null),
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: vi.fn(async () => []) }) }))
vi.mock('./agent-graph/runner', () => ({ restoreRunHistory: vi.fn(async () => {}), getRunStatus: vi.fn(() => []) }))
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: vi.fn(() => ({ ledger: { snapshot: () => ({ assignments: [], obligations: [] }) } })) }))
vi.mock('./claude-discovery', () => ({
  // The real one defaults its third argument to ~/.claude/projects: here, the default account's folder.
  findResumableSessionFromCwd: vi.fn(async (_cwd: string, id: string, baseDir: string = DEFAULT_DIR) => onDisk.has(`${baseDir}|${id}`) ? "/tmp" : null),
  ensureSessionResumableFromCwd: vi.fn(() => { throw new Error("Inventory must not restore") }),
}))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn(() => null) }))
vi.mock('./pane-archive-host', () => ({ gatherArchive: vi.fn(), checkAndArchiveNow: vi.fn(), liveArchiveDeps: {} }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => undefined }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({
  profileForClaudeSession: () => null,
  projectsDirFor: (id: string | null | undefined) => (id === 'acct_q7m2k9xz' ? ACCT_DIR : id === 'acct_default_claude' || !id ? DEFAULT_DIR : null),
}) }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn(async () => null) }))

const { liveGcSnapshot } = await import('./agent-gc-host')

describe('308 A: the archive recheck reads the pane\'s own account', () => {
  it('a pane on another account whose transcript is there is resumable (so an idle one can sleep to admit a spawn)', async () => {
    const s = await liveGcSnapshot()
    const pane = (id: string) => s.panes.find(p => p.paneId === id)!
    expect(s.isResumable(pane('other'))).toBe(true)
    expect(s.isResumable(pane('dflt'))).toBe(true)
  })

  it('still strict: no transcript in its account, or an account that no longer exists, is not resumable', async () => {
    const s = await liveGcSnapshot()
    const pane = (id: string) => s.panes.find(p => p.paneId === id)!
    expect(s.isResumable(pane('gone'))).toBe(false)
    expect(s.isResumable(pane('unknownAccount'))).toBe(false)
  })
})

it('488 stale evidence cannot archive a pane moved to another account after gather', async () => {
  const { gatherGc, liveGcSnapshotNow } = await import('./agent-gc-host')
  const g = await gatherGc()
  const original = LEAVES.other.accountProfileId
  LEAVES.other.accountProfileId = 'acct_deleted'
  try {
    const snap = liveGcSnapshotNow(g)
    expect(snap.isResumable(snap.panes.find(p => p.paneId === 'other')!)).toBe(false)
  } finally { LEAVES.other.accountProfileId = original }
})
