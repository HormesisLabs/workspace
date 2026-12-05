vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [], noteTranscriptIdentity: () => {} }) }))
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { leaves, type LeafNode } from '../../shared/splitTree'
import { MAX_FORMER_SESSION_IDS, nextSessionHistory } from '../../shared/pane-identity'
import { findAgents, resolveAgentTarget } from './agent-target'

/**
 * The renderer half runs the REAL renderer code (Home's card rows, map model and selection target, the dock's tab
 * lookup) on what main produced. tsconfig.node cannot list renderer files (TS6307), so they are loaded at run time
 * through a non-literal specifier vitest resolves and tsc leaves alone; these are the slices of their types used here.
 */
interface HomeAgent { sessionId: string; paneId?: string; tabId?: string; projectId?: string | null; title: string; state: string; group?: string | null; formerSessionIds?: readonly string[] }
interface TerminalTab { id: string; tree: import('../../shared/splitTree').SplitNode }
interface Renderer {
  homeMapModel(runs: unknown[], agents: HomeAgent[], receipts: unknown[]): { nodes: Array<{ id: string; agent?: { paneId?: string } }> }
  asleepAgents(tabs: TerminalTab[]): HomeAgent[]
  resolveInspectedTab(tabs: Record<string, TerminalTab>, terminal: { paneId: string; tabId: string; title: string }): TerminalTab | null
  findAgentByAnyId(agents: readonly HomeAgent[], id: string): HomeAgent | undefined
  formerSessionIdsByPane(allLeaves: Iterable<LeafNode>): Map<string, readonly string[]>
  withFormerSessionIds(agents: readonly HomeAgent[], formerByPane: ReadonlyMap<string, readonly string[]>): HomeAgent[]
}
const rendererModule = (path: string): Promise<Record<string, unknown>> => import(/* @vite-ignore */ `../../renderer/${path}`)
let R: Renderer

/**
 * 318 (founder, 4 Oct: "a pane's identity must never change under anyone"): a pane goes through everything that
 * replaces its terminal — a 308 budget sleep and its wake, a manual archive and unarchive, a canonical resume, an
 * account switch, a restart, an app relaunch — in seeded random orders, and after EVERY step each id it has ever had
 * (its pane id and every PTY session id) must still:
 *   - address it in main (tab-store findPaneByAnyId), and message it: queueInput's resolver answers the pane's CURRENT
 *     PTY, agents.find returns it;
 *   - select it on Home: the card rows find it, and the map holds its card under its pane id;
 *   - preview it in the dock (resolveInspectedTab by pane id, even from a stale tab id).
 * And a dead PTY id never OWNS the pane (findPaneBySessionId stays exact), so a late exit cannot act on the new one.
 *
 * Stubs: same shape as tab-store.test.ts (copied, not shared, so neither file's mocks drift under the other), with a
 * PTY manager that tracks which ids are alive.
 */

const { dbInserts, dbRows } = vi.hoisted(() => ({ dbInserts: [] as Array<Record<string, unknown>>, dbRows: [] as Array<Record<string, unknown>> }))
vi.mock('./database', () => {
  const fakeDb: Record<string, unknown> = {}
  const noop = () => fakeDb
  for (const m of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete']) fakeDb[m] = noop
  fakeDb.set = () => fakeDb
  fakeDb.values = (values: Record<string, unknown>) => { dbInserts.push(values); return fakeDb }
  fakeDb.all = () => dbRows
  // The canonical resume binds durably before it launches: one row changed.
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => fn(fakeDb)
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
      claudeProjectsRoots: () => [],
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
// These lifecycle tests supply synthetic conversation identities. Mock the account
// resume boundary; real discovery/copy/wake is covered by account-move-wake.569.test.ts.
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: () => true,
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

type Store = typeof import('./tab-store').tabStore
let tabStore: Store

async function boot(): Promise<Store> {
  vi.resetModules()
  const store = (await import('./tab-store')).tabStore
  store.init()
  return store
}

beforeEach(async () => {
  live.clear(); spawned.n = 0; dbInserts.length = 0; dbRows.length = 0
  tabStore = await boot()
  R = Object.assign({}, ...(await Promise.all(['views/home-map-model', 'views/home/readiness', 'lib/open-home', 'lib/pane-identity'].map(rendererModule)))) as unknown as Renderer
})

const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

/** A seeded PRNG (mulberry32): a failing sequence is reproducible from its seed. */
function rng(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const OPS = ['sleep', 'wake', 'archive', 'unarchive', 'resume', 'account', 'restart', 'relaunch', 'message', 'stale-layout'] as const
type Op = (typeof OPS)[number]
/** How often each op actually replaced the pane's PTY, over all seeds (the property is not vacuous). */
const respawnsBy = new Map<Op, number>()

describe('318 property: a pane stays selectable, previewable and messageable by every id it ever had', () => {
  function leafOf(store: Store, paneId: string): { tabId: string; leaf: LeafNode } {
    const found = store.findPaneById(paneId)
    if (!found) throw new Error(`pane ${paneId} is gone`)
    return found
  }

  /** The Home card rows the renderer builds (AgentInteractions): live rows from main, sleepers from the saved tree. */
  function homeCards(store: Store): HomeAgent[] {
    const tabs = store.list() as unknown as TerminalTab[]
    const liveRows: HomeAgent[] = store.listActiveAgentPanes().map(p => ({ sessionId: p.sessionId, paneId: p.paneId, tabId: p.tabId, projectId: p.domainId, title: p.displayName, state: 'idle', group: p.group }))
    const livePanes = new Set(liveRows.map(a => a.paneId))
    const cards = R.withFormerSessionIds(liveRows, R.formerSessionIdsByPane(tabs.flatMap(t => leaves(t.tree))))
    return [...cards, ...R.asleepAgents(tabs).filter(a => !livePanes.has(a.paneId ?? ''))]
  }

  function assertIdentity(store: Store, paneId: string, ids: Set<string>, step: string): void {
    const { leaf } = leafOf(store, paneId)
    const rows = [...store.listActiveAgentPanes(), ...store.listArchivedAgentPanes()]
    const cards = homeCards(store)
    const model = R.homeMapModel([], cards, [])
    const tabs = Object.fromEntries((store.list() as unknown as TerminalTab[]).map(t => [t.id, t]))
    // Selectable: the map holds the card under its pane id, whatever PTY it holds.
    expect(model.nodes.find(n => n.agent?.paneId === paneId)?.id, `${step}: card on the map`).toBe(paneId)
    // Previewable: the dock finds the pane's tab by pane id, even from a stale tab id.
    expect(R.resolveInspectedTab(tabs, { paneId, tabId: 'stale-tab', title: 'x' })?.id, `${step}: dock`).toBe(leafOf(store, paneId).tabId)
    for (const id of ids) {
      const at = `${step}: id ${id}`
      expect(store.findPaneByAnyId(id)?.leaf.id, `${at} addresses the pane`).toBe(paneId)
      const target = resolveAgentTarget(id, rows)
      expect(target?.paneId, `${at} queueInput target`).toBe(paneId)
      expect(target?.sessionId, `${at} reaches the CURRENT PTY`).toBe(leaf.sessionId)
      expect(findAgents(rows, { id }).agents.map(a => a.paneId), `${at} agents.find`).toEqual([paneId])
      expect(R.findAgentByAnyId(cards, id)?.paneId, `${at} Home card lookup`).toBe(paneId)
      // A dead PTY never owns the pane: only the current id does.
      if (id !== paneId) expect(store.findPaneBySessionId(id)?.leaf.id ?? null, `${at} process ownership`).toBe(id === leaf.sessionId ? paneId : null)
    }
  }

  async function apply(op: Op, paneId: string, ids: Set<string>, pick: () => number): Promise<void> {
    const { tabId, leaf } = leafOf(tabStore, paneId)
    switch (op) {
      case 'sleep': if (!leaf.archived) tabStore.archiveLeaf(tabId, paneId, 'budget'); break
      case 'archive': if (!leaf.archived) tabStore.archiveLeaf(tabId, paneId, 'manual'); break
      case 'unarchive': tabStore.unarchiveLeaf(tabId, paneId); break
      // The 308 wake: queued input to the asleep pane, addressed by any id it has had.
      case 'wake': { const all = [...ids]; tabStore.wakeArchivedSession(all[Math.floor(pick() * all.length)]); break }
      case 'resume': if (leaf.archived) tabStore.resumeCanonicalProvider({ provider: 'claude', root: CONV }); break
      case 'account': tabStore.relaunchOnAccount(tabId, paneId, leaf.accountProfileId === 'acct_bbbbbbbb' ? 'acct_default_claude' : 'acct_bbbbbbbb', { dormant: false }); break
      case 'restart': if (!leaf.archived) tabStore.restartLeaf(tabId, paneId); break
      case 'relaunch': {
        // Quit and relaunch: the saved row comes back, every pane respawns under a fresh PTY id.
        tabStore.flushPendingSync()
        const saved = [...dbInserts].reverse().find(r => r.id === tabId)!
        live.clear(); dbRows.length = 0; dbRows.push(saved)
        tabStore = await boot()
        tabStore.restoreLeafSessions()
        // Not the focused tab, so it waits in the restore queue under its pre-quit id; the founder's click on its card
        // (or the scheduler's turn) starts it under a fresh one.
        // The restore budget brings most agents back asleep: the founder's click on the card (tabs.unarchivePane) wakes it.
        const back = leafOf(tabStore, paneId)
        if (back.leaf.archived) tabStore.unarchiveLeaf(back.tabId, paneId)
        if (leafOf(tabStore, paneId).leaf.restoring) {
          tabStore.revealPane(paneId)
          const { startupScheduler } = await import('./startup-scheduler')
          startupScheduler().flush()
        }
        break
      }
      case 'message': {
        // queueInput's order: resolve any id to the live PTY, then wake it if it is asleep.
        const all = [...ids]
        const target = resolveAgentTarget(all[Math.floor(pick() * all.length)], [...tabStore.listActiveAgentPanes(), ...tabStore.listArchivedAgentPanes()])
        expect(target?.paneId).toBe(paneId)
        tabStore.wakeArchivedSession(target!.sessionId)
        break
      }
      case 'stale-layout': {
        // The renderer sends a layout built from a tree that predates the last respawn: main keeps the pane's PTY.
        const before = leaf.sessionId
        const stale = { ...leaf, sessionId: [...ids].find(id => id !== paneId && id !== before) ?? before, formerSessionIds: undefined }
        tabStore.replaceTabTree(tabId, stale, paneId)
        expect(leafOf(tabStore, paneId).leaf.sessionId).toBe(before)
        if (!leaf.archived) expect(live.has(before), 'the live PTY was not killed').toBe(true)
        break
      }
    }
    const now = leafOf(tabStore, paneId).leaf
    if (!ids.has(now.sessionId)) respawnsBy.set(op, (respawnsBy.get(op) ?? 0) + 1)
    ids.add(now.sessionId)
  }

  for (let seed = 1; seed <= 40; seed++) {
    it(`seed ${seed}: 12 random steps`, async () => {
      const pick = rng(seed)
      tabStore.addTab({ sessionId: 'pty-0', domainId: 'd', cwd: '/proj', title: 'BirdBite BigLead', paneKind: 'claude', claudeSessionId: CONV })
      live.add('pty-0')
      const paneId = tabStore.list()[0].activePaneId
      tabStore.setTabGroup(tabStore.list()[0].id, 'Lead')
      const ids = new Set<string>([paneId, 'pty-0'])
      const trail: Op[] = []
      assertIdentity(tabStore, paneId, ids, 'start')
      for (let step = 0; step < 12; step++) {
        const op = OPS[Math.floor(pick() * OPS.length)]
        trail.push(op)
        await apply(op, paneId, ids, pick)
        assertIdentity(tabStore, paneId, ids, `seed ${seed} after ${trail.join(' → ')}`)
      }
    })
  }

  it('every kind of respawn really replaced the PTY somewhere in the seeds above (the property is not vacuous)', () => {
    // sleep, archive and stale-layout never mint an id (archiving keeps the dead one; main keeps the live one).
    for (const op of ['wake', 'unarchive', 'resume', 'account', 'restart', 'relaunch', 'message'] as const)
      expect(respawnsBy.get(op) ?? 0, `${op} minted a new PTY id at least once`).toBeGreaterThan(0)
  })
})

describe('318 nextSessionHistory', () => {
  const leaf = (over: Partial<LeafNode> = {}): LeafNode => ({ id: 'p', kind: 'leaf', sessionId: 's1', paneKind: 'claude', ...over })
  it('moves the old PTY id into the alias history, oldest first', () => {
    expect(nextSessionHistory(leaf(), 's2')).toEqual({ sessionId: 's2', formerSessionIds: ['s1'] })
    expect(nextSessionHistory(leaf({ sessionId: 's2', formerSessionIds: ['s1'] }), 's3')).toEqual({ sessionId: 's3', formerSessionIds: ['s1', 's2'] })
  })
  it('records nothing for an unchanged id or a view pane, and never lists the current id as former', () => {
    expect(nextSessionHistory(leaf(), 's1')).toEqual({ sessionId: 's1' })
    expect(nextSessionHistory(leaf({ id: 'v', sessionId: 'v', paneKind: 'view' }), 'v2')).toEqual({ sessionId: 'v2' })
    expect(nextSessionHistory(leaf({ sessionId: 's2', formerSessionIds: ['s1', 's3'] }), 's3')).toEqual({ sessionId: 's3', formerSessionIds: ['s1', 's2'] })
  })
  it('stays bounded: the oldest aliases drop first', () => {
    let l = leaf({ sessionId: 's0' })
    for (let i = 1; i <= MAX_FORMER_SESSION_IDS + 10; i++) l = { ...l, ...nextSessionHistory(l, `s${i}`) }
    expect(l.formerSessionIds).toHaveLength(MAX_FORMER_SESSION_IDS)
    expect(l.formerSessionIds![0]).toBe('s10')
    expect(l.formerSessionIds!.at(-1)).toBe(`s${MAX_FORMER_SESSION_IDS + 9}`)
  })
})
