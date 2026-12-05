import { trackTempDir } from '../test-support/temp-dirs'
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
let ptyMax: number | null = null
const budgetReclaimer: { fn: ((waiting?: { human: number }) => Promise<void>) | null } = { fn: null }
const archivedWaker: { fn: ((id: string) => string | null) | null } = { fn: null }

// Session provenance for the startup sanitizer. `sessionCwds` maps a session
// id to the cwd its transcript recorded; unlisted ids read as null, i.e.
// "provenance unknown", which the sanitizer must treat conservatively.
const sessionCwds: Record<string, string> = {}
let claudeResumable = true
// These lifecycle tests supply synthetic conversation identities. Mock the account
// resume boundary; real discovery/copy/wake is covered by account-move-wake.569.test.ts.
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: () => claudeResumable,
}))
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
let startup: typeof import('./startup-scheduler')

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
  startup = await import('./startup-scheduler')
})


// ── Tests ────────────────────────────────────────────────────────────

const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function claudeTab(opts: { sessionId?: string; domainId?: string; title?: string; claudeSessionId?: string | undefined } = {}) {
  const tab = tabStore.addTab({
    sessionId: opts.sessionId ?? 'pty-live', domainId: opts.domainId ?? 'd', cwd: '/proj', title: opts.title ?? 'Worker',
    paneKind: 'claude', claudeSessionId: 'claudeSessionId' in opts ? opts.claudeSessionId : CONV,
  })
  return { tab, paneId: (tab.tree as { id: string }).id }
}

const leafOf = (tabId: string) => leaves(tabStore.get(tabId)!.tree)[0]


it('MARTIN: sleeping wake by message then reveal creates exactly one own resume',()=>{
 const w=claudeTab({sessionId:'old-worker',claudeSessionId:'own-worker'});
 spawnOpts.length=0;tabStore.restoreLeafSessions();startup.drainStartupScheduler()
 expect(leafOf(w.tab.id).archived,'restart must not archive worker').toBeUndefined()
 expect(spawnOpts,'asleep must have no terminal').toHaveLength(0)
 const first=archivedWaker.fn!('old-worker');expect(first).toBeTruthy()
 tabStore.revealPane(w.paneId);tabStore.setActivePane(w.tab.id,w.paneId)
 expect(archivedWaker.fn!('old-worker')).toBe(first)
 expect(spawnOpts).toHaveLength(1)
 expect(spawnOpts[0].autoCommand).toContain('claude --resume own-worker')
 expect(fired).toEqual([first])
})
it('MARTIN: a failed asleep wake remains retryable and never creates a fresh conversation',()=>{
 const w=claudeTab({sessionId:'old-failure',claudeSessionId:'own-failure'});
 spawnOpts.length=0;tabStore.restoreLeafSessions();startup.drainStartupScheduler()
 failNextSpawn=true
 expect(()=>archivedWaker.fn!('old-failure')).toThrow(/could not be woken/)
 expect(leafOf(w.tab.id)).toMatchObject({spawnFailed:true,claudeSessionId:'own-failure'})
 expect(spawnOpts).toHaveLength(0)
 failNextSpawn=false
 expect(leafOf(w.tab.id).archived).toBeUndefined() // explicit Retry UI owns recovery after a spawn error
})
it('MARTIN: manual archive wins over a later reveal and GC cannot archive sleeper',()=>{
 const w=claudeTab({sessionId:'old-gc',claudeSessionId:'own-gc'});
 spawnOpts.length=0;tabStore.restoreLeafSessions();startup.drainStartupScheduler()
 expect(tabStore.archiveLeaf(w.tab.id,w.paneId,'idle').ok).toBe(false)
 expect(tabStore.archiveLeaf(w.tab.id,w.paneId,'manual').ok).toBe(true)
 expect(tabStore.listRestoringPaneIds()).not.toContain(w.paneId)
 expect(leafOf(w.tab.id).archived?.reason).toBe('manual')
})

it.each([['signals',60],['timeout',60],['full',1],['default',0]] as const)('MARTIN: persisted quit/boot archive invariant %s',async(mode,budget)=>{
 const settings=await import('./settings');const perf=vi.spyOn(settings,'getPerformancePrefsSync').mockReturnValue({liveAgentBudget:budget,idleSuspendMinutes:0,scrollbackMB:16})
 try {
 const a=claudeTab({sessionId:'manual',claudeSessionId:'conv-manual'});tabStore.archiveLeaf(a.tab.id,a.paneId,'manual')
 const g=claudeTab({sessionId:'gc',claudeSessionId:'conv-gc'});tabStore.archiveLeaf(g.tab.id,g.paneId,'idle')
 const w=claudeTab({sessionId:'worker',claudeSessionId:'conv-worker'})
 const p=claudeTab({sessionId:'pinned',claudeSessionId:'conv-pinned'});tabStore.setLeafKeepAlive(p.tab.id,p.paneId,{by:'human',at:Date.now(),reason:'probe'})

 const archived=()=>[a,g,w,p].filter(x=>leafOf(x.tab.id).archived).map(x=>[x.paneId,leafOf(x.tab.id).archived?.reason]).sort()
 const before=archived()
 for(let boot=0;boot<2;boot++){
 tabStore.flushPendingSync();const snapshot=JSON.parse(JSON.stringify([...new Map(dbInserts.map(row=>[row.id,row])).values()]))
 dbRows.splice(0,dbRows.length,...snapshot)
 const Ctor=tabStore.constructor as new()=>typeof tabStore;tabStore=new Ctor();tabStore.init()
 if(mode!=='timeout')tabStore.setRestoreSignals({needsYou:new Set([w.paneId]),graphOpen:new Set([w.paneId]),delegatedBy:new Map(),quitAt:Date.now()-30000})
 spawnOpts.length=0;tabStore.restoreLeafSessions();startup.drainStartupScheduler()
 expect(archived()).toEqual(before)
 expect(leafOf(w.tab.id)).toMatchObject({claudeSessionId:'conv-worker',restoring:true})
 expect(spawnOpts.some(o=>o.journalKey===w.paneId)).toBe(false)
 }
 }finally{perf.mockRestore()}
})

it('MARTIN: repair marker cannot suppress recovery after an unflushed repair',async()=>{
 const {mkdtempSync,existsSync}=await import('node:fs');const {join}=await import('node:path');const {tmpdir}=await import('node:os')
 const {runArchiveRepairOnce}=await import('./restore-archive-repair')
 const w=claudeTab({sessionId:'old-repair',claudeSessionId:'own-repair'});tabStore.archiveLeaf(w.tab.id,w.paneId,'startup');tabStore.flushPendingSync()
 const disk=JSON.parse(JSON.stringify(dbInserts.at(-1)));dbInserts.length=0
 const markerPath=join(trackTempDir(mkdtempSync(join(tmpdir(),'hw-437-martin-marker-'))),'repair.json')
 const deps=()=>({markerPath,list:()=>tabStore.listArchivedForRepair(),clear:(ids:readonly string[])=>tabStore.clearRestoreArchives(ids),now:()=>Date.now()})
 expect(runArchiveRepairOnce(deps())).toEqual({ran:true,cleared:1})
 expect(existsSync(markerPath)).toBe(true)
 expect(dbInserts,'repair is still only in dirtyTabs, not durable').toHaveLength(0)
 // A crash here loses the pending tab write but keeps the synchronous marker.
 dbRows.splice(0,dbRows.length,disk)
 const Ctor=tabStore.constructor as new()=>typeof tabStore;tabStore=new Ctor();tabStore.init()
 runArchiveRepairOnce(deps())
 expect(leafOf(w.tab.id).archived,'startup archive must be repaired on the next boot after crash').toBeUndefined()
})
