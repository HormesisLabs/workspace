const helperAttach = vi.hoisted(() => vi.fn(async (_id: string) => {}))
vi.mock('./approval-helper-host', () => ({ attachApprovalHelper: helperAttach }))
vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [], noteTranscriptIdentity: () => {} }) }))
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { leaves } from '../../shared/splitTree'

/**
 * tab-store mutation tests. Verifies the in-memory cache invariants and
 * that broadcasts fire with the right kinds. Uses a stub `database` module
 * (no real SQLite) and a stub `ptyManager` (so no real PTYs spawn) — the
 * cache is the unit under test, persistence and PTY lifecycle are not.
 */

// ── Stubs ────────────────────────────────────────────────────────────
// These must be declared with vi.mock + factory so they're hoisted ahead
// of the dynamic import below.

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
  fakeDb.run = () => undefined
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
/** 715: PTYs whose Codex sits on a start screen (trust, restricted, hooks, update) right now. */
const onStartScreen = new Set<string>()
// Account profiles (S4): which ids exist, and which account each fake PTY was
// spawned on (what the real ptyManager reports back to tab-store).
const knownAccounts = new Set(['acct_default_claude', 'acct_bbbbbbbb', 'acct_cccccccc'])
const missingAccountDirs = new Set<string>()
/** conversation id → account holding its transcript (anywhere on disk). */
const transcriptHolders: Record<string, string> = {}
const spawnAccounts: Record<string, string> = {}
const movedStarts: Record<string, string> = {}
const resumeBases: Array<string | undefined> = []
/** Accounts not signed in yet (signin-fix R3). */
const unsignedAccounts = new Set<string>()
vi.mock('./accounts/identity-host', () => ({
  signInProblem: (p: { id: string; label: string; configDir: string | null }) =>
    p.configDir && unsignedAccounts.has(p.id) ? `Sign in to "${p.label}" first (Settings → Accounts → Sign in).` : null,
}))
vi.mock('./accounts/profiles', async (orig) => {
  const { AccountSpawnError } = await orig<typeof import('./accounts/profiles')>()
  const profile = (id: string) => ({ id, label: id === 'acct_default_claude' ? 'Default Claude' : `Label ${id}`, provider: 'claude', configDir: id === 'acct_default_claude' ? null : `/accounts/${id}`, createdAt: 0 })
  return {
    AccountSpawnError,
    accountStore: () => ({
      projectsDirFor: (id: string | null | undefined) => (knownAccounts.has(id ?? 'acct_default_claude') ? `/accounts/${id ?? 'acct_default_claude'}/projects` : null),
      claudeSpawnTarget: (id: string | null | undefined) => {
        const key = id ?? 'acct_default_claude'
        if (!knownAccounts.has(key)) return { ok: false, error: `account profile missing: ${id}` }
        if (missingAccountDirs.has(key)) return { ok: false, error: `The folder for account "${profile(key).label}" is missing` }
        return { ok: true, profile: profile(key), projectsDir: `/accounts/${key}/projects` }
      },
      claudeProjectsRoots: () => [],
      profileForClaudeSession: (sid: string) => (transcriptHolders[sid] ? profile(transcriptHolders[sid]) : null),
      get: (id: string | null | undefined) => (id && knownAccounts.has(id) ? profile(id) : null),
    }),
  }
})
vi.mock('./pty-manager', () => ({
  ptyManager: {
    create: (opts: unknown) => {
      if (failNextSpawn) throw new Error('spawn failed (test)')
      spawnOpts.push(opts as Record<string, unknown>)
      const id = `pty-${++spawnCounter}`
      spawnIds.push(id)
      const account = (opts as { accountProfileId?: string }).accountProfileId
      if (account) spawnAccounts[id] = account
      return id
    },
    holdInboxForReplacement: vi.fn(() => null),
    getAccountProfileId: (id: string) => spawnAccounts[id] ?? null,
    claudeMovedTo: (id: string) => movedStarts[id],
    kill: (id: string) => {
      killed.push(id)
    },
    getPid: vi.fn(() => null), // disables Claude-detection sweep side effects
    // 201: the PTY session follows its leaf's promotion (shell ↔ agent).
    setSessionKind: vi.fn(() => true),
    getSpawnedAt: () => spawnedAtMs,
    codexOnStartScreen: (id: string) => onStartScreen.has(id),
    listSessions: vi.fn(() => []),
    // No session-id assigned in tests by default; the --session-id path
    // is exercised in pty-manager's own tests. Tests that need a specific
    // claudeSessionId pass it explicitly via addTab({claudeSessionId}).
    getAssignedClaudeSessionId: () => null,
    // Create/split bind the scrollback journal to the live PTY once the leaf
    // paneId is known; no-op in tests (no real PTYs / journal).
    attachJournal: (_id: string, _journalKey: string) => {},
    triggerDeferredAutoCommand: vi.fn(() => true),
    markSuspended: vi.fn(),
    release: vi.fn(),
    // The title ownership gate: has the AGENT taken the screen in this session?
    // Default true (the common case, and what shell panes always answer);
    // unpainted.add(sessionId) simulates a booting or idle-resumed agent.
    hasAgentPainted: (sessionId: string) => !unpainted.has(sessionId),
  },
}))

// Session provenance for the startup sanitizer. `sessionCwds` maps a session
// id to the cwd its transcript recorded; unlisted ids read as null, i.e.
// "provenance unknown", which the sanitizer must treat conservatively.
const sessionCwds: Record<string, string> = {}
let claudeResumable = true
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: vi.fn((_cwd: string, _id: string, base?: string) => {
    resumeBases.push(base)
    return claudeResumable
  }),
}))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  resolveSessionIdForPid: vi.fn(async () => null),
  // 201: the tty-foreground census the shell-agent promotion reads (null = table unreadable).
  shellAgentObservations: vi.fn(async () => null),
  // 211: the conversation's own title (null = not titled yet).
  readClaudeConversationTitleForId: vi.fn(async () => null),
  claudeSessionFileExists: () => true,
  ensureSessionResumableFromCwd: (_cwd: string, _id: string, base?: string) => {
    resumeBases.push(base)
    return claudeResumable
  },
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
  /** 269: rollouts a Codex hook's session id resolves to (id → cwd); absent = not on disk yet. */
  cliSessions: {} as Record<string, string>,
}
/** 521: rollout head reads by the Codex auto-titler. The title readers are the real ones (a stub path does not exist, so
 *  they answer null as the old stub did); only a call that read the head counts, not one answered `unchanged` (by its
 *  stat, or by the bytes that decided a final answer). */
const codexTitleReads = { n: 0 }
vi.mock('./codex-discovery', async (orig) => {
  const real = (await orig()) as Record<string, (...args: unknown[]) => Promise<unknown>>
  return {
    findCodexSessionForCwd: async () => codexDiscoveryState.detectResult,
    normalizeCwdForMatch: (p: string) => p.replace(/\/+$/, ''),
    codexCliSessionMeta: (id: string) => (codexDiscoveryState.cliSessions[id] ? { rolloutPath: `/sessions/rollout-${id}.jsonl`, cwd: codexDiscoveryState.cliSessions[id] } : null),
    resolveCodexRolloutPath: (path: string | undefined, id: string) =>
      codexDiscoveryState.rolloutExists ? path ?? `/sessions/rollout-${id}.jsonl` : null,
    codexSessionsRootExists: () => codexDiscoveryState.rootExists,
    // Auto-titling runs after a successful detection; null = "no prompt yet".
    readCodexSessionTitle: async (p: string) => { codexTitleReads.n++; return real.readCodexSessionTitle(p) },
    readCodexTitleHead: async (p: string, seen?: unknown) => { const r = await real.readCodexTitleHead(p, seen); if (!(r && typeof r === 'object' && 'unchanged' in r)) codexTitleReads.n++; return r },
  }
})

vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
}))

// 445: the notice a Codex pane with no recorded conversation shows when it comes back on Codex's picker.
vi.mock('./codex-start-failed', () => ({ noticeUnrecordedCodexConversation: vi.fn() }))

const batchBroadcasts = vi.hoisted(() => ({ enabled: false, send: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => batchBroadcasts.enabled ? [{ webContents: { send: batchBroadcasts.send } }] : [] },
}))

// 201: the Memory UI flag, flipped per test (real value for every other flag).
const memoryFlags = vi.hoisted(() => ({ memoryUi: false }))
vi.mock('../../shared/feature-flags', async (original) => {
  const real = (await original()) as { FEATURES: Record<string, unknown> }
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, p) => (p === 'memoryUi' ? memoryFlags.memoryUi : t[p as string]) }) }
})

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
  dbWrites.length = 0
  dbInserts.length = 0
  dbRows.length = 0
  unpainted.clear()
  const mod = await import('./tab-store')
  tabStore = mod.tabStore
  tabStore.init()
})

// ── Tests ────────────────────────────────────────────────────────────

// B-1 (pre-release triage B, public 1.0.6): a tab closed within the 50 ms flush window of its last
// change is written back to terminal_tabs by the pending flush, so it comes back after a restart.
describe('B-1: a closed tab must not be written back by a pending flush', () => {
  it('removeTab right after a persisted change leaves no insert of the closed tab', () => {
    const t = tabStore.addTab({ sessionId: 'pty-close', domainId: 'dz', cwd: '/', title: 'to close' })
    tabStore.flushPendingSync()
    tabStore.setTabColor(t.id, 'teal') // any persisted change: marks the tab dirty for the 50 ms flush
    dbInserts.length = 0
    tabStore.removeTab(t.id)           // the × : row deleted, cache dropped
    tabStore.flushPendingSync()        // the pending 50 ms flush (or quit) runs
    const writtenBack = dbInserts.filter((r) => r.id === t.id)
    expect(writtenBack, `closed tab ${t.id} re-inserted ${writtenBack.length}x after removeTab`).toHaveLength(0)
  })
})

// B-1b: a tab merged into another pane (drag a tab onto a pane) right after a change is written back too, so the
// same panes are saved in two tabs.
describe('B-1b: a merged-away source tab must not be written back by a pending flush', () => {
  it('mergeTabIntoPane right after a persisted change leaves no insert of the source tab', () => {
    const src = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'src' })
    const target = tabStore.addTab({ sessionId: 'pty-T', domainId: 'd', cwd: '/', title: 'target' })
    tabStore.flushPendingSync()
    tabStore.setTabColor(src.id, 'teal') // any persisted change to the source within the 50 ms window
    dbInserts.length = 0
    const merged = tabStore.mergeTabIntoPane({ sourceTabId: src.id, targetTabId: target.id, targetPaneId: (target.tree as { id: string }).id, direction: 'down', placement: 'after' })
    expect(merged).toBeTruthy()
    expect(tabStore.get(src.id)).toBeUndefined()
    tabStore.flushPendingSync()
    const writtenBack = dbInserts.filter((r) => r.id === src.id)
    expect(writtenBack, `merged-away tab ${src.id} re-inserted ${writtenBack.length}x (its pane is now also in ${target.id})`).toHaveLength(0)
  })
})

// B-1c (consequence of B-1b): after the write-back, a relaunch reads the merged pane in BOTH tabs.
describe('B-1c: relaunch after a merge write-back', () => {
  it('a pane appears in exactly one tab after relaunch', async () => {
    const src = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'src', paneKind: 'claude', claudeSessionId: '11111111-1111-4111-8111-111111111111' })
    const target = tabStore.addTab({ sessionId: 'pty-T', domainId: 'd', cwd: '/', title: 'target' })
    const movedPane = (src.tree as { id: string }).id
    tabStore.flushPendingSync()
    dbInserts.length = 0 // the real DB holds both rows now; only later writes can change that (removeTab deletes src)
    tabStore.setTabColor(src.id, 'teal')
    tabStore.mergeTabIntoPane({ sourceTabId: src.id, targetTabId: target.id, targetPaneId: (target.tree as { id: string }).id, direction: 'down', placement: 'after' })
    tabStore.flushPendingSync()
    // What the database holds now: the last write per tab id (the stub's delete() is a no-op, so drop src only if removed after its last insert; on base it was re-inserted AFTER the delete).
    const last = new Map<string, Record<string, unknown>>()
    for (const r of dbInserts) last.set(r.id as string, r)
    dbRows.length = 0
    dbRows.push(...last.values())
    vi.resetModules()
    const mod = await import('./tab-store')
    mod.tabStore.init()
    const holders = mod.tabStore.list().filter((t) => leaves(t.tree).some((l) => l.id === movedPane)).map((t) => t.title)
    expect(holders, `pane ${movedPane.slice(0, 8)} restored in tabs: ${JSON.stringify(holders)}`).toHaveLength(1)
  })
})
