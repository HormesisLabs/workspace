/** P2 (358, founder capture 4 Dec 2026: main process 78 % CPU, 4,119 panes / 2,478 archived / 254 live agents).
 *  A synthetic fleet at his scale (3,810 tabs, 4,001 panes: 2,500 archived agents, 250 live agents, the rest shells and
 *  exited agents) and the real tab store. Counted, not timed (the times are printed for the DELIVERY note only):
 *   - the auto-reply retry's replyEndpoint finds one pane without building the full row lists;
 *   - findPaneById answers gone panes without a scan of the store per lookup, and stays exact across tab writes. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeLeaf, type LeafNode, type SplitNode } from '../../shared/splitTree'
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
const live = vi.hoisted(() => new Set<string>())
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./accounts/profiles', async (orig) => {
  const { AccountSpawnError } = await orig<typeof import('./accounts/profiles')>()
  return { AccountSpawnError, accountStore: () => ({ projectsDirFor: () => '/accounts/projects', claudeSpawnTarget: () => ({ ok: false, error: 'unused' }), profileForClaudeSession: () => null, get: () => null }) }
})
vi.mock('./pty-manager', () => ({
  ptyManager: {
    create: () => 'unused', kill: () => {}, release: () => {}, getPid: () => null, getSpawnedAt: () => null,
    listSessions: () => [...live].map(id => ({ id, lastOutputAt: 7 })),
    getSession: (id: string) => (live.has(id) ? { id } : undefined), agentExitedNow: async () => false,
    getAssignedClaudeSessionId: () => null, getAccountProfileId: () => null, attachJournal: () => {}, setSessionKind: () => true,
    triggerDeferredAutoCommand: () => true, markSuspended: () => {}, humanReveal: () => 'none', hasAgentPainted: () => true,
    setArchivedWaker: () => {}, setAgentBudgetReclaimer: () => {}, refreshAgentResidents: async () => {}, humanKeyAt: () => 0,
    queueInput: () => { throw new Error('unused') },
  },
  sanitizePasteBody: (s: string) => s,
}))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: async () => null, resolveSessionIdForPid: async () => null, shellAgentObservations: async () => null,
  readClaudeConversationTitleForId: async () => null, claudeSessionFileExists: () => true, ensureSessionResumableFromCwd: () => true,
  readSessionCwdForId: () => null, isSameProjectTree: (a: string, b: string) => a === b,
}))
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => null, normalizeCwdForMatch: (p: string) => p, codexCliSessionMeta: () => null,
  resolveCodexRolloutPath: (path: string | undefined, id: string) => path ?? `/sessions/rollout-${id}.jsonl`,
  codexSessionsRootExists: () => true, readCodexSessionTitle: async () => null, readCodexTitleHead: async () => null,
}))
// The auto-reply host's other collaborators are not on the path under test.
vi.mock('./codex-inbox-host', () => ({ startCodexInbox: () => {}, stopCodexInbox: () => {}, recoverCodexInbox: async () => {} }))
vi.mock('./retained-inbox-host', () => ({ startRetainedInbox: () => {}, recoverRetainedInbox: async () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => { throw new Error('unused') } }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => null, watchAgentTranscript: async () => null }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => '/unused' } }))

type Store = typeof import('./tab-store').tabStore
let tabStore: Store
let replyEndpoint: typeof import('./agent-auto-reply-host').replyEndpoint
let cache: Map<string, TabRow>
/** Full-store scans: iterations of the tab map's values. */
let scans = 0

const TABS = 3_810
const ARCHIVED = 2_500
const LIVE_AGENTS = 250
const holdersOf = (tree: SplitNode): string[] => (tree.kind === 'leaf' ? [tree.id] : [...holdersOf(tree.a), ...holdersOf(tree.b)])
const kindOf = (i: number) => (i % 7 === 0 ? 'codex' : 'claude') as 'codex' | 'claude'

/** Agent i: archived for i < 2,500, live for the next 250, then alternately an exited agent and a live shell. Every
 *  20th tab is a split with a live shell beside its pane. Shapes only. */
function seed() {
  live.clear()
  for (let i = 0; i < TABS; i++) {
    const shellOnly = i >= ARCHIVED + LIVE_AGENTS && i % 2 === 1
    const leaf: LeafNode = shellOnly
      ? makeLeaf(`pane-${i}`, `pty-${i}`)
      : { ...makeLeaf(`pane-${i}`, `pty-${i}`, { paneKind: kindOf(i) }), ...(i < ARCHIVED ? { archived: { at: 1_000 + i, reason: 'idle' as const } } : {}), ...(i % 3 === 0 ? { userTitle: `Agent ${i}` } : {}) }
    if (shellOnly || (i >= ARCHIVED && i < ARCHIVED + LIVE_AGENTS)) live.add(`pty-${i}`)
    let tree: SplitNode = leaf
    if (i % 20 === 0) { tree = { id: `b-${i}`, kind: 'branch', direction: 'right', a: leaf, b: makeLeaf(`shell-${i}`, `pty-s-${i}`) } as SplitNode; live.add(`pty-s-${i}`) }
    cache.set(`tab-${i}`, { id: `tab-${i}`, domainId: `p${i % 11}`, title: `t${i}`, cwd: `/w/p${i % 11}`, tree, activePaneId: leaf.id, position: i, userRenamed: i % 5 === 0 })
  }
}

beforeEach(async () => {
  vi.resetModules(); scans = 0
  tabStore = (await import('./tab-store')).tabStore
  replyEndpoint = (await import('./agent-auto-reply-host')).replyEndpoint
  tabStore.init()
  cache = (tabStore as unknown as { cache: Map<string, TabRow> }).cache
  seed()
  const values = cache.values.bind(cache)
  cache.values = () => { scans++; return values() }
})

const listFind = (id: string) => [...tabStore.listActiveAgentPanes(), ...tabStore.listArchivedAgentPanes()].find((p) => p.sessionId === id || p.paneId === id)

describe('P2 · auto-reply endpoint at the founder\'s scale', () => {
  it('200 pending replies to archived senders: replyEndpoint builds no pane list, and answers as the lists did', () => {
    const ids = Array.from({ length: 200 }, (_, k) => (k % 2 ? `pane-${k * 11}` : `pty-${k * 11}`))
    const expected = ids.map((id) => { const p = listFind(id); return { sessionId: p?.sessionId ?? id, paneId: p?.paneId, title: p?.title ?? 'Agent' } })
    const active = vi.spyOn(tabStore, 'listActiveAgentPanes')
    const archived = vi.spyOn(tabStore, 'listArchivedAgentPanes')
    const t0 = performance.now()
    const got = ids.map((id) => replyEndpoint(id))
    const ms = performance.now() - t0
    console.info(`[P2 fleet] replyEndpoint x200 (archived senders): ${ms.toFixed(1)} ms, list builds active=${active.mock.calls.length} archived=${archived.mock.calls.length}`)
    expect(got).toEqual(expected)
    expect(active.mock.calls.length + archived.mock.calls.length, 'full pane lists built for 200 replies').toBe(0)
  })

  it('findAgentPaneRow returns exactly the row the two lists give, for every id (and hasArchivedAgentPane the same answer)', () => {
    // Edge rows: an archived pane still queued to restore (listed active first), and an id that is one pane's PTY id
    // and a LATER tab's pane id (the earlier list position wins).
    const restoringArchived = cache.get('tab-12')!
    cache.set('tab-12', { ...restoringArchived, tree: { ...(restoringArchived.tree as LeafNode), restoring: true } as LeafNode })
    cache.set('tab-zz', { id: 'tab-zz', domainId: null, title: 'zz', cwd: '/w', tree: makeLeaf('pty-2600', 'pty-zz', { paneKind: 'claude' }), activePaneId: 'pty-2600', position: TABS })
    live.add('pty-zz')
    const ids = ['nope', '', 'pty-2600', 'pane-12', 'pty-12']
    for (let i = 0; i < TABS; i += 7) ids.push(`pane-${i}`, `pty-${i}`, `shell-${i}`)
    for (const id of ids) expect(tabStore.findAgentPaneRow(id), id).toEqual(listFind(id))
    for (const ref of [{ paneId: 'pane-3' }, { paneId: 'pane-2600' }, { sessionId: 'pty-4' }, { sessionId: 'pty-2601' }, {}, { paneId: 'nope' }]) {
      expect(tabStore.hasArchivedAgentPane(ref), JSON.stringify(ref)).toBe(tabStore.listArchivedAgentPanes().some((p) => ref.paneId ? p.paneId === ref.paneId : p.sessionId === ref.sessionId))
    }
  })
})

describe('P2 · findPaneById for gone panes at the founder\'s scale', () => {
  it('500 lookups of panes that are gone (a finished run\'s nodes, closed reviewers) scan the store at most once', () => {
    const gone = Array.from({ length: 500 }, (_, k) => `closed-${k}`)
    scans = 0
    const t0 = performance.now()
    for (const id of gone) expect(tabStore.findPaneById(id)).toBeNull()
    const ms = performance.now() - t0
    console.info(`[P2 fleet] findPaneById x500 gone panes: ${ms.toFixed(1)} ms, ${scans} store scans`)
    expect(scans, 'store scans for 500 gone-pane lookups').toBeLessThanOrEqual(1)
  })

  it('any tab write invalidates: a pane that appears, moves or goes is answered exactly on the next lookup', () => {
    expect(tabStore.findPaneById('closed-1')).toBeNull()
    cache.set('tab-new', { id: 'tab-new', domainId: null, title: 'n', cwd: '/w', tree: makeLeaf('closed-1', 'pty-new'), activePaneId: 'closed-1', position: TABS })
    expect(tabStore.findPaneById('closed-1')?.tabId).toBe('tab-new')
    // Moved: out of tab-new into tab-7's split.
    const seven = cache.get('tab-7')!
    cache.set('tab-7', { ...seven, tree: { id: 'b-7', kind: 'branch', direction: 'down', a: seven.tree, b: makeLeaf('closed-1', 'pty-new') } as SplitNode })
    cache.delete('tab-new')
    expect(tabStore.findPaneById('closed-1')?.tabId).toBe('tab-7')
    cache.set('tab-7', seven)
    expect(tabStore.findPaneById('closed-1')).toBeNull()
    cache.clear()
    expect(tabStore.findPaneById('pane-3')).toBeNull()
  })

  it('a tab write followed by an unhinted miss costs no store scan (round 1 rebuilt the whole index: 200 scans; base: 200)', () => {
    scans = 0
    const t0 = performance.now()
    for (let k = 0; k < 200; k++) {
      const tab = cache.get(`tab-${ARCHIVED + (k % LIVE_AGENTS)}`)!
      cache.set(tab.id, { ...tab, tree: { ...(tab.tree as LeafNode), lastWorkAt: 2_000_000_000_000 + k } as LeafNode })
      expect(tabStore.findPaneById(`closed-${k}`)).toBeNull()
    }
    const ms = performance.now() - t0
    console.info(`[P2 fleet] 200 x (tab write + gone-pane lookup): ${ms.toFixed(1)} ms, ${scans} store scans`)
    expect(scans, 'store scans for 200 write-then-miss pairs').toBe(0)
  })

  it('Codex r1 case: a pane in two tabs resolves to the first; deleting the first resolves it to the survivor', () => {
    const one = cache.get('tab-1')!
    cache.set('tab-copy', { ...one, id: 'tab-copy', position: TABS })
    expect(tabStore.findPaneById('pane-1')?.tabId).toBe('tab-1')
    cache.delete('tab-1')
    expect(tabStore.findPaneById('pane-1')?.tabId).toBe('tab-copy')
    cache.delete('tab-copy')
    expect(tabStore.findPaneById('pane-1')).toBeNull()
  })

  it('2,000 deterministic writes, each followed by hits and misses checked against a full scan of the current store', () => {
    // mulberry32: deterministic, full 32-bit state (round 1's LCG lost precision and drew almost only one branch).
    let state = 358
    const rnd = (n: number) => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) % n) }
    /** Keys of every tab holding `id`, in the map's iteration order: what a findLeaf scan walks. */
    const holders = (id: string) => { const out: string[] = []; for (const [key, tab] of Map.prototype.entries.call(cache) as IterableIterator<[string, TabRow]>) { const stack: SplitNode[] = [tab.tree]; while (stack.length) { const n = stack.pop()!; if (n.kind === 'leaf') { if (n.id === id) { out.push(key); break } } else stack.push(n.b, n.a) } } return out }
    const index = (tabStore as unknown as { paneIndex: { tabOf(id: string): string | undefined } }).paneIndex
    const keys = () => [...Map.prototype.keys.call(cache) as IterableIterator<string>]
    const pane = () => (rnd(4) === 0 ? `closed-${rnd(40)}` : `pane-${rnd(TABS)}`)
    const leafTree = (id: string, step: number) => makeLeaf(id, `pty-w${step}`)
    let compared = 0, hits = 0, misses = 0, duplicates = 0
    const check = (id: string, step: string) => {
      const h = holders(id)
      // The index's own answer: the first holder in map order, duplicates included.
      expect(index.tabOf(id) ?? null, `${step}: index ${id}`).toBe(h[0] ?? null)
      if (h.length > 1) duplicates++
      // findPaneById: unique ids only (with a duplicate, a verified hint may name a later holder, as on the base).
      if (h.length <= 1) {
        expect(tabStore.findPaneById(id)?.tabId ?? null, `${step}: findPaneById ${id}`).toBe(h.length ? cache.get(h[0])!.id : null)
        if (h.length) hits++; else misses++
      }
      compared++
    }
    for (let step = 0; step < 2_000; step++) {
      const ks = keys()
      const key = ks[rnd(ks.length)]
      const touched: string[] = []
      switch (step % 5) {
        case 0: { // a new tab (appended to the map's order) holding a pane: a gone pane appears, or a duplicate
          const id = pane(); touched.push(id)
          cache.set(`tab-n${step}`, { id: `tab-n${step}`, domainId: null, title: 'n', cwd: '/w', tree: leafTree(id, step), activePaneId: id, position: TABS + step })
          break
        }
        case 1: { // an existing tab's tree replaced: its panes go, another arrives (a move when the id is held elsewhere)
          const tab = cache.get(key)!; const id = pane(); touched.push(...holdersOf(tab.tree), id)
          cache.set(key, { ...tab, tree: leafTree(id, step) })
          break
        }
        case 2: { const tab = cache.get(key)!; touched.push(...holdersOf(tab.tree)); cache.delete(key); break }
        case 3: { const tab = cache.get(key)!; touched.push(...holdersOf(tab.tree)); cache.set(key, { ...tab, title: `renamed ${step}` }); break }
        case 4: { const tab = cache.get(key)!; touched.push(...holdersOf(tab.tree)); cache.delete(key); cache.set(key, tab); break } // moves to the end
      }
      for (const id of touched) check(id, `step ${step}`)
      check(`pane-${rnd(TABS)}`, `step ${step} probe`)
      check(`closed-${rnd(40)}`, `step ${step} probe`)
    }
    console.info(`[P2 fleet] interleaving: ${compared} comparisons, ${hits} hits, ${misses} misses, ${duplicates} duplicate holders`)
    expect(compared).toBeGreaterThanOrEqual(6_000)
    expect(hits, 'findPaneById hits checked after writes').toBeGreaterThanOrEqual(2_000)
    expect(misses, 'findPaneById misses checked after writes').toBeGreaterThanOrEqual(1_000)
    expect(duplicates, 'index answers checked with a pane in two tabs').toBeGreaterThanOrEqual(50)
  })
})
