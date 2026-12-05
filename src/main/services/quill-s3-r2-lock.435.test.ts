import { it, expect, beforeEach, vi } from 'vitest'
import { leaves } from '../../shared/splitTree'

/**
 * founder.139 — archived panes hold no terminal. Same stubs as tab-store.test.ts
 * (copied, not shared, so neither file's mocks drift under the other).
 *
 * tab-store mutation tests. Verifies the in-memory cache invariants and
 * that broadcasts fire with the right kinds. Uses a stub `database` module
 * (no real SQLite) and a stub `ptyManager` (so no real PTYs spawn) — the
 * cache is the unit under test, persistence and PTY lifecycle are not.
 */

// ── Stubs ────────────────────────────────────────────────────────────
// These must be declared with vi.mock + factory so they're hoisted ahead
// of the dynamic import below.

const resumeClaims = vi.hoisted(() => [] as Array<{ paneId: string }>)
// 191: a test may swap in a REAL RoleRegistry to prove tab-store stamps it.
const realRoles = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('./agent-roles', () => ({ roles: () => realRoles.current ?? ({ list: () => resumeClaims }) }))

const { dbWrites, dbInserts, dbRows } = vi.hoisted(() => ({
  dbWrites: [] as Array<Record<string, unknown>>,
  // Row upserts (flushDirty writes tabs via insert().values()). Kept apart from
  // dbWrites so the column-level `set()` assertions stay unambiguous.
  dbInserts: [] as Array<Record<string, unknown>>,
  // What a SELECT returns — persisted terminal_tabs rows for the restore tests.
  dbRows: [] as Array<Record<string, unknown>>,
}))

vi.mock('./database', () => {
  // Chainable query-builder stub. Every method returns the same object so
  // .select().from().where().all() etc. all resolve without complaint.
  // `set(values)` captures into `dbWrites` so tests can assert which columns
  // got persisted on which operation.
  const fakeDb: Record<string, unknown> = {}
  const noop = () => fakeDb
  for (const m of [
    'select', 'from', 'orderBy', 'where', 'insert',
    'onConflictDoUpdate', 'update', 'delete',
  ]) {
    fakeDb[m] = noop
  }
  fakeDb.set = (values: Record<string, unknown>) => {
    dbWrites.push(values)
    return fakeDb
  }
  fakeDb.values = (values: Record<string, unknown>) => {
    dbInserts.push(values)
    return fakeDb
  }
  // Rows init() hydrates from. Empty by default (most tests build their tabs
  // through addTab); the restore tests push persisted rows in and re-init.
  fakeDb.all = () => dbRows
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  // tab-store wraps the upsert in db.transaction((tx) => {...}); the stub
  // just invokes the callback with the same fake db.
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => fn(fakeDb)
  return {
    getDb: () => fakeDb,
    terminalTabs: {},
    // task-sync (imported transitively) reads tasks + domains — stub them
    // as opaque tokens so drizzle's `eq`/`and` builder doesn't blow up.
    tasks: {},
    domains: {},
  }
})

/** Sessions whose agent has NOT painted yet — the title ownership gate reads
 *  this. Empty = every pane has an agent on screen. */
const unpainted = new Set<string>()
const killed: string[] = []
const spawnIds: string[] = []
const spawnOpts: Array<Record<string, unknown>> = []
let spawnCounter = 0
let failNextSpawn = false
// null (default) makes codex detection bail ("PTY gone"); detection tests
// set a real timestamp to let attempts run.
let spawnedAtMs: number | null = null
vi.mock('./pty-manager', () => ({
  ptyManager: {
    refreshAgentResidents: vi.fn(async () => {}),
    create: (opts: unknown) => {
      if (failNextSpawn) throw new Error('spawn failed (test)')
      spawnOpts.push(opts as Record<string, unknown>)
      const id = `pty-${++spawnCounter}`
      spawnIds.push(id)
      return id
    },
    kill: (id: string) => {
      killed.push(id)
    },
    getPid: vi.fn(() => null), // disables Claude-detection sweep side effects
    getSpawnedAt: () => spawnedAtMs,
    listSessions: vi.fn(() => []),
    // No session-id assigned in tests by default; the --session-id path
    // is exercised in pty-manager's own tests. Tests that need a specific
    // claudeSessionId pass it explicitly via addTab({claudeSessionId}).
    getAssignedClaudeSessionId: () => null,
    // Create/split bind the scrollback journal to the live PTY once the leaf
    // paneId is known; no-op in tests (no real PTYs / journal).
    attachJournal: (_id: string, _journalKey: string) => {},
    // The title ownership gate: has the AGENT taken the screen in this session?
    // Default true (the common case, and what shell panes always answer);
    // unpainted.add(sessionId) simulates a booting or idle-resumed agent.
    hasAgentPainted: (sessionId: string) => !unpainted.has(sessionId),
    // founder.139 archive surface.
    release: (id: string) => { released.push(id) },
    triggerDeferredAutoCommand: (id: string, _wake?: boolean, origin?: string) => { fired.push(id); firedOrigin.push(`${id}:${origin ?? 'background'}`); return true },
    humanReveal: (id: string) => { humanRevealed.push(id); return 'queued' },
    getPtyUsage: () => ({ used: spawnIds.length, max: ptyMax, level: 'ok' }),
    setAgentBudgetReclaimer: (fn: ((waiting?: { human: number }) => Promise<void>) | null) => { budgetReclaimer.fn = fn },
    setArchivedWaker: (fn: ((id: string) => string | null) | null) => { archivedWaker.fn = fn },
    markSuspended: (id: string) => { suspendedMarks.push(id) },
    // 327: messages not yet delivered to a pane (its terminal's inbox).
    inboxPending: (id: string) => inboxPending.get(id) ?? 0,
  },
}))
const inboxPending = new Map<string, number>()
const released: string[] = []
const fired: string[] = []
/** 308: `<sessionId>:<origin>` per trigger, and the panes a reveal asked for as a human. */
const firedOrigin: string[] = []
const humanRevealed: string[] = []
const suspendedMarks: string[] = []
/** A restored pane is NOT live if its PTY was marked suspended. `restoringPanes`
 *  is transient -- the scheduler clears an entry once it processes it -- so the
 *  durable record is `suspendedMarks`, which `markSuspended` appends to. */
function this_suspended(leaf: { sessionId?: string }): boolean {
  return !!leaf.sessionId && suspendedMarks.includes(leaf.sessionId)
}
let ptyMax: number | null = null
const budgetReclaimer: { fn: ((waiting?: { human: number }) => Promise<void>) | null } = { fn: null }
const archivedWaker: { fn: ((id: string) => string | null) | null } = { fn: null }

// Session provenance for the startup sanitizer. `sessionCwds` maps a session
// id to the cwd its transcript recorded; unlisted ids read as null, i.e.
// "provenance unknown", which the sanitizer must treat conservatively.
const sessionCwds: Record<string, string> = {}
let claudeResumable = true
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  resolveSessionIdForPid: vi.fn(async () => null),
  claudeSessionFileExists: () => true,
  ensureSessionResumableFromCwd: () => claudeResumable,
  readSessionCwdForId: (sid: string) => sessionCwds[sid] ?? null,
  isSameProjectTree: (a: string, b: string) => {
    const na = a.replace(/\/+$/, '')
    const nb = b.replace(/\/+$/, '')
    return na === nb || na.startsWith(nb + '/') || nb.startsWith(na + '/')
  },
}))

// Codex discovery stub — restore-path tests toggle rollout existence to
// exercise the resume / resume --last / bare-codex branches. Detection
// (findCodexSessionForCwd) resolves detectResult — null by default so no
// background claim races unrelated assertions.
const codexDiscoveryState = {
  rolloutExists: true,
  rootExists: true,
  detectResult: null as { sessionId: string; rolloutPath: string; startedAtMs: number } | null,
}
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => codexDiscoveryState.detectResult,
  resolveCodexRolloutPath: (path: string | undefined, id: string) =>
    codexDiscoveryState.rolloutExists ? path ?? `/sessions/rollout-${id}.jsonl` : null,
  codexSessionsRootExists: () => codexDiscoveryState.rootExists,
  // Auto-titling runs after a successful detection; null = "no prompt yet".
  readCodexSessionTitle: async () => null,
  readCodexTitleHead: async () => null,
}))

vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}))

// ── Import under test ────────────────────────────────────────────────
// Dynamic import so the mocks above bind first.

let tabStore: typeof import('./tab-store').tabStore

beforeEach(async () => {
  vi.resetModules()
  const { ptyManager } = await import('./pty-manager')
  const discovery = await import('./claude-discovery')
  vi.mocked(ptyManager.getPid).mockReset().mockReturnValue(null)
  vi.mocked(discovery.findClaudeDescendantPid).mockReset().mockResolvedValue(null)
  vi.mocked(discovery.resolveSessionIdForPid).mockReset().mockResolvedValue(null)
  killed.length = 0
  spawnIds.length = 0
  spawnOpts.length = 0
  spawnCounter = 0
  claudeResumable = true
  codexDiscoveryState.rolloutExists = true
  codexDiscoveryState.rootExists = true
  codexDiscoveryState.detectResult = null
  failNextSpawn = false
  spawnedAtMs = null
  resumeClaims.length = 0
  realRoles.current = null
  dbWrites.length = 0
  dbInserts.length = 0
  dbRows.length = 0
  unpainted.clear()
  released.length = 0
  fired.length = 0
  firedOrigin.length = 0
  humanRevealed.length = 0
  suspendedMarks.length = 0
  ptyMax = null
  archivedWaker.fn = null
  const mod = await import('./tab-store')
  tabStore = mod.tabStore
  tabStore.init()
  await import('./startup-scheduler')
})


// ── Tests ────────────────────────────────────────────────────────────

// Fixture scaffolding above is reused from tab-store-archive.test.ts; assertions below are independent.
it('control: addTab refuses a marked tree',async()=>{
 const lock=await import('./worker-trees/lock');const path='/private/tmp/hw-quill-marked-synthetic';lock.beginTreeRemoval(path)
 try{expect(()=>tabStore.addTab({domainId:null,sessionId:'new',cwd:path,title:'shell',paneKind:'shell'})).toThrow(/being removed/)}finally{lock.endTreeRemoval(path)}
})
it('splitPane refuses a marked tree',async()=>{
 const lock=await import('./worker-trees/lock');const path='/private/tmp/hw-quill-marked-synthetic';const tab=tabStore.addTab({domainId:null,sessionId:'old',cwd:'/private/tmp',title:'shell',paneKind:'shell'});lock.beginTreeRemoval(path)
 try{expect(()=>tabStore.splitPane({tabId:tab.id,paneId:leaves(tab.tree)[0].id,direction:'right',newSessionId:'new',newPaneKind:'shell',newCwd:path}),'split path bypassed removal mark').toThrow(/being removed/)}finally{lock.endTreeRemoval(path)}
})
it('reopenLastClosed cannot spawn into a marked tree',async()=>{
 const lock=await import('./worker-trees/lock');const path='/private/tmp/hw-quill-marked-synthetic';const tab=tabStore.addTab({domainId:null,sessionId:'old',cwd:path,title:'shell',paneKind:'shell'});tabStore.removeTab(tab.id);lock.beginTreeRemoval(path)
 try{try{tabStore.reopenLastClosed()}catch{}expect(spawnOpts.some(x=>x.cwd===path),'undo-close respawned into a marked tree').toBe(false)}finally{lock.endTreeRemoval(path)}
})

void this_suspended
