import { trackTempDir } from '../test-support/temp-dirs'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { canonicalResumeRequest } from './canonical-resume-api'
import { describe, it, expect, beforeEach, vi } from 'vitest'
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

const archiveHistory = vi.hoisted(() => vi.fn((): unknown[] | null => []))
const preserveHistory = vi.hoisted(() => vi.fn((_pane: string, _saved: unknown[]) => '/fixture/undelivered.jsonl'))
vi.mock('./pane-archive-log', () => ({ preserveArchiveInbox: preserveHistory }))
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
    inboxArchiveHistory: archiveHistory,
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
function this_suspended(leaf: { id?: string; sessionId?: string; restoring?: boolean }): boolean {
  // 437 r2: asleep is either a PTY marked suspended or, at restore, a pane with NO terminal waiting in the restore
  // map for a reveal or a message (`restoringAsleep`).
  return (!!leaf.sessionId && suspendedMarks.includes(leaf.sessionId)) ||
    (leaf.restoring === true && !!leaf.id && tabStore.listRestoringPaneIds().includes(leaf.id))
}
/** 437 r2: asleep WITHOUT a terminal: listed as restoring-asleep, never archived, no PTY. */
function asleepNoTerminal(paneId: string): boolean {
  const row = tabStore.listActiveAgentPanes().find(p => p.paneId === paneId) as { restoringAsleep?: true } | undefined
  return !!row?.restoringAsleep && !spawnOpts.some(o => o.journalKey === paneId)
}
let ptyMax: number | null = null
const budgetReclaimer: { fn: ((waiting?: { human: number }) => Promise<void>) | null } = { fn: null }
const archivedWaker: { fn: ((id: string) => string | null) | null } = { fn: null }

// Session provenance for the startup sanitizer. `sessionCwds` maps a session
// id to the cwd its transcript recorded; unlisted ids read as null, i.e.
// "provenance unknown", which the sanitizer must treat conservatively.
const sessionCwds: Record<string, string> = {}
let diskResume: ((cwd: string, id: string) => boolean) | undefined
let claudeResumable = true
// These lifecycle tests supply synthetic conversation identities. Mock the account
// resume boundary; real discovery/copy/wake is covered by account-move-wake.569.test.ts.
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: (cwd: string, id: string) => diskResume ? diskResume(cwd, id) : claudeResumable,
}))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  resolveSessionIdForPid: vi.fn(async () => null),
  claudeSessionFileExists: () => true,
  ensureSessionResumableFromCwd: (cwd: string, id: string) => diskResume ? diskResume(cwd, id) : claudeResumable,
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

// 514: the one window records what main broadcasts (tab rows vs the tiers channel).
const sent = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: (channel: string, payload: unknown) => { sent.push([channel, payload]) } } }] },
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
  diskResume = undefined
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
/** 437: the panes whose agent STARTED at restore, in order: the focused pane's eager spawn, then every fired resume.
 *  (A restart archives nothing, so "how many PTYs" no longer says how many agents run: asleep panes hold one too.) */
const startedPaneIds = (): string[] => [
  ...spawnOpts.filter(o => o.deferAutoCommand === false && o.kind !== 'shell').map(o => String(o.journalKey)),
  ...fired.map(sid => tabStore.findPaneBySessionId(sid)?.leaf.id ?? `?${sid}`),
]

describe('archiveLeaf', () => {
  it.each(['archive', 'close pane', 'close tab'])('713: %s tells the judge service while the pane still reads as gone', (how) => {
    const { tab, paneId } = claudeTab()
    const seen: boolean[] = []
    tabStore.setPromptGoneListener(() => { const f = tabStore.findPaneById(paneId); seen.push(!f || !!f.leaf.archived) })
    try {
      if (how === 'archive') tabStore.archiveLeaf(tab.id, paneId, 'manual')
      else if (how === 'close pane') tabStore.closePane(tab.id, paneId)
      else tabStore.removeTab(tab.id)
    } finally { tabStore.setPromptGoneListener(null) }
    expect(seen).toEqual([true])
  })

  it('releases the PTY (no exit broadcast path) and keeps the pane record', () => {
    const { tab, paneId } = claudeTab()
    tabStore.setTabGroup?.(tab.id, 'Backend')
    const res = tabStore.archiveLeaf(tab.id, paneId, 'manual')
    expect(res).toEqual({ ok: true })
    expect(released).toEqual(['pty-live'])
    expect(killed).toEqual([])
    const leaf = leafOf(tab.id)
    expect(leaf.archived).toMatchObject({ reason: 'manual' })
    // Identity survives: id, kind, cwd, conversation, and the last session id
    // (so a caller holding it can still find — and wake — the pane).
    expect(leaf).toMatchObject({ id: paneId, paneKind: 'claude', claudeSessionId: CONV, sessionId: 'pty-live' })
    expect(tabStore.get(tab.id)!.title).toBe('Worker')
    expect(tabStore.findPaneBySessionId('pty-live')?.leaf.id).toBe(paneId)
  })

  it('drops the pane from the live agent list and counts it as archived', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    expect(tabStore.listActiveAgentPanes()).toEqual([])
    expect(tabStore.listArchivedAgentPanes()).toEqual([expect.objectContaining({ paneId, archived: true, archiveReason: 'idle', sessionId: 'pty-live' })])
    expect(tabStore.getArchivedCounts()).toEqual({ total: 1, byProject: { d: 1 } })
  })

  it('547 r3: an archived row keeps its spawn chain and fleet, so a chain can be walked through a sleeper', () => {
    const { tab, paneId } = claudeTab()
    Object.assign(tabStore.findPaneBySessionId('pty-live')!.leaf, { spawnedByPaneId: 'parent', fleetId: 'f', fleetRole: 'chief' })
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    expect(tabStore.listArchivedAgentPanes()).toEqual([expect.objectContaining({ paneId, spawnedByPaneId: 'parent', fleetId: 'f', fleetRole: 'chief' })])
  })

  it('652b: an asleep row keeps its account (pin, move stamp, placement), never the default by omission', () => {
    // 340 soak R: a pane moved to MAX2 while asleep was pinned there in the store, but every asleep row read Default.
    const { tab, paneId } = claudeTab()
    const placement = { via: 'moved' as const, at: 7, why: 'moved here by Lena T., which started it' }
    // As in the soak: the pane goes to sleep first, then the approved move re-pins the asleep pane.
    expect(tabStore.archiveLeaf(tab.id, paneId, 'idle')).toMatchObject({ ok: true })
    Object.assign(tabStore.findPaneBySessionId('pty-live')!.leaf, { accountProfileId: 'acct_w4n8c2pd', accountMovedAt: 5, accountPlacement: placement })
    expect(tabStore.listArchivedAgentPanes()).toEqual([expect.objectContaining({ paneId, accountProfileId: 'acct_w4n8c2pd', accountMovedAt: 5, accountPlacement: placement })])
  })

  it('652b: an asleep Claude pane with no pin reads the default account, as a live one does', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    expect(tabStore.listArchivedAgentPanes()[0]).toMatchObject({ paneId, accountProfileId: 'acct_default_claude' })
  })

  it('630: explicit archive preserves full pending bytes before releasing the terminal', () => {
    const { tab, paneId } = claudeTab()
    inboxPending.set('pty-live', 1)
    const messages = [{ id: 'pending', text: 'long message '.repeat(100), interactionId: 'receipt' }]
    archiveHistory.mockReturnValueOnce(messages)
    preserveHistory.mockImplementationOnce((_pane, saved) => {
      expect(saved).toEqual(messages)
      expect(released).toEqual([])
      return '/fixture/undelivered.jsonl'
    })
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, 'api', true)).toMatchObject({ ok: true, history: '/fixture/undelivered.jsonl' })
      expect(released).toEqual(['pty-live'])
    } finally { inboxPending.clear() }
  })

  it.each(['handover', 'disk failure'])('630: %s keeps the pane and its inbox', cause => {
    const { tab, paneId } = claudeTab()
    inboxPending.set('pty-live', 1)
    archiveHistory.mockReturnValueOnce(cause === 'handover' ? null : [{ id: 'pending', text: 'keep me' }])
    if (cause === 'disk failure') preserveHistory.mockImplementationOnce(() => { throw new Error('disk full') })
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, 'api', true)).toMatchObject({ ok: false })
      expect(released).toEqual([])
      expect(leafOf(tab.id).archived).toBeUndefined()
    } finally { inboxPending.clear() }
  })

  // 327 (325 budget P1 2): releasing the terminal drops its inbox, so the mutation itself refuses an automatic
  // suspension while a message waits — whatever pass picked the pane (recheck at the act, like the focus guard).
  it.each(['idle', 'budget', 'suspend', 'api', 'retire'] as const)('refuses an automatic (%s) archive while a message waits for the agent', (reason) => {
    const { tab, paneId } = claudeTab()
    inboxPending.set('pty-live', 1)
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, reason)).toEqual({ ok: false, error: '1 message not yet delivered to it; suspending would lose it' })
      expect(released).toEqual([])
      expect(leafOf(tab.id).archived).toBeUndefined()
    } finally { inboxPending.clear() }
  })

  it('the human\'s own archive (manual) still goes through with a message waiting', () => {
    const { tab, paneId } = claudeTab()
    inboxPending.set('pty-live', 2)
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toEqual({ ok: true })
      expect(released).toEqual(['pty-live'])
    } finally { inboxPending.clear() }
  })

  it('refuses an agent whose conversation cannot be resumed', () => {
    const { tab, paneId } = claudeTab()
    claudeResumable = false
    expect(tabStore.archiveLeaf(tab.id, paneId, 'idle')).toMatchObject({ ok: false })
    expect(released).toEqual([])
    expect(leafOf(tab.id).archived).toBeUndefined()
  })

  it('709 r3: nothing is reclaimed on a guess: an unbound Codex or Antigravity pane (a live session whose id is not bound yet) is never suspended', () => {
    for (const kind of ['codex', 'antigravity'] as const) {
      const t = tabStore.addTab({ sessionId: `pty-unbound-${kind}`, domainId: 'd', cwd: '/proj', title: kind, paneKind: kind })
      expect(tabStore.archiveLeaf(t.id, (t.tree as { id: string }).id, 'suspend'), kind).toMatchObject({ ok: false, error: expect.stringMatching(/no resumable conversation/) })
    }
  })

  it('709 r3: a repeat pass that skipped the archiver keeps the last refusal AND its structured keep reasons', () => {
    const { paneId } = claudeTab({ sessionId: 'pty-r' })
    const keeps = (tabStore as unknown as { slotKeeps: Map<string, { refused?: string; keeps: string[]; verdict?: string[] }> }).slotKeeps
    const note = (tabStore as unknown as { noteSlotPass: (d: string, rows: unknown[], kept: unknown[], j?: unknown, reuse?: boolean) => void }).noteSlotPass.bind(tabStore)
    const row = { sessionId: 'pty-r', kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: 0, busy: false, suspended: false, resumable: true, obligations: [] as string[] }
    note('queued', [row], [{ paneId, outcome: 'skipped', detail: 'refused: x', keeps: [{ code: 'human-input', detail: 'an unsent draft is in its composer' }] }], { floorMs: 1, mode: {} })
    expect(keeps.get('pty-r')).toMatchObject({ keeps: ['human-input: an unsent draft is in its composer'] })
    // The skipped pass: no archiver outcome; the structured keep survives (it was replaced by [] before r3).
    note('queued', [row], [], { floorMs: 1, mode: {} }, true)
    expect(keeps.get('pty-r')?.keeps).toEqual(['human-input: an unsent draft is in its composer'])
    expect(keeps.get('pty-r')?.verdict).toBeDefined()
    // A real pass replaces it.
    note('queued', [row], [], { floorMs: 1, mode: {} })
    expect(keeps.get('pty-r')?.keeps).toEqual([])
    // A plain refusal line is carried the same way.
    note('queued', [row], [{ paneId, outcome: 'skipped', detail: 'refused: y', keeps: [] }], { floorMs: 1, mode: {} })
    note('queued', [row], [], { floorMs: 1, mode: {} }, true)
    expect(keeps.get('pty-r')?.refused).toBe('refused: y')
  })

  it('709 r4: a skipped (no-progress) pass leaves what Health reports as it was, and a real pass replaces it', () => {
    const { paneId } = claudeTab({ sessionId: 'pty-h' })
    const note = (tabStore as unknown as { noteSlotPass: (d: string, rows: unknown[], kept: unknown[], j?: unknown, reuse?: boolean) => void }).noteSlotPass.bind(tabStore)
    const row = { sessionId: 'pty-h', kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: 0, busy: false, suspended: false, resumable: true, obligations: [] as string[] }
    note('queued', [row], [{ paneId, outcome: 'skipped', detail: 'x', keeps: [{ code: 'human-input', detail: 'an unsent draft is in its composer' }] }], { floorMs: 1, mode: {} })
    expect(tabStore.getSlotBlockers()).toEqual({ idleKept: 1, reasons: { 'human-input': 1 } })
    note('queued', [row], [], { floorMs: 1, mode: {} }, true)
    expect(tabStore.getSlotBlockers()).toEqual({ idleKept: 1, reasons: { 'human-input': 1 } })
    note('queued', [row], [], { floorMs: 1, mode: {} })
    expect(tabStore.getSlotBlockers().idleKept).toBe(0)
  })

  it('archives an idle shell (nothing to resume) but never ssh', () => {
    const shell = tabStore.addTab({ sessionId: 'pty-sh', domainId: 'd', cwd: '/', title: 'sh', paneKind: 'shell' })
    expect(tabStore.archiveLeaf(shell.id, (shell.tree as { id: string }).id, 'idle').ok).toBe(true)
    const ssh = tabStore.addTab({ sessionId: 'pty-ssh', domainId: 'd', cwd: '/', title: 'ssh', paneKind: 'ssh' })
    expect(tabStore.archiveLeaf(ssh.id, (ssh.tree as { id: string }).id, 'idle')).toMatchObject({ ok: false })
  })

  it('suspension is archiving now: suspendLeafToJournal releases instead of respawning a bare shell', () => {
    const { tab } = claudeTab()
    spawnOpts.length = 0
    expect(tabStore.suspendLeafToJournal('pty-live')).toBe(true)
    expect(spawnOpts).toEqual([])
    expect(suspendedMarks).toEqual([])
    expect(leafOf(tab.id).archived).toMatchObject({ reason: 'suspend' })
  })
})

describe('unarchiveLeaf (reveal)', () => {
  it('spawns a fresh PTY that resumes the SAME conversation through the deferred path', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    spawnOpts.length = 0
    const res = tabStore.unarchiveLeaf(tab.id, paneId)
    expect(res.ok).toBe(true)
    expect(spawnOpts).toHaveLength(1)
    expect(spawnOpts[0]).toMatchObject({ kind: 'claude', autoCommand: `claude --resume ${CONV}`, deferAutoCommand: true, journalKey: paneId })
    // Reveal: the renderer's mount fires the resume behind the spawn curtain.
    expect(fired).toEqual([])
    const leaf = leafOf(tab.id)
    expect(leaf.archived).toBeUndefined()
    expect(leaf.sessionId).toBe(res.sessionId)
    expect(leaf.claudeSessionId).toBe(CONV)
  })

  it('resumes codex with codex resume <id>', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-cx', domainId: 'd', cwd: '/', title: 'Codex', paneKind: 'codex', codexSessionId: 'cx-1' })
    const paneId = (tab.tree as { id: string }).id
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    spawnOpts.length = 0
    tabStore.unarchiveLeaf(tab.id, paneId)
    expect(String(spawnOpts[0].autoCommand)).toMatch(/^codex resume cx-1/)
  })

  it('leaves the pane archived and returns the error when the spawn is refused', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    failNextSpawn = true
    const res = tabStore.unarchiveLeaf(tab.id, paneId)
    expect(res).toMatchObject({ ok: false, error: 'spawn failed (test)' })
    expect(leafOf(tab.id).archived).toBeDefined()
  })
})

// 645: the archive's wake grace reads when a pane was last woken; every wake stamps it, a refused one does not.
describe('645 · every wake is stamped for the wake grace', () => {
  it('a reveal and a message wake stamp wokeAt; a refused spawn leaves no stamp', () => {
    const a = claudeTab()
    tabStore.archiveLeaf(a.tab.id, a.paneId, 'suspend')
    const before = Date.now()
    tabStore.unarchiveLeaf(a.tab.id, a.paneId)
    expect(tabStore.wokeAt(a.paneId)).toBeGreaterThanOrEqual(before)
    const b = tabStore.addTab({ sessionId: 'pty-msg', domainId: 'd', cwd: '/', title: 'Reviewer', paneKind: 'codex', codexSessionId: 'cx-645' })
    const bId = (b.tree as { id: string }).id
    tabStore.archiveLeaf(b.id, bId, 'api')
    expect(tabStore.wokeAt(bId)).toBeUndefined()
    archivedWaker.fn!('pty-msg')
    expect(tabStore.wokeAt(bId)).toBeGreaterThanOrEqual(before)
    const c = claudeTab()
    tabStore.archiveLeaf(c.tab.id, c.paneId, 'suspend')
    failNextSpawn = true
    expect(tabStore.unarchiveLeaf(c.tab.id, c.paneId).ok).toBe(false)
    expect(tabStore.wokeAt(c.paneId)).toBeUndefined()
  })
})

describe('queued input wakes an archived pane', () => {
  it('the waker resolves the dead session id, spawns, and fires the resume from main', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    expect(archivedWaker.fn).toBeTypeOf('function')
    const live = archivedWaker.fn!('pty-live')
    expect(live).toBe(spawnIds.at(-1))
    expect(fired).toEqual([live])
    expect(leafOf(tab.id).archived).toBeUndefined()
  })

  it('a second caller racing with the old id reaches the already-woken pane without a second spawn', () => {
    const { tab, paneId } = claudeTab()
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    const first = tabStore.wakeArchivedSession('pty-live')
    const spawnsAfterFirst = spawnIds.length
    expect(tabStore.wakeArchivedSession('pty-live')).toBe(first)
    expect(spawnIds.length).toBe(spawnsAfterFirst)
  })

  it('returns null for a live or unknown session', () => {
    claudeTab()
    expect(tabStore.wakeArchivedSession('pty-live')).toBeNull()
    expect(tabStore.wakeArchivedSession('nope')).toBeNull()
  })

  // 516 item 6: wake parity. Every delivery path (queueInput, a question answer, a lane brief, a memory update, and since
  // 516 a judge answer) reaches an archived pane through ptyManager.queueInput → this waker; a Codex pane wakes as a
  // Claude one does: one spawn, its own resume, fired once, and a racing second message joins it.
  it('516: a message wakes an archived CODEX pane once, with codex resume <id>', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-cx', domainId: 'd', cwd: '/', title: 'Codex', paneKind: 'codex', codexSessionId: 'cx-1' })
    const paneId = (tab.tree as { id: string }).id
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    spawnOpts.length = 0
    fired.length = 0
    const live = archivedWaker.fn!('pty-cx')
    expect(spawnOpts).toHaveLength(1)
    expect(String(spawnOpts[0].autoCommand)).toMatch(/^codex resume cx-1/)
    expect(fired).toEqual([live])
    expect(archivedWaker.fn!('pty-cx')).toBe(live)
    expect(spawnOpts).toHaveLength(1)
    expect(fired).toEqual([live])
  })
})

describe('191: a pane retired by a context rotation never wakes — its input goes to the successor', () => {
  function rotated() {
    const old = claudeTab({ sessionId: 'pty-old', title: 'Ben D.' })
    const succ = claudeTab({ sessionId: 'pty-succ', title: 'Ben D.', claudeSessionId: 'conv-succ' })
    tabStore.archiveLeaf(old.tab.id, old.paneId, 'retire')
    expect(tabStore.markRotated(old.paneId, succ.paneId, 1_000)).toBe(true)
    return { old, succ }
  }

  it('a message to the old session id is delivered to the live successor; the old pane stays archived and nothing spawns', () => {
    const { old } = rotated()
    const spawns = spawnIds.length
    expect(archivedWaker.fn!('pty-old')).toBe('pty-succ')
    expect(tabStore.wakeArchivedSession('pty-old')).toBe('pty-succ')
    expect(spawnIds.length).toBe(spawns); expect(fired).toEqual([])
    expect(leafOf(old.tab.id).archived).toMatchObject({ reason: 'retire', rotatedTo: { at: 1_000 } })
  })

  it('239 (QA-27): the old PANE id — what logs and toasts show — reaches the successor too (resolver over the real rows, then the wake)', async () => {
    const { old } = rotated()
    const { resolveAgentTarget } = await import('./agent-target')
    const rows = [...tabStore.listActiveAgentPanes(), ...tabStore.listArchivedAgentPanes()] as Parameters<typeof resolveAgentTarget>[1]
    const hit = resolveAgentTarget(old.paneId, rows)
    expect(hit).toMatchObject({ via: 'paneId', paneId: old.paneId, sessionId: 'pty-old' })
    expect(tabStore.wakeArchivedSession(hit!.sessionId)).toBe('pty-succ')
  })

  it('an archived (suspended) successor is woken instead; a chain of rotations is followed', () => {
    const { succ } = rotated()
    tabStore.archiveLeaf(succ.tab.id, succ.paneId, 'suspend')
    const live = tabStore.wakeArchivedSession('pty-old')
    expect(live).toBe(spawnIds.at(-1))
    expect(leafOf(succ.tab.id).archived).toBeUndefined()
    const third = claudeTab({ sessionId: 'pty-third', title: 'Ben D.', claudeSessionId: 'conv-3' })
    tabStore.archiveLeaf(succ.tab.id, succ.paneId, 'retire'); tabStore.markRotated(succ.paneId, third.paneId)
    expect(tabStore.wakeArchivedSession('pty-old')).toBe('pty-third')
  })

  it('a reveal or an API unarchive of the rotated pane is refused with the successor named; its successor closed → nothing is woken', () => {
    const { old, succ } = rotated()
    const res = tabStore.unarchiveLeaf(old.tab.id, old.paneId, { fire: true })
    expect(res).toMatchObject({ ok: false, rotatedTo: succ.paneId })
    expect(res.error).toMatch(/messages to it go to its successor/)
    expect(leafOf(old.tab.id).archived).toBeDefined()
    tabStore.removeTab(succ.tab.id)
    expect(() => tabStore.wakeArchivedSession('pty-old')).toThrow(/successor is closed; nothing was woken/)
    expect(leafOf(old.tab.id).archived).toBeDefined()
  })

  it('only an archived pane can be marked rotated', () => {
    const a = claudeTab({ sessionId: 'pty-a' }), b = claudeTab({ sessionId: 'pty-b', claudeSessionId: 'conv-b' })
    expect(tabStore.markRotated(a.paneId, b.paneId)).toBe(false)
  })
})

describe('restore', () => {
  it('creates no PTY for an archived pane and keeps it archived', () => {
    const { tab, paneId } = claudeTab()
    const shell = tabStore.addTab({ sessionId: 'pty-sh', domainId: 'd', cwd: '/', title: 'sh', paneKind: 'shell' })
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    spawnOpts.length = 0
    expect(restorePreviouslyLive()).toBe(0)
    expect(spawnOpts).toHaveLength(1) // the shell only
    expect(spawnOpts[0].kind).toBe('shell')
    expect(leafOf(tab.id).archived).toBeDefined()
    expect(leafOf(shell.id).archived).toBeUndefined()
  })

  it('437: restores the lazy-boot tier ASLEEP (a PTY holding the resume, nothing started), never archived', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 4, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      // Project-active metadata alone is not human demand: both stay asleep.
      const a = claudeTab({ sessionId: 'pty-a', title: 'A' })
      const b = claudeTab({ sessionId: 'pty-b', title: 'B' })
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(leafOf(a.tab.id).archived).toBeUndefined()
      expect(leafOf(b.tab.id).archived).toBeUndefined()
      expect([a, b].every(t => this_suspended(leafOf(t.tab.id)))).toBe(true)
      expect(startedPaneIds()).toEqual([])
      expect(tabStore.takeRestoreArchivedPaneIds()).toEqual([])
    } finally { perf.mockRestore() }
  })

  it('does not START workers that only have recent output or project activity (437: they sleep, never archived)', () => {
    ptyMax = 5
    const tabs = ['p1', 'p2', 'p3', 'p4', 'p5'].map(t => claudeTab({ sessionId: t, title: t }))
    tabs.forEach(t => { tabStore.get(t.tab.id)!.lastInteractionAt = Date.now() - 60_000 })
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect(tabs.every(t => !leafOf(t.tab.id).archived && this_suspended(leafOf(t.tab.id)))).toBe(true)
    expect(startedPaneIds()).toEqual([])
  })

  it('caps the live tier at the budget instead of booting one pane per project', async () => {
    // The live tier used to be "focused tab + EVERY project's last-active tab",
    // with the budget read only as `> 0`. At the founder's 31 projects that is
    // ~32 agents booting at once; his host hit load 128 and he killed the fleet
    // by hand. Here: 8 projects, each with its own active tab, budget 3.
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 3, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const tabs = Array.from({ length: 8 }, (_, i) => {
        const t = claudeTab({ sessionId: `proj-${i}`, title: `T${i}`, domainId: `dom-${i}` })
        tabStore.setActiveTab(`dom-${i}`, t.tab.id)
        return t
      })
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(startedPaneIds().length).toBeLessThanOrEqual(3)
      expect(tabs.filter((t) => leafOf(t.tab.id).archived)).toEqual([])
    } finally { perf.mockRestore() }
  })

  it('treats a budget of 0 as the floor, never as unlimited — 0 is the shipped default', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 0, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const store0 = await import('./tab-store')
      // Past RECOVERY_BOOT_PANES the tiering applies even with no budget set --
      // an unset budget is exactly how a large workspace booted everything.
      const tabs = Array.from({ length: store0.RECOVERY_BOOT_PANES + 5 }, (_, i) => {
        const t = claudeTab({ sessionId: `z-${i}`, title: `Z${i}`, domainId: `zd-${i}` })
        tabStore.setActiveTab(`zd-${i}`, t.tab.id)
        return t
      })
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      // Recovery boot: only the focused tab starts; the rest sleep (437: never archived).
      expect(startedPaneIds().length).toBeLessThanOrEqual(1)
      expect(tabs.filter((t) => leafOf(t.tab.id).archived)).toEqual([])
    } finally { perf.mockRestore() }
  })

  it('recovery boot suspends LEADS and signal-protected panes too — the exemptions are what brought the storm back', async () => {
    // 183 shipped with the cap on and the storm still happened. The log said
    // "only the focused tab starts live" and then queued 30 live, because
    // `isLead` and `protectedPanes` bypassed the tier entirely. The log line
    // was true of the tier and false of the machine. This test asserts the
    // machine: past RECOVERY_BOOT_PANES, NOTHING but the focused tab is live,
    // whatever role or signal a pane carries.
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 12, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const store = await import('./tab-store')
      const tabs = Array.from({ length: store.RECOVERY_BOOT_PANES + 5 }, (_, i) => {
        const t = claudeTab({ sessionId: `rb-${i}`, title: `RB${i}`, domainId: `rbd-${i}` })
        tabStore.setActiveTab(`rbd-${i}`, t.tab.id)
        return t
      })
      // Make a third of them the two things that used to bypass the cap:
      // a Lead-group tab, and a pane a persisted signal protects.
      const leads = tabs.slice(0, 10)
      const signalled = tabs.slice(10, 20)
      for (const l of leads) tabStore.setTabGroup(l.tab.id, 'Lead')
      tabStore.setRestoreSignals({
        needsYou: new Set(signalled.map((t) => t.paneId)),
        graphOpen: new Set(),
      })
      spawnOpts.length = 0
      restorePreviouslyLive()
      const isLive = (t: { tab: { id: string } }) => {
        const leaf = leafOf(t.tab.id)
        return !leaf.archived && !this_suspended(leaf)
      }
      const live = tabs.filter(isLive)
      // Only the focused tab may be live. Leads and signalled panes included.
      expect(live.length).toBeLessThanOrEqual(1)
      const liveLeads = leads.filter(isLive)
      const liveSignalled = signalled.filter(isLive)
      expect(liveLeads.length + liveSignalled.length).toBe(0)
    } finally { perf.mockRestore() }
  })

  it('437: a pane idle past the archive setting restores asleep, never archived (the regular GC archives it later)', () => {
    const a = claudeTab({ sessionId: 'old', title: 'old' })
    claudeTab({ sessionId: 'active', title: 'active' })
    tabStore.get(a.tab.id)!.lastInteractionAt = Date.now() - 3 * 3_600_000
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect(leafOf(a.tab.id).archived).toBeUndefined()
    expect(this_suspended(leafOf(a.tab.id))).toBe(true)
    expect(startedPaneIds()).toEqual([])
  })

  it('211: a lead (Lead group, a promoted shell included) the human used today is never archived at restore', () => {
    // The live ceiling is full of panes the human used more recently: the lead is not among the few that start.
    const busy = Array.from({ length: 5 }, (_, i) => claudeTab({ sessionId: `busy-${i}`, title: `Busy ${i}`, claudeSessionId: `conv-busy-${i}`, domainId: `busy-${i}` }))
    busy.forEach(t => Object.assign(tabStore.get(t.tab.id)!, { lastInteractionAt: Date.now() - 60_000, interactionCount: 30 }))
    const lead = claudeTab({ sessionId: 'lead', title: 'HormesisLabs Lead', claudeSessionId: 'conv-lead', domainId: 'labs' })
    tabStore.setTabGroup(lead.tab.id, 'Lead')
    leafOf(lead.tab.id).promotedFrom = 'shell'
    // The founder's lead at the 16:19 restart: last used that morning, a handful of interactions (4 in workspace.db).
    Object.assign(tabStore.get(lead.tab.id)!, { lastInteractionAt: Date.now() - 3 * 3_600_000, interactionCount: 4 })
    const worker = claudeTab({ sessionId: 'worker', title: 'Worker', claudeSessionId: 'conv-worker', domainId: 'labs' })
    Object.assign(tabStore.get(worker.tab.id)!, { lastInteractionAt: Date.now() - 3 * 3_600_000, interactionCount: 0 })
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    // 437: the worker and the 5th busy pane (past the live ceiling) sleep; nothing is archived.
    expect(leafOf(worker.tab.id).archived).toBeUndefined()
    expect(this_suspended(leafOf(worker.tab.id))).toBe(true)
    expect(busy.filter(t => this_suspended(leafOf(t.tab.id)))).toHaveLength(1)
    expect(busy.filter(t => !!leafOf(t.tab.id).archived)).toHaveLength(0)
    const after = leafOf(lead.tab.id)
    expect(after.archived).toBeUndefined()
    // Not a live agent either: it comes up suspended, its conversation resuming on the first reveal.
    expect(this_suspended(after)).toBe(true)
    expect(fired).not.toContain(after.sessionId)
    // A lead nobody has used for a day still sleeps (the 189 shortlist: old leads must not become shells).
    const stale = claudeTab({ sessionId: 'stale-lead', title: 'Stale lead', claudeSessionId: 'conv-stale', domainId: 'old' })
    tabStore.setTabGroup(stale.tab.id, 'Lead')
    Object.assign(tabStore.get(stale.tab.id)!, { lastInteractionAt: Date.now() - 3 * 24 * 3_600_000, interactionCount: 40 })
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect(leafOf(stale.tab.id).archived).toBeUndefined()
    expect(this_suspended(leafOf(stale.tab.id))).toBe(true)
  })

  it('never archives at restore a pane whose conversation is unknown (437 r2: it sleeps with no terminal)', () => {
    ptyMax = 1
    const x1 = claudeTab({ sessionId: 'x1', claudeSessionId: undefined })
    const x2 = claudeTab({ sessionId: 'x2', claudeSessionId: undefined })
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect([x1, x2].map(t => leafOf(t.tab.id).archived)).toEqual([undefined, undefined])
    expect([x1, x2].every(t => asleepNoTerminal(t.paneId))).toBe(true)
  })
})

describe('keep-alive and theme restarts', () => {
  it('sets and clears a keep-alive on the leaf', () => {
    const { tab, paneId } = claudeTab()
    expect(tabStore.setLeafKeepAlive(tab.id, paneId, { reason: 'watching deploy', at: 1, by: 'agent' })).toBe(true)
    expect(leafOf(tab.id).keepAlive).toEqual({ reason: 'watching deploy', at: 1, by: 'agent' })
    tabStore.setLeafKeepAlive(tab.id, paneId, null)
    expect(leafOf(tab.id).keepAlive).toBeUndefined()
  })

  it('restartAgentPanes does not wake archived panes', () => {
    const { tab, paneId } = claudeTab()
    claudeTab({ sessionId: 'pty-2' })
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    spawnOpts.length = 0
    expect(tabStore.restartAgentPanes()).toBe(1)
    expect(leafOf(tab.id).archived).toBeDefined()
  })
})

describe('live-agent budget sweep', () => {
  const rows = [
    { sessionId: 'pty-old', kind: 'claude', visible: false, lastVisibleAt: 1, lastOutputAt: 0, busy: false, suspended: false },
    { sessionId: 'pty-new', kind: 'claude', visible: false, lastVisibleAt: 2, lastOutputAt: 0, busy: false, suspended: false },
    { sessionId: 'pty-seen', kind: 'claude', visible: true, lastVisibleAt: 3, lastOutputAt: 0, busy: false, suspended: false },
  ]
  /** What each pane owes. These tests are about the sweep's MECHANICS (LRU
   *  order, the no-progress hold, the catch-up cadence), so the default here is
   *  "everyone owes nothing"; the obligations themselves are covered in
   *  agent-suspension.test.ts and agent-gc.test.ts. Without a source the sweep
   *  fails closed and suspends nothing, which is the point of the last test. */
  let owes: Map<string, string[]> | null = new Map(rows.map((r) => [r.sessionId, [] as string[]]))
  async function withBudget(fn: () => Promise<void>, budget = 1) {
    const settings = await import('./settings')
    const { ptyManager } = await import('./pty-manager')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: budget, idleSuspendMinutes: 0, scrollbackMB: 16 })
    const pm = ptyManager as unknown as Record<string, unknown>
    pm.getSuspensionSnapshot = () => rows
    pm.getSuspensionCounts = () => ({ liveAgents: 3, suspendedAgents: 0 })
    // 257: these tests cover the sweep's mechanics. A tab created a moment ago counts as the human engaging with it
    // (markTabOpened), which the budget no longer offers (see agent-suspension 257), so age that stamp here.
    for (const r of rows) { const f = tabStore.findPaneBySessionId(r.sessionId); const tab = f && tabStore.get(f.tabId); if (tab) tab.lastInteractionAt = 0 }
    tabStore.setObligationSource(async () => owes)
    try { await fn() } finally { perf.mockRestore(); tabStore.setObligationSource(null); delete pm.getSuspensionSnapshot; delete pm.getSuspensionCounts }
  }

  it('init installs wake reclamation into the PTY manager and reserves one slot through the existing archiver', async () => {
    claudeTab({ sessionId: 'pty-old' })
    claudeTab({ sessionId: 'pty-new' })
    const archiver = vi.fn(async () => ({ archived: 0 }))
    tabStore.setSuspensionArchiver(archiver)
    await withBudget(async () => {
      expect(budgetReclaimer.fn).toBeTypeOf('function')
      await budgetReclaimer.fn!()
    }, 3)
    expect(archiver).toHaveBeenCalledWith(['pty-old', 'pty-new'], { floorMs: 300_000, want: 1, demand: 'background', reclaim: true })
  })

  it('acts on nothing when the archive policy is not installed (never archives past the hard keeps)', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    await withBudget(async () => {
      expect(await tabStore.suspensionSweep()).toBe(false)
      expect(released).toEqual([])
    })
  })

  it('716: every judged pane has a recorded verdict before the archiver answers (a slow pass leaves none unchecked)', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const seen = (tabStore as unknown as { slotKeeps: Map<string, unknown> }).slotKeeps
    seen.clear()
    let during: string[] = []
    tabStore.setSuspensionArchiver(async () => { during = [...seen.keys()].sort(); return { archived: 0 } })
    await withBudget(async () => { await tabStore.suspensionSweep() })
    expect(during).toEqual(['pty-new', 'pty-old', 'pty-seen'])
  })

  it('716: with idle sleep off and under budget, an idle pane no pass has judged still gets one pass', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    const seen = (tabStore as unknown as { slotKeeps: Map<string, { verdict?: string[] }> }).slotKeeps
    seen.clear()
    const archiver = vi.fn(async () => ({ archived: 0 }))
    tabStore.setSuspensionArchiver(archiver)
    await withBudget(async () => {
      await tabStore.suspensionSweep()
      expect(seen.get('pty-old')?.verdict).toEqual(expect.any(Array))
    }, 30)
    expect(archiver).not.toHaveBeenCalled() // judged only: under budget nothing is offered
  })

  it('hands every eligible pane, LRU first, to the archive policy with the sweep floor and how many it wants', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const calls: Array<[string[], { floorMs: number; want: number }]> = []
    tabStore.setSuspensionArchiver(async (ids, opts) => { calls.push([ids, opts]); return { archived: 0 } })
    await withBudget(async () => {
      await tabStore.suspensionSweep()
    })
    expect(calls).toEqual([[['pty-old', 'pty-new'], { floorMs: 5 * 60_000, want: 2, demand: 'background', reclaim: true }]])
    expect(released).toEqual([]) // the sweep itself archives nothing
  })

  it('a pass that archived nothing holds the archiver off while the candidates are unchanged, and never asks for the catch-up cadence', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    let calls = 0
    tabStore.setSuspensionArchiver(async () => { calls++; return { archived: 0 } })
    await withBudget(async () => {
      expect(await tabStore.suspensionSweep()).toBe(false) // over budget, but nothing archivable: the slow tick, not 15 s
      expect(await tabStore.suspensionSweep()).toBe(false)
      expect(await tabStore.suspensionSweep()).toBe(false)
    })
    expect(calls).toBe(1)
    // A changed candidate list (one pane on screen now) ends the hold.
    rows[1].visible = true
    try {
      await withBudget(async () => { await tabStore.suspensionSweep() })
      expect(calls).toBe(2)
    } finally { rows[1].visible = false }
  })

  it('a pass that made progress while still over budget asks for the catch-up tick and is asked again next time', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    let calls = 0
    tabStore.setSuspensionArchiver(async () => { calls++; return { archived: 1 } })
    await withBudget(async () => {
      expect(await tabStore.suspensionSweep()).toBe(true) // live=3 > budget=1 after one archive: come back quickly
      expect(await tabStore.suspensionSweep()).toBe(true)
    })
    expect(calls).toBe(2)
  })

  it('never hands over a pane that owes the fleet something, whatever the budget wants', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const calls: string[][] = []
    tabStore.setSuspensionArchiver(async (ids) => { calls.push(ids); return { archived: 0 } })
    owes = new Map([['pty-old', ['unanswered-handoff: review 9f3a from Leo H. is still open']], ['pty-new', []], ['pty-seen', []]])
    try {
      await withBudget(async () => { await tabStore.suspensionSweep() })
      // The LRU order wanted pty-old FIRST. It owes a ruling, so it is not
      // offered at all — the budget is missed rather than the ruling.
      expect(calls).toEqual([['pty-new']])
    } finally { owes = new Map(rows.map((r) => [r.sessionId, [] as string[]])) }
  })

  it('a HUMAN waiting reclaims under human demand: every pane owes, and the least recently seen is still offered (191)', async () => {
    // The founder's log: live=60 budget=60 incoming=1 candidates=0 — every idle
    // incumbent owed something, so his PM was refused. Same shape, two panes.
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const calls: Array<[string[], { want: number; demand?: string; floorMs: number }]> = []
    tabStore.setSuspensionArchiver(async (ids, opts) => { calls.push([ids, opts]); return { archived: 0 } })
    owes = new Map([['pty-old', ['unstaged-work: shared tree']], ['pty-new', ['unanswered-handoff: review 9f3a']], ['pty-seen', []]])
    try {
      await withBudget(async () => { await budgetReclaimer.fn!({ human: 0 }) }, 3)
      expect(calls).toEqual([]) // the background: nothing it may take
      await withBudget(async () => { await budgetReclaimer.fn!({ human: 1 }) }, 3)
      // The human: LRU order, the on-screen pane never offered.
      expect(calls).toEqual([[['pty-old', 'pty-new'], { floorMs: 60_000, want: 1, demand: 'human' }]])
    } finally { owes = new Map(rows.map((r) => [r.sessionId, [] as string[]])) }
  })

  it('under human demand a pane that owes nothing is offered before any pane that owes', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const calls: string[][] = []
    tabStore.setSuspensionArchiver(async (ids) => { calls.push(ids); return { archived: 0 } })
    owes = new Map([['pty-old', ['open-lane: owes the next move']], ['pty-new', []], ['pty-seen', []]])
    try {
      await withBudget(async () => { await tabStore.suspensionSweep(1, 'human') }, 3)
      expect(calls).toEqual([['pty-new', 'pty-old']])
    } finally { owes = new Map(rows.map((r) => [r.sessionId, [] as string[]])) }
  })

  it('fails CLOSED: with obligations unreadable the sweep offers nothing at all', async () => {
    claudeTab({ sessionId: 'pty-old', title: 'old' })
    claudeTab({ sessionId: 'pty-new', title: 'new' })
    const calls: string[][] = []
    tabStore.setSuspensionArchiver(async (ids) => { calls.push(ids); return { archived: 0 } })
    owes = null
    try {
      await withBudget(async () => { expect(await tabStore.suspensionSweep()).toBe(false) })
      expect(calls).toEqual([])
    } finally { owes = new Map(rows.map((r) => [r.sessionId, [] as string[]])) }
  })
})

describe('Q2 r3 (review R2 item 2): the 5 min floor holds at the archiver for every slot but an urgent waiter\'s own', () => {
  const MIN = 60_000
  // Two old agents (past the floor) the archiver keeps (a keep-alive it alone sees), two young ones (2 and 1 min idle).
  const rows = () => {
    const now = Date.now()
    return [
      { sessionId: 'pty-old1', kind: 'claude', visible: false, lastVisibleAt: 1, lastOutputAt: now - 20 * MIN, busy: false, suspended: false },
      { sessionId: 'pty-old2', kind: 'claude', visible: false, lastVisibleAt: 2, lastOutputAt: now - 15 * MIN, busy: false, suspended: false },
      { sessionId: 'pty-young2m', kind: 'claude', visible: false, lastVisibleAt: 3, lastOutputAt: now - 2 * MIN, busy: false, suspended: false },
      { sessionId: 'pty-young1m', kind: 'claude', visible: false, lastVisibleAt: 4, lastOutputAt: now - 1 * MIN, busy: false, suspended: false },
    ]
  }
  /** The archive host's own walk: in offer order, a kept pane skipped, one idle under `floorMs` kept (recent activity),
   *  until `want` are archived. */
  type Row = ReturnType<typeof rows>[number] & { uncounted?: true; unbriefed?: true }
  function archiveHost(snapshot: Row[], onCall?: (n: number) => void) {
    const calls: Array<[string[], { floorMs: number; want: number }]> = []
    const archived: string[] = []
    tabStore.setSuspensionArchiver(async (ids, opts) => {
      calls.push([ids, { floorMs: opts.floorMs, want: opts.want }])
      onCall?.(calls.length)
      let n = 0
      for (const id of ids) {
        if (n >= opts.want) break
        const r = snapshot.find((x) => x.sessionId === id)!
        if (id.startsWith('pty-old') || Date.now() - r.lastOutputAt < opts.floorMs) continue
        archived.push(id); n++
      }
      return { archived: n }
    })
    return { calls, archived }
  }
  /** One sweep, or (Q2b) the whole reclaim the PTY manager asks for: the reclaimer it installed, every sweep of it, over
   *  a fleet whose snapshot and live count follow what the archiver archived. */
  async function sweep(incoming: number, urgent: number, budget = 4, via: 'sweep' | 'reclaim' = 'sweep', fleet: { rows?: () => Row[]; onCall?: (n: number, snapshot: Row[]) => void } = {}) {
    const settings = await import('./settings')
    const { ptyManager } = await import('./pty-manager')
    const snapshot: Row[] = (fleet.rows ?? rows)()
    for (const r of snapshot) claudeTab({ sessionId: r.sessionId, title: r.sessionId })
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: budget, idleSuspendMinutes: 0, scrollbackMB: 16 })
    const pm = ptyManager as unknown as Record<string, unknown>
    const host = archiveHost(snapshot, fleet.onCall && ((n) => fleet.onCall!(n, snapshot)))
    pm.getSuspensionSnapshot = () => snapshot.map((r) => (host.archived.includes(r.sessionId) ? { ...r, suspended: true } : r))
    pm.getSuspensionCounts = () => ({ liveAgents: snapshot.filter((r) => !r.uncounted && !host.archived.includes(r.sessionId)).length, suspendedAgents: host.archived.length })
    for (const r of snapshot) { const f = tabStore.findPaneBySessionId(r.sessionId); const tab = f && tabStore.get(f.tabId); if (tab) tab.lastInteractionAt = 0 }
    tabStore.setObligationSource(async () => new Map(snapshot.map((r) => [r.sessionId, [] as string[]])))
    let returned: unknown
    try {
      if (via === 'sweep') await tabStore.suspensionSweep(incoming, 'spawn', urgent)
      else returned = await (budgetReclaimer.fn as unknown as (w: Record<string, number>) => Promise<unknown>)({ human: 0, spawn: incoming, background: 0, urgent })
    } finally { perf.mockRestore(); tabStore.setObligationSource(null); delete pm.getSuspensionSnapshot; delete pm.getSuspensionCounts }
    return { ...host, returned }
  }

  it('one urgent and one normal waiter, both old agents kept: ONE young agent sleeps, for the urgent slot', async () => {
    const { calls, archived } = await sweep(2, 1)
    expect(archived).toEqual(['pty-young2m'])
    expect(calls).toEqual([
      [['pty-old1', 'pty-old2'], { floorMs: 5 * MIN, want: 2 }],
      [['pty-young2m', 'pty-young1m'], { floorMs: 0, want: 1 }],
    ])
  })

  it('two normal waiters, no urgent one: nobody under the floor sleeps', async () => {
    const { calls, archived } = await sweep(2, 0)
    expect(archived).toEqual([])
    expect(calls).toEqual([[['pty-old1', 'pty-old2'], { floorMs: 5 * MIN, want: 2 }]])
  })

  it('two urgent waiters: two young agents, longest idle first', async () => {
    const { archived } = await sweep(2, 2)
    expect(archived).toEqual(['pty-young2m', 'pty-young1m'])
  })

  // Q2b (review R3, PM brief BRIEF-Q2B-URGENT-OVER-BUDGET.md): at 4 live of 3 the overflow was added to the urgent
  // allowance (live - archived - (budget - urgent) = 2): one urgent waiter slept both young agents.
  it.each([4, 3])('Q2b: budget %i, one urgent and one normal waiter, the whole reclaim (every sweep of it): only the 2-minute agent sleeps, and the reclaim says one went below the floor', async (budget) => {
    const { archived, returned } = await sweep(2, 1, budget, 'reclaim')
    expect(archived).toEqual(['pty-young2m'])
    expect(returned).toEqual({ underFloor: 1 })
  })

  it('Q2b: budget 3, one sweep: the archiver is asked below the floor for one, not two', async () => {
    const { calls, archived } = await sweep(2, 1, 3)
    expect(archived).toEqual(['pty-young2m'])
    expect(calls.at(-1)).toEqual([['pty-young2m', 'pty-young1m'], { floorMs: 0, want: 1 }])
  })

  // Q2c (RC 358 interaction review, required fix 2; the reviewer's probe): four live of four, one waiter. While the sweep
  // awaits the ordinary archiver, C1 releases a never-briefed pane's slot (it turns uncounted): three live, a slot free.
  // The sweep still worked out the urgent shortfall from the count it took before the await, and asked the archiver to
  // sleep a recently idle worker below the floor: floors [300000, 0]. A normal waiter asked [300000] only.
  it.each([['urgent', 1], ['normal', 0]] as const)('Q2c: C1 frees a slot while the sweep awaits the archiver: a %s waiter asks nobody below the floor', async (_level, urgent) => {
    const fourLive = (): Row[] => {
      const now = Date.now()
      return [
        { sessionId: 'pty-old1', kind: 'claude', visible: false, lastVisibleAt: 1, lastOutputAt: now - 20 * MIN, busy: false, suspended: false },
        { sessionId: 'pty-young2m', kind: 'claude', visible: false, lastVisibleAt: 3, lastOutputAt: now - 2 * MIN, busy: false, suspended: false },
        { sessionId: 'pty-young1m', kind: 'claude', visible: false, lastVisibleAt: 4, lastOutputAt: now - 1 * MIN, busy: false, suspended: false },
        // Never briefed, on screen (never offered): it holds a live slot until C1 releases it.
        { sessionId: 'pty-unbriefed', kind: 'claude', visible: true, lastVisibleAt: 5, lastOutputAt: now - 6 * MIN, busy: false, suspended: false },
      ]
    }
    // The C1 release, during the first archive callback; that callback archives nobody (the old agent is kept).
    const c1 = (n: number, snapshot: Row[]): void => { if (n === 1) Object.assign(snapshot.find((r) => r.sessionId === 'pty-unbriefed')!, { uncounted: true, unbriefed: true }) }
    const { calls, archived } = await sweep(1, urgent, 4, 'sweep', { rows: fourLive, onCall: c1 })
    expect(calls.map(([, o]) => o.floorMs)).toEqual([5 * MIN])
    expect(archived).toEqual([])
  })
})

describe('startup scheduler: restore order on a 50-pane fleet (startup-priority step 3)', () => {
  it('starts focused human pane only; old project/lead/handoff/output signals retain saved panes and explicit reveal resumes one', async () => {
    const settings = await import('./settings')
    const session = vi.spyOn(settings, 'getSessionStateSync').mockReturnValue({ lastFocusedDomainId: 'focus' })
    try {
      // The focused project's active tab: the pane the human was looking at.
      const focused = claudeTab({ sessionId: 'pty-focus', domainId: 'focus', title: 'Orchestrator' })
      tabStore.setActiveTab('focus', focused.tab.id, 'restore')
      const other = claudeTab({ sessionId: 'pty-focus-other', domainId: 'focus', title: 'same project' })
      const lead = claudeTab({ sessionId: 'pty-lead', domainId: 'else', title: 'BIG LEAD' })
      tabStore.setTabGroup(lead.tab.id, 'Lead')
      const needs = claudeTab({ sessionId: 'pty-needs', domainId: 'else', title: 'needs you' })
      const working = claudeTab({ sessionId: 'pty-working', domainId: 'else', title: 'working' })
      const idle = Array.from({ length: 45 }, (_, i) => claudeTab({ sessionId: `pty-idle-${i}`, domainId: 'else', title: `idle ${i}` }))
      const clicked = idle[40]
      // addTab activates each new tab; the human was looking at the Orchestrator.
      tabStore.setActiveTab('focus', focused.tab.id, 'restore')
      // Persisted signals: an open handoff to `needs`, an open graph node on `working`.
      tabStore.setRestoreSignals({ needsYou: new Set([needs.paneId]), graphOpen: new Set([working.paneId]) })
      spawnOpts.length = 0
      restorePreviouslyLive()
      // 665: the eager start says its command is bare, so the launch adds the theme setting (pty-manager-launch-line.test.ts).
      expect(spawnOpts[0]).toMatchObject({ kind: 'claude', deferAutoCommand: false, autoCommandPrepared: false })
      startup.drainStartupScheduler()
      expect(startedPaneIds()).toEqual([focused.paneId])
      const sleeping = [other, lead, needs, working, ...idle]
      // 437 r2: the sleepers wait in the restore map with no terminal; nothing else is queued.
      expect(tabStore.listRestoringPaneIds().sort()).toEqual(sleeping.map(t => t.paneId).sort())
      expect(spawnOpts).toHaveLength(1)
      // 437: asleep, never archived: each holds its deferred resume.
      expect(sleeping.every(t => !leafOf(t.tab.id).archived && this_suspended(leafOf(t.tab.id)))).toBe(true)
      expect(tabStore.listArchivedAgentPanes()).toHaveLength(0)
      // Explicit reveal is still the resume path: the human's old conversation stays one click away.
      expect(tabStore.revealPane(clicked.paneId)).toEqual({ ok: true, action: 'restore' })
      expect(firedOrigin).toEqual([`${leafOf(clicked.tab.id).sessionId}:human`])
      expect(startedPaneIds()).toEqual([focused.paneId, clicked.paneId])
      expect(sleeping.filter(t => t !== clicked).every(t => asleepNoTerminal(t.paneId))).toBe(true)
    } finally { session.mockRestore() }
  })
})


describe('budget safety at the archive mutation', () => {
  it('refuses the focused tab even if the archive policy previously selected it', () => {
    const { tab, paneId } = claudeTab()
    const focus = vi.spyOn(tabStore, 'getLandingTabs').mockReturnValue({ focusedTabId: tab.id, projectActiveTabIds: new Set() })
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend')).toMatchObject({ ok: false })
      expect(released).toEqual([])
      expect(leafOf(tab.id).archived).toBeUndefined()
    } finally { focus.mockRestore() }
  })
})

describe('founder startup execution shortlist', () => {
  it('selects frequent human agents before earlier historical leads and never fills the live budget', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 60, idleSuspendMinutes: 0, scrollbackMB: 16 })
    const focus = vi.spyOn(settings, 'getSessionStateSync').mockReturnValue({ lastFocusedDomainId: 'human-focus' })
    try {
      const old = Array.from({ length: 80 }, (_, i) => claudeTab({ sessionId: `old-${i}`, title: `Old ${i}`, domainId: `old-domain-${i}` }))
      old.forEach(t => { tabStore.get(t.tab.id)!.group = 'Lead' })
      const frequent = claudeTab({ sessionId: 'frequent', title: 'Frequent', domainId: 'human-frequent', claudeSessionId: 'frequent-root' })
      Object.assign(tabStore.get(frequent.tab.id)!, { lastInteractionAt: Date.now() - 1000, interactionCount: 40 })
      const current = claudeTab({ sessionId: 'focus', title: 'Focus', domainId: 'human-focus' })
      tabStore.setActiveTab('human-focus', current.tab.id, 'restore')
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(leafOf(frequent.tab.id).archived).toBeUndefined()
      expect(old.every(t => !leafOf(t.tab.id).archived && this_suspended(leafOf(t.tab.id)))).toBe(true)
      expect(startedPaneIds()).toEqual([current.paneId, frequent.paneId])
    } finally { perf.mockRestore(); focus.mockRestore() }
  })
  it('does not attribute a frequent split tab to unused worker siblings or start them before the focused pane', async () => {
    const settings = await import('./settings')
    const focus = vi.spyOn(settings, 'getSessionStateSync').mockReturnValue({ lastFocusedDomainId: 'split-focus' })
    try {
      const current = claudeTab({ sessionId: 'focus-split', title: 'Current', domainId: 'split-focus' })
      const tab = tabStore.get(current.tab.id)!
      const active = leafOf(current.tab.id)
      const sibling = { ...active, id: 'unused-worker', sessionId: 'unused-worker-pty' }
      tab.tree = { kind: 'branch', id: 'split', direction: 'right', a: sibling, b: active }
      tab.activePaneId = active.id
      tab.interactionCount = 100
      tab.lastInteractionAt = Date.now()
      const other = claudeTab({ sessionId: 'other-frequent', title: 'Other frequent', domainId: 'other', claudeSessionId: 'other-root' })
      Object.assign(tabStore.get(other.tab.id)!, { interactionCount: 30, lastInteractionAt: Date.now() })
      tabStore.setActiveTab('split-focus', tab.id, 'restore')
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(startedPaneIds()).toEqual([active.id, other.paneId])
      const sib = leaves(tabStore.get(tab.id)!.tree).find(l => l.id === sibling.id)!
      expect(sib.archived).toBeUndefined()
      expect(this_suspended(sib)).toBe(true)
    } finally { focus.mockRestore() }
  })
  it('persists unresolved archive work without altering the resume identity', () => {
    const saved = claudeTab({ sessionId: 'saved', title: 'Saved' })
    tabStore.archiveLeaf(saved.tab.id, saved.paneId, 'startup')
    const before = leafOf(saved.tab.id)
    const review = { at: Date.now(), keeps: [{ code: 'unstaged-work', detail: 'shared worktree; ownership unresolved' }] }
    expect(tabStore.setArchivedRestoreReview(saved.paneId, review)).toBe(true)
    expect(leafOf(saved.tab.id)).toMatchObject({ sessionId: before.sessionId, claudeSessionId: before.claudeSessionId, archived: { restoreReview: review } })
    expect(tabStore.listArchivedAgentPanes().find(p => p.paneId === saved.paneId)?.restoreReview).toEqual(review)
    expect(tabStore.listArchivedPanes().find(p => p.paneId === saved.paneId)?.restoreReview).toEqual(review)
  })
  it('319: the Archived tier is a stamp on an asleep pane only, listed with it, and a wake clears it with the archive', () => {
    const saved = claudeTab({ sessionId: 'tiered', title: 'Tiered' }), live = claudeTab({ sessionId: 'live-one', title: 'Live' })
    expect(tabStore.setArchiveTier(saved.paneId, 123), 'not asleep yet').toBe(false)
    tabStore.archiveLeaf(saved.tab.id, saved.paneId, 'idle')
    const before = leafOf(saved.tab.id)
    expect(tabStore.setArchiveTier(saved.paneId, 123)).toBe(true)
    expect(leafOf(saved.tab.id)).toMatchObject({ sessionId: before.sessionId, claudeSessionId: before.claudeSessionId, archived: { reason: 'idle', archivedTierAt: 123 } })
    expect(tabStore.listArchivedAgentPanes().find(p => p.paneId === saved.paneId)?.archivedTierAt).toBe(123)
    expect(tabStore.setArchiveTier(live.paneId, 123), 'a live pane is never tiered').toBe(false)
    expect(tabStore.setArchiveTier(saved.paneId, null)).toBe(true)
    expect(leafOf(saved.tab.id).archived).not.toHaveProperty('archivedTierAt')
    tabStore.setArchiveTier(saved.paneId, 456)
    tabStore.unarchiveLeaf(saved.tab.id, saved.paneId)
    expect(leafOf(saved.tab.id).archived).toBeUndefined()
  })
  it('514: a tier stamp and a main-lead pick go out on the tiers channel only; the row, its DB write and the snapshot keep them', () => {
    const saved = claudeTab({ sessionId: 'tiered-514', title: 'Tiered' }), lead = claudeTab({ sessionId: 'lead-514', title: 'Lead' })
    tabStore.archiveLeaf(saved.tab.id, saved.paneId, 'idle')
    tabStore.flushPendingSync()
    sent.length = 0; dbInserts.length = 0
    expect(tabStore.setArchiveTier(saved.paneId, 123)).toBe(true)
    tabStore.setMainLeads(new Set([lead.paneId]))
    const rowChanges = sent.filter(([c]) => c === 'tab:changed' || c === 'tabs:changed')
    expect(rowChanges, 'no row refetch for a stamp').toEqual([])
    const tiers = sent.filter(([c]) => c === 'tabs:tiers-changed').flatMap(([, p]) => p as Array<{ tabId: string; tierAt: Record<string, number>; mainLeads: string[] }>)
    expect(tiers.find((t) => t.tabId === saved.tab.id)?.tierAt).toEqual({ [saved.paneId]: 123 })
    expect(tiers.find((t) => t.tabId === lead.tab.id)?.mainLeads).toEqual([lead.paneId])
    // Persistence unchanged: the row, its DB write and the snapshot all carry both stamps.
    expect(leafOf(saved.tab.id).archived?.archivedTierAt).toBe(123)
    tabStore.flushPendingSync()
    const written = (id: string) => dbInserts.filter((r) => r.id === id).at(-1)?.tree as { archived?: { archivedTierAt?: number }; mainLead?: boolean } | undefined
    expect(written(saved.tab.id)?.archived?.archivedTierAt).toBe(123)
    expect(written(lead.tab.id)?.mainLead).toBe(true)
    const snap = tabStore.snapshot()
    expect(leaves(snap.tabs[saved.tab.id].tree)[0].archived?.archivedTierAt).toBe(123)
    expect(leaves(snap.tabs[lead.tab.id].tree)[0].mainLead).toBe(true)
    // A wake is a row change: it goes out as one, and its projection clears the stamp.
    sent.length = 0
    tabStore.unarchiveLeaf(saved.tab.id, saved.paneId)
    expect(sent.some(([c, p]) => (c === 'tab:changed' && (p as { id: string }).id === saved.tab.id) || (c === 'tabs:changed' && (p as Array<{ id: string }>).some((x) => x.id === saved.tab.id)))).toBe(true)
    const cleared = sent.filter(([c]) => c === 'tabs:tiers-changed').flatMap(([, p]) => p as Array<{ tabId: string; panes: string[]; tierAt: Record<string, number> }>).filter((t) => t.tabId === saved.tab.id).at(-1)
    expect(cleared).toMatchObject({ panes: [saved.paneId], tierAt: {} })
  })
})


describe('canonical resume transaction', () => {
  const root = '01a0cc64-943b-7d70-ab40-b2622a457f14'
  async function canonical() {
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.getPid).mockImplementation(id => spawnIds.includes(id) && !killed.includes(id) ? 4242 : null)
    const tab = tabStore.addTab({ sessionId: 'old-ravi', domainId: 'hw', cwd: '/hw', title: 'PM work', paneKind: 'codex', codexSessionId: root })
    const paneId = tab.activePaneId
    tabStore.setAgentIdentity(paneId, { name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' })
    tabStore.setTabGroup(tab.id, 'Lead')
    resumeClaims.push({ paneId })
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    return { tab, paneId }
  }
  it('resumes the archived canonical pane once and preserves name/role, claim, layout, and stale-session routing', async () => {
    const { tab, paneId } = await canonical()
    const copy = tabStore.addTab({ sessionId: 'old-copy', domainId: 'hw', cwd: '/hw', title: 'Ravi resumed', paneKind: 'codex', codexSessionId: root })
    tabStore.archiveLeaf(copy.id, copy.activePaneId, 'idle')
    const before = tabStore.list().length
    const first = canonicalResumeRequest({ kind: 'codex', resumeSessionId: root }, tabStore).response!
    const second = canonicalResumeRequest({ kind: 'codex', autoCommand: `codex resume ${root}` }, tabStore).response!
    expect(first).toMatchObject({ paneId, tabId: tab.id, canonical: true, resumed: true, agentIdentity: { name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' } })
    expect(second.sessionId).toBe(first.sessionId)
    expect(second.reused).toBe(true)
    expect(spawnIds).toHaveLength(1)
    expect(tabStore.list()).toHaveLength(before)
    expect(leafOf(copy.id).archived).toBeDefined()
    expect(tabStore.wakeArchivedSession('old-ravi')).toBe(first.sessionId)
    expect(resumeClaims).toEqual([{ paneId }])
  })
  it('concurrent requests converge without a second PTY', async () => {
    await canonical()
    const results = await Promise.all(Array.from({ length: 5 }, async () => canonicalResumeRequest({ kind: 'codex', resumeSessionId: root }, tabStore).response!))
    expect(new Set(results.map(r => r.sessionId)).size).toBe(1)
    expect(spawnIds).toHaveLength(1)
  })
  it('refuses another live duplicate instead of killing or moving a role', async () => {
    const { paneId } = await canonical()
    tabStore.addTab({ sessionId: 'other-live', domainId: 'hw', cwd: '/hw', title: 'Other', paneKind: 'codex', codexSessionId: root })
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.getPid).mockImplementation(id => id === 'other-live' ? 4242 : null)
    expect(() => tabStore.resumeCanonicalProvider({ provider: 'codex', root })).toThrow(/Another pane/)
    expect(spawnIds).toEqual([]); expect(killed).toEqual([]); expect(resumeClaims).toEqual([{ paneId }])
  })
  it.each(['spawn', 'missing-record', 'commit', 'fire'])('rolls back %s failure without a new automatic identity', async failure => {
    const { tab } = await canonical()
    const original = leafOf(tab.id)
    const { getDb } = await import('./database')
    const { ptyManager } = await import('./pty-manager')
    if (failure === 'spawn') failNextSpawn = true
    if (failure === 'missing-record') codexDiscoveryState.rolloutExists = false
    const spy = failure === 'commit' ? vi.spyOn(getDb(), 'update').mockImplementationOnce(() => { throw new Error('commit failed') }) : failure === 'fire' ? vi.spyOn(ptyManager, 'triggerDeferredAutoCommand').mockImplementationOnce(() => { throw new Error('fire failed') }) : null
    try {
      expect(() => tabStore.resumeCanonicalProvider({ provider: 'codex', root })).toThrow()
      expect(leafOf(tab.id)).toEqual(original)
      expect(tabStore.list()).toHaveLength(1)
      if (failure === 'commit' || failure === 'fire') expect(killed).toEqual(spawnIds)
      else expect(spawnIds).toEqual([])
    } finally { spy?.mockRestore() }
  })
  it('rejects direct reveal/split root ownership and detected aliasing against the canonical record', async () => {
    const { paneId } = await canonical()
    expect(() => tabStore.assertProviderRootSpawn({ provider: 'codex', root })).toThrow(/canonical/)
    expect(() => tabStore.assertProviderRootSpawn({ provider: 'codex', root }, paneId)).not.toThrow()
    const tab = tabStore.addTab({ sessionId: 'unrelated', domainId: 'hw', cwd: '/hw', title: 'Fresh', paneKind: 'codex' })
    expect(() => tabStore.setLeafCodexSessionId(tab.id, tab.activePaneId, root)).toThrow(/canonical/)
    expect(leafOf(tab.id).codexSessionId).toBeUndefined()
  })
  it('preserves split siblings, active pane, journal key and user title', async () => {
    const { tab, paneId } = await canonical()
    tabStore.splitPane({ tabId: tab.id, paneId, direction: 'right', newSessionId: 'shell-sibling', newPaneKind: 'shell' })
    tabStore.setLeafUserTitle(tab.id, paneId, 'Ravi handoff')
    const before = tabStore.get(tab.id)!
    const sibling = leaves(before.tree).find(l => l.id !== paneId)!
    const response = tabStore.resumeCanonicalProvider({ provider: 'codex', root })!
    expect(response.tab.activePaneId).toBe(before.activePaneId)
    expect(leaves(response.tab.tree).find(l => l.id === sibling.id)).toEqual(sibling)
    expect(response.leaf.userTitle).toBe('Ravi handoff')
    expect(spawnOpts.at(-1)?.journalKey).toBe(paneId)
  })
  it('preserves Claude canonical identity and refuses a missing conversation instead of starting fresh', async () => {
    const { tab, paneId } = claudeTab()
    tabStore.setAgentIdentity(paneId, { name: 'Named author', role: 'Reviewer', source: 'user' })
    tabStore.archiveLeaf(tab.id, paneId, 'idle')
    const original = leafOf(tab.id)
    claudeResumable = false
    expect(() => tabStore.resumeCanonicalProvider({ provider: 'claude', root: CONV })).toThrow(/Recorded Claude/)
    expect(leafOf(tab.id)).toEqual(original)
    expect(spawnIds).toHaveLength(0)
    claudeResumable = true
  diskResume = undefined
    const result = tabStore.resumeCanonicalProvider({ provider: 'claude', root: CONV })!
    expect(result.leaf.agentIdentity).toEqual(original.agentIdentity)
    expect(result.leaf.claudeSessionId).toBe(CONV)
    expect(spawnOpts.at(-1)?.autoCommand).toBe(`claude --resume ${CONV}`)
  })

  it('does not launch when the canonical row vanished before durable binding', async () => {
    const { tab } = await canonical()
    const original = leafOf(tab.id)
    const { getDb } = await import('./database')
    const spy = vi.spyOn(getDb(), 'run').mockReturnValueOnce({ changes: 0, lastInsertRowid: 0 })
    try {
      expect(() => tabStore.resumeCanonicalProvider({ provider: 'codex', root })).toThrow(/persisted/)
      expect(leafOf(tab.id)).toEqual(original)
      expect(fired).toEqual([])
      expect(killed).toEqual(spawnIds)
    } finally { spy.mockRestore() }
  })
  it('retains the dormant identity even if cleanup of a failed launch also fails', async () => {
    const { tab } = await canonical()
    const original = leafOf(tab.id)
    const { ptyManager } = await import('./pty-manager')
    const fire = vi.spyOn(ptyManager, 'triggerDeferredAutoCommand').mockImplementationOnce(() => { throw new Error('write failed') })
    const kill = vi.spyOn(ptyManager, 'kill').mockImplementationOnce(() => { throw new Error('kill failed') })
    try {
      expect(() => tabStore.resumeCanonicalProvider({ provider: 'codex', root })).toThrow()
      expect(leafOf(tab.id)).toEqual(original)
    } finally { fire.mockRestore(); kill.mockRestore() }
  })

})

it('ADA known Claude root on an API split is persisted before discovery and survives archival', async () => {
  const root='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const tab=tabStore.addTab({sessionId:'parent-shell',domainId:'hw',cwd:'/hw',title:'Parent',paneKind:'shell'})
  const split=tabStore.splitPane({tabId:tab.id,paneId:tab.activePaneId,direction:'right',newSessionId:'explicit-resume-pty',newPaneKind:'claude',claudeSessionId:root})!
  const child=leaves(split.tree).find(l=>l.sessionId==='explicit-resume-pty')!
  expect.soft(child.claudeSessionId).toBe(root)
  tabStore.setAgentIdentity(child.id,{name:'Named reviewer',role:'Reviewer',source:'user'})
  tabStore.archiveLeaf(split.id,child.id,'idle')
  const candidates=tabStore.providerRootCandidates({provider:'claude',root})
  expect.soft(candidates.map(c=>c.paneId)).toContain(child.id)
})

/** Execute the actual split HTTP callback with the actual store underneath.
 * Process discovery/PTY/DB are isolated boundaries; no copied split logic. */
async function callActualSplit(tabId:string,paneId:string,body:Record<string,unknown>) {
 const {requestedResume,resumeCommand,ResumeConflict}=await import('./canonical-resume')
 const source=readFileSync('src/main/services/api-server.ts','utf8')
 const ast=ts.createSourceFile('api-server.ts',source,ts.ScriptTarget.Latest,true)
 let callback:ts.Node|undefined
 const visit=(node:ts.Node)=>{
  if(ts.isCallExpression(node)&&node.expression.getText(ast)==='app.post'&&node.arguments[0]?.getText(ast)==="'/api/panes/:tabId/:paneId/split'") callback=node.arguments[node.arguments.length-1]
  ts.forEachChild(node,visit)
 }
 visit(ast)
 if(!callback) throw new Error('Actual split route missing')
 const code=ts.transpileModule(`module.exports=${callback.getText(ast)}`,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const {ptyManager}=await import('./pty-manager')
 const deps={module:{exports:null as any},require:(name:string)=>{
  if(name==='./agent-adapters') return {listActiveAgentProcesses:async()=>[]}
  throw new Error(`Unexpected route dependency ${name}`)
 },tabStore,ptyManager,requestedResume,resumeCommand,ResumeConflict,homedir:()=>'/hw',spawnAccountFor:()=>null,hostGovernor:()=>({admit:()=>({ok:true})})}
 const handler=new Function(...Object.keys(deps),`${code};return module.exports`)(...Object.values(deps))
 let status=200,result:any
 const response={status:(value:number)=>{status=value;return response},json:(value:unknown)=>{result=value}}
 await handler({params:{tabId,paneId},body},response)
 return {status,body:result}
}

it.each(['claude','codex'] as const)('API split retains known %s root through persisted archive and canonical named reuse',async kind=>{
 const root='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
 const {ptyManager}=await import('./pty-manager')
 vi.mocked(ptyManager.getPid).mockImplementation(id=>spawnIds.includes(id)&&!released.includes(id)&&!killed.includes(id)?4242:null)
 const tab=tabStore.addTab({sessionId:'parent-shell',domainId:'hw',cwd:'/hw',title:'Parent',paneKind:'shell'})
 const detectClaude=vi.spyOn(tabStore,'scheduleClaudeSessionDetection').mockImplementation(()=>{})
 const detectCodex=vi.spyOn(tabStore,'scheduleCodexSessionDetection').mockImplementation(()=>{})
 // L1 D: a Claude resume id must have a transcript in some account folder; this one does (and no real folder is read).
 const {accountStore}=await import('./accounts/profiles')
 const transcript=vi.spyOn(accountStore(),'profileForClaudeSession').mockImplementation(id=>id===root?{id:'default',label:'Default Claude',provider:'claude',configDir:null,createdAt:0}:null)
 try{
  const split=await callActualSplit(tab.id,tab.activePaneId,{kind,cwd:'/hw',resumeSessionId:root})
  expect(split.status).toBe(200)
  const child=leaves(tabStore.get(tab.id)!.tree).find(l=>l.id===split.body.newPaneId)!
  expect(child[kind==='claude'?'claudeSessionId':'codexSessionId']).toBe(root)
  expect(detectClaude).not.toHaveBeenCalled();expect(detectCodex).not.toHaveBeenCalled()
  const identity={name:'Named reviewer',role:'Reviewer',source:'user' as const}
  tabStore.setAgentIdentity(child.id,identity);resumeClaims.push({paneId:child.id})
  // Root exclusion still holds while the initial split PTY is alive.
  const duplicate=await callActualSplit(tab.id,tab.activePaneId,{kind,cwd:'/hw',resumeSessionId:root})
  expect(duplicate).toMatchObject({status:409,body:{code:'provider-root-conflict'}})
  expect(spawnIds).toHaveLength(1)
  expect(tabStore.archiveLeaf(tab.id,child.id,'idle')).toMatchObject({ok:true})
  tabStore.flushPendingSync()
  const persisted=dbInserts.findLast(row=>row.id===tab.id)!
  expect(leaves(persisted.tree as typeof tab.tree).find(l=>l.id===child.id)).toMatchObject({agentIdentity:identity,[kind==='claude'?'claudeSessionId':'codexSessionId']:root,archived:expect.anything()})
  expect(tabStore.providerRootCandidates({provider:kind,root}).map(c=>c.paneId)).toEqual([child.id])
  const resumed=canonicalResumeRequest({kind,resumeSessionId:root},tabStore).response!
  expect(resumed).toMatchObject({tabId:tab.id,paneId:child.id,agentIdentity:identity,canonical:true,resumed:true})
  expect(resumeClaims).toEqual([{paneId:child.id}])
  expect(tabStore.list()).toHaveLength(1);expect(leaves(tabStore.get(tab.id)!.tree)).toHaveLength(2)
  expect(spawnOpts.at(-1)).toMatchObject({autoCommand:kind==='claude'?`claude --resume ${root}`:`codex resume ${root}`,journalKey:child.id})
 }finally{detectClaude.mockRestore();detectCodex.mockRestore();transcript.mockRestore()}
})

it('API fresh Claude split retains assigned-root fallback and skips inference',async()=>{
 const root='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
 const {ptyManager}=await import('./pty-manager')
 const assigned=vi.spyOn(ptyManager,'getAssignedClaudeSessionId').mockReturnValue(root)
 const detection=vi.spyOn(tabStore,'scheduleClaudeSessionDetection').mockImplementation(()=>{})
 try{
  const tab=tabStore.addTab({sessionId:'parent-shell',domainId:'hw',cwd:'/hw',title:'Parent',paneKind:'shell'})
  const split=await callActualSplit(tab.id,tab.activePaneId,{kind:'claude',cwd:'/hw'})
  expect(split.status).toBe(200)
  expect(leaves(tabStore.get(tab.id)!.tree).find(l=>l.id===split.body.newPaneId)?.claudeSessionId).toBe(root)
  expect(spawnOpts.at(-1)?.autoCommand).toBe('claude');expect(detection).not.toHaveBeenCalled()
 }finally{assigned.mockRestore();detection.mockRestore()}
})


describe('current human PM priority regression (release189 actual boot)', () => {
  it('keeps the recent Codex PM inside four starts despite older leads having thousands of lifetime interactions', async () => {
    const settings = await import('./settings')
    const focus = vi.spyOn(settings, 'getSessionStateSync').mockReturnValue({ lastFocusedDomainId: 'focused' })
    const now = Date.now()
    const make = (title: string, count: number, age: number, kind: 'claude' | 'codex' = 'claude', role?: string) => {
      const tab = tabStore.addTab({ sessionId: title, domainId: title === 'Lena' ? 'focused' : title, cwd: '/repo', title, paneKind: kind, claudeSessionId: kind === 'claude' ? `conv-${title}` : undefined, codexSessionId: kind === 'codex' ? `conv-${title}` : undefined })
      Object.assign(tabStore.get(tab.id)!, { interactionCount: count, lastInteractionAt: now - age })
      if (role) leafOf(tab.id).agentIdentity = { name: title, role, source: 'user' }
      return tab
    }
    try {
      const lena = make('Lena', 17, 2 * 3600000)
      const bigLead = make('BirdBite BigLead', 5409, 4 * 3600000)
      const claudePm = make('Claude HW PM', 2754, 5 * 60000)
      const billyPm = make('Codex BirdBite PM', 1347, 4 * 3600000, 'codex')
      const ravi = make('Ravi', 139, 215148, 'codex', 'HormesisWorkspace PM')
      tabStore.setActiveTab('focused', lena.id, 'restore')
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(startedPaneIds()).toEqual([lena.activePaneId, ravi.activePaneId, claudePm.activePaneId, bigLead.activePaneId])
      expect(leafOf(billyPm.id).archived).toBeUndefined()
      expect(this_suspended(leafOf(billyPm.id))).toBe(true)
      expect(leafOf(ravi.id).archived).toBeUndefined()
    } finally { focus.mockRestore() }
  })

  it('starts each provider conversation only once and does not revive an explicitly archived priority agent', () => {
    const make = (id: string, count: number, root: string) => {
      const t = tabStore.addTab({ sessionId: id, domainId: id, cwd: '/repo', title: id, paneKind: 'codex', codexSessionId: root })
      Object.assign(tabStore.get(t.id)!, { interactionCount: count, lastInteractionAt: Date.now() - 1000 })
      return t
    }
    const ravi = make('Ravi', 139, 'same-root')
    leafOf(ravi.id).agentIdentity = { name: 'Ravi', role: 'HormesisWorkspace PM', source: 'user' }
    const duplicates = [make('Ben', 400, 'same-root'), make('Zoe', 500, 'same-root')]
    const other = make('Other', 20, 'other-root')
    const dormant = make('Dormant', 9999, 'dormant-root')
    leafOf(dormant.id).archived = { reason: 'manual', at: Date.now() }
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect(startedPaneIds()).toEqual([ravi.activePaneId, other.activePaneId])
    // 437: the same-root duplicates sleep (never archived) and never start; the human's archive stays.
    expect(duplicates.every(t => !leafOf(t.id).archived && this_suspended(leafOf(t.id)))).toBe(true)
    expect(leafOf(dormant.id).archived?.reason).toBe('manual')
  })
})

describe('191: a restored Codex agent comes back as its agent, not a shell', () => {
  it('the selected Codex PM is spawned with `codex resume <root>` AND its resume fired; its same-root duplicates never start', () => {
    const ROOT = '01a0cc64-943b-7d70-ab40-b2622a457f14'
    const make = (id: string, count: number) => {
      const t = tabStore.addTab({ sessionId: id, domainId: 'hw', cwd: '/repo', title: id, paneKind: 'codex', codexSessionId: ROOT })
      Object.assign(tabStore.get(t.id)!, { interactionCount: count, lastInteractionAt: Date.now() - 60_000 })
      return t
    }
    const pm = make('Ravi', 139)
    leafOf(pm.id).agentIdentity = { name: 'Ravi F.', role: 'HormesisWorkspace PM', source: 'user' }
    const dups = [make('Ben', 400), make('Zoe', 500), make('Leo', 600)]
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    const onRoot = spawnOpts.filter(o => String(o.autoCommand ?? '').includes(ROOT))
    expect(onRoot.find(o => o.journalKey === pm.activePaneId)).toMatchObject({ kind: 'codex', autoCommand: `codex resume ${ROOT}` })
    const live = leafOf(pm.id)
    // Fired from main, not parked as an asleep shell waiting for a reveal.
    expect(fired).toContain(live.sessionId)
    expect(this_suspended(live)).toBe(false)
    // 437: the duplicates sleep (never archived) and their resume never fires: one conversation, one running agent.
    expect(startedPaneIds()).toEqual([pm.activePaneId])
    expect(dups.every(t => !leafOf(t.id).archived && this_suspended(leafOf(t.id)))).toBe(true)
  })
})

describe('191: the role watchdog can trace a closed pane to its conversation (verifier 07:26 ordering)', () => {
  const ROOT = '01a0cc64-943b-7d70-ab40-b2622a457f14'
  const codexTab = (id: string) => tabStore.addTab({ sessionId: id, domainId: 'hw', cwd: '/repo', title: id, paneKind: 'codex', codexSessionId: ROOT })

  async function watchdogWorld(close: (tabId: string, paneId: string) => void) {
    const { RoleRegistry } = await vi.importActual<typeof import('./agent-roles')>('./agent-roles')
    const { conversationRoster, RoleWatchdog } = await import('./role-watchdog-host')
    const { WATCHDOG_DEFAULTS } = await import('./role-watchdog')
    const { mkdtempSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    let now = 1_790_221_000_000
    const registry = new RoleRegistry(join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-191-close-'))), 'roles.json'), () => now)
    const pm = codexTab('pty-pm')
    const resumed = codexTab('pty-leo')
    // Only the resumed pane has a live PTY (the fake manager's session list).
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'pty-leo', lastOutputAt: 0 }] as never)
    const pmPane = (pm.tree as { id: string }).id
    registry.claim({ role: 'HormesisWorkspace PM', paneId: pmPane, sessionId: 'pty-pm', holder: 'Ravi F.' }, () => false)
    close(pm.id, pmPane) // closed before any watchdog sweep ran
    const spawned: string[] = []
    const conv = (p: { kind: 'claude' | 'codex'; claudeSessionId: string | null; codexSessionId: string | null }) => {
      const root = p.kind === 'codex' ? p.codexSessionId : p.claudeSessionId
      return root ? { provider: p.kind, root } : null
    }
    const log = { info: () => {}, warn: () => {} }
    const wd = new RoleWatchdog({
      // The same pane lists and store lookup role-watchdog-live wires in.
      roster: () => conversationRoster(registry, [], [
        ...tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName, conversation: conv(p) })),
        ...tabStore.listArchivedAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName, dormant: true, conversation: conv(p) })),
      ], log, (id) => tabStore.lastConversationOfPane(id)),
      predecessor: () => ({ cwd: '/repo', projectId: 'hw', group: 'Lead', name: 'Ravi F.', roleLabel: 'PM' }),
      spawn: async (f) => { spawned.push(f.name); return { paneId: 'p-new', sessionId: 's-new', name: f.name } },
      rebindLanes: () => [], claimRole: () => true, brief: async () => {}, announce: () => {},
      now: () => now, log,
    })
    await wd.tick()
    now += WATCHDOG_DEFAULTS.graceMs + 60_000
    await wd.tick()
    return { registry, spawned, pmPane, resumedPane: (resumed.tree as { id: string }).id }
  }

  it('closing the tab: the pane is gone from the store but its conversation is remembered', () => {
    const t = codexTab('pty-x')
    const paneId = (t.tree as { id: string }).id
    tabStore.removeTab(t.id)
    expect(tabStore.findPaneById(paneId)).toBeNull()
    expect(tabStore.lastConversationOfPane(paneId)).toEqual({ provider: 'codex', root: ROOT })
  })

  it('tab closed before the first sweep: no impostor; the claim follows to the living Codex pane', async () => {
    const w = await watchdogWorld((tabId) => tabStore.removeTab(tabId))
    expect(w.spawned).toEqual([])
    expect(w.registry.get('HormesisWorkspace PM')?.paneId).toBe(w.resumedPane)
  })
})

describe('192: the pane store stamps role claims DURABLY (verifier r2: close, then restart, before any sweep)', () => {
  const ROOT = '01a0cc64-943b-7d70-ab40-b2622a457f14'

  it('a claim made on a Codex pane is on disk with its conversation; after close + restart the watchdog finds the living runner', async () => {
    const { RoleRegistry } = await vi.importActual<typeof import('./agent-roles')>('./agent-roles')
    const { conversationRoster } = await import('./role-watchdog-host')
    const { pickVacancies, newWatchdogState, WATCHDOG_DEFAULTS } = await import('./role-watchdog')
    const { mkdtempSync, readFileSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const file = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-192-durable-'))), 'roles.json')
    realRoles.current = new RoleRegistry(file)
    tabStore.init() // installs the claim-time conversation source, as at boot
    const pm = tabStore.addTab({ sessionId: 'pty-pm', domainId: 'hw', cwd: '/repo', title: 'PM', paneKind: 'codex', codexSessionId: ROOT })
    const pmPane = (pm.tree as { id: string }).id
    const registry = realRoles.current as InstanceType<typeof RoleRegistry>
    registry.claim({ role: 'HormesisWorkspace PM', paneId: pmPane, sessionId: 'pty-pm', holder: 'Ravi F.' }, () => false)
    tabStore.removeTab(pm.id) // closed before any watchdog sweep
    // Restart: only the file survives. No pane-store memory, a fresh registry.
    expect(JSON.parse(readFileSync(file, 'utf8')).claims[0].conversation).toEqual({ provider: 'codex', root: ROOT })
    const reloaded = new RoleRegistry(file)
    const survivors = [{ paneId: 'p-leo', sessionId: 's-leo', name: 'Lev F.', conversation: { provider: 'codex' as const, root: ROOT } }]
    const rows = conversationRoster(reloaded, [], survivors, { info: () => {}, warn: () => {} }, () => null)
    const later = pickVacancies(rows, pickVacancies(rows, newWatchdogState(), 0).state, WATCHDOG_DEFAULTS.graceMs + 60_000)
    expect(later.vacancies).toEqual([])
    expect(reloaded.get('HormesisWorkspace PM')?.paneId).toBe('p-leo')
  })

  it('a conversation the pane learns AFTER the claim (Codex post-spawn detection) is stamped on disk as it is recorded', async () => {
    const { RoleRegistry } = await vi.importActual<typeof import('./agent-roles')>('./agent-roles')
    const { mkdtempSync, readFileSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const file = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-192-late-'))), 'roles.json')
    realRoles.current = new RoleRegistry(file)
    tabStore.init()
    const tab = tabStore.addTab({ sessionId: 'pty-cx', domainId: 'hw', cwd: '/repo', title: 'PM', paneKind: 'codex' })
    const paneId = (tab.tree as { id: string }).id
    const registry = realRoles.current as InstanceType<typeof RoleRegistry>
    registry.claim({ role: 'PM', paneId, sessionId: 'pty-cx', holder: 'Ravi F.' }, () => false)
    expect(registry.get('PM')?.conversation ?? null).toBeNull()
    tabStore.setLeafCodexSessionId(tab.id, paneId, ROOT, `/sessions/rollout-${ROOT}.jsonl`)
    expect(JSON.parse(readFileSync(file, 'utf8')).claims[0].conversation).toEqual({ provider: 'codex', root: ROOT })
  })
})


describe('265: after a restart, agents that were working come back live', () => {
  // The 19:01 boot (30 Sep): 4 human-priority agents started, and Elena (verifying 262), Hana (rebasing 260) and
  // Alex (258 r3b) — mid-turn at quit — were archived at restore ("restore-archived … unstaged-work").
  it('a pane stamped working / turn-cut / running a graph node / delegated by a restored lead starts live after the leads; an idle one still sleeps', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 60, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const lead = claudeTab({ sessionId: 'lead', title: 'Lena T.', claudeSessionId: 'conv-lead', domainId: 'hw' })
      tabStore.setTabGroup(lead.tab.id, 'Lead')
      Object.assign(tabStore.get(lead.tab.id)!, { lastInteractionAt: Date.now() - 60_000, interactionCount: 40 })
      const elena = claudeTab({ sessionId: 'elena', title: 'Elena P.', claudeSessionId: 'conv-elena', domainId: 'hw' })
      const hana = claudeTab({ sessionId: 'hana', title: 'Hana I.', claudeSessionId: 'conv-hana', domainId: 'hw' })
      const alex = claudeTab({ sessionId: 'alex', title: 'Alex F.', claudeSessionId: 'conv-alex', domainId: 'hw' })
      const delegated = claudeTab({ sessionId: 'deleg', title: 'Tom R.', claudeSessionId: 'conv-deleg', domainId: 'hw' })
      const idle = claudeTab({ sessionId: 'idle', title: 'Idle', claudeSessionId: 'conv-idle', domainId: 'hw' })
      tabStore.setRestoreSignals({
        needsYou: new Set(), graphOpen: new Set([alex.paneId]), graphRunning: new Set([alex.paneId]),
        workingAtQuit: new Set([elena.paneId]), turnCut: new Set([hana.paneId]),
        delegatedBy: new Map([[delegated.paneId, [lead.paneId]]]), quitAt: Date.now() - 30_000,
      })
      spawnOpts.length = 0
      restorePreviouslyLive()
      // Staggered: never more PTY spawns in flight than the scheduler's cap before anything settles.
      expect(startup.startupScheduler().inFlightIds().length).toBeLessThanOrEqual(startup.STARTUP_CAPS.pty)
      startup.drainStartupScheduler()
      for (const t of [elena, hana, alex, delegated]) {
        const leaf = leafOf(t.tab.id)
        expect(leaf.archived, t.tab.title).toBeUndefined()
        expect(this_suspended(leaf), t.tab.title).toBe(false)
        expect(fired, t.tab.title).toContain(leaf.sessionId)
      }
      // After the leads: the lead's resume fired before any mid-work agent's.
      expect(fired.indexOf(leafOf(lead.tab.id).sessionId)).toBeLessThan(fired.indexOf(leafOf(hana.tab.id).sessionId))
      expect(leafOf(idle.tab.id).archived).toBeUndefined()
      expect(this_suspended(leafOf(idle.tab.id))).toBe(true)
    } finally { perf.mockRestore() }
  })

  it('within the budget: past it a mid-work agent restores asleep — never archived', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 2, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const w = Array.from({ length: 4 }, (_, i) => claudeTab({ sessionId: `w${i}`, title: `W${i}`, claudeSessionId: `conv-w${i}`, domainId: 'hw' }))
      tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), workingAtQuit: new Set(w.map(t => t.paneId)) })
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      const live = w.filter(t => !leafOf(t.tab.id).archived && !this_suspended(leafOf(t.tab.id)))
      expect(live).toHaveLength(2)
      expect(w.filter(t => leafOf(t.tab.id).archived)).toHaveLength(0)
    } finally { perf.mockRestore() }
  })
})

describe('265 r3: delegation unchecked (timeout) at restore', () => {
  it('the delegate restores asleep: not archived, not live; a pane without evidence sleeps too (437)', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 60, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const lead = claudeTab({ sessionId: 'lead', title: 'Lena T.', claudeSessionId: 'conv-lead', domainId: 'hw' })
      tabStore.setTabGroup(lead.tab.id, 'Lead')
      Object.assign(tabStore.get(lead.tab.id)!, { lastInteractionAt: Date.now() - 60_000, interactionCount: 40 })
      const delegate = claudeTab({ sessionId: 'deleg', title: 'Elena P.', claudeSessionId: 'conv-deleg', domainId: 'hw' })
      const idle = claudeTab({ sessionId: 'idle', title: 'Idle', claudeSessionId: 'conv-idle', domainId: 'hw' })
      tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), delegatedBy: new Map([[delegate.paneId, [lead.paneId]]]), uncheckedDelegates: new Map([[delegate.paneId, 'delegation unchecked (transcript unreadable)']]) })
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      const leaf = leafOf(delegate.tab.id)
      expect(leaf.archived).toBeUndefined()
      expect(this_suspended(leaf)).toBe(true)
      expect(fired).not.toContain(leaf.sessionId)
      expect(leafOf(idle.tab.id).archived).toBeUndefined()
      expect(this_suspended(leafOf(idle.tab.id))).toBe(true)
    } finally { perf.mockRestore() }
  })
})


/**
 * 308 (the agent, 3 Oct): A) while a spawn waits, idle agents (no output for 30 min, no hard keeps) are put to sleep to
 * admit it, as the PTY-pressure tier does; B) selecting or opening a held pane from its map card is a human reveal.
 */
describe('308 A: a waiting spawn reclaims idle agents under its own demand', () => {
  const MIN = 60_000
  const now = Date.now()
  const rows = [
    { sessionId: 'pty-quiet', kind: 'claude', visible: false, lastVisibleAt: 1, lastOutputAt: now - 31 * MIN, busy: false, suspended: false },
    { sessionId: 'pty-owes', kind: 'claude', visible: false, lastVisibleAt: 2, lastOutputAt: now - 90 * MIN, busy: false, suspended: false },
    { sessionId: 'pty-fresh', kind: 'claude', visible: false, lastVisibleAt: 3, lastOutputAt: now - 2 * MIN, busy: false, suspended: false },
  ]
  async function atBudget(fn: () => Promise<void>, idleSuspendMinutes = 60) {
    const settings = await import('./settings')
    const { ptyManager } = await import('./pty-manager')
    // The background floor is an hour here, so the waiter's own floor is what admits pty-quiet.
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 3, idleSuspendMinutes, scrollbackMB: 16 })
    const pm = ptyManager as unknown as Record<string, unknown>
    pm.getSuspensionSnapshot = () => rows
    pm.getSuspensionCounts = () => ({ liveAgents: 3, suspendedAgents: 0 })
    for (const r of rows) { const f = tabStore.findPaneBySessionId(r.sessionId); const tab = f && tabStore.get(f.tabId); if (tab) tab.lastInteractionAt = 0 }
    tabStore.setObligationSource(async () => new Map([['pty-quiet', []], ['pty-owes', ['unanswered-handoff: review 9f3a']], ['pty-fresh', []]]))
    try { await fn() } finally { perf.mockRestore(); tabStore.setObligationSource(null); delete pm.getSuspensionSnapshot; delete pm.getSuspensionCounts }
  }

  it('offers every agent idle 10 min (548) that owes nothing — never one that owes, never one that just answered — under the budget rules', async () => {
    for (const r of rows) claudeTab({ sessionId: r.sessionId, title: r.sessionId })
    const calls: Array<[string[], Record<string, unknown>]> = []
    tabStore.setSuspensionArchiver(async (ids, opts) => { calls.push([ids, opts as Record<string, unknown>]); return { archived: 0 } })
    await atBudget(async () => { await budgetReclaimer.fn!({ human: 0, spawn: 1 } as never) })
    // 669 (PM ruling 20 Nov): the slot floor is 5 min (548: 10).
    expect(calls).toEqual([[['pty-quiet'], { floorMs: 5 * MIN, want: 1, demand: 'spawn', reclaim: true }]])
  })

  describe('548: the obligation gather runs only when a pass can act', () => {
    const counted = () => { const source = vi.fn(async () => new Map<string, string[]>()); tabStore.setObligationSource(source); return source }
    const swept = async (idle: number) => {
      let source = counted()
      await atBudget(async () => { source = counted(); await tabStore.suspensionSweep(); await tabStore.suspensionSweep() }, idle)
      return source.mock.calls.length
    }
    it('nothing queued, nobody past the idle timer: none', async () => {
      expect(await swept(120)).toBe(0)
    })
    it('nothing queued, a pane past the timer: once in five minutes, not each sweep', async () => {
      expect(await swept(60)).toBe(1)
    })
    it('anything queued: every pass', async () => {
      // 724b: a pass that offered nobody, or was held for no progress, is not re-read for a while: this one has a pane
      // to offer and frees it each time.
      for (const r of rows) claudeTab({ sessionId: r.sessionId, title: r.sessionId })
      tabStore.setSuspensionArchiver(async () => ({ archived: 1 }))
      let calls = 0
      await atBudget(async () => {
        const source = counted()
        await budgetReclaimer.fn!({ human: 0, spawn: 1, background: 0 } as never)
        await budgetReclaimer.fn!({ human: 0, spawn: 1, background: 0 } as never)
        calls = source.mock.calls.length
      }, 120)
      expect(calls).toBe(2)
    })
  })

  it('548: queued wakes reclaim for every waiter, at the 10 min floor, under the slot rules', async () => {
    for (const r of rows) claudeTab({ sessionId: r.sessionId, title: r.sessionId })
    const calls: Array<Record<string, unknown>> = []
    tabStore.setSuspensionArchiver(async (_ids, opts) => { calls.push(opts as Record<string, unknown>); return { archived: 0 } })
    await atBudget(async () => { await budgetReclaimer.fn!({ human: 0, spawn: 0, background: 4 } as never) })
    expect(calls).toEqual([{ floorMs: 5 * MIN, want: 1, demand: 'queued', reclaim: true }]) // 669: 5 min (548: 10)
  })

  it('a human waiting still reclaims under human demand (191); with nobody waiting the background offers nothing under its hour floor', async () => {
    for (const r of rows) claudeTab({ sessionId: r.sessionId, title: r.sessionId })
    const demands: unknown[] = []
    tabStore.setSuspensionArchiver(async (_ids, opts) => { demands.push((opts as { demand?: string }).demand); return { archived: 0 } })
    await atBudget(async () => { await budgetReclaimer.fn!({ human: 1, spawn: 1 } as never) })
    await atBudget(async () => { await budgetReclaimer.fn!({ human: 0, spawn: 0 } as never) })
    expect(demands).toEqual(['human'])
  })
})

describe('308 B: selecting or opening a held pane is a human reveal', () => {
  /** Four agents working at quit restore live behind the startup scheduler (two in flight, two still queued). */
  async function restoreQueue() {
    const settings = await import('./settings')
    const session = vi.spyOn(settings, 'getSessionStateSync').mockReturnValue({ lastFocusedDomainId: 'focus' })
    const focused = claudeTab({ sessionId: 'pty-focus', domainId: 'focus', title: 'Orchestrator' })
    const workers = Array.from({ length: 4 }, (_, i) => claudeTab({ sessionId: `pty-w${i}`, domainId: 'birdbite', title: `BirdBite ${i}` }))
    tabStore.setActiveTab('focus', focused.tab.id, 'restore')
    tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), workingAtQuit: new Set(workers.map(w => w.paneId)) })
    restorePreviouslyLive()
    session.mockRestore()
    const queued = workers.filter(w => tabStore.listRestoringPaneIds().includes(w.paneId))
    expect(queued.length).toBeGreaterThan(0)
    return { focused, queued }
  }
  const startedAs = (paneId: string) => {
    const sid = leafOf(tabStore.findPaneById(paneId)!.tabId).sessionId
    return firedOrigin.filter(f => f.startsWith(`${sid}:`)).map(f => f.split(':')[1])
  }

  it('its map card (revealPane) starts a restore-queued pane now, as origin=human', async () => {
    const { queued } = await restoreQueue()
    const target = queued[queued.length - 1]
    expect(tabStore.revealPane(target.paneId)).toEqual({ ok: true, action: 'restore' })
    expect(tabStore.listRestoringPaneIds()).not.toContain(target.paneId)
    expect(startedAs(target.paneId)).toEqual(['human'])
  })

  it('a click on its tab is a human reveal too; an agent activating the tab is not', async () => {
    const { queued } = await restoreQueue()
    const [clicked, byAgent] = queued.length >= 2 ? queued : [queued[0], undefined]
    tabStore.setActiveTab('birdbite', clicked.tab.id)
    expect(startedAs(clicked.paneId)).toEqual(['human'])
    if (byAgent) {
      tabStore.setActiveTab('birdbite', byAgent.tab.id, 'agent')
      expect(startedAs(byAgent.paneId)).toEqual(['background'])
    }
  })

  it('a live pane the budget holds (or suspended until shown) is asked for as a human waiter', () => {
    const { paneId } = claudeTab({ sessionId: 'pty-held' })
    expect(tabStore.revealPane(paneId)).toEqual({ ok: true, action: 'queued' })
    expect(humanRevealed).toEqual(['pty-held'])
    expect(tabStore.revealPane('nope')).toMatchObject({ ok: false })
  })
})

/**
 * 437 (PM re-ruling, 16 Oct): A RESTART NEVER ARCHIVES. Before, every resumable agent pane outside a short live/asleep
 * list was archived at restore (an old delegation, a DELIVERED turn or a 400 ms signals miss cost five lane workers
 * their place). The invariant, over a fleet of every kind: the archived set is identical before and after a quit/boot
 * round trip, and every other agent pane comes back live or asleep, resuming its own conversation.
 */
describe('437: a restart never archives', () => {
  type Fleet = Record<string, { tabId: string; paneId: string }>
  function fleetOfEveryKind(): Fleet {
    const now = Date.now()
    const f: Fleet = {}
    const add = (key: string, opts: Parameters<typeof claudeTab>[0], meta: Record<string, unknown> = {}) => {
      const t = claudeTab(opts)
      Object.assign(tabStore.get(t.tab.id)!, meta)
      f[key] = { tabId: t.tab.id, paneId: t.paneId }
    }
    add('lead', { sessionId: 'k-lead', title: 'Lena T.', claudeSessionId: 'conv-k-lead', domainId: 'hw' }, { lastInteractionAt: now - 60_000, interactionCount: 40 })
    tabStore.setTabGroup(f.lead.tabId, 'Lead')
    add('idleWorker', { sessionId: 'k-idle', title: 'Idle W.', claudeSessionId: 'conv-k-idle', domainId: 'hw' }, { lastInteractionAt: now - 5 * 24 * 3_600_000 })
    add('deliveredWorker', { sessionId: 'k-deliv', title: 'Grace O.', claudeSessionId: 'conv-k-deliv', domainId: 'hw' }, { lastInteractionAt: now - 3 * 3_600_000 })
    add('oldDelegation', { sessionId: 'k-old', title: 'Leo K.', claudeSessionId: 'conv-k-old', domainId: 'hw' }, { lastInteractionAt: now - 22 * 3_600_000 })
    add('graphNode', { sessionId: 'k-graph', title: 'audit · nightly', claudeSessionId: 'conv-k-graph', domainId: 'hw' }, { lastInteractionAt: now - 10 * 3_600_000 })
    const codex = tabStore.addTab({ sessionId: 'k-codex', domainId: 'hw', cwd: '/proj', title: 'Sara L.', paneKind: 'codex', codexSessionId: '01a139f6-5938-7b23-91ff-f47db0904d66' } as never)
    Object.assign(tabStore.get(codex.id)!, { lastInteractionAt: now - 4 * 3_600_000 })
    f.codex = { tabId: codex.id, paneId: (codex.tree as { id: string }).id }
    add('humanArchived', { sessionId: 'k-manual', title: 'Put away', claudeSessionId: 'conv-k-manual', domainId: 'hw' })
    tabStore.archiveLeaf(f.humanArchived.tabId, f.humanArchived.paneId, 'manual')
    add('gcArchived', { sessionId: 'k-gc', title: 'GC idle', claudeSessionId: 'conv-k-gc', domainId: 'hw' })
    tabStore.archiveLeaf(f.gcArchived.tabId, f.gcArchived.paneId, 'idle')
    return f
  }
  const archivedSet = (f: Fleet) => Object.entries(f).filter(([, p]) => leafOf(p.tabId).archived)
    .map(([k, p]) => `${k}:${leafOf(p.tabId).archived!.reason}`).sort()
  /** Every pane not archived came back live (its resume fired) or asleep (a PTY suspended until shown). */
  const liveOrAsleep = (f: Fleet) => Object.entries(f).filter(([, p]) => !leafOf(p.tabId).archived)
    .filter(([, p]) => { const l = leafOf(p.tabId); return !(fired.includes(l.sessionId) || this_suspended(l)) }).map(([k]) => k)

  async function roundTrip(opts: { budget: number; ptyMax?: number; signals?: 'timed-out' | 'read' }) {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: opts.budget, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      if (opts.ptyMax !== undefined) ptyMax = opts.ptyMax
      const f = fleetOfEveryKind()
      // 'timed-out': the 400 ms read lost the race, so index.ts sets no signals at all (the default).
      if (opts.signals !== 'timed-out') {
        tabStore.setRestoreSignals({
          needsYou: new Set([f.deliveredWorker.paneId, f.oldDelegation.paneId]), graphOpen: new Set([f.graphNode.paneId]),
          // The old delegation is past the 6 h window and the delivered worker's turn was a DELIVERED: neither is here.
          delegatedBy: new Map(), quitAt: Date.now() - 30_000,
        })
      }
      const before = archivedSet(f)
      for (let boot = 0; boot < 2; boot++) {
        restorePreviouslyLive()
        startup.drainStartupScheduler()
        expect(archivedSet(f), `boot ${boot + 1}`).toEqual(before)
        expect(liveOrAsleep(f), `boot ${boot + 1}`).toEqual([])
      }
      expect(before).toEqual(['gcArchived:idle', 'humanArchived:manual'])
      expect(tabStore.takeRestoreArchivedPaneIds()).toEqual([])
    } finally { perf.mockRestore() }
  }

  it('signals read in time: the archived set is identical before and after, every other pane live or asleep', () => roundTrip({ budget: 60 }))
  it('the 400 ms signals read timed out: still nothing archived', () => roundTrip({ budget: 60, signals: 'timed-out' }))
  it('the live-agent budget is full and PTYs are scarce: the cap holds live starts only, nothing archived', async () => {
    await roundTrip({ budget: 1, ptyMax: 4 })
    // At most the one live start the budget allows; the rest asleep.
    expect(firedOrigin.length).toBeLessThanOrEqual(2)
  })
  it('a budget of 0 (the shipped default) never archives either', () => roundTrip({ budget: 0 }))
})

describe('437: the one-time repair puts restore archives back to asleep', () => {
  it('r2: clearRestoreArchives clears only `startup` stamps (never suspend, manual, idle, retire or rotated); restore then brings them back asleep, nothing started', async () => {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 60, idleSuspendMinutes: 0, scrollbackMB: 16 })
    try {
      const mk = (k: string, reason: 'startup' | 'suspend' | 'manual' | 'idle' | 'retire') => {
        const t = claudeTab({ sessionId: `r-${k}`, title: k, claudeSessionId: `conv-r-${k}`, domainId: 'hw' })
        tabStore.archiveLeaf(t.tab.id, t.paneId, reason)
        return t
      }
      const startupA = mk('startup', 'startup'); const suspendA = mk('suspend', 'suspend'); const manual = mk('manual', 'manual')
      const idle = mk('idle', 'idle'); const retired = mk('retire', 'retire'); const rotated = mk('rotated', 'suspend')
      tabStore.markRotated(rotated.paneId, startupA.paneId)
      const listed = tabStore.listArchivedForRepair().map(a => `${a.reason}${a.rotated ? '/rotated' : ''}`).sort()
      expect(listed).toEqual(['idle', 'manual', 'retire', 'startup', 'suspend', 'suspend/rotated'])
      const all = [startupA, suspendA, manual, idle, retired, rotated].map(t => t.paneId)
      expect(tabStore.clearRestoreArchives(all)).toBe(1)
      expect(leafOf(startupA.tab.id).archived).toBeUndefined()
      expect([suspendA, manual, idle, retired, rotated].every(t => !!leafOf(t.tab.id).archived)).toBe(true)
      spawnOpts.length = 0
      restorePreviouslyLive()
      startup.drainStartupScheduler()
      expect(asleepNoTerminal(startupA.paneId)).toBe(true)
      expect(fired).not.toContain(leafOf(startupA.tab.id).sessionId)
    } finally { perf.mockRestore() }
  })
})

/**
 * 437 r2 (PM): no terminal per sleeping pane at boot. lazyBoot used ARCHIVE as its no-terminal state; that conflation
 * was the bug. Asleep is now its own state: no PTY until a click or a message wakes it, listed asleep, never archived.
 */
describe('437 r2: asleep without a terminal', () => {
  async function bootFleet() {
    const settings = await import('./settings')
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 60, idleSuspendMinutes: 0, scrollbackMB: 16 })
    const lead = claudeTab({ sessionId: 'a-lead', title: 'Lena T.', claudeSessionId: 'conv-a-lead', domainId: 'hw' })
    tabStore.setTabGroup(lead.tab.id, 'Lead')
    Object.assign(tabStore.get(lead.tab.id)!, { lastInteractionAt: Date.now() - 60_000, interactionCount: 40 })
    const workers = Array.from({ length: 5 }, (_, i) => claudeTab({ sessionId: `a-w${i}`, title: `W${i}`, claudeSessionId: `conv-a-w${i}`, domainId: 'hw' }))
    spawnOpts.length = 0
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    perf.mockRestore()
    return { lead, workers }
  }

  it('a boot opens terminals only for live starts: every spawned agent pane started, every other pane asleep with no PTY', async () => {
    const { lead, workers } = await bootFleet()
    const spawnedAgents = spawnOpts.filter(o => o.kind !== 'shell').map(o => String(o.journalKey))
    expect(spawnedAgents.sort()).toEqual(startedPaneIds().sort())
    expect(startedPaneIds()).toEqual([lead.paneId])
    for (const w of workers) {
      expect(leafOf(w.tab.id).archived).toBeUndefined()
      expect(asleepNoTerminal(w.paneId)).toBe(true)
    }
    expect(suspendedMarks).toEqual([])
  })

  it('a reveal (map card, tab click, pane focus) wakes an asleep pane as the human: PTY opened and its resume fired', async () => {
    const { workers } = await bootFleet()
    expect(tabStore.revealPane(workers[0].paneId)).toEqual({ ok: true, action: 'restore' })
    tabStore.setActiveTab('hw', workers[1].tab.id)
    tabStore.setActivePane(workers[2].tab.id, workers[2].paneId)
    for (const w of workers.slice(0, 3)) {
      const leaf = leafOf(w.tab.id)
      expect(leaf.restoring).toBeUndefined()
      expect(firedOrigin).toContain(`${leaf.sessionId}:human`)
    }
    expect(asleepNoTerminal(workers[3].paneId)).toBe(true)
  })

  it('a message to its old session id wakes it (the archived-waker path): new PTY, resume fired, its new id handed back', async () => {
    const { workers } = await bootFleet()
    const old = leafOf(workers[3].tab.id).sessionId
    const live = archivedWaker.fn!(old)
    expect(live).toBeTruthy()
    expect(live).not.toBe(old)
    expect(leafOf(workers[3].tab.id).sessionId).toBe(live)
    expect(firedOrigin).toContain(`${live}:background`)
    expect(archivedWaker.fn!(live!)).toBeNull()
  })

  it('the archive GC never archives an asleep pane (there is no terminal to free); the human still can', async () => {
    const { workers } = await bootFleet()
    expect(tabStore.archiveLeaf(workers[0].tab.id, workers[0].paneId, 'idle')).toMatchObject({ ok: false })
    expect(asleepNoTerminal(workers[0].paneId)).toBe(true)
    expect(tabStore.archiveLeaf(workers[1].tab.id, workers[1].paneId, 'manual')).toMatchObject({ ok: true })
    expect(leafOf(workers[1].tab.id)).toMatchObject({ archived: { reason: 'manual' } })
    expect(leafOf(workers[1].tab.id).restoring).toBeUndefined()
    expect(tabStore.listRestoringPaneIds()).not.toContain(workers[1].paneId)
  })
})


describe('466: archived transcript is restored before every tab-store resume route', () => {
  for (const route of ['unarchive', 'Model…', 'relaunchOnAccount', 'restart', 'retry', 'restart re-attach', 'Resume… shell'] as const) {
    it(`${route}: PTY receives the same session and byte-identical transcript`, async () => {
      const fs = await import('fs'), { join } = await import('path'), { tmpdir } = await import('os')
      const core = await import('./transcript-archive/core')
      const real = await vi.importActual<typeof import('./claude-discovery')>('./claude-discovery')
      const root = trackTempDir(fs.mkdtempSync(join(tmpdir(), 'hw-466-route-')))
      const dir = join(root, '-proj'), path = join(dir, `${CONV}.jsonl`)
      fs.mkdirSync(dir); const bytes = Buffer.from('{"cwd":"/proj","text":"retained conversation"}\n'.repeat(100))
      fs.writeFileSync(path, bytes); fs.utimesSync(path, 1, 1)
      const [candidate] = await core.planArchive([root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
      await core.archiveFile(candidate, () => true)
      expect(fs.existsSync(path)).toBe(false)
      diskResume = (cwd, id) => real.ensureSessionResumableFromCwd(cwd, id, root)
      const { tab, paneId } = route === 'Resume… shell' ? (() => { const tab = tabStore.addTab({ sessionId: 'pty-shell', domainId: 'd', cwd: '/proj', title: 'Shell', paneKind: 'shell' }); return { tab, paneId: leaves(tab.tree)[0].id } })() : claudeTab()
      if (route === 'unarchive') { tabStore.archiveLeaf(tab.id, paneId, 'manual'); tabStore.unarchiveLeaf(tab.id, paneId) }
      else if (route === 'Model…' || route === 'relaunchOnAccount') tabStore.relaunchOnAccount(tab.id, paneId, 'acct_default_claude', { dormant: false, ...(route === 'Model…' ? { model: 'claude-fable-5-1' } : {}) })
      else if (route === 'Resume… shell') tabStore.resumeConversationInShellPane(tab.id, paneId, { sessionId: CONV, title: 'Conversation', accountProfileId: 'acct_default_claude' })
      else if (route === 'restart') tabStore.restartLeaf(tab.id, paneId)
      else if (route === 'retry') tabStore.respawnLeaf(tab.id, paneId)
      else { restorePreviouslyLive(); startup.drainStartupScheduler(); tabStore.revealPane(paneId) }
      expect(spawnOpts.at(-1)?.autoCommand).toBe(`claude --resume ${CONV}${route === 'Model…' ? ' --model claude-fable-5-1' : ''}`)
      expect(fs.readFileSync(path)).toEqual(bytes)
      expect(leafOf(tab.id).claudeSessionId).toBe(CONV)
    })
  }
})

it('466: a closed former lead or consultant remains in durable transcript protection after restart', async () => {
  const { RoleRegistry } = await vi.importActual<typeof import('./agent-roles')>('./agent-roles')
  const { mkdtempSync } = await import('fs'), { tmpdir } = await import('os'), { join } = await import('path')
  const file = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-466-history-'))), 'roles.json')
  realRoles.current = new RoleRegistry(file)
  for (const role of ['Lead', 'Fable consultant']) {
    const root = `closed-${role}`
    const { tab, paneId } = claudeTab({ claudeSessionId: root, sessionId: root })
    tabStore.setAgentIdentity(paneId, { name: 'Former specialist', role, source: 'user' })
    tabStore.setAgentIdentity(paneId, { name: 'Now worker', role: 'Agent', source: 'user' })
    tabStore.removeTab(tab.id)
    expect(new RoleRegistry(file).transcriptMayArchive(root)).toBe(false)
  }
  expect(new RoleRegistry(file).transcriptMayArchive('unknown-history')).toBe(false)
})


describe('538: only quit-time live panes can auto-restore', () => {
  it('old engagement and graph records cannot revive an asleep pane; its conversation remains wakeable', () => {
    const old = claudeTab({ sessionId: 'old-538', title: 'Finished reviewer', claudeSessionId: 'conv-old-538', domainId: 'hw' })
    Object.assign(tabStore.get(old.tab.id)!, { lastInteractionAt: Date.now(), interactionCount: 100 })
    tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), graphRunning: new Set([old.paneId]), liveAtQuit: new Set() })
    restorePreviouslyLive()
    startup.drainStartupScheduler()
    expect(this_suspended(leafOf(old.tab.id))).toBe(true)
    expect(leafOf(old.tab.id).claudeSessionId).toBe('conv-old-538')
    expect(leafOf(old.tab.id).archived).toBeUndefined()
    expect(tabStore.wakeAsleep(old.paneId, 'human')).toBeTruthy()
  })
})

/** Legacy restore fixtures represent a quit with all their active panes live. */
function restorePreviouslyLive(): number {
  const signals = tabStore.getRestoreSignals()
  if (signals.liveAtQuit === undefined) tabStore.setRestoreSignals({ ...signals,
    liveAtQuit: new Set(tabStore.list().flatMap(tab => leaves(tab.tree).filter(p => !p.archived).map(p => p.id))),
  })
  return tabStore.restoreLeafSessions()
}

it('538: missing quit evidence keeps a focused-looking pane asleep, while a recorded working pane resumes its own conversation', () => {
  const old = claudeTab({ sessionId: 'old-538', title: 'Old lead', claudeSessionId: 'conv-old-538', domainId: 'hw' })
  Object.assign(tabStore.get(old.tab.id)!, { lastInteractionAt: Date.now(), interactionCount: 100 })
  tabStore.restoreLeafSessions()
  startup.drainStartupScheduler()
  expect(this_suspended(leafOf(old.tab.id))).toBe(true)
  const working = claudeTab({ sessionId: 'working-538', title: 'Working', claudeSessionId: 'conv-working-538', domainId: 'hw' })
  tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), liveAtQuit: new Set([working.paneId]), workingAtQuit: new Set([working.paneId]) })
  tabStore.restoreLeafSessions()
  startup.drainStartupScheduler()
  expect(this_suspended(leafOf(old.tab.id))).toBe(true)
  expect(this_suspended(leafOf(working.tab.id))).toBe(false)
  expect(spawnOpts.some(p => String(p.autoCommand).includes('conv-working-538'))).toBe(true)
})

describe('653 · critical memory: the sweep offers idle panes on screen, and the mutation re-reads memory', () => {
  const CRIT = [{ signal: 'pressure-critical' as const, detail: 'kernel memory pressure is critical' }]

  it('archiveLeaf: an automatic suspend of the focused tab is refused unless it is the critical rule AND memory is critical now', async () => {
    const mb = await import('./memory-budget')
    const { tab, paneId } = claudeTab()
    const focus = vi.spyOn(tabStore, 'getLandingTabs').mockReturnValue({ focusedTabId: tab.id, projectActiveTabIds: new Set() })
    try {
      // The flag alone is not enough: memory is not critical (a plan made in the window, acted after it).
      expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend', false, { memoryCritical: true })).toMatchObject({ ok: false })
      mb.setAgentAdmissionHold(CRIT)
      // Critical, but not the critical rule's call: every other automatic archive is refused as before.
      expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend')).toMatchObject({ ok: false })
      expect(tabStore.archiveLeaf(tab.id, paneId, 'idle', false, { memoryCritical: true })).toMatchObject({ ok: false })
      expect(released).toEqual([])
      expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend', false, { memoryCritical: true })).toEqual({ ok: true })
      expect(released).toEqual(['pty-live'])
      expect(leafOf(tab.id).archived).toMatchObject({ reason: 'suspend' })
    } finally { focus.mockRestore(); mb.setAgentAdmissionHold([]) }
  })

  it('the critical rule still never costs a waiting message', async () => {
    const mb = await import('./memory-budget')
    const { tab, paneId } = claudeTab()
    inboxPending.set('pty-live', 1)
    mb.setAgentAdmissionHold(CRIT)
    try {
      expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend', false, { memoryCritical: true })).toMatchObject({ ok: false, error: expect.stringContaining('not yet delivered') })
      expect(released).toEqual([])
    } finally { inboxPending.delete('pty-live'); mb.setAgentAdmissionHold([]) }
  })

  it('plain red offers only panes off screen; critical offers those on screen after them, the focused pane last, and tells the archiver why', async () => {
    const mb = await import('./memory-budget')
    const settings = await import('./settings')
    const { ptyManager } = await import('./pty-manager')
    const rows = [
      { sessionId: 'pty-a', kind: 'claude', visible: true, lastVisibleAt: 1, lastOutputAt: 0, busy: false, suspended: false },
      { sessionId: 'pty-b', kind: 'claude', visible: false, lastVisibleAt: 2, lastOutputAt: 0, busy: false, suspended: false },
      { sessionId: 'pty-c', kind: 'claude', visible: true, lastVisibleAt: 3, lastOutputAt: 0, busy: false, suspended: false },
    ]
    const tabs = rows.map((r) => claudeTab({ sessionId: r.sessionId, title: r.sessionId }))
    for (const t of tabs) tabStore.get(t.tab.id)!.lastInteractionAt = 0
    const calls: Array<[string[], Record<string, unknown>]> = []
    tabStore.setSuspensionArchiver(async (ids, opts) => { calls.push([ids, opts]); return { archived: 0 } })
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 30, idleSuspendMinutes: 0, scrollbackMB: 16 })
    // The human is in pty-a: its tab is the focused one (a one-pane tab: its active pane).
    const focus = vi.spyOn(tabStore, 'getLandingTabs').mockReturnValue({ focusedTabId: tabs[0].tab.id, projectActiveTabIds: new Set() })
    const pm = ptyManager as unknown as Record<string, unknown>
    pm.getSuspensionSnapshot = () => rows
    pm.getSuspensionCounts = () => ({ liveAgents: 3, suspendedAgents: 0 })
    tabStore.setObligationSource(async () => new Map(rows.map((r) => [r.sessionId, [] as string[]])))
    try {
      mb.setMemoryBudgetTarget(1)
      await tabStore.suspensionSweep()
      expect(calls[0]?.[0]).toEqual(['pty-b'])
      expect(calls[0]?.[1]).toMatchObject({ memoryRed: true, reclaim: true })
      expect(calls[0]?.[1]).not.toHaveProperty('memoryCritical')
      mb.setAgentAdmissionHold(CRIT)
      await tabStore.suspensionSweep()
      expect(calls[1]?.[0]).toEqual(['pty-b', 'pty-c', 'pty-a'])
      expect(calls[1]?.[1]).toMatchObject({ memoryRed: true, reclaim: true, want: 2, memoryCritical: 'kernel memory pressure is critical' })
    } finally {
      perf.mockRestore(); focus.mockRestore(); tabStore.setObligationSource(null); tabStore.setSuspensionArchiver(null)
      delete pm.getSuspensionSnapshot; delete pm.getSuspensionCounts
      mb.setMemoryBudgetTarget(null); mb.setAgentAdmissionHold([])
    }
  })
})

describe('669 · rule 7: a pane queued for a slot at quit starts as slots allow after the restart, ahead of idle panes', () => {
  // Founder's app, 20 Nov 10:40Z (Chief of Staff): agents QUEUED for a slot before the 342 restart came back ASLEEP with
  // 12 of 30 live; the quit stamp counted them suspended (a deferred launch), so no restore reason ever started them.
  it('RED on 7486fe00: queued at quit is opened by the startup queue with its own conversation; a plain idle pane stays asleep', () => {
    const queued = claudeTab({ sessionId: 'queued-669', title: 'Builder (queued)', claudeSessionId: 'conv-queued-669', domainId: 'hw' })
    const idle = claudeTab({ sessionId: 'idle-669', title: 'Idle reviewer', claudeSessionId: 'conv-idle-669', domainId: 'hw' })
    tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), liveAtQuit: new Set([idle.paneId]), queuedAtQuit: new Set([queued.paneId]) })
    tabStore.restoreLeafSessions()
    startup.drainStartupScheduler()
    expect(this_suspended(leafOf(queued.tab.id))).toBe(false)
    expect(spawnOpts.some(p => String(p.autoCommand).includes('conv-queued-669'))).toBe(true)
    expect(fired).toContain(leafOf(queued.tab.id).sessionId)
    expect(this_suspended(leafOf(idle.tab.id))).toBe(true)
    expect(spawnOpts.some(p => String(p.autoCommand).includes('conv-idle-669'))).toBe(false)
  })

  it('mid-work panes go first: a queued pane is scheduled after the working one', () => {
    const queued = claudeTab({ sessionId: 'queued2-669', title: 'Queued', claudeSessionId: 'conv-queued2-669', domainId: 'hw' })
    const working = claudeTab({ sessionId: 'working2-669', title: 'Working', claudeSessionId: 'conv-working2-669', domainId: 'hw' })
    tabStore.setRestoreSignals({ needsYou: new Set(), graphOpen: new Set(), liveAtQuit: new Set([working.paneId]), workingAtQuit: new Set([working.paneId]), queuedAtQuit: new Set([queued.paneId]) })
    const before = spawnOpts.length
    tabStore.restoreLeafSessions()
    startup.drainStartupScheduler()
    const order = spawnOpts.slice(before).map(p => String(p.autoCommand))
    const w = order.findIndex(c => c.includes('conv-working2-669'))
    const q = order.findIndex(c => c.includes('conv-queued2-669'))
    expect(w).toBeGreaterThanOrEqual(0)
    expect(q).toBeGreaterThan(w)
  })
})

describe('711: a proven failed start is put to sleep, not closed', () => {
  const codexStart = () => {
    const tab = tabStore.addTab({ sessionId: 'pty-cx', domainId: 'd', cwd: '/proj', title: 'Grace Y.', paneKind: 'codex' })
    return { tab, paneId: (tab.tree as { id: string }).id }
  }
  it('an ordinary suspend still refuses it', () => {
    const { tab, paneId } = codexStart()
    expect(tabStore.archiveLeaf(tab.id, paneId, 'suspend').ok).toBe(false)
    expect(released).toEqual([])
  })
  it('saves its undelivered brief first, keeps the pane, and wakes it as a fresh codex, never the resume picker', () => {
    const { tab, paneId } = codexStart()
    inboxPending.set('pty-cx', 1)
    const brief = [{ id: 'b', text: 'the brief it never got' }]
    archiveHistory.mockReturnValueOnce(brief)
    preserveHistory.mockClear()
    const restore = vi.fn()
    return import('./pty-manager').then(({ ptyManager }) => {
      ;(ptyManager as unknown as Record<string, unknown>).holdInboxForReplacement = () => restore
      try {
        expect(tabStore.releaseFailedStart(paneId)).toEqual({ ok: true })
        expect(preserveHistory).toHaveBeenCalledWith(paneId, brief)
        expect(released).toEqual(['pty-cx'])
        expect(leafOf(tab.id).archived).toMatchObject({ reason: 'suspend', failedStart: true })
        const before = spawnOpts.length
        const woke = tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })
        expect(woke.ok).toBe(true)
        expect(spawnOpts[before].autoCommand).toBe('codex')
        expect(restore).toHaveBeenCalledWith(woke.sessionId)
      } finally {
        delete (ptyManager as unknown as Record<string, unknown>).holdInboxForReplacement
        inboxPending.clear()
      }
    })
  })
  it('refuses a pane with a recorded conversation: that one goes through the ordinary resumable check', () => {
    const { paneId } = claudeTab()
    expect(tabStore.releaseFailedStart(paneId).ok).toBe(false)
    expect(released).toEqual([])
  })
})

describe('711 r2: the Starting/Unknown clock is read by every budget sweep', () => {
  it('reads the states even when nothing waits and the pass has nothing to do', async () => {
    const { ptyManager } = await import('./pty-manager')
    const pm = ptyManager as unknown as Record<string, unknown>
    const sample = vi.fn()
    pm.sampleStuckStates = sample
    pm.getSuspensionSnapshot = () => []
    try {
      await tabStore.suspensionSweep()
      expect(sample).toHaveBeenCalledTimes(1)
    } finally { delete pm.sampleStuckStates; delete pm.getSuspensionSnapshot }
  })
})

describe('L1 D · a resume id is a conversation, never a PTY session id', () => {
  const conversation = 'c0c0c0c0-1111-4222-8333-444455556666'
  const ptyId = 'aaaaaaaa-1111-4222-8333-444455556666'
  const unknown = 'dddddddd-1111-4222-8333-444455556666'
  async function kip() {
    const tab = tabStore.addTab({ sessionId: ptyId, domainId: 'hw', cwd: '/hw', title: 'Kip Y.', paneKind: 'claude', claudeSessionId: conversation })
    return { tab, paneId: tab.activePaneId }
  }
  async function transcripts(known: string[]) {
    const { accountStore } = await import('./accounts/profiles')
    return vi.spyOn(accountStore(), 'profileForClaudeSession').mockImplementation((id) => known.includes(id) ? { id: 'default', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 } : null)
  }

  it('refuses the pane\'s current PTY id before anything is spawned, naming the pane and its real conversation', async () => {
    const { paneId } = await kip()
    const spy = await transcripts([conversation])
    try {
      const before = spawnIds.length
      expect(() => canonicalResumeRequest({ kind: 'claude', resumeSessionId: ptyId }, tabStore)).toThrow(new RegExp(`Workspace session id of pane ${paneId} \\("Kip Y\\."\\).*nothing was started.*its conversation is ${conversation}`))
      expect(spawnIds.length).toBe(before)
      expect(tabStore.list()).toHaveLength(1)
    } finally { spy.mockRestore() }
  })

  it('refuses a former PTY id of the pane too (the alias a lead may still hold after a wake)', async () => {
    const { tab, paneId } = await kip()
    const spy = await transcripts([conversation])
    try {
      tabStore.archiveLeaf(tab.id, paneId, 'idle')
      const woke = tabStore.resumeCanonicalProvider({ provider: 'claude', root: conversation })
      const leaf = leaves(tabStore.get(tab.id)!.tree)[0]
      expect(woke?.leaf.id).toBe(paneId)
      expect(leaf.sessionId).not.toBe(ptyId)
      expect(leaf.formerSessionIds).toContain(ptyId)
      expect(() => tabStore.assertResumeIdentity({ provider: 'claude', root: ptyId })).toThrow(new RegExp(`pane ${paneId} .*its conversation is ${conversation}`))
    } finally { spy.mockRestore() }
  })

  it('refuses a Claude id with no transcript in any account folder', async () => {
    await kip()
    const spy = await transcripts([conversation])
    try {
      expect(() => canonicalResumeRequest({ kind: 'claude', resumeSessionId: unknown }, tabStore)).toThrow(/No Claude conversation .* in any account folder: nothing was started/)
    } finally { spy.mockRestore() }
  })

  it('a real unbound conversation still opens as a new resume; a held one resumes its pane in place (unchanged)', async () => {
    await kip()
    const unbound = 'eeeeeeee-1111-4222-8333-444455556666'
    const spy = await transcripts([conversation, unbound])
    try {
      expect(canonicalResumeRequest({ kind: 'claude', resumeSessionId: unbound }, tabStore)).toMatchObject({ response: null, command: `claude --resume ${unbound}` })
      expect(() => tabStore.assertResumeIdentity({ provider: 'claude', root: conversation })).not.toThrow()
    } finally { spy.mockRestore() }
  })

  it('a Codex id is checked for the PTY alias only (no Claude folder lookup)', async () => {
    const codexPty = 'ffffffff-1111-4222-8333-444455556666'
    tabStore.addTab({ sessionId: codexPty, domainId: 'hw', cwd: '/hw', title: 'Codex pane', paneKind: 'codex' })
    const spy = await transcripts([])
    try {
      expect(() => tabStore.assertResumeIdentity({ provider: 'codex', root: codexPty })).toThrow(/it has no conversation yet/)
      expect(() => tabStore.assertResumeIdentity({ provider: 'codex', root: unknown })).not.toThrow()
      expect(spy).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
  })
})

describe('L1 r3 · Health re-reads current obligations before saying nothing keeps a pane awake (review r2 item 2)', () => {
  const MIN = 60_000
  async function withShadow(owed: Map<string, string[]> | null, fn: () => Promise<void>) {
    const { ptyManager } = await import('./pty-manager')
    const { idleClockShadow } = await import('./idle-clock-shadow')
    const now = Date.now()
    const row = { sessionId: 'pty-idle', kind: 'claude' as const, visible: false, lastVisibleAt: 0, lastOutputAt: now - 3 * MIN, busy: false, suspended: false, resumable: true, obligations: [] as string[], idleClocks: { legacy: now - 3 * MIN, work: now - 90 * MIN } }
    const shadow = idleClockShadow({ rows: [row], timerMs: 20 * MIN, now, v2: false, nameOf: () => 'Idle', policyKeeps: () => ({ legacy: ['recent-activity'], work: [] }) })
    const ts = tabStore as unknown as { idleShadow: unknown }
    const pm = ptyManager as unknown as Record<string, unknown>
    pm.getSuspensionSnapshot = () => [row]
    ts.idleShadow = shadow
    tabStore.setObligationSource(async () => owed)
    try { await fn() } finally { ts.idleShadow = null; tabStore.setObligationSource(null); delete pm.getSuspensionSnapshot }
  }

  it('an eligible pane that still owes nothing is reported', async () => {
    await withShadow(new Map([['pty-idle', []]]), async () => {
      expect((await tabStore.idleNotSleepingNow()).map((p) => p.sessionId)).toEqual(['pty-idle'])
    })
  })

  it('an obligation gained after the sweep (no output, clocks unchanged) drops the pane', async () => {
    await withShadow(new Map([['pty-idle', ['open-lane: 719 reviewer']]]), async () => {
      expect(await tabStore.idleNotSleepingNow()).toEqual([])
    })
  })

  it('unreadable obligations, or a pane missing from the read, report nothing (eligibility unknown)', async () => {
    await withShadow(null, async () => { expect(await tabStore.idleNotSleepingNow()).toEqual([]) })
    await withShadow(new Map(), async () => { expect(await tabStore.idleNotSleepingNow()).toEqual([]) })
  })
})
