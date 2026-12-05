/** 624 (release332, 12 Nov: "almost untypable" while agents message each other): ordering the live-slot queue at the
 *  founder's shape (3,011 tabs, 461 open review targets, founder asks, 10 waiters).
 *
 *  Measured cause (tmp/next191/624-typing-slow-with-messages/PROGRESS.md): every inbox read of a queued pane (Home's 2 s
 *  poll, the inbox pump and sweep, keep-awake, Pulse, Health) runs `budgetHold` → `orderedBudgetWaiters`, which refreshes
 *  the priority source once and then asks the priority of EVERY waiter. Each priority tested every open review target
 *  and founder ask with `tabStore.findPaneByAnyId`, one full scan of the tabs each: main was blocked 50–60 s a minute with
 *  seven waiters, and every keystroke (renderer → main → PTY) waited behind it. Counted, not timed: one ordering must
 *  scan the store at most once, and every priority must equal the per-target answer. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { makeLeaf, type SplitNode } from '../../shared/splitTree'
import type { TabRow } from './tab-store'

vi.mock('./database', () => {
  const fakeDb: Record<string, unknown> = {}
  const noop = () => fakeDb
  for (const m of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete', 'set', 'values']) fakeDb[m] = noop
  fakeDb.all = () => []
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => fn(fakeDb)
  return { getDb: () => fakeDb, terminalTabs: {}, tasks: {}, domains: {} }
})
const source = vi.hoisted(() => ({ get: null as null | ((id: string) => string), refresh: null as null | (() => Promise<void>), refreshSync: null as null | (() => void) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    setBudgetPrioritySource: (get: typeof source.get, refresh: typeof source.refresh, refreshSync: typeof source.refreshSync) => Object.assign(source, { get, refresh, refreshSync }),
    create: () => 'pty-x', kill: () => {}, release: () => {}, getPid: () => null, getSpawnedAt: () => null, listSessions: () => [],
    getAssignedClaudeSessionId: () => null, getAccountProfileId: () => null, attachJournal: () => {}, setSessionKind: () => true,
    triggerDeferredAutoCommand: () => true, markSuspended: () => {}, humanReveal: () => 'none', hasAgentPainted: () => true,
    setArchivedWaker: () => {}, setAgentBudgetReclaimer: () => {}, refreshAgentResidents: async () => {},
  },
}))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: async () => null, resolveSessionIdForPid: async () => null, shellAgentObservations: async () => null,
  readClaudeConversationTitleForId: async () => null, claudeSessionFileExists: () => true, ensureSessionResumableFromCwd: () => true,
  readSessionCwdForId: () => null, isSameProjectTree: (a: string, b: string) => a === b,
}))
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => null, normalizeCwdForMatch: (p: string) => p, codexCliSessionMeta: () => null,
  resolveCodexRolloutPath: (path: string | undefined, id: string) => path ?? `/sessions/rollout-${id}.jsonl`, codexSessionsRootExists: () => true,
  readCodexSessionTitle: async () => null, readCodexTitleHead: async () => null,
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => '/tmp' } }))
type Target = { paneId?: string; sessionId: string }
const open = vi.hoisted(() => ({ reviews: [] as Target[], asks: [] as Target[], reads: 0 }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({
  openReviewTargetsSync: () => { open.reads++; return open.reviews },
  openReviewTargets: async () => { open.reads++; return open.reviews },
}) }))
vi.mock('./toast', () => ({ founderAsks: () => open.asks }))

/** The founder's counts on 12 Nov: 3,011 tabs (workspace.db terminal_tabs), 461 distinct open review targets. */
const TABS = 3011
const WAITERS = 10
type Store = typeof import('./tab-store').tabStore
let tabStore: Store
let scans = 0

/** One agent per tab (every 10th tab split with a shell), two former PTY ids each (respawns), a few reviewers by role. */
function seed(store: Store) {
  const cache = (store as unknown as { cache: Map<string, TabRow> }).cache
  for (let i = 0; i < TABS; i++) {
    const agent = makeLeaf(`pane-${i}`, `pty-${i}`, { paneKind: i % 7 === 0 ? 'codex' : 'claude', ...(i % 97 === 3 ? { agentIdentity: { name: `R${i}`, role: 'Release reviewer', source: 'automatic' as const } } : {}) })
    agent.formerSessionIds = [`old-${i}-a`, `old-${i}-b`]
    const tree: SplitNode = i % 10 === 0 ? { id: `b-${i}`, kind: 'branch', direction: 'right', a: agent, b: makeLeaf(`shell-${i}`, `pty-s-${i}`) } as SplitNode : agent
    cache.set(`tab-${i}`, { id: `tab-${i}`, domainId: `p${i % 13}`, title: `t${i}`, cwd: `/w/p${i % 13}`, tree, activePaneId: agent.id, position: i })
  }
  const values = cache.values.bind(cache)
  cache.values = () => { scans++; return values() }
}

/** 461 open review targets in the shapes the store holds: a live pane, a pane named by a former PTY only, and a pane
 *  that no longer exists (an old assignment never closed: the most expensive, a full scan that finds nothing). */
function reviewsAndAsks() {
  const reviews: Target[] = []
  for (let k = 0; k < 120; k++) reviews.push({ paneId: `pane-${1000 + k}`, sessionId: `pty-${1000 + k}` })
  for (let k = 0; k < 170; k++) reviews.push({ sessionId: `old-${1500 + k}-${k % 2 ? 'a' : 'b'}` })
  for (let k = 0; k < 171; k++) reviews.push({ paneId: `gone-${k}`, sessionId: `dead-${k}` })
  const asks: Target[] = []
  for (let k = 0; k < 10; k++) asks.push({ sessionId: `pty-${2000 + k}` })
  for (let k = 0; k < 10; k++) asks.push({ sessionId: `old-${2100 + k}-a` })
  for (let k = 0; k < 10; k++) asks.push({ sessionId: `dead-ask-${k}` })
  return { reviews, asks }
}

/** The pre-624 priority, verbatim: per waiter, every target tested with a per-id lookup. The reference answer. */
function perTargetPriority(sessionId: string): string {
  const pane = tabStore.findPaneBySessionId(sessionId)?.leaf
  const belongsHere = (target: Target) => target.sessionId === sessionId ||
    (!!pane && (target.paneId === pane.id || tabStore.findPaneByAnyId(target.sessionId)?.leaf.id === pane.id))
  if (/\breviewer\b/i.test(pane?.agentIdentity?.role ?? '') || open.reviews.some(belongsHere)) return 'reviewer'
  if (open.asks.some(belongsHere)) return 'founder-ask'
  return 'fifo'
}

/** Ten waiters: reviewer by a live target, by a former PTY, by role; founder asks (live and former); the rest fifo. */
const waiters = [`pty-${1003}`, `pty-${1507}`, `pty-${3}`, `pty-${2004}`, `pty-${2105}`, 'pty-40', 'pty-41', 'pty-42', 'pty-43', 'pty-44']

/** What pty-manager's orderedBudgetWaiters does with the source: refresh once, then the priority of every waiter. */
function ordering(): string[] {
  source.refreshSync!()
  return waiters.map(id => source.get!(id))
}

beforeEach(async () => {
  vi.resetModules(); scans = 0; open.reads = 0
  tabStore = (await import('./tab-store')).tabStore
  tabStore.init()
  seed(tabStore)
  Object.assign(open, reviewsAndAsks())
  const { installBudgetPriorities } = await import('./budget-priority-host')
  installBudgetPriorities()
  tabStore.indexPaneLookups()
})

describe('624 · the live-slot queue ordering at the founder shape (3,011 tabs, 461 open reviews, 10 waiters)', () => {
  it('one ordering scans the tabs at most once, and reads the review targets once', () => {
    expect(waiters).toHaveLength(WAITERS)
    ordering() // warm the session hints, as a running app has them
    scans = 0; open.reads = 0
    const t0 = performance.now()
    const runs = 7 // one inbox read of seven queued panes, the founder's count at 08:27
    for (let i = 0; i < runs; i++) ordering()
    const ms = (performance.now() - t0) / runs
    console.info(`[624] one ordering of ${WAITERS} waiters over ${TABS} tabs and ${open.reviews.length} open reviews: ${ms.toFixed(2)} ms, ${scans / runs} store scans`)
    expect(scans / runs, 'store scans per ordering').toBeLessThanOrEqual(1)
    expect(open.reads / runs, 'review-target reads per ordering').toBe(1)
  })

  it('every priority equals the per-target answer, for waiters and for any other session', () => {
    // The reference is the old cost itself (~0.1–0.2 s per session here), so the sample stays small.
    const sample = [...waiters, ...Array.from({ length: 30 }, (_, k) => `pty-${(k * 101) % TABS}`), 'pty-1100', 'pty-1660', 'pty-2009', 'pty-s-1000', 'dead-3', 'old-1501-a', 'nobody', '']
    source.refreshSync!()
    const got = sample.map(id => source.get!(id))
    const want = sample.map(perTargetPriority)
    expect(got).toEqual(want)
    expect(got.slice(0, WAITERS)).toEqual(['reviewer', 'reviewer', 'reviewer', 'founder-ask', 'founder-ask', 'fifo', 'fifo', 'fifo', 'fifo', 'fifo'])
  })

  it('a pane that moved since the last refresh is named by the next one (a respawn, a closed review)', () => {
    source.refreshSync!()
    expect(source.get!('pty-41')).toBe('fifo')
    // pane-41 respawns into the PTY an open review was assigned to: it is that reviewer now.
    tabStore.findPaneById('pane-41')!.leaf.formerSessionIds!.push('pty-41-before')
    open.reviews = [...open.reviews, { sessionId: 'pty-41-before' }]
    source.refreshSync!()
    expect(source.get!('pty-41')).toBe(perTargetPriority('pty-41'))
    expect(source.get!('pty-41')).toBe('reviewer')
    open.reviews = open.reviews.slice(0, -1)
    source.refreshSync!()
    expect(source.get!('pty-41')).toBe('fifo')
  })

  it('the async refresh (before a retry pass) resolves too', async () => {
    await source.refresh!()
    expect(waiters.map(id => source.get!(id))).toEqual(waiters.map(perTargetPriority))
  })
})

describe('624 · resolvePanesByAnyId answers as findPaneByAnyId, in one pass', () => {
  it('pane id and current PTY win over a former PTY; the first in store order within each; trimmed; unknown ids absent', () => {
    // A former id of pane-7 that is also pane-9's current PTY (a stale record): the live owner wins, as findPaneByAnyId says.
    tabStore.findPaneById('pane-7')!.leaf.formerSessionIds!.push('pty-9')
    // Two panes list the same former id: the first in store order wins.
    tabStore.findPaneById('pane-20')!.leaf.formerSessionIds!.push('shared-old')
    tabStore.findPaneById('pane-21')!.leaf.formerSessionIds!.push('shared-old')
    const ids = ['pane-5', 'pty-6', 'old-8-a', 'pty-9', 'shared-old', ' pty-12 ', 'nope', '', 'pty-s-30']
    scans = 0
    const got = tabStore.resolvePanesByAnyId(ids)
    expect(scans).toBe(1)
    for (const id of ids) expect(got.get(id.trim())?.id, id).toBe(tabStore.findPaneByAnyId(id)?.leaf.id)
    expect(got.get('pty-9')?.id).toBe('pane-9')
    expect(got.get('shared-old')?.id).toBe('pane-20')
    expect(got.has('nope')).toBe(false)
  })
})
