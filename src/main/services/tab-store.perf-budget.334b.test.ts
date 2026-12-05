/** 334b (founder, 5 Oct: "the whole Workspace freezes"): main-process lookups at fleet scale (785 panes, the founder's count).
 *
 *  Measured cause (tmp/next191/334-perf/PROFILE.md): the main loop stalls once a minute when the graph scheduler's pane
 *  cleanup builds whole-fleet GC and archive snapshots. Those call tabStore.findPaneById once or more per pane, and each
 *  call scanned every tab, allocating a leaf array per tab: O(N) per lookup, O(N²) per snapshot. Counted, not timed: a
 *  lookup that hits must inspect one tab, never scan the store. */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { makeLeaf, type SplitNode } from '../../shared/splitTree'
import { TAB_FLUSH_CHUNK, type TabRow } from './tab-store'

const { dbInserts, dbRows, txSizes } = vi.hoisted(() => ({ dbInserts: [] as Array<Record<string, unknown>>, dbRows: [] as Array<Record<string, unknown>>, txSizes: [] as number[] }))
vi.mock('./database', () => {
  const fakeDb: Record<string, unknown> = {}
  const noop = () => fakeDb
  for (const m of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete']) fakeDb[m] = noop
  fakeDb.set = () => fakeDb
  fakeDb.values = (values: Record<string, unknown>) => { dbInserts.push(values); return fakeDb }
  fakeDb.all = () => dbRows
  // The canonical resume binds durably before it launches: one row changed.
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  // 508: rows written per transaction (flushDirty upserts with insert().values()).
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => { const before = dbInserts.length; fn(fakeDb); txSizes.push(dbInserts.length - before) }
  return { getDb: () => fakeDb, terminalTabs: {}, tasks: {}, domains: {} }
})

const live = vi.hoisted(() => new Set<string>())
const spawned = vi.hoisted(() => ({ n: 0 }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./accounts/profiles', async (orig) => {
  const { AccountSpawnError } = await orig<typeof import('./accounts/profiles')>()
  const known = new Set(['acct_default_claude', 'acct_bbbbbbbb'])
  const profile = (id: string) => ({ id, label: id, provider: 'claude', configDir: id === 'acct_default_claude' ? null : `/accounts/${id}`, createdAt: 0 })
  return {
    AccountSpawnError,
    accountStore: () => ({
      projectsDirFor: (id: string | null | undefined) => `/accounts/${id ?? 'acct_default_claude'}/projects`,
      claudeSpawnTarget: (id: string | null | undefined) => {
        const key = id ?? 'acct_default_claude'
        return known.has(key) ? { ok: true, profile: profile(key), projectsDir: `/accounts/${key}/projects` } : { ok: false, error: `account profile missing: ${id}` }
      },
      profileForClaudeSession: () => null,
      get: (id: string | null | undefined) => (id && known.has(id) ? profile(id) : null),
    }),
  }
})
vi.mock('./pty-manager', () => ({
  ptyManager: {
    create: () => { const id = `pty-${++spawned.n}`; live.add(id); return id },
    kill: (id: string) => { live.delete(id) },
    release: (id: string) => { live.delete(id) },
    getPid: (id: string) => (live.has(id) ? 4242 : null),
    getSpawnedAt: () => null,
    listSessions: () => [...live].map(id => ({ id, lastOutputAt: 1 })),
    getAssignedClaudeSessionId: () => null,
    getAccountProfileId: () => null,
    attachJournal: () => {},
    setSessionKind: () => true,
    triggerDeferredAutoCommand: () => true,
    markSuspended: () => {},
    humanReveal: () => 'none',
    hasAgentPainted: () => true,
    setArchivedWaker: () => {},
    setAgentBudgetReclaimer: () => {},
    refreshAgentResidents: async () => {},
  },
}))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: async () => null,
  resolveSessionIdForPid: async () => null,
  shellAgentObservations: async () => null,
  readClaudeConversationTitleForId: async () => null,
  claudeSessionFileExists: () => true,
  ensureSessionResumableFromCwd: () => true,
  readSessionCwdForId: () => null,
  isSameProjectTree: (a: string, b: string) => a === b,
}))
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => null,
  normalizeCwdForMatch: (p: string) => p,
  codexCliSessionMeta: () => null,
  resolveCodexRolloutPath: (path: string | undefined, id: string) => path ?? `/sessions/rollout-${id}.jsonl`,
  codexSessionsRootExists: () => true,
  readCodexSessionTitle: async () => null,
  readCodexTitleHead: async () => null,
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const FLEET = 785
type Store = typeof import('./tab-store').tabStore
let tabStore: Store
/** Counts full-store scans (iterations of the tab map). */
let scans = 0

/** FLEET agent panes in FLEET tabs; every 10th tab is a split with a shell beside its agent. Shapes only. */
function seed(store: Store) {
  const cache = (store as unknown as { cache: Map<string, TabRow> }).cache
  for (let i = 0; i < FLEET; i++) {
    const agent = makeLeaf(`pane-${i}`, `pty-${i}`, { paneKind: i % 7 === 0 ? 'codex' : 'claude' } as never)
    const tree: SplitNode = i % 10 === 0
      ? { id: `b-${i}`, kind: 'branch', direction: 'right', a: agent, b: makeLeaf(`shell-${i}`, `pty-s-${i}`) } as SplitNode
      : agent
    cache.set(`tab-${i}`, { id: `tab-${i}`, domainId: `p${i % 11}`, title: `t${i}`, cwd: `/w/p${i % 11}`, tree, activePaneId: agent.id, position: i })
  }
  const values = cache.values.bind(cache)
  cache.values = () => { scans++; return values() }
}

beforeEach(async () => {
  vi.resetModules(); dbRows.length = 0; scans = 0
  tabStore = (await import('./tab-store')).tabStore
  tabStore.init()
  seed(tabStore)
})

describe('334b · tab-store lookups at fleet scale (785 panes)', () => {
  it('finding every pane by id once more scans the store at most a handful of times, and answers exactly', () => {
    for (let i = 0; i < FLEET; i++) tabStore.findPaneById(`pane-${i}`)
    scans = 0
    const t0 = performance.now()
    const found = Array.from({ length: FLEET }, (_, i) => tabStore.findPaneById(`pane-${i}`))
    const ms = performance.now() - t0
    found.forEach((f, i) => { expect(f?.tabId).toBe(`tab-${i}`); expect(f?.leaf.id).toBe(`pane-${i}`) })
    console.info(`[334b] ${FLEET} findPaneById: ${ms.toFixed(1)} ms, ${scans} store scans`)
    expect(scans, `store scans for ${FLEET} lookups`).toBeLessThanOrEqual(5)
  })

  it('a cold sweep indexes panes and current sessions once without per-pane store walks', () => {
    scans = 0
    tabStore.indexPaneLookups()
    for (let i = 0; i < FLEET; i++) {
      expect(tabStore.findPaneById(`pane-${i}`)?.tabId).toBe(`tab-${i}`)
      expect(tabStore.findPaneBySessionId(`pty-${i}`)?.leaf.id).toBe(`pane-${i}`)
    }
    expect(scans).toBe(1)
    const first = tabStore.findPaneById('pane-0')!
    first.leaf.sessionId = 'replacement'
    expect(tabStore.findPaneBySessionId('pty-0')).toBeNull()
    expect(tabStore.findPaneBySessionId('replacement')?.leaf.id).toBe('pane-0')
  })

  it('a pane that moved to another tab, or is gone, is still answered exactly', () => {
    expect(tabStore.findPaneById('pane-3')?.tabId).toBe('tab-3')
    const cache = (tabStore as unknown as { cache: Map<string, TabRow> }).cache
    const moved = cache.get('tab-3')!
    cache.set('tab-3', { ...moved, tree: makeLeaf('other', 'pty-other') })
    cache.set('tab-x', { ...moved, id: 'tab-x', tree: makeLeaf('pane-3', 'pty-3') })
    expect(tabStore.findPaneById('pane-3')?.tabId).toBe('tab-x')
    cache.delete('tab-x')
    expect(tabStore.findPaneById('pane-3')).toBeNull()
    expect(tabStore.findPaneById('')).toBeNull()
  })
})

/** 508: the founder-scale tier pass dirtied 1,161 tabs at once; flushDirty wrote them in ONE synchronous transaction (28 % of
 *  a 177 ms main-thread block, right behind the pass). Counted, not timed: a timer flush writes at most TAB_FLUSH_CHUNK rows
 *  and yields to the loop before the next chunk; the quit path still writes everything synchronously. */
describe('508 · a mass tab change is flushed in bounded chunks', () => {
  it('a timer flush of 785 dirty tabs never writes more than one chunk per transaction, and writes every row', async () => {
    vi.useFakeTimers()
    try {
      for (let i = 0; i < FLEET; i++) expect(tabStore.noteWorkAt(`pane-${i}`, 2_000_000_000_000 + i)).toBe(true)
      txSizes.length = 0; dbInserts.length = 0
      await vi.advanceTimersByTimeAsync(50)
      expect(txSizes[0], 'first flush').toBeLessThanOrEqual(TAB_FLUSH_CHUNK)
      await vi.runAllTimersAsync()
      expect(Math.max(...txSizes)).toBeLessThanOrEqual(TAB_FLUSH_CHUNK)
      expect(txSizes.reduce((a, b) => a + b, 0)).toBe(FLEET)
      expect(new Set(dbInserts.map((r) => r.id)).size).toBe(FLEET)
    } finally { vi.useRealTimers() }
  })

  it('quit (flushPendingSync / flushConfirmed) still writes every pending row before it returns', () => {
    for (let i = 0; i < FLEET; i++) tabStore.noteWorkAt(`pane-${i}`, 2_000_000_000_000 + i)
    txSizes.length = 0
    expect(tabStore.flushConfirmed()).toBe(true)
    expect(txSizes.reduce((a, b) => a + b, 0)).toBe(FLEET)
  })
})
