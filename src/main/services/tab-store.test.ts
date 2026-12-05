const helperAttach = vi.hoisted(() => vi.fn(async (_id: string) => {}))
vi.mock('./approval-helper-host', () => ({ attachApprovalHelper: helperAttach }))
vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [], noteTranscriptIdentity: () => {} }) }))
import { allocateAgentIdentity } from './agent-name'
import { bindAgentPersona } from '../../shared/agent-persona'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { leaves } from '../../shared/splitTree'
import { leadMembership } from '../../shared/lead-membership'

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
import { noticeUnrecordedCodexConversation } from './codex-start-failed'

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

it('544 restores Antigravity with its own exact root, and refuses an unbound resume', async () => {
  const { FEATURES } = await import('../../shared/feature-flags')
  const flags = FEATURES as { antigravity: boolean }
  const previous = flags.antigravity
  flags.antigravity = true
  try {
    const id = '12345678-1234-1234-1234-123456789abc'
    const tab = tabStore.addTab({ sessionId: 'agy-pty', cwd: '/repo', domainId: null, title: 'Antigravity', paneKind: 'antigravity', antigravitySessionId: id })
    spawnOpts.length = 0
    tabStore.respawnLeaf(tab.id, tab.activePaneId)
    expect(spawnOpts.at(-1)).toMatchObject({ kind: 'antigravity', autoCommand: `agy --conversation ${id}` })
    expect(tabStore.findPaneById(tab.activePaneId)!.leaf.antigravitySessionId).toBe(id)
    const unbound = tabStore.addTab({ sessionId: 'agy-unbound', cwd: '/other', domainId: null, title: 'Antigravity', paneKind: 'antigravity' })
    tabStore.respawnLeaf(unbound.id, unbound.activePaneId)
    expect(tabStore.findPaneById(unbound.activePaneId)!.leaf).toMatchObject({ spawnFailed: true })
  } finally { flags.antigravity = previous }
})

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

describe('TabStore.addTab', () => {
  it('creates a tab with a single leaf and assigns a color', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'dom-1',
      cwd: '/x',
      title: 'shell',
      paneKind: 'shell',
    })
    expect(tab.tree.kind).toBe('leaf')
    if (tab.tree.kind === 'leaf') {
      expect(tab.tree.sessionId).toBe('pty-A')
      expect(tab.tree.paneKind).toBe('shell')
    }
    expect(tab.activePaneId).toBe((tab.tree as { id: string }).id)
    expect(tab.colorId).toBeTruthy()
  })

  it('clears a tab color through the public mutation and persists the cleared value', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-color', domainId: 'd', cwd: '/', title: 'Color' })
    tabStore.setTabColor(tab.id, 'teal')
    expect(tabStore.get(tab.id)?.colorId).toBe('teal')
    tabStore.setTabColor(tab.id, null)
    expect(tabStore.get(tab.id)?.colorId).toBeUndefined()
    tabStore.flushPendingSync()
    expect(dbInserts.at(-1)?.meta).toEqual(expect.objectContaining({ colorId: undefined }))
  })

  it('uses different colorIds for sibling tabs in the same domain', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't1' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 't2' })
    expect(a.colorId).not.toBe(b.colorId)
  })

  it('assigns position = max+1 so a mid-list close cannot cause a collision', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'dp', cwd: '/', title: 'a' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'dp', cwd: '/', title: 'b' })
    const c = tabStore.addTab({ sessionId: 'pty-C', domainId: 'dp', cwd: '/', title: 'c' })
    expect([a.position, b.position, c.position]).toEqual([0, 1, 2])
    // Close the MIDDLE tab: list length is now 2, but the highest position is 2.
    tabStore.removeTab(b.id)
    const d = tabStore.addTab({ sessionId: 'pty-D', domainId: 'dp', cwd: '/', title: 'd' })
    // Length-based positioning would give 2 and collide with c; max+1 gives 3.
    expect(d.position).toBe(3)
    expect(d.position).not.toBe(c.position)
  })
})

describe('TabStore.splitPane', () => {
  it('replaces a leaf with a branch containing the original + a new leaf', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const next = tabStore.splitPane({
      tabId: tab.id,
      paneId: (tab.tree as { id: string }).id,
      direction: 'right',
      newSessionId: 'pty-B',
      newPaneKind: 'claude',
    })
    expect(next).toBeTruthy()
    if (!next) return
    expect(next.tree.kind).toBe('branch')
    if (next.tree.kind === 'branch') {
      expect(next.tree.direction).toBe('right')
      expect((next.tree.a as { sessionId: string }).sessionId).toBe('pty-A')
      expect((next.tree.b as { sessionId: string; paneKind: string }).sessionId).toBe('pty-B')
      expect((next.tree.b as { paneKind: string }).paneKind).toBe('claude')
    }
    // Active pane shifts to the newly-created leaf (b side).
    expect(next.activePaneId).toBe((next.tree as { b: { id: string } }).b.id)
  })

  it('returns null for an unknown tab', () => {
    const res = tabStore.splitPane({
      tabId: 'nope',
      paneId: 'nope',
      direction: 'right',
      newSessionId: 'pty-X',
    })
    expect(res).toBeNull()
  })
})

describe('TabStore.closePane', () => {
  it('collapses a branch back to its sibling when one side closes', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const after = tabStore.splitPane({
      tabId: tab.id,
      paneId: (tab.tree as { id: string }).id,
      direction: 'right',
      newSessionId: 'pty-B',
    })
    if (!after || after.tree.kind !== 'branch') throw new Error('expected branch')
    const aId = after.tree.a.id
    const bId = after.tree.b.id
    const next = tabStore.closePane(after.id, bId)
    expect(next).toBeTruthy()
    if (!next) return
    // Tree collapses to just the surviving leaf.
    expect(next.tree.kind).toBe('leaf')
    expect((next.tree as { id: string }).id).toBe(aId)
    // The PTY behind the removed leaf got killed.
    expect(killed).toContain('pty-B')
  })

  it('removes the tab when the only pane is closed', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const res = tabStore.closePane(tab.id, (tab.tree as { id: string }).id)
    expect(res).toBeNull()
    expect(tabStore.get(tab.id)).toBeUndefined()
    expect(killed).toContain('pty-A')
  })
})

describe('TabStore.markPaneExited', () => {
  it('flags the leaf spawnFailed and keeps the tab instead of removing it', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (tab.tree as { id: string }).id
    const res = tabStore.markPaneExited(tab.id, paneId)
    // Tab survives (not null) and the pane is flagged for the in-place retry UI.
    expect(res).toBeTruthy()
    expect(tabStore.get(tab.id)).toBeTruthy()
    expect((tabStore.get(tab.id)!.tree as { spawnFailed?: boolean }).spawnFailed).toBe(true)
    // The dead PTY is NOT re-killed and the leaf stays in the tree.
    expect((tabStore.get(tab.id)!.tree as { id: string }).id).toBe(paneId)
  })

  it('is a no-op when the pane is already flagged', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (tab.tree as { id: string }).id
    tabStore.markPaneExited(tab.id, paneId)
    const again = tabStore.markPaneExited(tab.id, paneId)
    expect(again).toBeTruthy()
    expect((tabStore.get(tab.id)!.tree as { spawnFailed?: boolean }).spawnFailed).toBe(true)
  })

  it('returns null when the tab does not exist', () => {
    expect(tabStore.markPaneExited('nope', 'nope')).toBeNull()
  })
})

describe('TabStore.mergeTabIntoPane', () => {
  it('grafts the source tree onto a target pane and preserves PTYs', () => {
    // Source tab: A | B (split right)
    const src = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'src' })
    const srcAfter = tabStore.splitPane({
      tabId: src.id,
      paneId: (src.tree as { id: string }).id,
      direction: 'right',
      newSessionId: 'pty-B',
    })
    if (!srcAfter) throw new Error('split failed')

    // Target tab: T (single leaf)
    const target = tabStore.addTab({ sessionId: 'pty-T', domainId: 'd', cwd: '/', title: 'target' })
    const targetPaneId = (target.tree as { id: string }).id

    const merged = tabStore.mergeTabIntoPane({
      sourceTabId: src.id,
      targetTabId: target.id,
      targetPaneId,
      direction: 'down',
      placement: 'after',
    })
    expect(merged).toBeTruthy()
    if (!merged || merged.tree.kind !== 'branch') throw new Error('expected merged branch')

    // Source tab is gone.
    expect(tabStore.get(src.id)).toBeUndefined()
    // None of the source PTYs got killed.
    expect(killed).not.toContain('pty-A')
    expect(killed).not.toContain('pty-B')
    // Target still has pty-T and now also pty-A + pty-B somewhere in its tree.
    const sids = collectSessionIds(merged.tree)
    expect(sids).toContain('pty-T')
    expect(sids).toContain('pty-A')
    expect(sids).toContain('pty-B')
  })

  it('preserves the source leaf paneIds so their scrollback journals stay aligned', () => {
    // Source tab: A | B (split right)
    const src = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'src' })
    const srcRootId = (src.tree as { id: string }).id
    const srcAfter = tabStore.splitPane({
      tabId: src.id,
      paneId: srcRootId,
      direction: 'right',
      newSessionId: 'pty-B',
    })
    if (!srcAfter) throw new Error('split failed')
    const sourcePaneIds = collectPaneIds(srcAfter.tree as AnyNode)

    const target = tabStore.addTab({ sessionId: 'pty-T', domainId: 'd', cwd: '/', title: 'target' })
    const merged = tabStore.mergeTabIntoPane({
      sourceTabId: src.id,
      targetTabId: target.id,
      targetPaneId: (target.tree as { id: string }).id,
      direction: 'down',
      placement: 'after',
    })
    if (!merged) throw new Error('merge failed')

    // Every source paneId survives into the merged tree unchanged — the
    // journal is keyed on paneId, so re-keying here would orphan its history.
    const mergedPaneIds = collectPaneIds(merged.tree as AnyNode)
    for (const id of sourcePaneIds) {
      expect(mergedPaneIds).toContain(id)
    }
  })

  it('refuses self-merge', () => {
    const t = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const res = tabStore.mergeTabIntoPane({
      sourceTabId: t.id,
      targetTabId: t.id,
      targetPaneId: (t.tree as { id: string }).id,
      direction: 'right',
      placement: 'after',
    })
    expect(res).toBeNull()
  })
})

describe('TabStore fleet linkage', () => {
  it('stamps fleet fields on addTab and clears them via setFleetMembership', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      fleetId: 'F1', fleetRole: 'chief',
    })
    const leaf = chief.tree as { id: string; fleetId?: string; fleetRole?: string }
    expect(leaf.fleetId).toBe('F1')
    expect(leaf.fleetRole).toBe('chief')

    tabStore.setFleetMembership(chief.id, leaf.id, null)
    const after = tabStore.get(chief.id)
    if (!after || after.tree.kind !== 'leaf') throw new Error('expected leaf')
    expect(after.tree.fleetId).toBeUndefined()
    expect(after.tree.fleetRole).toBeUndefined()
  })

  it('defaults role to worker when a fleetId is set without a role', () => {
    const t = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (t.tree as { id: string }).id
    tabStore.setFleetMembership(t.id, paneId, 'F2')
    const after = tabStore.get(t.id)
    if (!after || after.tree.kind !== 'leaf') throw new Error('expected leaf')
    expect(after.tree.fleetId).toBe('F2')
    expect(after.tree.fleetRole).toBe('worker')
  })

  it('resolveFleetForNewPane mints a chief fleet and joins workers to it', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ asChief: true }),
    })
    const chiefLeaf = chief.tree as { id: string; fleetId?: string; fleetRole?: string }
    expect(chiefLeaf.fleetId).toBeTruthy()
    expect(chiefLeaf.fleetRole).toBe('chief')

    const joined = tabStore.resolveFleetForNewPane({ chiefPaneId: chiefLeaf.id })
    expect(joined.fleetId).toBe(chiefLeaf.fleetId)
    expect(joined.fleetRole).toBe('worker')
  })

  it('ensureFleetForChief lazily stamps a chief that had no fleet, idempotently', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
    })
    const paneId = (chief.tree as { id: string }).id
    const fleetId = tabStore.ensureFleetForChief(paneId)
    expect(fleetId).toBeTruthy()
    const after = tabStore.get(chief.id)
    if (!after || after.tree.kind !== 'leaf') throw new Error('expected leaf')
    expect(after.tree.fleetId).toBe(fleetId)
    expect(after.tree.fleetRole).toBe('chief')
    expect(tabStore.ensureFleetForChief(paneId)).toBe(fleetId)
  })

  it('tiles chief + workers into one tab, preserving PTYs and dropping empty worker tabs', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ asChief: true }),
    })
    const chiefLeaf = chief.tree as { id: string; fleetId: string }
    const fleetId = chiefLeaf.fleetId

    const w1 = tabStore.addTab({
      sessionId: 'pty-W1', domainId: 'd', cwd: '/', title: 'w1', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ chiefPaneId: chiefLeaf.id }),
    })
    const w2 = tabStore.addTab({
      sessionId: 'pty-W2', domainId: 'd', cwd: '/', title: 'w2', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ chiefPaneId: chiefLeaf.id }),
    })
    expect(tabStore.findFleetMembers(fleetId)).toHaveLength(3)

    const tiled = tabStore.tileFleet(fleetId)
    if (!tiled) throw new Error('tile failed')
    // Tiled into the chief's own tab, chief top-left + active.
    expect(tiled.id).toBe(chief.id)
    expect(tiled.activePaneId).toBe(chiefLeaf.id)
    // All three live sessions now share the one tree.
    const sids = collectSessionIds(tiled.tree as AnyNode)
    expect(sids).toEqual(expect.arrayContaining(['pty-C', 'pty-W1', 'pty-W2']))
    // Worker tabs emptied and dropped, with no PTYs killed.
    expect(tabStore.get(w1.id)).toBeUndefined()
    expect(tabStore.get(w2.id)).toBeUndefined()
    expect(killed).toHaveLength(0)
  })

  it('docks a read-only subagents view panel when the chief has a conversation', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      claudeSessionId: 'conv-chief',
      ...tabStore.resolveFleetForNewPane({ asChief: true }),
    })
    const chiefLeaf = chief.tree as { id: string; fleetId: string }
    tabStore.addTab({
      sessionId: 'pty-W1', domainId: 'd', cwd: '/', title: 'w1', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ chiefPaneId: chiefLeaf.id }),
    })

    const tiled = tabStore.tileFleet(chiefLeaf.fleetId)
    if (!tiled) throw new Error('tile failed')
    // A 'view' leaf with viewKind 'subagents' bound to the chief's conversation
    // now sits beside the terminals.
    const viewLeaf = findLeaf(tiled.tree as AnyNode, (l) => l.viewKind === 'subagents')
    expect(viewLeaf).toBeTruthy()
    expect((viewLeaf!.viewState as { sessionId?: string })?.sessionId).toBe('conv-chief')
    // Terminals are still all present and live.
    const sids = collectSessionIds(tiled.tree as AnyNode)
    expect(sids).toEqual(expect.arrayContaining(['pty-C', 'pty-W1']))
  })

  it('tileFleet returns null when the fleet has fewer than two members', () => {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ asChief: true }),
    })
    const fleetId = (chief.tree as { fleetId: string }).fleetId
    expect(tabStore.tileFleet(fleetId)).toBeNull()
  })

  // A3 (358): a tab holds only as many panes as can each show a readable terminal in the grid the renderer measured.
  const AREA_1280 = { widthPx: 952, heightPx: 706, cellWidthPx: 7.8, cellHeightPx: 18 }
  function fleetOf(workers: number, chiefConversation?: string) {
    const chief = tabStore.addTab({
      sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'chief', paneKind: 'claude',
      ...(chiefConversation ? { claudeSessionId: chiefConversation } : {}),
      ...tabStore.resolveFleetForNewPane({ asChief: true }),
    })
    const chiefLeaf = chief.tree as { id: string; fleetId: string }
    const workerTabs = Array.from({ length: workers }, (_, i) => tabStore.addTab({
      sessionId: `pty-W${i + 1}`, domainId: 'd', cwd: '/', title: `w${i + 1}`, paneKind: 'claude',
      ...tabStore.resolveFleetForNewPane({ chiefPaneId: chiefLeaf.id }),
    }))
    return { chief, chiefLeaf, workerTabs }
  }
  const termIds = (tree: AnyNode) => collectSessionIds(tree).filter((id) => id.startsWith('pty-'))

  it('A3: past what one tab holds readably, the fleet goes on in a sibling tab, in order, every PTY alive', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    expect(noteGridArea(AREA_1280)).toBe(true)
    const { chief, chiefLeaf, workerTabs } = fleetOf(7) // 8 panes; 6 fit a 1280 × 800 window readably → 4 + 4
    const tiled = tabStore.tileFleet(chiefLeaf.fleetId)
    if (!tiled) throw new Error('tile failed')
    expect(tiled.id).toBe(chief.id)
    expect(termIds(tiled.tree as AnyNode)).toEqual(['pty-C', 'pty-W1', 'pty-W2', 'pty-W3'])
    const tabs = [...new Set(tabStore.findFleetMembers(chiefLeaf.fleetId).map((m) => m.tabId))]
    expect(tabs).toHaveLength(2)
    const second = tabStore.get(tabs.find((t) => t !== chief.id)!)!
    expect(second.domainId).toBe('d')
    expect(second.title).toBe('chief · 2/2')
    expect(termIds(second.tree as AnyNode)).toEqual(['pty-W4', 'pty-W5', 'pty-W6', 'pty-W7'])
    expect(second.activePaneId).toBe(leaves(second.tree)[0].id)
    for (const w of workerTabs) expect(tabStore.get(w.id)).toBeUndefined()
    expect(killed).toHaveLength(0)
  })

  it('A3: with no measurement yet the fleet tiles in one tab, as before', () => {
    const { chief, chiefLeaf } = fleetOf(7)
    const tiled = tabStore.tileFleet(chiefLeaf.fleetId)!
    expect(tiled.id).toBe(chief.id)
    expect(termIds(tiled.tree as AnyNode)).toHaveLength(8)
    expect(new Set(tabStore.findFleetMembers(chiefLeaf.fleetId).map((m) => m.tabId)).size).toBe(1)
  })

  it('A3: the subagents panel narrows the chief\'s tab only; every terminal stays live', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea({ ...AREA_1280, widthPx: 1400, heightPx: 986 })
    const { chiefLeaf } = fleetOf(20, 'conv-chief') // 21 panes
    const tiled = tabStore.tileFleet(chiefLeaf.fleetId)!
    expect(findLeaf(tiled.tree as AnyNode, (l) => l.viewKind === 'subagents')).toBeTruthy()
    const tabs = [...new Set(tabStore.findFleetMembers(chiefLeaf.fleetId).map((m) => m.tabId))].map((id) => tabStore.get(id)!)
    expect(tabs.length).toBeGreaterThan(1)
    const counts = tabs.map((t) => termIds(t.tree as AnyNode).length)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(21)
    expect(counts[0]).toBeLessThanOrEqual(Math.min(...counts.slice(1)) + 1)
    expect(tabs.slice(1).every((t) => !findLeaf(t.tree as AnyNode, (l) => l.viewKind === 'subagents'))).toBe(true)
    expect(killed).toHaveLength(0)
  })

  // A3 r2 (358, Codex review): tiling the same fleet again reuses what the last tile made.
  const fleetTabs = (fleetId: string) => [...new Set(tabStore.findFleetMembers(fleetId).map((m) => m.tabId))].map((id) => tabStore.get(id)!)
  const panelsIn = (tabs: Array<{ tree: unknown }>) => tabs.flatMap((t) => leaves(t.tree as never)).filter((l) => l.viewKind === 'subagents').length
  const domainTabs = () => tabStore.list().filter((t) => t.domainId === 'd')

  it('A3 r2 #1: tiling again keeps the page tab: same id, the name the human gave it', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea(AREA_1280)
    const { chief, chiefLeaf } = fleetOf(7)
    tabStore.tileFleet(chiefLeaf.fleetId)
    const second = fleetTabs(chiefLeaf.fleetId).find((t) => t.id !== chief.id)!
    tabStore.renameTabByUser(second.id, 'Investigations')
    tabStore.tileFleet(chiefLeaf.fleetId)
    const again = fleetTabs(chiefLeaf.fleetId)
    expect(again.map((t) => t.id).sort()).toEqual([chief.id, second.id].sort())
    expect(tabStore.get(second.id)?.title).toBe('Investigations')
    expect(termIds(tabStore.get(second.id)!.tree as AnyNode)).toEqual(['pty-W4', 'pty-W5', 'pty-W6', 'pty-W7'])
    expect(domainTabs()).toHaveLength(2)
    expect(killed).toHaveLength(0)
  })

  it('A3 r2 #1: an unnamed page follows the new page count; a page no longer needed goes, its panes in the others', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea(AREA_1280)
    const { chief, chiefLeaf } = fleetOf(7)
    tabStore.tileFleet(chiefLeaf.fleetId)
    const second = fleetTabs(chiefLeaf.fleetId).find((t) => t.id !== chief.id)!
    noteGridArea({ ...AREA_1280, widthPx: 1400, heightPx: 986 }) // the window grew: 8 fit one tab
    tabStore.tileFleet(chiefLeaf.fleetId)
    expect(fleetTabs(chiefLeaf.fleetId).map((t) => t.id)).toEqual([chief.id])
    expect(tabStore.get(second.id)).toBeUndefined()
    noteGridArea(AREA_1280)
    tabStore.tileFleet(chiefLeaf.fleetId)
    const page = fleetTabs(chiefLeaf.fleetId).find((t) => t.id !== chief.id)!
    expect(page.title).toBe('chief · 2/2')
    expect(fleetTabs(chiefLeaf.fleetId).flatMap((t) => termIds(t.tree as AnyNode))).toHaveLength(8)
    expect(killed).toHaveLength(0)
  })

  it('A3 r3: after the human swaps two page tabs, tiling again keeps each page\'s agents in its own tab', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea(AREA_1280)
    const { chief, chiefLeaf } = fleetOf(12) // 13 panes: 5 + 4 + 4
    tabStore.tileFleet(chiefLeaf.fleetId)
    const byPos = () => domainTabs().sort((x, y) => x.position - y.position)
    const [, second, third] = byPos()
    tabStore.renameTabByUser(second.id, 'Investigations')
    tabStore.reorderTabs('d', [chief.id, third.id, second.id])
    const held = () => ({ chief: termIds(tabStore.get(chief.id)!.tree as AnyNode), inv: termIds(tabStore.get(second.id)!.tree as AnyNode), third: termIds(tabStore.get(third.id)!.tree as AnyNode) })
    const before = held()
    expect(before.inv).toEqual(['pty-W5', 'pty-W6', 'pty-W7', 'pty-W8'])
    for (let i = 0; i < 2; i++) {
      tabStore.tileFleet(chiefLeaf.fleetId)
      expect(held(), `tile ${i + 1} after the swap`).toEqual(before)
      expect(tabStore.get(second.id)?.title).toBe('Investigations')
    }
    expect(byPos().map((t) => t.id)).toEqual([chief.id, third.id, second.id])
    expect(killed).toHaveLength(0)
  })

  it('A3 r2 #2: a chief bound to a conversation, tiled three times: two tabs and one subagents panel throughout', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea(AREA_1280)
    const { chief, chiefLeaf } = fleetOf(7, 'conv-chief')
    let panelId: string | undefined
    for (let i = 0; i < 3; i++) {
      tabStore.tileFleet(chiefLeaf.fleetId)
      expect(domainTabs(), `tile ${i + 1}: tabs`).toHaveLength(2)
      expect(panelsIn(domainTabs()), `tile ${i + 1}: subagents panels`).toBe(1)
      const panel = leaves(tabStore.get(chief.id)!.tree).find((l) => l.viewKind === 'subagents')!
      panelId ??= panel.id
      expect(panel.id, 'the same panel, docked again').toBe(panelId)
    }
    expect(domainTabs().flatMap((t) => termIds(t.tree as AnyNode)).sort()).toEqual(['pty-C', 'pty-W1', 'pty-W2', 'pty-W3', 'pty-W4', 'pty-W5', 'pty-W6', 'pty-W7'])
    expect(killed).toHaveLength(0)
  })

  it('A3 r2 #2: the human\'s own pane in the chief\'s tab still spills, and only it (control)', async () => {
    const { noteGridArea } = await import('./terminal-grid-area')
    noteGridArea(AREA_1280)
    const { chief, chiefLeaf } = fleetOf(2, 'conv-chief')
    tabStore.tileFleet(chiefLeaf.fleetId)
    const shell = tabStore.splitPane({ tabId: chief.id, paneId: chiefLeaf.id, direction: 'right', newSessionId: 'pty-S', newPaneKind: 'shell' })
    expect(shell, 'a shell split into the tiled tab').toBeTruthy()
    tabStore.tileFleet(chiefLeaf.fleetId)
    const spill = domainTabs().filter((t) => t.id !== chief.id)
    expect(spill).toHaveLength(1)
    expect(collectSessionIds(spill[0].tree as AnyNode)).toEqual(['pty-S'])
    expect(panelsIn(domainTabs())).toBe(1)
    expect(killed).toHaveLength(0)
  })
})

describe('TabStore.setLeafClaudeSessionId', () => {
  it('updates the leaf and optionally promotes paneKind to claude', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 't',
      paneKind: 'shell',
    })
    const paneId = (tab.tree as { id: string }).id

    tabStore.setLeafClaudeSessionId(tab.id, paneId, 'sess-1', { promoteToClaude: true })
    const after = tabStore.get(tab.id)
    if (!after || after.tree.kind !== 'leaf') throw new Error('expected leaf')
    expect(after.tree.claudeSessionId).toBe('sess-1')
    expect(after.tree.paneKind).toBe('claude')
  })

  it('no-ops when leaf is missing', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    // Should not throw.
    tabStore.setLeafClaudeSessionId(tab.id, 'bogus-pane-id', 'sess-x')
    expect(tabStore.get(tab.id)?.tree.kind).toBe('leaf')
  })
})

describe('TabStore.findLeafByClaudeSession', () => {
  it('resolves the exact pane by claude conversation id when agents share a cwd', () => {
    // Two agents in the SAME project folder — cwd cannot tell them apart, but
    // the claude session id must resolve each to its own tab (drives toast
    // attribution / suppress-when-on-that-tab).
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/proj', title: 'A' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/proj', title: 'B' })
    tabStore.setLeafClaudeSessionId(a.id, (a.tree as { id: string }).id, 'claude-a')
    tabStore.setLeafClaudeSessionId(b.id, (b.tree as { id: string }).id, 'claude-b')

    expect(tabStore.findLeafByClaudeSession('claude-a')?.tabId).toBe(a.id)
    expect(tabStore.findLeafByClaudeSession('claude-b')?.tabId).toBe(b.id)
  })

  it('returns null for an unknown or empty id', () => {
    tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    expect(tabStore.findLeafByClaudeSession('nope')).toBeNull()
    expect(tabStore.findLeafByClaudeSession('')).toBeNull()
  })
})

describe('TabStore.snapshot', () => {
  it('exposes tabs grouped by domain with active pointers', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd1', cwd: '/', title: '1' })
    tabStore.addTab({ sessionId: 'pty-B', domainId: 'd1', cwd: '/', title: '2' })
    tabStore.addTab({ sessionId: 'pty-C', domainId: 'd2', cwd: '/', title: '3' })
    const snap = tabStore.snapshot()
    expect(Object.keys(snap.tabs).length).toBe(3)
    expect(snap.tabsByDomain['d1'].length).toBe(2)
    expect(snap.tabsByDomain['d2'].length).toBe(1)
    // First-tab-created becomes active in the domain until explicitly changed.
    expect(snap.activeTabByDomain['d1']).toBeTruthy()
    expect(snap.activeTabByDomain['d1']).not.toBe(a.id) // last added wins (addTab sets active)
  })
})

describe('577: the record follows a Claude that was moved out of home', () => {
  const leafCwd = (id: string) => (tabStore.get(id)!.tree as { cwd?: string }).cwd
  it('a new tab records where it started, not the folder it asked for', () => {
    movedStarts['pty-moved'] = '/w/project'
    const tab = tabStore.addTab({ sessionId: 'pty-moved', domainId: 'd', cwd: '/Users/me', title: 't', paneKind: 'claude' })
    expect(tab.cwd).toBe('/w/project')
    expect(leafCwd(tab.id)).toBe('/w/project')
  })
  it('a split does too, and the pane beside it keeps its own', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/w/other', title: 't' })
    movedStarts['pty-split'] = '/w/project'
    const next = tabStore.splitPane({ tabId: tab.id, paneId: (tab.tree as { id: string }).id, direction: 'right', newSessionId: 'pty-split', newPaneKind: 'claude', newCwd: '/Users/me' })!
    const tree = next.tree as unknown as { a: { cwd?: string }; b: { cwd?: string } }
    expect(tree.b.cwd).toBe('/w/project')
    expect(tree.a.cwd).toBe('/w/other')
  })
  it('a respawned pane does too, and it survives the write-back of its new session', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/Users/me', title: 't' })
    movedStarts[`pty-${spawnCounter + 1}`] = '/w/project'
    tabStore.respawnLeaf(tab.id, (tab.tree as { id: string }).id)
    expect(leafCwd(tab.id)).toBe('/w/project')
  })
  it('a start nobody moved records what was asked', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-plain', domainId: 'd', cwd: '/w/here', title: 't', paneKind: 'claude' })
    expect(leafCwd(tab.id)).toBe('/w/here')
  })
})

describe('TabStore.respawnLeaf', () => {
  it('swaps in a fresh sessionId and clears spawnFailed on success', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (tab.tree as { id: string }).id
    tabStore.respawnLeaf(tab.id, paneId)
    const after = tabStore.get(tab.id)!
    const leaf = after.tree as { sessionId: string; spawnFailed?: boolean }
    expect(leaf.sessionId).not.toBe('pty-A') // a new PTY was spawned
    expect(leaf.spawnFailed).toBeFalsy()
  })

  it('flags spawnFailed when the respawn throws', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (tab.tree as { id: string }).id
    failNextSpawn = true
    tabStore.respawnLeaf(tab.id, paneId)
    const leaf = tabStore.get(tab.id)!.tree as { spawnFailed?: boolean }
    expect(leaf.spawnFailed).toBe(true)
  })

  it('recovers (clears the flag) on a later successful respawn', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const paneId = (tab.tree as { id: string }).id
    failNextSpawn = true
    tabStore.respawnLeaf(tab.id, paneId)
    expect((tabStore.get(tab.id)!.tree as { spawnFailed?: boolean }).spawnFailed).toBe(true)
    failNextSpawn = false
    tabStore.respawnLeaf(tab.id, paneId)
    const leaf = tabStore.get(tab.id)!.tree as { sessionId: string; spawnFailed?: boolean }
    expect(leaf.spawnFailed).toBeFalsy()
    expect(leaf.sessionId).not.toBe('pty-A')
  })

  it('is a no-op for an unknown tab or pane', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    expect(() => tabStore.respawnLeaf('nope', 'nope')).not.toThrow()
    expect(() => tabStore.respawnLeaf(tab.id, 'nope')).not.toThrow()
  })
})

describe('TabStore.restoreLeafSessions', () => {
  it('ignores a discovery result from the PTY that a restart replaced', async () => {
    vi.useFakeTimers()
    try {
      const tab = tabStore.addTab({ sessionId: 'old-pty', domainId: 'd', cwd: '/', title: 'Claude', paneKind: 'claude', claudeSessionId: 'known' })
      const paneId = (tab.tree as { id: string }).id
      const { ptyManager } = await import('./pty-manager')
      const discovery = await import('./claude-discovery')
      vi.mocked(ptyManager.getPid).mockReturnValue(123)
      vi.mocked(discovery.findClaudeDescendantPid).mockResolvedValue(456)
      let finish!: (id: string) => void
      vi.mocked(discovery.resolveSessionIdForPid).mockImplementation(() => new Promise(r => { finish = r }))
      tabStore.scheduleClaudeSessionDetection(tab.id, paneId, 'old-pty', '/')
      await vi.advanceTimersByTimeAsync(3000)
      tabStore.restartLeaf(tab.id, paneId)
      finish('obsolete-conversation')
      await vi.advanceTimersByTimeAsync(0)
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ claudeSessionId: 'known' })
    } finally { vi.clearAllTimers(); vi.useRealTimers() }
  })

  it.each(['restore', 'restart', 'retry'] as const)('persists a fresh Claude ID during %s instead of relying on discovery', async (operation) => {
    const tab = tabStore.addTab({ sessionId: 'old-pty', domainId: 'd', cwd: '/', title: 'Claude', paneKind: 'claude' })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    const paneId = (tab.tree as { id: string }).id
    const { ptyManager } = await import('./pty-manager')
    const assigned = vi.spyOn(ptyManager, 'getAssignedClaudeSessionId').mockReturnValue('assigned-conversation')
    try {
      if (operation === 'restore') restorePreviouslyLive()
      else if (operation === 'restart') tabStore.restartLeaf(tab.id, paneId)
      else tabStore.respawnLeaf(tab.id, paneId)
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ claudeSessionId: 'assigned-conversation' })
      // Simulate the next restore: the ID must now drive exact resume.
      assigned.mockReturnValue(null)
      spawnOpts.length = 0
      restorePreviouslyLive()
      expect(spawnOpts.find(o => o.kind === 'claude')?.autoCommand).toBe('claude --resume assigned-conversation')
    } finally { assigned.mockRestore() }
  })

  it('ignores discovery that finishes after the shutdown flush deadline', async () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'Claude',
      paneKind: 'claude', claudeSessionId: 'saved-session',
    })
    const { ptyManager } = await import('./pty-manager')
    const discovery = await import('./claude-discovery')
    vi.mocked(ptyManager.getPid).mockReturnValue(123)
    vi.mocked(discovery.findClaudeDescendantPid).mockResolvedValue(456)
    let finish!: (value: string) => void
    vi.mocked(discovery.resolveSessionIdForPid).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await tabStore.flushClaudeSessionsBeforeQuit({ timeoutMs: 5 })
    tabStore.flushPendingSync()
    const writes = dbWrites.length
    finish('late-session')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((tabStore.get(tab.id)!.tree as { claudeSessionId?: string }).claudeSessionId).toBe('saved-session')
    tabStore.flushPendingSync()
    expect(dbWrites.length).toBe(writes)
  })

  it.each([
    { id: 'known-claude', exists: true, command: 'claude --resume known-claude' },
    { id: 'missing-claude', exists: false, command: 'claude' },
    { id: undefined, exists: true, command: 'claude' },
  ])('restores Claude with $command for session $id (exists=$exists)', ({ id, exists, command }) => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'Claude',
      paneKind: 'claude', claudeSessionId: id,
    })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    claudeResumable = exists
    spawnOpts.length = 0
    expect(restorePreviouslyLive()).toBe(0)
    expect(spawnOpts.find((o) => o.kind === 'claude')?.autoCommand).toBe(command)
  })

  it('respawns live sessionIds and reports zero failures on success', () => {
    tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const failures = restorePreviouslyLive()
    expect(failures).toBe(0)
  })

  it('marks the leaf spawnFailed and counts the failure when spawn throws', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    failNextSpawn = true
    const failures = restorePreviouslyLive()
    expect(failures).toBeGreaterThanOrEqual(1)
    const leaf = tabStore.get(tab.id)!.tree as { spawnFailed?: boolean }
    expect(leaf.spawnFailed).toBe(true)
  })

  it('445: a codex leaf that never had a session id comes back on Codex\'s own picker for its cwd, with a notice (never a silent fresh codex)', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 'codex',
      paneKind: 'codex',
    })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    vi.mocked(noticeUnrecordedCodexConversation).mockClear()
    const failures = restorePreviouslyLive()
    expect(failures).toBe(0)
    const codexSpawn = spawnOpts.find((o) => o.kind === 'codex')
    expect(codexSpawn).toBeDefined()
    // `codex resume` with no id is Codex's picker, filtered to the current folder (`--all` lifts that).
    expect(codexSpawn?.autoCommand).toBe('codex resume')
    expect(codexSpawn?.deferAutoCommand).toBe(true)
    expect(noticeUnrecordedCodexConversation).toHaveBeenCalledWith(expect.objectContaining({ tabId: tab.id, paneId: tab.activePaneId, cwd: '/' }))
  })

  it('respawns a codex leaf with `codex resume <id>` when its rollout still exists', () => {
    const CODEX_ID = '019f6a46-246a-7d90-9d96-9478c99a69d0'
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 'codex',
      paneKind: 'codex',
      codexSessionId: CODEX_ID,
    })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    codexDiscoveryState.rolloutExists = true
    restorePreviouslyLive()
    const codexSpawn = spawnOpts.find((o) => o.kind === 'codex')
    expect(codexSpawn?.autoCommand).toBe(`codex resume ${CODEX_ID}`)
    expect(codexSpawn?.deferAutoCommand).toBe(true)
  })

  it('NEVER falls back to `codex resume --last` when the rollout is gone', () => {
    // --last is not documented as cwd-scoped, and this branch only runs when
    // the pane's own rollout is already gone — so --last could never resume
    // the intended conversation, only an unrelated one, possibly from ANOTHER
    // PROJECT. That is the cross-project class of bug that surfaced a LogRaven
    // chat in a BirdBite tab. A fresh `codex` loses nothing and can't cross.
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 'codex',
      paneKind: 'codex',
      codexSessionId: '019f6a46-246a-7d90-9d96-9478c99a69d0',
    })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    codexDiscoveryState.rolloutExists = false
    codexDiscoveryState.rootExists = true
    restorePreviouslyLive()
    const codexSpawn = spawnOpts.find((o) => o.kind === 'codex')
    expect(codexSpawn?.autoCommand).toBe('codex')
    expect(codexSpawn?.autoCommand).not.toContain('--last')
  })

  it('falls back to bare `codex` when the whole sessions root is gone', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 'codex',
      paneKind: 'codex',
      codexSessionId: '019f6a46-246a-7d90-9d96-9478c99a69d0',
    })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    codexDiscoveryState.rolloutExists = false
    codexDiscoveryState.rootExists = false
    restorePreviouslyLive()
    const codexSpawn = spawnOpts.find((o) => o.kind === 'codex')
    expect(codexSpawn?.autoCommand).toBe('codex')
  })
})

describe('TabStore.setLeafCodexSessionId', () => {
  const CODEX_ID = '019f6a46-246a-7d90-9d96-9478c99a69d0'

  function addCodexTab() {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/',
      title: 'codex',
      paneKind: 'codex',
    })
    return { tab, paneId: (tab.tree as { id: string }).id }
  }

  it('persists the detected id + rollout path on the leaf', () => {
    const { tab, paneId } = addCodexTab()
    tabStore.setLeafCodexSessionId(tab.id, paneId, CODEX_ID, '/sessions/r.jsonl')
    const leaf = tabStore.get(tab.id)!.tree as { codexSessionId?: string; codexRolloutPath?: string }
    expect(leaf.codexSessionId).toBe(CODEX_ID)
    expect(leaf.codexRolloutPath).toBe('/sessions/r.jsonl')
  })

  it('no-ops when id and path are unchanged', () => {
    const { tab, paneId } = addCodexTab()
    tabStore.setLeafCodexSessionId(tab.id, paneId, CODEX_ID, '/sessions/r.jsonl')
    const before = tabStore.get(tab.id)!.tree
    tabStore.setLeafCodexSessionId(tab.id, paneId, CODEX_ID, '/sessions/r.jsonl')
    expect(tabStore.get(tab.id)!.tree).toBe(before)
  })

  it('updates the rollout path for the SAME id (resume forked a new rollout)', () => {
    const { tab, paneId } = addCodexTab()
    tabStore.setLeafCodexSessionId(tab.id, paneId, CODEX_ID, '/sessions/old.jsonl')
    tabStore.setLeafCodexSessionId(tab.id, paneId, CODEX_ID, '/sessions/new.jsonl')
    const leaf = tabStore.get(tab.id)!.tree as { codexRolloutPath?: string }
    expect(leaf.codexRolloutPath).toBe('/sessions/new.jsonl')
  })
})

describe('TabStore.scheduleCodexSessionDetection', () => {
  const HELD_ID = '019f6a46-246a-7d90-9d96-9478c99a69d0'
  const FOUND_ID = '029f6a46-246a-7d90-9d96-9478c99a69d1'

  function addCodexTab(codexSessionId?: string) {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd',
      cwd: '/proj',
      title: 'codex',
      paneKind: 'codex',
      codexSessionId,
    })
    return { tab, paneId: (tab.tree as { id: string }).id }
  }

  function leafOf(tabId: string) {
    return tabStore.get(tabId)!.tree as { codexSessionId?: string; codexRolloutPath?: string }
  }

  /** Schedule explicitly (not just via addTab's own scheduling) and run the
   *  +3s attempt to completion under fake timers. */
  async function runDetection(tabId: string, paneId: string) {
    tabStore.scheduleCodexSessionDetection(tabId, paneId, 'pty-A', '/proj')
    await vi.advanceTimersByTimeAsync(3500)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    spawnedAtMs = 1_000 // PTY alive — detection attempts run
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('adopts the detected session for a pane with no prior id', async () => {
    codexDiscoveryState.detectResult = {
      sessionId: FOUND_ID,
      rolloutPath: '/sessions/r1.jsonl',
      startedAtMs: 2_000,
    }
    const { tab, paneId } = addCodexTab()
    await runDetection(tab.id, paneId)
    expect(leafOf(tab.id).codexSessionId).toBe(FOUND_ID)
    expect(leafOf(tab.id).codexRolloutPath).toBe('/sessions/r1.jsonl')
  })

  it('never re-binds a pane whose held session still has a live rollout to a DIFFERENT id', async () => {
    // A restored pane appends to its old rollout (started before this PTY),
    // so a different-id match in the window is a sibling/external session.
    codexDiscoveryState.rolloutExists = true
    codexDiscoveryState.detectResult = {
      sessionId: FOUND_ID,
      rolloutPath: '/sessions/other.jsonl',
      startedAtMs: 2_000,
    }
    const { tab, paneId } = addCodexTab(HELD_ID)
    await runDetection(tab.id, paneId)
    expect(leafOf(tab.id).codexSessionId).toBe(HELD_ID)
  })

  it('adopts a different id when the held rollout is gone (`resume --last` fallback pane)', async () => {
    codexDiscoveryState.rolloutExists = false
    codexDiscoveryState.detectResult = {
      sessionId: FOUND_ID,
      rolloutPath: '/sessions/last.jsonl',
      startedAtMs: 2_000,
    }
    const { tab, paneId } = addCodexTab(HELD_ID)
    await runDetection(tab.id, paneId)
    expect(leafOf(tab.id).codexSessionId).toBe(FOUND_ID)
  })

  it('ignores a delayed detector from a different PTY lifetime', async () => {
    codexDiscoveryState.rolloutExists = false
    codexDiscoveryState.detectResult = { sessionId: FOUND_ID, rolloutPath: '/sessions/new.jsonl', startedAtMs: 2000 }
    const { tab, paneId } = addCodexTab(HELD_ID)
    tabStore.scheduleCodexSessionDetection(tab.id, paneId, 'old-dead-pty', '/proj')
    await vi.advanceTimersByTimeAsync(3500)
    expect(leafOf(tab.id).codexSessionId).toBe(HELD_ID)
  })

  it('same-id match still refreshes the rollout path (resume forked a new file)', async () => {
    codexDiscoveryState.rolloutExists = true
    codexDiscoveryState.detectResult = {
      sessionId: HELD_ID,
      rolloutPath: '/sessions/forked.jsonl',
      startedAtMs: 2_000,
    }
    const { tab, paneId } = addCodexTab(HELD_ID)
    await runDetection(tab.id, paneId)
    expect(leafOf(tab.id).codexSessionId).toBe(HELD_ID)
    expect(leafOf(tab.id).codexRolloutPath).toBe('/sessions/forked.jsonl')
  })
})

// 269 (#133): BirdBite 28 Sep — queue, hourly and daily graph nodes spawned within seconds in one repo; guessing
// by cwd + start time bound the hourly pane to the daily worker's conversation and the queue pane to the hourly
// one. A pane's conversation now comes from its own Codex hook; guesses wait while an unbound sibling shares the cwd.
describe('269 · Codex pane ↔ conversation binding by hook identity (#133)', () => {
  const QUEUE = '01a0e8c2-75bc-78e2-8948-1dd68dc4e5f8'
  const HOURLY = '01a0e8c3-5ff2-7640-b1f7-b8e81e520681'
  const DAILY = '01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8'
  const add = (pty: string, cwd = '/birdbite') => {
    const tab = tabStore.addTab({ sessionId: pty, domainId: 'd', cwd, title: 'codex', paneKind: 'codex' })
    return { tabId: tab.id, paneId: (tab.tree as { id: string }).id }
  }
  const leaf = (tabId: string) => tabStore.get(tabId)!.tree as { codexSessionId?: string; codexSessionSource?: string }

  beforeEach(() => {
    vi.useFakeTimers()
    spawnedAtMs = 1_000
    codexDiscoveryState.rolloutExists = true
    codexDiscoveryState.cliSessions = { [QUEUE]: '/birdbite', [HOURLY]: '/birdbite', [DAILY]: '/birdbite' }
  })
  afterEach(() => {
    codexDiscoveryState.detectResult = null
    codexDiscoveryState.cliSessions = {}
    vi.useRealTimers()
  })

  it('RED on 254: no cwd guess while an unbound Codex sibling shares the cwd — the guess would take its conversation', async () => {
    const queue = add('pty-queue')
    const hourly = add('pty-hourly')
    add('pty-daily')
    // The daily worker's rollout appeared first (its brief landed first): the earliest candidate after spawn.
    codexDiscoveryState.detectResult = { sessionId: DAILY, rolloutPath: '/sessions/daily.jsonl', startedAtMs: 2_000 }
    tabStore.scheduleCodexSessionDetection(hourly.tabId, hourly.paneId, 'pty-hourly', '/birdbite')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(leaf(hourly.tabId).codexSessionId).toBeUndefined()
    expect(leaf(queue.tabId).codexSessionId).toBeUndefined()
  })

  it('715: a sibling sitting on a Codex start screen (it has begun no conversation) does not defer the guess', async () => {
    // the agent, 26 Nov: three Restock siblings sat on Codex 0.172's trust screen for a day; each deferred the others' and
    // her guess 12,902 times, so her pane had no conversation id and its human-prompt wait could not clear.
    const queue = add('pty-queue')
    const hourly = add('pty-hourly')
    add('pty-daily')
    onStartScreen.add('pty-queue'); onStartScreen.add('pty-daily')
    try {
      codexDiscoveryState.detectResult = { sessionId: HOURLY, rolloutPath: '/sessions/hourly.jsonl', startedAtMs: 2_000 }
      tabStore.scheduleCodexSessionDetection(hourly.tabId, hourly.paneId, 'pty-hourly', '/birdbite')
      await vi.advanceTimersByTimeAsync(11_000)
      expect(leaf(hourly.tabId).codexSessionId).toBe(HOURLY)
      expect(leaf(queue.tabId).codexSessionId).toBeUndefined()
    } finally { onStartScreen.clear() } // the 254 test above is the control: siblings at their composer still defer
  })

  it('each pane binds the conversation its own hook reports — in any brief order', () => {
    const queue = add('pty-queue'), hourly = add('pty-hourly'), daily = add('pty-daily')
    expect(tabStore.bindCodexSessionFromHook('pty-daily', DAILY)).toBe('bound')
    expect(tabStore.bindCodexSessionFromHook('pty-queue', QUEUE)).toBe('bound')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('bound')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('same')
    expect([leaf(queue.tabId), leaf(hourly.tabId), leaf(daily.tabId)]).toEqual([
      expect.objectContaining({ codexSessionId: QUEUE, codexSessionSource: 'hook' }),
      expect.objectContaining({ codexSessionId: HOURLY, codexSessionSource: 'hook' }),
      expect.objectContaining({ codexSessionId: DAILY, codexSessionSource: 'hook' }),
    ])
  })

  it('a hook overrides a wrong guess and releases the conversation from the pane that guessed it', () => {
    const hourly = add('pty-hourly'), daily = add('pty-daily')
    // The 28 Sep state: the hourly pane holds the daily worker's conversation by guess.
    tabStore.setLeafCodexSessionId(hourly.tabId, hourly.paneId, DAILY, '/sessions/daily.jsonl')
    expect(tabStore.bindCodexSessionFromHook('pty-daily', DAILY)).toBe('bound')
    expect(leaf(daily.tabId)).toMatchObject({ codexSessionId: DAILY, codexSessionSource: 'hook' })
    expect(leaf(hourly.tabId).codexSessionId).toBeUndefined()
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('bound')
    expect(leaf(hourly.tabId)).toMatchObject({ codexSessionId: HOURLY, codexSessionSource: 'hook' })
  })

  it('a guess never replaces a hook-proven conversation, and a second pane cannot take one by hook', async () => {
    const hourly = add('pty-hourly'), daily = add('pty-daily')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('bound')
    tabStore.setLeafCodexSessionId(hourly.tabId, hourly.paneId, DAILY, '/sessions/daily.jsonl')
    expect(leaf(hourly.tabId).codexSessionId).toBe(HOURLY)
    codexDiscoveryState.detectResult = { sessionId: DAILY, rolloutPath: '/sessions/daily.jsonl', startedAtMs: 2_000 }
    tabStore.scheduleCodexSessionDetection(hourly.tabId, hourly.paneId, 'pty-hourly', '/birdbite')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(leaf(hourly.tabId).codexSessionId).toBe(HOURLY)
    expect(tabStore.bindCodexSessionFromHook('pty-daily', HOURLY)).toBe('refused')
    expect(leaf(daily.tabId).codexSessionId).not.toBe(HOURLY)
  })

  it('a hook session from another cwd (a nested codex elsewhere) is refused; one not on disk yet binds when it appears', async () => {
    const hourly = add('pty-hourly')
    codexDiscoveryState.cliSessions = { [DAILY]: '/elsewhere' }
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', DAILY)).toBe('refused')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('pending') // rollout written lazily
    expect(leaf(hourly.tabId).codexSessionId).toBeUndefined()
    codexDiscoveryState.cliSessions = { [HOURLY]: '/birdbite' }
    await vi.advanceTimersByTimeAsync(1_100)
    expect(leaf(hourly.tabId)).toMatchObject({ codexSessionId: HOURLY, codexSessionSource: 'hook' })
  })

  it('guess-only fallback (no hooks): a lone Codex pane in its cwd is still bound by cwd + start time', async () => {
    const lone = add('pty-lone', '/solo')
    codexDiscoveryState.detectResult = { sessionId: QUEUE, rolloutPath: '/sessions/q.jsonl', startedAtMs: 2_000 }
    tabStore.scheduleCodexSessionDetection(lone.tabId, lone.paneId, 'pty-lone', '/solo')
    await vi.advanceTimersByTimeAsync(3_500)
    expect(leaf(lone.tabId).codexSessionId).toBe(QUEUE)
    expect(leaf(lone.tabId).codexSessionSource).toBeUndefined()
  })

  it('r2 (F1): the graph runner is told each time a pane\'s own hook binds or re-confirms its conversation, never on a refusal', () => {
    const seen: string[] = []
    tabStore.onCodexHookBound((pty, id) => seen.push(`${pty}:${id}`))
    add('pty-hourly')
    codexDiscoveryState.cliSessions = { [HOURLY]: '/birdbite', [DAILY]: '/elsewhere' }
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', DAILY)).toBe('refused')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('bound')
    expect(tabStore.bindCodexSessionFromHook('pty-hourly', HOURLY)).toBe('same')
    expect(seen).toEqual([`pty-hourly:${HOURLY}`, `pty-hourly:${HOURLY}`])
  })

  it('r2 (F2): a pane whose cwd is spelled in another case is the same directory for its hook (case-insensitive volumes)', async () => {
    const fs = await import('fs'), os = await import('os'), path = await import('path')
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw269-case-')))
    const upper = path.join(path.dirname(real), path.basename(real).toUpperCase())
    try {
      if (!fs.existsSync(upper)) return // case-sensitive volume: another spelling is another directory
      add('pty-upper', upper)
      codexDiscoveryState.cliSessions = { [HOURLY]: real }
      expect(tabStore.bindCodexSessionFromHook('pty-upper', HOURLY)).toBe('bound')
    } finally { fs.rmSync(real, { recursive: true, force: true }) }
  })

  it('r2 (F2): a trailing slash on a symlinked spelling is the same cwd; a genuinely different directory stays refused', async () => {
    const fs = await import('fs'), os = await import('os'), path = await import('path')
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hw269-alias-')))
    const real = path.join(dir, 'real'), other = path.join(dir, 'other'), alias = path.join(dir, 'alias')
    fs.mkdirSync(real); fs.mkdirSync(other); fs.symlinkSync(real, alias)
    try {
      add('pty-slash', `${alias}/`)
      codexDiscoveryState.cliSessions = { [HOURLY]: real, [DAILY]: other }
      expect(tabStore.bindCodexSessionFromHook('pty-slash', DAILY)).toBe('refused')
      expect(tabStore.bindCodexSessionFromHook('pty-slash', HOURLY)).toBe('bound')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('r2 (F3): an unbound sibling blocks the guess whatever its age, until its own hook binds it; a sibling whose PTY is gone never blocks', async () => {
    const old = add('pty-old'), fresh = add('pty-fresh')
    const { ptyManager } = await import('./pty-manager')
    let oldAlive = true
    const spy = vi.spyOn(ptyManager, 'getSpawnedAt').mockImplementation((id) => (id === 'pty-old' ? (oldAlive ? 1_000 : null) : 3 * 3_600_000))
    try {
      codexDiscoveryState.detectResult = { sessionId: DAILY, rolloutPath: '/sessions/daily.jsonl', startedAtMs: 3 * 3_600_000 + 500 }
      tabStore.scheduleCodexSessionDetection(fresh.tabId, fresh.paneId, 'pty-fresh', '/birdbite')
      await vi.advanceTimersByTimeAsync(11_000)
      expect(leaf(fresh.tabId).codexSessionId).toBeUndefined() // 3 h apart, still ambiguous
      oldAlive = false
      tabStore.scheduleCodexSessionDetection(fresh.tabId, fresh.paneId, 'pty-fresh', '/birdbite')
      await vi.advanceTimersByTimeAsync(3_500)
      expect(leaf(fresh.tabId).codexSessionId).toBe(DAILY) // the old pane's process is gone: nothing left to own it
      expect(leaf(old.tabId).codexSessionId).toBeUndefined()
    } finally { spy.mockRestore() }
  })

  it('r2 (F3): once the old sibling\'s own hook binds it, the newer pane may be guessed again', async () => {
    add('pty-old'); const fresh = add('pty-fresh')
    const { ptyManager } = await import('./pty-manager')
    const spy = vi.spyOn(ptyManager, 'getSpawnedAt').mockImplementation((id) => (id === 'pty-old' ? 1_000 : 3 * 3_600_000))
    try {
      expect(tabStore.bindCodexSessionFromHook('pty-old', QUEUE)).toBe('bound')
      codexDiscoveryState.detectResult = { sessionId: DAILY, rolloutPath: '/sessions/daily.jsonl', startedAtMs: 3 * 3_600_000 + 500 }
      tabStore.scheduleCodexSessionDetection(fresh.tabId, fresh.paneId, 'pty-fresh', '/birdbite')
      await vi.advanceTimersByTimeAsync(3_500)
      expect(leaf(fresh.tabId).codexSessionId).toBe(DAILY)
    } finally { spy.mockRestore() }
  })
})

describe('Q2 r2 (review 3): a tab an agent puts on screen is not the human\'s choice', () => {
  it('marks a tab an agent activates, never the one he is already on; his own click or keystroke there clears it', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 'b' })
    // b is active (last added): an agent activating it changes nothing he chose.
    tabStore.setActiveTab('d', b.id, 'agent')
    expect(tabStore.shownByAgent('pty-B')).toBe(false)
    tabStore.setActiveTab('d', a.id, 'agent')
    expect(tabStore.shownByAgent('pty-A')).toBe(true)
    expect(tabStore.shownByAgent('pty-B')).toBe(false)
    tabStore.setActiveTab('d', a.id)
    expect(tabStore.shownByAgent('pty-A')).toBe(false)
    tabStore.setActiveTab('d', b.id, 'agent')
    expect(tabStore.shownByAgent('pty-B')).toBe(true)
    tabStore.markTabInteraction(b.id, true)
    expect(tabStore.shownByAgent('pty-B')).toBe(false)
  })
})

describe('TabStore active-tab persistence (last_active_tab_id)', () => {
  // Regression: activeByDomain used to be mutated in 5 runtime paths but the
  // domains.last_active_tab_id column was only written from setActiveTab.
  // That meant +New Tab, close-active fallback, and move-to-domain all left
  // the DB stale — restart restored the wrong tab. Every mutation must
  // produce a DB write through the shared setActiveByDomain helper.
  const writesWithLastActiveTabId = () =>
    dbWrites.filter((w) => 'lastActiveTabId' in w)

  it('addTab persists the new tab as the active one', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 't' })
    const writes = writesWithLastActiveTabId()
    expect(writes.length).toBeGreaterThan(0)
    expect(writes[writes.length - 1].lastActiveTabId).toBe(tab.id)
  })

  it('setActiveTab persists the explicit choice', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 'b' })
    dbWrites.length = 0
    tabStore.setActiveTab('d', a.id)
    const writes = writesWithLastActiveTabId()
    expect(writes.length).toBeGreaterThan(0)
    expect(writes[writes.length - 1].lastActiveTabId).toBe(a.id)
    void b
  })

  it('closing the active tab persists the fallback', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 'b' })
    // b is now active (last added). Close b — fallback should be a, persisted.
    dbWrites.length = 0
    tabStore.removeTab(b.id)
    const writes = writesWithLastActiveTabId()
    expect(writes.length).toBeGreaterThan(0)
    expect(writes[writes.length - 1].lastActiveTabId).toBe(a.id)
  })

  it('removing the last tab in a domain persists null (no active)', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a' })
    dbWrites.length = 0
    tabStore.removeTab(a.id)
    const writes = writesWithLastActiveTabId()
    expect(writes.length).toBeGreaterThan(0)
    expect(writes[writes.length - 1].lastActiveTabId).toBeNull()
  })

  it('moveTabToDomain persists active on BOTH source + target domains', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd1', cwd: '/', title: 'a' })
    tabStore.addTab({ sessionId: 'pty-B', domainId: 'd1', cwd: '/', title: 'b' })
    tabStore.addTab({ sessionId: 'pty-C', domainId: 'd2', cwd: '/', title: 'c' })
    dbWrites.length = 0
    // Move a (the FIRST tab of d1, currently inactive) into d2.
    tabStore.moveTabToDomain(a.id, 'd2')
    const writes = writesWithLastActiveTabId()
    // d2 should get a write to set a as active (target attach).
    expect(writes.some((w) => w.lastActiveTabId === a.id)).toBe(true)
  })

  it('skips DB writes for the synthetic GLOBAL domain (no row exists)', () => {
    tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/', title: 'a' })
    expect(writesWithLastActiveTabId().length).toBe(0)
  })
})

describe('TabStore view panes', () => {
  // View panes are PTY-less leaves rendered by registered React components
  // (Preview, Pulse). Same chrome as terminal panes (split, rename, color,
  // restore) but no spawn / kill / sweep semantics. Locking these
  // invariants so a future change to the terminal-pane path doesn't
  // silently break the view-pane path.

  it('createViewPane writes a leaf with paneKind=view + viewKind + viewState', () => {
    const tab = tabStore.createViewPane({
      viewKind: 'preview',
      domainId: 'd1',
      title: 'Preview',
      cwd: '/Users/foo',
      initialState: { path: '/tmp/x.png' },
    })
    const leaf = leafOf(tab.tree)
    expect(leaf?.paneKind).toBe('view')
    expect(leaf?.viewKind).toBe('preview')
    expect(leaf?.viewState).toEqual({ path: '/tmp/x.png' })
    expect(tab.title).toBe('Preview')
    expect(tab.domainId).toBe('d1')
  })

  it('createViewPane does NOT spawn a PTY', () => {
    const before = spawnIds.length
    tabStore.createViewPane({ viewKind: 'preview', domainId: null })
    expect(spawnIds.length).toBe(before)
  })

  it('background views preserve the user-selected tab', () => {
    const chosen = tabStore.createViewPane({ viewKind: 'preview', domainId: 'd1' })
    const before = tabStore.snapshot().activeTabByDomain
    const background = tabStore.createViewPane({ viewKind: 'agent-interactions', domainId: 'd1', activate: false })
    expect(background.id).not.toBe(chosen.id)
    expect(tabStore.snapshot().activeTabByDomain).toEqual(before)
  })

  it('createViewPane defaults the tab title from the viewKind', () => {
    const tab = tabStore.createViewPane({ viewKind: 'pulse', domainId: null })
    expect(tab.title).toBe('Pulse')
  })

  it('updateViewState shallow-merges into the leaf', () => {
    const tab = tabStore.createViewPane({
      viewKind: 'preview',
      domainId: null,
      initialState: { path: '/tmp/a.png', zoom: 1 },
    })
    tabStore.updateViewState(tab.id, tab.activePaneId, { path: '/tmp/b.png' })
    const leaf = leafOf(tabStore.get(tab.id)!.tree)
    // Shallow merge: zoom preserved, path replaced.
    expect(leaf?.viewState).toEqual({ path: '/tmp/b.png', zoom: 1 })
  })

  it('updateViewState is a no-op on non-view leaves (terminal panes)', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: null,
      cwd: '/',
      title: 'shell',
      paneKind: 'shell',
    })
    tabStore.updateViewState(tab.id, tab.activePaneId, { path: '/tmp/x.png' })
    const leaf = leafOf(tabStore.get(tab.id)!.tree)
    // The shell leaf must not gain a viewState (the patch shouldn't bleed
    // into terminal-pane data).
    expect(leaf?.viewState).toBeUndefined()
  })

  it('findFirstViewPane returns the matching pane (used by openPreview reuse)', () => {
    const a = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd1', cwd: '/', title: 'shell', paneKind: 'shell',
    })
    const v = tabStore.createViewPane({ viewKind: 'preview', domainId: 'd1' })
    tabStore.addTab({
      sessionId: 'pty-B', domainId: 'd1', cwd: '/', title: 'other', paneKind: 'shell',
    })
    const found = tabStore.findFirstViewPane('d1', 'preview')
    expect(found).toEqual({ tabId: v.id, paneId: v.activePaneId })
    // Sanity: a different viewKind in the same domain returns null.
    expect(tabStore.findFirstViewPane('d1', 'pulse')).toBeNull()
    // And the shell tab itself is never matched.
    expect(found?.tabId).not.toBe(a.id)
  })

  it('findFirstViewPane scopes by domain (preview in d1 ≠ preview in d2)', () => {
    tabStore.createViewPane({ viewKind: 'preview', domainId: 'd1' })
    expect(tabStore.findFirstViewPane('d2', 'preview')).toBeNull()
  })

  it('restoreLeafSessions skips view panes (no PTY to respawn)', () => {
    tabStore.createViewPane({
      viewKind: 'preview',
      domainId: null,
      initialState: { path: '/tmp/x.png' },
    })
    const before = spawnIds.length
    restorePreviouslyLive()
    // No new spawn for the view leaf even though restoreLeafSessions
    // walks every tree.
    expect(spawnIds.length).toBe(before)
  })

  it('restartLeaf / respawnLeaf are no-ops on view leaves', () => {
    const tab = tabStore.createViewPane({ viewKind: 'preview', domainId: null })
    const before = { spawned: spawnIds.length, killed: killed.length }
    tabStore.restartLeaf(tab.id, tab.activePaneId)
    tabStore.respawnLeaf(tab.id, tab.activePaneId)
    expect(spawnIds.length).toBe(before.spawned)
    expect(killed.length).toBe(before.killed)
  })

  it('pane rename propagates to tab title for single-leaf tabs (default sync)', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: null, cwd: '/', title: 'shell', paneKind: 'shell',
    })
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'Backend')
    expect(tabStore.get(tab.id)!.title).toBe('Backend')
    expect(tabStore.get(tab.id)!.userRenamed).toBe(true)
  })

  it('pane rename does NOT clobber an independently-renamed tab title', () => {
    // The new "decouple tabs vs panes" behavior: once the user gives the
    // tab a distinct name via the tab right-click, pane renames stay
    // pane-only. This lets you have a tab titled "Project Alpha" with a
    // pane labelled "Backend" inside.
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: null, cwd: '/', title: 'shell', paneKind: 'shell',
    })
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'Backend') // → both sync to "Backend"
    tabStore.renameTabByUser(tab.id, 'Project Alpha')              // → user diverges tab to "Project Alpha"
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'Frontend')// → only the pane should change
    expect(tabStore.get(tab.id)!.title).toBe('Project Alpha')
    const leaf = leafOf(tabStore.get(tab.id)!.tree)
    expect(leaf?.userTitle).toBe('Frontend')
  })

  it('pane rename CAN re-sync after the tab title catches up to the pane', () => {
    // If the user manually re-syncs the tab title to match the pane,
    // subsequent pane renames should resume propagating. This restores
    // the convenient single-rename UX for users who want it.
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: null, cwd: '/', title: 'shell', paneKind: 'shell',
    })
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'A')
    tabStore.renameTabByUser(tab.id, 'B')        // diverge
    tabStore.renameTabByUser(tab.id, 'A')        // re-sync (tab now == pane userTitle)
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'C')
    expect(tabStore.get(tab.id)!.title).toBe('C')
  })

  it('exposes and searches subgroup membership for agent placement', () => {
    const tab = tabStore.addTab({ sessionId: 'group-worker', domainId: 'd1', cwd: '/x', title: 'Memory review', paneKind: 'claude' })
    tabStore.setTabGroup(tab.id, 'Research')
    expect(tabStore.listTabsForActivation({ projectId: 'd1', query: 'Research' })).toEqual([expect.objectContaining({ tabId: tab.id, group: 'Research' })])
  })

  it('listTabsForActivation returns every tab, scoped by project + query', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd1', cwd: '/x', title: 'Telegram bot', paneKind: 'claude' })
    tabStore.addTab({ sessionId: 'pty-B', domainId: 'd1', cwd: '/y', title: 'BirdBite pipeline', paneKind: 'claude' })
    tabStore.addTab({ sessionId: 'pty-C', domainId: 'd2', cwd: '/z', title: 'Telegram research', paneKind: 'claude' })
    tabStore.addTab({ sessionId: 'pty-D', domainId: null, cwd: '/q', title: 'shell', paneKind: 'shell' })

    // No filter → everything (4 tabs across 3 domain buckets).
    expect(tabStore.listTabsForActivation().length).toBe(4)
    // Project filter d1 → only those two.
    const inD1 = tabStore.listTabsForActivation({ projectId: 'd1' })
    expect(inD1.map((r) => r.tabId).sort()).toEqual(
      [a.id, tabStore.listTabsForActivation({ projectId: 'd1' })[1].tabId].sort(),
    )
    expect(inD1.every((r) => r.projectId === 'd1')).toBe(true)
    // null filter = the global/unassigned bucket.
    expect(tabStore.listTabsForActivation({ projectId: null }).length).toBe(1)
    // query filter is substring + case-insensitive + matches title.
    const tele = tabStore.listTabsForActivation({ query: 'telegram' })
    expect(tele.length).toBe(2)
    // Case-insensitive across the entire haystack — cwd should also hit.
    const byCwd = tabStore.listTabsForActivation({ query: '/Y' })
    expect(byCwd.map((r) => r.title)).toContain('BirdBite pipeline')
    // Combined filters AND together.
    expect(tabStore.listTabsForActivation({ projectId: 'd1', query: 'telegram' }).length).toBe(1)
  })

  it('listTabsForActivation reports the active pane kind / cwd / claudeSessionId', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-K', domainId: 'd9', cwd: '/work', title: 'k', paneKind: 'claude',
      claudeSessionId: 'sess-abc',
    })
    const [row] = tabStore.listTabsForActivation({ projectId: 'd9' })
    expect(row.activePaneKind).toBe('claude')
    expect(row.activePaneCwd).toBe('/work')
    expect(row.activeClaudeSessionId).toBe('sess-abc')
    expect(row.panes).toBe(1)
    expect(row.tabId).toBe(tab.id)
  })

  it('setPaneSize writes splitRatio on the parent branch (a-child = ratio)', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/', title: 't' })
    const split = tabStore.splitPane({
      tabId: tab.id, paneId: tab.activePaneId, direction: 'right', newSessionId: 'pty-B',
    })!
    // a-child is the original pane; set it to 30%.
    tabStore.setPaneSize(split.id, tab.activePaneId, 0.3)
    const tree = tabStore.get(split.id)!.tree as { kind: string; splitRatio?: number }
    expect(tree.kind).toBe('branch')
    expect(tree.splitRatio).toBeCloseTo(0.3)
  })

  it('setPaneSize stores the complement when the target is the b-child', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/', title: 't' })
    const split = tabStore.splitPane({
      tabId: tab.id, paneId: tab.activePaneId, direction: 'right', newSessionId: 'pty-B',
      newPaneId: 'pane-B',
    })!
    // pane-B is the b-child; asking for it at 0.3 means a gets 0.7.
    tabStore.setPaneSize(split.id, 'pane-B', 0.3)
    const tree = tabStore.get(split.id)!.tree as { splitRatio?: number }
    expect(tree.splitRatio).toBeCloseTo(0.7)
  })

  it('setPaneSize clamps to [0.1, 0.9]', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/', title: 't' })
    const split = tabStore.splitPane({
      tabId: tab.id, paneId: tab.activePaneId, direction: 'right', newSessionId: 'pty-B',
    })!
    tabStore.setPaneSize(split.id, tab.activePaneId, 0.001)
    expect((tabStore.get(split.id)!.tree as { splitRatio?: number }).splitRatio).toBeCloseTo(0.1)
    tabStore.setPaneSize(split.id, tab.activePaneId, 5)
    expect((tabStore.get(split.id)!.tree as { splitRatio?: number }).splitRatio).toBeCloseTo(0.9)
  })

  it('setBranchSplitRatio sets the ratio by branch id (drag-persist path)', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/', title: 't' })
    const split = tabStore.splitPane({
      tabId: tab.id, paneId: tab.activePaneId, direction: 'right', newSessionId: 'pty-B',
      branchId: 'br-1',
    })!
    tabStore.setBranchSplitRatio(split.id, 'br-1', 0.42)
    expect((tabStore.get(split.id)!.tree as { splitRatio?: number }).splitRatio).toBeCloseTo(0.42)
  })

  it('getTabDomainId returns the project (or null for global), undefined for unknown', () => {
    const t1 = tabStore.addTab({ sessionId: 'pty-X', domainId: 'd1', cwd: '/', title: 'x' })
    const t2 = tabStore.addTab({ sessionId: 'pty-Y', domainId: null, cwd: '/', title: 'y' })
    expect(tabStore.getTabDomainId(t1.id)).toBe('d1')
    expect(tabStore.getTabDomainId(t2.id)).toBeNull()
    expect(tabStore.getTabDomainId('does-not-exist')).toBeUndefined()
  })

  it('view leaves persist their colorId + userTitle like any other leaf', () => {
    const tab = tabStore.createViewPane({ viewKind: 'preview', domainId: null })
    tabStore.setLeafColor(tab.id, tab.activePaneId, 'teal')
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'My Preview')
    const cached = tabStore.get(tab.id)!
    const leaf = leafOf(cached.tree)
    expect(leaf?.colorId).toBe('teal')
    expect(leaf?.userTitle).toBe('My Preview')
    // Single-leaf propagation: tab title + color follow.
    expect(cached.title).toBe('My Preview')
    expect(cached.colorId).toBe('teal')
  })
})

// ── helpers ─────────────────────────────────────────────────────────

interface LeafLike {
  kind: 'leaf'
  id: string
  sessionId: string
  paneKind?: string
  viewKind?: string
  viewState?: Record<string, unknown>
  colorId?: string
  userTitle?: string
}
interface BranchLike { kind: 'branch'; a: LeafLike | BranchLike; b: LeafLike | BranchLike }
type AnyNode = LeafLike | BranchLike

function collectSessionIds(node: AnyNode): string[] {
  if (node.kind === 'leaf') return [node.sessionId]
  return [...collectSessionIds(node.a), ...collectSessionIds(node.b)]
}

function collectPaneIds(node: AnyNode): string[] {
  if (node.kind === 'leaf') return [node.id]
  return [...collectPaneIds(node.a), ...collectPaneIds(node.b)]
}

function leafOf(node: AnyNode): LeafLike | null {
  if (node.kind === 'leaf') return node
  return leafOf(node.a) ?? leafOf(node.b)
}

function findLeaf(node: AnyNode, pred: (l: LeafLike) => boolean): LeafLike | null {
  if (node.kind === 'leaf') return pred(node) ? node : null
  return findLeaf(node.a, pred) ?? findLeaf(node.b, pred)
}

/**
 * TASK AN — the right dock belongs to ONE main tab.
 *
 * A preview is an artefact of one conversation: the file an agent produced,
 * the path clicked in that terminal. Ungoverned, the dock was a single global
 * pile that followed you into every tab and every project, so whatever was
 * previewed last sat there going stale — and read as though the agent you were
 * currently watching had just produced it.
 */
describe('TabStore preview ownership (TASK AN)', () => {
  const previewPathOf = (tabId: string): string | undefined => {
    const tab = tabStore.list().find((t) => t.id === tabId)
    const leaf = tab && findLeaf(tab.tree as AnyNode, (l) => l.viewKind === 'preview')
    return (leaf?.viewState as { path?: string } | undefined)?.path
  }

  it('gives two tabs their own preview of DIFFERENT files', () => {
    const a = tabStore.openPreviewInRegion('/w/a.md', 'right', undefined, 'd1', 'tab-A')
    const b = tabStore.openPreviewInRegion('/w/b.md', 'right', undefined, 'd1', 'tab-B')
    expect(a.tabId).not.toBe(b.tabId)
    expect(previewPathOf(a.tabId)).toBe('/w/a.md')
    expect(previewPathOf(b.tabId)).toBe('/w/b.md')
    const owners = [a, b].map((r) => tabStore.list().find((t) => t.id === r.tabId)?.ownerTabId)
    expect(owners).toEqual(['tab-A', 'tab-B'])
  })

  it('gives two tabs their own preview of the SAME file', () => {
    // The reuse-by-path shortcut must not reach across owners. Sharing one
    // pane would mean closing it in a tab you cannot see, and re-opening from
    // one tab would re-scroll the other's dock to a different line.
    const a = tabStore.openPreviewInRegion('/w/shared.md', 'right', undefined, 'd1', 'tab-A')
    const b = tabStore.openPreviewInRegion('/w/shared.md', 'right', undefined, 'd1', 'tab-B')
    expect(a.reused).toBe(false)
    expect(b.reused).toBe(false)
    expect(a.tabId).not.toBe(b.tabId)
  })

  it('reuses the pane when the SAME tab re-opens a path (no pile-up)', () => {
    const first = tabStore.openPreviewInRegion('/w/a.md', 'right', undefined, 'd1', 'tab-A')
    const again = tabStore.openPreviewInRegion('/w/a.md', 'right', 42, 'd1', 'tab-A')
    expect(again.reused).toBe(true)
    expect(again.tabId).toBe(first.tabId)
    const dock = tabStore.list().filter((t) => t.region === 'right')
    expect(dock).toHaveLength(1)
  })

  it('keeps each owner\'s dock separate as tabs are switched between', () => {
    tabStore.openPreviewInRegion('/w/a1.md', 'right', undefined, 'd1', 'tab-A')
    tabStore.openPreviewInRegion('/w/b1.md', 'right', undefined, 'd1', 'tab-B')
    tabStore.openPreviewInRegion('/w/a2.md', 'right', undefined, 'd1', 'tab-A')
    const dockOf = (owner: string) =>
      tabStore
        .list()
        .filter((t) => t.region === 'right' && t.ownerTabId === owner)
        .map((t) => previewPathOf(t.id))
        .sort()
    expect(dockOf('tab-A')).toEqual(['/w/a1.md', '/w/a2.md'])
    expect(dockOf('tab-B')).toEqual(['/w/b1.md'])
  })

  it('persists the owner so the dock is restored, not recomputed', () => {
    const r = tabStore.openPreviewInRegion('/w/a.md', 'right', undefined, 'd1', 'tab-A')
    tabStore.flushPendingSync()
    const row = dbInserts.find((w) => w.id === r.tabId)
    expect((row?.meta as { ownerTabId?: string } | undefined)?.ownerTabId).toBe('tab-A')
  })

  it("lands an agent's preview on the AGENT'S tab, not the one on screen", () => {
    // The routing /api/preview performs: the calling pane's PTY session id
    // arrives as x-hormesis-source-pane, resolves to that pane's tab, and that
    // tab owns the artefact. The human may be reading anything at the time —
    // an artefact appearing in an unrelated project reads as if the agent they
    // are watching produced it.
    const agentTab = tabStore.addTab({
      sessionId: 'pty-agent',
      domainId: 'd-birdbite',
      cwd: '/w/BirdBite',
      title: 'agent',
      paneKind: 'claude',
    })
    const humanTab = tabStore.addTab({
      sessionId: 'pty-human',
      domainId: 'd-other',
      cwd: '/w/Other',
      title: 'what the human is reading',
      paneKind: 'shell',
    })

    const caller = tabStore.findLeafBySession('pty-agent')
    expect(caller?.tabId).toBe(agentTab.id)
    const r = tabStore.openPreviewInRegion(
      '/w/BirdBite/report.md',
      'right',
      undefined,
      'd-birdbite',
      caller!.tabId,
    )

    const dockOf = (owner: string) =>
      tabStore.list().filter((t) => t.region === 'right' && t.ownerTabId === owner)
    expect(dockOf(agentTab.id).map((t) => t.id)).toEqual([r.tabId])
    expect(dockOf(humanTab.id)).toEqual([]) // waits for them; never hijacks
  })

  it('never makes a dock tab the project\'s active tab', () => {
    // The active tab is what the main area shows AND what the dock is scoped
    // to. A preview taking that slot blanks the grid and empties the dock —
    // and would drag the human off whatever they were reading.
    const working = tabStore.addTab({
      sessionId: 'pty-A',
      domainId: 'd1',
      cwd: '/w',
      title: 'working here',
      paneKind: 'claude',
    })
    tabStore.setActiveTab('d1', working.id)
    const r = tabStore.openPreviewInRegion('/w/a.md', 'right', undefined, 'd1', working.id)
    expect(tabStore.snapshot().activeTabByDomain['d1']).toBe(working.id)
    expect(tabStore.snapshot().activeTabByDomain['d1']).not.toBe(r.tabId)
  })

  it('leaves an ownerless preview ownerless rather than adopting the caller', () => {
    // Rows written before ownership existed have no recoverable owner. They
    // must not be silently adopted by whoever opens a preview next — that
    // would put a stranger's artefact in your dock.
    const legacy = tabStore.openPreviewInRegion('/w/old.md', 'right', undefined, 'd1')
    const mine = tabStore.openPreviewInRegion('/w/old.md', 'right', undefined, 'd1', 'tab-A')
    expect(mine.reused).toBe(false)
    expect(mine.tabId).not.toBe(legacy.tabId)
    expect(tabStore.list().find((t) => t.id === legacy.tabId)?.ownerTabId).toBeUndefined()
  })
})

/**
 * Startup self-heal. Runs after hydrate and BEFORE any PTY is restored, so a
 * bad claudeSessionId is never resumed. The bar is: it must fix the observed
 * corruption WITHOUT ever destroying a legitimate pointer.
 *
 * These call the private sanitizer directly on a populated cache — init()
 * hydrates from a stubbed empty DB, so there's nothing for it to chew on.
 */
function sanitize(store: unknown) {
  ;(store as { sanitizeSessionOwnership: () => void }).sanitizeSessionOwnership()
}
function sessionIdOf(tabId: string): string | undefined {
  const t = tabStore.list().find((x) => x.id === tabId)
  return (t?.tree as { claudeSessionId?: string } | undefined)?.claudeSessionId
}

describe('TabStore startup self-heal', () => {
  beforeEach(() => {
    for (const k of Object.keys(sessionCwds)) delete sessionCwds[k]
  })

  it('clears a cross-project claim when another pane validly owns it', () => {
    sessionCwds['s-bb'] = '/Work/BirdBite'
    const good = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd1', cwd: '/Work/BirdBite',
      title: 'pipeline', paneKind: 'claude', claudeSessionId: 's-bb',
    })
    const bad = tabStore.addTab({
      sessionId: 'pty-B', domainId: 'd2', cwd: '/Work/MathProof',
      title: 'pipeline', paneKind: 'claude', claudeSessionId: 's-bb',
    })
    sanitize(tabStore)
    expect(sessionIdOf(good.id)).toBe('s-bb')
    expect(sessionIdOf(bad.id)).toBeUndefined()
  })

  it('NEVER orphans: keeps a lone cross-project claim when the recorded path is GONE', () => {
    // Session recorded at the project's OLD path, which no longer exists —
    // moved and deleted are indistinguishable here, so clearing could lose the
    // resume for a conversation nobody else owns. Keep it.
    sessionCwds['s-moved'] = '/Work/OldName-does-not-exist'
    const only = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd1', cwd: '/Work/NewName',
      title: 'moved project', paneKind: 'claude', claudeSessionId: 's-moved',
    })
    sanitize(tabStore)
    expect(sessionIdOf(only.id)).toBe('s-moved')
  })

  it('DOES clear a lone cross-project claim when the real owner still exists', () => {
    // THE LOGRAVEN → ROBOSHOP CASE. The sweep used to keep this: with no valid
    // claim to beat it, the foreign leaf won its own election and "never
    // orphan" protected it. But the recorded cwd is a live directory in a
    // different tree — positive evidence that nothing moved and this pane is
    // simply holding another project's conversation.
    const owner = mkdtempSync(join(tmpdir(), 'hw-owner-'))
    const other = mkdtempSync(join(tmpdir(), 'hw-other-'))
    try {
      sessionCwds['s-foreign'] = owner
      const only = tabStore.addTab({
        sessionId: 'pty-A', domainId: 'd1', cwd: other,
        title: 'Reel generation', paneKind: 'claude', claudeSessionId: 's-foreign',
      })
      sanitize(tabStore)
      expect(sessionIdOf(only.id)).toBeUndefined()
    } finally {
      rmSync(owner, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })

  it('still keeps a lone claim when the recorded path is the SAME live tree', () => {
    // The existence check must not turn every lone claim into a casualty — a
    // pane legitimately owning its own conversation is the common case.
    const proj = mkdtempSync(join(tmpdir(), 'hw-proj-'))
    try {
      sessionCwds['s-mine'] = proj
      const t = tabStore.addTab({
        sessionId: 'pty-A', domainId: 'd1', cwd: proj,
        title: 'mine', paneKind: 'claude', claudeSessionId: 's-mine',
      })
      sanitize(tabStore)
      expect(sessionIdOf(t.id)).toBe('s-mine')
    } finally {
      rmSync(proj, { recursive: true, force: true })
    }
  })

  it('de-duplicates same-project claims, keeping exactly one', () => {
    sessionCwds['s-dup'] = '/Work/LogRaven'
    const a = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/Work/LogRaven',
      title: 'kubectl', paneKind: 'claude', claudeSessionId: 's-dup',
    })
    const b = tabStore.addTab({
      sessionId: 'pty-B', domainId: 'd', cwd: '/Work/LogRaven',
      title: 'kubectl', paneKind: 'claude', claudeSessionId: 's-dup',
    })
    sanitize(tabStore)
    const kept = [a, b].filter((t) => sessionIdOf(t.id) === 's-dup')
    expect(kept).toHaveLength(1)
  })

  it('majority title wins, so the odd-one-out loses the conversation', () => {
    sessionCwds['s-maj'] = '/Work/BirdBite'
    const p1 = tabStore.addTab({ sessionId: 'p1', domainId: 'd', cwd: '/Work/BirdBite',
      title: 'pipeline-polish', paneKind: 'claude', claudeSessionId: 's-maj' })
    const odd = tabStore.addTab({ sessionId: 'p2', domainId: 'd', cwd: '/Work/BirdBite',
      title: 'Investigate Airbnb PDF', paneKind: 'claude', claudeSessionId: 's-maj' })
    const p3 = tabStore.addTab({ sessionId: 'p3', domainId: 'd', cwd: '/Work/BirdBite',
      title: 'pipeline-polish', paneKind: 'claude', claudeSessionId: 's-maj' })
    sanitize(tabStore)
    expect(sessionIdOf(odd.id)).toBeUndefined()
    const kept = [p1, p3].filter((t) => sessionIdOf(t.id) === 's-maj')
    expect(kept).toHaveLength(1)
  })

  it('leaves a correctly-owned session completely alone', () => {
    sessionCwds['s-ok'] = '/Work/Foo'
    const t = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/Work/Foo',
      title: 'foo', paneKind: 'claude', claudeSessionId: 's-ok',
    })
    sanitize(tabStore)
    expect(sessionIdOf(t.id)).toBe('s-ok')
  })

  it('accepts a worktree pane whose cwd sits under the project', () => {
    sessionCwds['s-wt'] = '/Work/Proj/.claude/worktrees/feat'
    const t = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/Work/Proj',
      title: 'wt', paneKind: 'claude', claudeSessionId: 's-wt',
    })
    sanitize(tabStore)
    expect(sessionIdOf(t.id)).toBe('s-wt')
  })

  it('unknown provenance is never treated as wrong-project', () => {
    // No entry in sessionCwds → transcript gone/unreadable. Must keep it.
    const t = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/Work/Whatever',
      title: 'unknown', paneKind: 'claude', claudeSessionId: 's-unknown',
    })
    sanitize(tabStore)
    expect(sessionIdOf(t.id)).toBe('s-unknown')
  })

  it('never touches non-claude panes', () => {
    sessionCwds['s-x'] = '/Work/Elsewhere'
    const t = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/Work/Here',
      title: 'shell', paneKind: 'shell', claudeSessionId: 's-x',
    })
    sanitize(tabStore)
    expect(sessionIdOf(t.id)).toBe('s-x')
  })
})

describe('TabStore recent-agent interaction ordering', () => {
  // The Recent list must reflect what the HUMAN touched. Output activity is
  // deliberately not a signal here: with ~35 panes, a chatty background agent
  // would otherwise push the pane you were just working in off the list.
  it('selects agent tabs; opening one already counts (ORDER is tested separately)', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'first', paneKind: 'claude' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 'second', paneKind: 'claude' })
    // Opening an agent IS an interaction now (TASK N), so this appears too.
    // A pane with no agent in it still never does — see the shell case below.
    tabStore.addTab({ sessionId: 'pty-C', domainId: 'd', cwd: '/', title: 'opened only', paneKind: 'claude' })
    tabStore.addTab({ sessionId: 'pty-S', domainId: 'd', cwd: '/', title: 'a shell', paneKind: 'shell' })

    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(a.id)
    vi.setSystemTime(new Date(2_000_000))
    tabStore.markTabInteraction(b.id)

    // Membership is recency-driven; row ORDER is stable (project, then title)
    // and is covered in "recent list — stable order, sticky membership".
    const recent = tabStore.listRecentAgentTabs(5)
    expect(recent.map((r) => r.title).sort()).toEqual(['first', 'opened only', 'second'])
    expect(recent.map((r) => r.title)).not.toContain('a shell')
  })

  it('re-touching an older tab keeps it in the set (position is stable, by design)', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    const b = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/', title: 'b', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(a.id)
    vi.setSystemTime(new Date(2_000_000))
    tabStore.markTabInteraction(b.id)
    vi.setSystemTime(new Date(3_000_000))
    tabStore.markTabInteraction(a.id)
    expect(tabStore.listRecentAgentTabs(5).map((r) => r.title).sort()).toEqual(['a', 'b'])
  })

  it('throttles stamps so typing does not rewrite the tab on every keystroke', () => {
    // Clock first: creation stamps too now, and a creation timestamp in the
    // future would swallow the stamps under test.
    vi.setSystemTime(new Date(999_000))
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(a.id)
    const first = tabStore.listRecentAgentTabs(1)[0].lastInteractionAt
    vi.setSystemTime(new Date(1_000_500)) // half a second later
    tabStore.markTabInteraction(a.id)
    expect(tabStore.listRecentAgentTabs(1)[0].lastInteractionAt).toBe(first)
    vi.setSystemTime(new Date(1_030_000)) // past the throttle window
    tabStore.markTabInteraction(a.id)
    expect(tabStore.listRecentAgentTabs(1)[0].lastInteractionAt).toBe(1_030_000)
  })

  it('only lists tabs that actually hold an agent pane', () => {
    const shell = tabStore.addTab({ sessionId: 'pty-S', domainId: 'd', cwd: '/', title: 'just a shell', paneKind: 'shell' })
    const agent = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'an agent', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(shell.id)
    vi.setSystemTime(new Date(2_000_000))
    tabStore.markTabInteraction(agent.id)
    expect(tabStore.listRecentAgentTabs(5).map((r) => r.title)).toEqual(['an agent'])
  })

  it('drops a row as soon as its tab is gone', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(a.id)
    expect(tabStore.listRecentAgentTabs(5)).toHaveLength(1)
    tabStore.removeTab(a.id)
    expect(tabStore.listRecentAgentTabs(5)).toHaveLength(0)
  })

  it('carries the agent session ids so the row can show live state', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markTabInteraction(a.id)
    expect(tabStore.listRecentAgentTabs(1)[0].sessionIds).toEqual(['pty-A'])
  })

  it('stamps by session id, for the keystroke path', () => {
    const a = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    vi.setSystemTime(new Date(1_000_000))
    tabStore.markInteractionBySession('pty-A')
    expect(tabStore.listRecentAgentTabs(1)[0].tabId).toBe(a.id)
    // Unknown session is a no-op, not a throw.
    expect(() => tabStore.markInteractionBySession('nope')).not.toThrow()
  })

  it('respects the cap', () => {
    for (let i = 0; i < 12; i++) {
      const t = tabStore.addTab({ sessionId: `pty-${i}`, domainId: 'd', cwd: '/', title: `t${i}`, paneKind: 'claude' })
      vi.setSystemTime(new Date(1_000_000 + i * 60_000))
      tabStore.markTabInteraction(t.id)
    }
    expect(tabStore.listRecentAgentTabs(7)).toHaveLength(7)
  })
})

describe('TabStore per-leaf spawn geometry', () => {
  // The corruption this prevents: PTYs used to spawn at a GLOBAL "last resized
  // pane" size. With splits, a narrow pane's width became the spawn size for a
  // full-width one, `claude --resume` painted the whole transcript at that
  // width, and the real fit then re-wrapped it — stray spaces and broken
  // alignment, visible only when scrolling back.
  it('records a pane geometry on its own leaf', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    tabStore.setLeafGeometry('pty-A', 203, 51)
    const leaf = tabStore.get(tab.id)!.tree as { cols?: number; rows?: number }
    expect(leaf.cols).toBe(203)
    expect(leaf.rows).toBe(51)
  })

  it('keeps each pane geometry separate — one pane never sets another size', () => {
    const wide = tabStore.addTab({ sessionId: 'pty-WIDE', domainId: 'd', cwd: '/', title: 'wide', paneKind: 'claude' })
    const narrow = tabStore.addTab({ sessionId: 'pty-NARROW', domainId: 'd', cwd: '/', title: 'narrow', paneKind: 'claude' })
    tabStore.setLeafGeometry('pty-WIDE', 220, 50)
    tabStore.setLeafGeometry('pty-NARROW', 64, 50)
    expect((tabStore.get(wide.id)!.tree as { cols?: number }).cols).toBe(220)
    expect((tabStore.get(narrow.id)!.tree as { cols?: number }).cols).toBe(64)
  })

  it('ignores degenerate sizes from a pane mid-layout-transition', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    tabStore.setLeafGeometry('pty-A', 120, 40)
    tabStore.setLeafGeometry('pty-A', 0, 0)
    tabStore.setLeafGeometry('pty-A', 1, 1)
    tabStore.setLeafGeometry('pty-A', NaN, 40)
    expect((tabStore.get(tab.id)!.tree as { cols?: number }).cols).toBe(120)
  })

  it('spawns a restored pane at ITS OWN persisted geometry', async () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'a', paneKind: 'claude' })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    tabStore.setLeafGeometry('pty-A', 97, 33)
    spawnOpts.length = 0
    restorePreviouslyLive()
    const claudeSpawn = spawnOpts.find((o) => o.kind === 'claude')
    expect(claudeSpawn).toBeDefined()
    expect(claudeSpawn!.cols).toBe(97)
    expect(claudeSpawn!.rows).toBe(33)
    expect(tab.id).toBeTruthy()
  })

  it('passes no geometry for a pane that has never been fitted (create falls back to 80x24)', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-NEW', domainId: 'd', cwd: '/', title: 'new', paneKind: 'claude' })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    restorePreviouslyLive()
    const claudeSpawn = spawnOpts.find((o) => o.kind === 'claude')
    expect(claudeSpawn).toBeDefined()
    expect(claudeSpawn!.cols).toBeUndefined()
  })
})

describe('TabStore recent list — stable order, sticky membership', () => {
  // Recency decides WHO is in the list; a stable key decides WHERE each row
  // sits. An MRU-ordered list reshuffles under the cursor and destroys the
  // spatial memory that makes a short list fast to use.
  function agentTab(id: string, domainId: string, title: string) {
    return tabStore.addTab({ sessionId: `pty-${id}`, domainId, cwd: '/', title, paneKind: 'claude' })
  }
  /** One interaction burst (the stamp is throttled, so advance past it). */
  let clock = 1_000_000
  function touch(tabId: string, times = 1) {
    for (let i = 0; i < times; i++) {
      clock += 30_000
      vi.setSystemTime(new Date(clock))
      tabStore.markTabInteraction(tabId)
    }
  }

  it('orders by project then title, NOT by recency', () => {
    const a = agentTab('A', 'zeta', 'alpha')
    const b = agentTab('B', 'alpha', 'beta')
    const c = agentTab('C', 'alpha', 'aardvark')
    touch(a.id); touch(b.id); touch(c.id)
    // Interacted in the order A, B, C — an MRU list would read C, B, A.
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.title)).toEqual([
      'aardvark', // alpha project, first title
      'beta',     // alpha project, second title
      'alpha',    // zeta project
    ])
  })

  // THE regression this exists for.
  it('never moves a row that stays in the set, however you interact', () => {
    const ids = ['A', 'B', 'C', 'D'].map((n, i) => agentTab(n, `proj${i}`, `tab ${n}`))
    for (const t of ids) touch(t.id)
    const before = tabStore.listRecentAgentTabs(7).map((r) => r.tabId)

    // Hammer them in every order; membership is unchanged, so order must be too.
    touch(ids[3].id); touch(ids[0].id); touch(ids[2].id); touch(ids[1].id); touch(ids[3].id)
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toEqual(before)

    touch(ids[0].id, 3)
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toEqual(before)
  })

  it('fills a free slot on a single interaction', () => {
    const a = agentTab('A', 'p', 'a')
    touch(a.id)
    expect(tabStore.listRecentAgentTabs(7)).toHaveLength(1)
  })

  it('will not let a single interaction displace an incumbent', () => {
    const members = ['A', 'B'].map((n) => agentTab(n, 'p', `tab ${n}`))
    for (const m of members) touch(m.id, 2)
    // Establish membership first — free slots are filled by anyone, so the
    // hysteresis only applies once the list is actually occupied.
    expect(tabStore.listRecentAgentTabs(2)).toHaveLength(2)
    const newcomer = agentTab('C', 'p', 'tab C')
    touch(newcomer.id) // one burst only
    const ids = tabStore.listRecentAgentTabs(2).map((r) => r.tabId)
    expect(ids).not.toContain(newcomer.id)
    expect(ids.sort()).toEqual(members.map((m) => m.id).sort())
  })

  it('admits a newcomer with a real usage history, evicting the COLDEST row', () => {
    vi.setSystemTime(new Date(clock))
    const cold = agentTab('COLD', 'p', 'cold')
    const warm = agentTab('WARM', 'p', 'warm')
    touch(cold.id, 2)
    touch(warm.id, 2)
    expect(tabStore.listRecentAgentTabs(2)).toHaveLength(2) // slots occupied
    const newcomer = agentTab('NEW', 'p', 'newcomer')
    touch(newcomer.id, 2)
    const ids = tabStore.listRecentAgentTabs(2).map((r) => r.tabId)
    expect(ids).toContain(newcomer.id)
    expect(ids).toContain(warm.id)
    expect(ids).not.toContain(cold.id) // the least-recently-used one lost the slot
  })

  it('does not thrash between two panes on alternating interactions', () => {
    const held = ['A', 'B'].map((n) => agentTab(n, 'p', `tab ${n}`))
    for (const t of held) touch(t.id, 2)
    expect(tabStore.listRecentAgentTabs(2)).toHaveLength(2) // slots occupied
    const outsider = agentTab('OUT', 'p', 'outsider')
    const seen = new Set<string>()
    for (let i = 0; i < 6; i++) {
      touch(held[0].id)
      touch(outsider.id)
      seen.add(tabStore.listRecentAgentTabs(2).map((r) => r.tabId).sort().join(','))
    }
    // The set settles instead of swapping back and forth every round.
    expect(seen.size).toBeLessThanOrEqual(2)
    // …and the pane being actively used is never the one evicted.
    expect(tabStore.listRecentAgentTabs(2).map((r) => r.tabId)).toContain(held[0].id)
  })

  it('drops a member whose tab is gone', () => {
    const a = agentTab('A', 'p', 'a')
    const b = agentTab('B', 'p', 'b')
    touch(a.id); touch(b.id)
    tabStore.removeTab(a.id)
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toEqual([b.id])
  })
})

describe('TabStore recent list — restored, not recomputed (TASK AG/AH)', () => {
  /**
   * "Reopen where we left": the SAME rows in the SAME order after a restart.
   *
   * That only holds if the list is a pure function of PERSISTED state. Two ways
   * it can rot: membership that depends on the order calls happened to arrive
   * in this process, and boot activity stamping fresh interaction times so the
   * list reshuffles on every launch.
   */
  function agentTab(id: string, domainId: string, title: string, at: number) {
    const t = tabStore.addTab({
      sessionId: `pty-${id}`, domainId, cwd: '/', title, paneKind: 'claude',
    })
    vi.setSystemTime(new Date(at))
    tabStore.markTabInteraction(t.id)
    return t
  }
  /** Everything a fresh process would NOT inherit: the in-memory membership. */
  function simulateRestart() {
    ;(tabStore as unknown as { recentMembers: string[] }).recentMembers = []
  }

  it('produces the identical list after a restart', () => {
    vi.setSystemTime(new Date(5_000_000_000_000))
    agentTab('R1', 'billy', 'ingest', 5_000_000_100_000)
    agentTab('R2', 'robo', 'reels', 5_000_000_200_000)
    agentTab('R3', 'pnp', 'collatz', 5_000_000_300_000)
    const before = tabStore.listRecentAgentTabs(7).map((r) => r.tabId)
    expect(before.length).toBeGreaterThanOrEqual(3)

    simulateRestart()
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toEqual(before)
  })

  it('keeps the order identical too, not just the membership', () => {
    vi.setSystemTime(new Date(5_100_000_000_000))
    agentTab('S1', 'zeta', 'alpha', 5_100_000_100_000)
    agentTab('S2', 'alpha', 'omega', 5_100_000_200_000)
    const before = tabStore.listRecentAgentTabs(7).map((r) => `${r.projectName}/${r.title}`)
    simulateRestart()
    const after = tabStore.listRecentAgentTabs(7).map((r) => `${r.projectName}/${r.title}`)
    expect(after).toEqual(before)
  })

  it('does not reshuffle when boot re-activates every tab', () => {
    // The launch sequence touches every restored tab. If any of that counted
    // as engagement, the list would come back in boot order every time —
    // which is the "Recent reshuffles every launch" complaint.
    vi.setSystemTime(new Date(5_200_000_000_000))
    const a = agentTab('T1', 'billy', 'ingest', 5_200_000_100_000)
    const b = agentTab('T2', 'robo', 'reels', 5_200_000_200_000)
    const before = tabStore.listRecentAgentTabs(7).map((r) => r.tabId)
    const stamps = [a, b].map((t) => tabStore.list().find((x) => x.id === t.id)?.lastInteractionAt)

    simulateRestart()
    vi.setSystemTime(new Date(5_900_000_000_000)) // much later: the next launch
    for (const t of [b, a]) tabStore.setActiveTab(t.domainId, t.id, 'restore')

    expect([a, b].map((t) => tabStore.list().find((x) => x.id === t.id)?.lastInteractionAt))
      .toEqual(stamps)
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toEqual(before)
  })
})

describe('TabStore focus sources — only the human counts (TASK AO)', () => {
  /**
   * The signal behind Recent, restore-on-launch and boot revival order is "when
   * did the HUMAN last look at this pane". An agent calling
   * workspace.layout.activateTab moves the view but is not the human looking at
   * anything — counting it reshuffles Recent behind their back and would order
   * the boot queue by what the agents did overnight.
   */
  const stampOf = (id: string) => tabStore.list().find((t) => t.id === id)?.lastInteractionAt

  it('stamps a plain (human) activation', () => {
    const t = tabStore.addTab({
      sessionId: 'pty-H', domainId: 'dfs', cwd: '/', title: 'human', paneKind: 'claude',
    })
    vi.setSystemTime(new Date(4_000_000_000_000))
    tabStore.setActiveTab('dfs', t.id)
    expect(stampOf(t.id)).toBe(4_000_000_000_000)
  })

  it('does NOT stamp an agent activation', () => {
    const t = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'dfs', cwd: '/', title: 'agent moved me', paneKind: 'claude',
    })
    vi.setSystemTime(new Date(4_000_000_100_000))
    const before = stampOf(t.id)
    tabStore.setActiveTab('dfs', t.id, 'agent')
    expect(stampOf(t.id)).toBe(before)
  })

  it('does NOT stamp a boot restore', () => {
    // Boot activity must never reorder Recent, or the list reshuffles on every
    // launch and stops being the thing you left behind.
    const t = tabStore.addTab({
      sessionId: 'pty-R', domainId: 'dfs', cwd: '/', title: 'restored', paneKind: 'claude',
    })
    vi.setSystemTime(new Date(4_000_000_200_000))
    const before = stampOf(t.id)
    tabStore.setActiveTab('dfs', t.id, 'restore')
    expect(stampOf(t.id)).toBe(before)
  })

  it('DOES stamp back/forward navigation — that is the human choosing', () => {
    const t = tabStore.addTab({
      sessionId: 'pty-B', domainId: 'dfs', cwd: '/', title: 'went back here', paneKind: 'claude',
    })
    vi.setSystemTime(new Date(4_000_000_300_000))
    tabStore.setActiveTab('dfs', t.id, 'history')
    expect(stampOf(t.id)).toBe(4_000_000_300_000)
  })

  it('still switches the active tab for an agent — only the STAMP is withheld', () => {
    const a = tabStore.addTab({
      sessionId: 'pty-X', domainId: 'dfs2', cwd: '/', title: 'x', paneKind: 'claude',
    })
    const b = tabStore.addTab({
      sessionId: 'pty-Y', domainId: 'dfs2', cwd: '/', title: 'y', paneKind: 'claude',
    })
    tabStore.setActiveTab('dfs2', a.id)
    tabStore.setActiveTab('dfs2', b.id, 'agent')
    expect(tabStore.snapshot().activeTabByDomain['dfs2']).toBe(b.id)
  })

  it('keeps an agent-visited tab out of Recent when the human never touched it', () => {
    vi.setSystemTime(new Date(4_100_000_000_000))
    const human = tabStore.addTab({
      sessionId: 'pty-HH', domainId: 'dfs3', cwd: '/', title: 'mine', paneKind: 'claude',
    })
    tabStore.setActiveTab('dfs3', human.id)
    vi.setSystemTime(new Date(4_100_000_100_000))
    const agentOnly = tabStore.addTab({
      sessionId: 'pty-AA', domainId: 'dfs3', cwd: '/', title: 'theirs', paneKind: 'claude',
    })
    // addTab seeds a stamp (opening counts), so clear it to model a tab the
    // human never opened — restored at boot and then jumped to by an agent.
    tabStore.setActiveTab('dfs3', agentOnly.id, 'agent')
    vi.setSystemTime(new Date(4_100_000_200_000))
    tabStore.setActiveTab('dfs3', agentOnly.id, 'agent')
    // The agent's repeated visits must not push it above the human's tab.
    const recent = tabStore.listRecentAgentTabs(7).map((r) => r.tabId)
    expect(recent.indexOf(human.id)).toBeLessThan(recent.indexOf(agentOnly.id))
  })
})

describe('TabStore recent list — opening counts as engagement (TASK N)', () => {
  it('a freshly opened agent appears without any typed input', () => {
    const opened = tabStore.addTab({
      sessionId: 'pty-NEW', domainId: 'd', cwd: '/', title: 'just opened', paneKind: 'claude',
    })
    // No markTabInteraction call at all — creation alone must be enough.
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).toContain(opened.id)
  })

  it('a newly opened agent can take an occupied slot immediately', () => {
    // Clock beyond real time: tabs created by earlier tests carry real-time
    // creation stamps, and a fake "now" in the past would look older than them.
    vi.setSystemTime(new Date(3_000_000_000_000))
    const held = ['A', 'B'].map((n) =>
      tabStore.addTab({ sessionId: `pty-${n}`, domainId: 'd', cwd: '/', title: `tab ${n}`, paneKind: 'claude' }),
    )
    vi.setSystemTime(new Date(3_000_000_100_000))
    for (const t of held) tabStore.markTabInteraction(t.id)
    expect(tabStore.listRecentAgentTabs(2)).toHaveLength(2) // slots occupied
    vi.setSystemTime(new Date(3_000_000_200_000))
    const fresh = tabStore.addTab({
      sessionId: 'pty-FRESH', domainId: 'd', cwd: '/', title: 'fresh', paneKind: 'claude',
    })
    // Opening is seeded above the displacement threshold: the human explicitly
    // asked for this pane, so it doesn't wait for a usage history.
    expect(tabStore.listRecentAgentTabs(2).map((r) => r.tabId)).toContain(fresh.id)
  })

  it('opening a SHELL pane does not put it in the agent list', () => {
    const shell = tabStore.addTab({
      sessionId: 'pty-SH', domainId: 'd', cwd: '/', title: 'a shell', paneKind: 'shell',
    })
    expect(tabStore.listRecentAgentTabs(7).map((r) => r.tabId)).not.toContain(shell.id)
  })

  it('focusing a pane counts too', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-F', domainId: 'd', cwd: '/', title: 'focused', paneKind: 'claude',
    })
    const before = tabStore.get(tab.id)!.lastInteractionAt ?? 0
    vi.setSystemTime(new Date(before + 60_000))
    tabStore.setActivePane(tab.id, 'some-other-pane')
    expect(tabStore.get(tab.id)!.lastInteractionAt).toBeGreaterThan(before)
  })
})

// ─────────────────────────────────────────────────────────────────────
// TITLE OWNERSHIP — user > agent > terminal (#98)
//
// One question in three issues: who owns a tab title, and for how long.
// The answer these pin: a human's name is permanent, an agent's is SOFT
// (it layers over the terminal title and expires on ONE rule), and the
// terminal's refreshes continuously underneath both.
// ─────────────────────────────────────────────────────────────────────

describe('TabStore title ownership — agent titles are soft (#98)', () => {
  /** A claude tab whose agent is on screen, currently showing an OSC title. */
  function agentTab(osc = 'Fixing the tab title bug') {
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'Claude Code', paneKind: 'claude',
    })
    tabStore.renameTab(tab.id, osc)
    return tab
  }

  it('an agent rename survives claude repainting the SAME work', () => {
    // THE REASON THE STICKINESS EXISTS (api-server.ts): without it, claude's
    // own title update on the very next turn takes the name straight back.
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    // …several spinner frames of the same words, several times a second.
    tabStore.renameTab(tab.id, '✳ Fixing the tab title bug')
    tabStore.renameTab(tab.id, '⠙ Fixing the tab title bug')
    tabStore.renameTab(tab.id, 'Fixing the tab title bug')
    expect(tabStore.get(tab.id)!.title).toBe('Fix issue #98')
  })

  it('an agent rename survives the terminal moving on ONCE — the boundary it announced', () => {
    // An agent renames itself AT a task boundary and claude repaints its own
    // title at that same boundary, so the first materially-different terminal
    // title after a rename is the announcement arriving late, not a new one.
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Review PR 96')
    tabStore.renameTab(tab.id, '✳ Reviewing the split-tab PR')
    expect(tabStore.get(tab.id)!.title).toBe('Review PR 96')
    // …and keeps surviving repaints of that newly-adopted work.
    tabStore.renameTab(tab.id, '⠹ Reviewing the split-tab PR')
    expect(tabStore.get(tab.id)!.title).toBe('Review PR 96')
  })

  it('THE EXPIRY RULE: an agent title yields once the work moves on again', () => {
    // The one rule, pinned. Not a wall clock and not a turn count — both need
    // a number nobody has measured, and being wrong about it is invisible.
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Review PR 96')
    tabStore.renameTab(tab.id, 'Reviewing the split-tab PR')   // adopted (grace)
    tabStore.renameTab(tab.id, 'Writing the release notes')    // moved on → yield
    expect(tabStore.get(tab.id)!.title).toBe('Writing the release notes')
    expect(tabStore.get(tab.id)!.agentTitleBaseline).toBeUndefined()
    // And having yielded, it stays yielded — terminal titles flow again.
    tabStore.renameTab(tab.id, 'Pushing the branch')
    expect(tabStore.get(tab.id)!.title).toBe('Pushing the branch')
  })

  it('THE OLD BUG: one self-rename no longer discards every OSC title forever', () => {
    // Before #98, renameTab bailed on `tab.userRenamed` — set by the agent's
    // own rename — so freshness depended on the agent remembering to rename
    // again, which is a thing an LLM with no clock does exactly once.
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    for (const osc of ['Reviewing PR 96', 'Writing release notes', 'Debugging the packager']) {
      tabStore.renameTab(tab.id, osc)
    }
    expect(tabStore.get(tab.id)!.title).toBe('Debugging the packager')
  })

  it('a HUMAN rename is permanent — no OSC title and no agent takes it back', () => {
    // A person naming a tab is making a decision, not reporting a status.
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByUser(tab.id, 'Release week')
    tabStore.renameTab(tab.id, 'Reviewing PR 96')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    tabStore.renameTab(tab.id, 'Writing release notes')
    expect(tabStore.get(tab.id)!.title).toBe('Release week')
    expect(tabStore.get(tab.id)!.userRenamed).toBe(true)
  })

  it('a human rename outranks a STANDING agent claim, and the claim does not resurface', () => {
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    tabStore.renameTabByUser(tab.id, 'Release week')
    expect(tabStore.get(tab.id)!.title).toBe('Release week')
    // Releasing the human's lock drops back to TERMINAL titles, not to the
    // agent's — a soft claim the human overrode is spent.
    tabStore.renameTabByUser(tab.id, '')
    tabStore.renameTab(tab.id, 'Reviewing PR 96')
    expect(tabStore.get(tab.id)!.title).toBe('Reviewing PR 96')
  })

  it('an empty agent title releases the claim immediately', () => {
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    tabStore.renameTabByAgent(tab.id, '')
    expect(tabStore.get(tab.id)!.agentTitleBaseline).toBeUndefined()
    tabStore.renameTab(tab.id, 'Fixing the tab title bug')
    expect(tabStore.get(tab.id)!.title).toBe('Fixing the tab title bug')
  })

  it('a re-rename re-arms the grace, so consecutive boundaries both hold', () => {
    const tab = agentTab('Fixing the tab title bug')
    tabStore.renameTabByAgent(tab.id, 'Fix issue #98')
    tabStore.renameTab(tab.id, 'Reviewing PR 96')      // adopted
    tabStore.renameTabByAgent(tab.id, 'Review PR 96')  // agent follows the boundary
    tabStore.renameTab(tab.id, 'Writing release notes')
    expect(tabStore.get(tab.id)!.title).toBe('Review PR 96')
  })

  it('the paint gate still holds: a booting shell cannot name an agent pane', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-BOOT', domainId: 'd', cwd: '/', title: 'Claude Code', paneKind: 'claude',
    })
    unpainted.add('pty-BOOT')
    tabStore.renameTab(tab.id, '~/Work/HormesisWorkspace')
    expect(tabStore.get(tab.id)!.title).toBe('Claude Code')
  })
})

describe('TabStore title ownership — a split tab wears its own name (#96)', () => {
  /** A tab holding `n` claude panes, each with its own OSC title. */
  function splitTab(titles: string[]) {
    let tab = tabStore.addTab({
      sessionId: 'pty-1', domainId: 'd', cwd: '/', title: 'Claude Code', paneKind: 'claude',
    })!
    for (let i = 1; i < titles.length; i++) {
      tab = tabStore.splitPane({
        tabId: tab.id,
        paneId: tab.activePaneId,
        direction: 'right',
        newSessionId: `pty-${i + 1}`,
        newPaneKind: 'claude',
      })!
    }
    const paneIds = leavesOf(tab.id)
    paneIds.forEach((id, i) => {
      tabStore.setPaneTitle(tab.id, id, titles[i], { fromTerminal: true })
    })
    return { tab: tabStore.get(tab.id)!, paneIds }
  }
  function leavesOf(tabId: string): string[] {
    const walk = (n: Record<string, unknown>): string[] =>
      n.kind === 'branch'
        ? [...walk(n.a as Record<string, unknown>), ...walk(n.b as Record<string, unknown>)]
        : [n.id as string]
    return walk(tabStore.get(tabId)!.tree as unknown as Record<string, unknown>)
  }

  it('three agents in one tab: the tab is never silently equal to exactly one of them', () => {
    // The founder's workspace had three tabs all reading `re-verify release
    // checklist` — three different agents each, and the strip claimed one
    // agent's work as the tab's without saying so.
    const titles = ['re-verify release checklist', 'capture deck shots', 'fix the packager']
    const { tab } = splitTab(titles)
    const title = tabStore.get(tab.id)!.title
    expect(titles).not.toContain(title)
    expect(title).toMatch(/\+\d/)          // says there is more than it shows
    expect(title).toContain('re-verify')   // …and still identifies the tab
  })

  it('a BACKGROUND pane reaches the tab title — it is not the active pane only', () => {
    const { tab, paneIds } = splitTab(['alpha work', 'beta work'])
    const background = paneIds.find((id) => id !== tabStore.get(tab.id)!.activePaneId)!
    tabStore.setPaneTitle(tab.id, background, 'gamma work', { fromTerminal: true })
    expect(tabStore.get(tab.id)!.title).toContain('gamma')
  })

  it('one agent pane still wears its own title, unqualified', () => {
    const { tab } = splitTab(['re-verify release checklist'])
    expect(tabStore.get(tab.id)!.title).toBe('re-verify release checklist')
  })

  it('a single agent keeps the tab even when a SHELL pane beside it is focused', () => {
    const tab = tabStore.addTab({
      sessionId: 'pty-A', domainId: 'd', cwd: '/', title: 'Claude Code', paneKind: 'claude',
    })
    const split = tabStore.splitPane({
      tabId: tab.id, paneId: tab.activePaneId, direction: 'right',
      newSessionId: 'pty-SH', newPaneKind: 'shell',
    })!
    const [agentPane, shellPane] = leavesOf(tab.id)
    tabStore.setPaneTitle(tab.id, agentPane, 'fix the packager', { fromTerminal: true })
    // The shell is the active pane and keeps announcing its cwd.
    expect(split.activePaneId).toBe(shellPane)
    tabStore.setPaneTitle(tab.id, shellPane, '~/Work/HormesisWorkspace', { fromTerminal: true })
    expect(tabStore.get(tab.id)!.title).toBe('fix the packager')
  })

  it('a composite still yields to a human name and to a live agent claim', () => {
    const { tab } = splitTab(['alpha work', 'beta work'])
    tabStore.renameTabByUser(tab.id, 'Release week')
    tabStore.setPaneTitle(tab.id, leavesOf(tab.id)[0], 'gamma work', { fromTerminal: true })
    expect(tabStore.get(tab.id)!.title).toBe('Release week')
  })

  it('the composite holds still while the spinner animates', () => {
    // Pane titles churn several times a second; a tab title rebuilt from them
    // must not churn with them (that is what stableTitleKey exists for).
    const { tab, paneIds } = splitTab(['alpha work', 'beta work'])
    const first = tabStore.get(tab.id)!.title
    tabStore.setPaneTitle(tab.id, paneIds[0], '⠙ alpha work', { fromTerminal: true })
    tabStore.setPaneTitle(tab.id, paneIds[1], '✳ beta work', { fromTerminal: true })
    expect(tabStore.get(tab.id)!.title).toBe(first)
  })
})

describe('TabStore title ownership — restored titles are provisional (#97)', () => {
  /** Re-hydrate the store from persisted rows, as a relaunch does. */
  async function restoreFrom(rows: Array<Record<string, unknown>>) {
    dbRows.length = 0
    dbRows.push(...rows)
    vi.resetModules()
    const mod = await import('./tab-store')
    mod.tabStore.init()
    return mod.tabStore
  }
  function persistedTab(meta: Record<string, unknown>, title = 're-verify release checklist') {
    return {
      id: 't1', domainId: 'd', title, cwd: '/w', activePaneId: 'p1', position: 0,
      tree: { kind: 'leaf', id: 'p1', sessionId: 'pty-R', paneKind: 'claude', cwd: '/w' },
      meta,
    }
  }

  it('keeps the words but marks them provisional when no agent has painted since', () => {
    // Auto-resume brings the conversation back, not necessarily a title: a
    // resumed agent sitting idle emits no paint, so the gate that stops a
    // booting shell clobbering the name never opens and yesterday's status
    // stands indefinitely. Keep the gate; stop asserting the title as fact.
    return restoreFrom([persistedTab({})]).then((store) => {
      unpainted.add('pty-R')
      const tab = store.get('t1')!
      expect(tab.title).toBe('re-verify release checklist')
      expect(tab.titleUnconfirmed).toBe(true)
    })
  })

  it('a HUMAN name is never provisional — it was a decision, not a status', () => {
    return restoreFrom([persistedTab({ userRenamed: true }, 'Release week')]).then((store) => {
      expect(store.get('t1')!.titleUnconfirmed).toBeUndefined()
    })
  })

  it("an AGENT's deliberate name survives a restart unmarked, and keeps its claim", async () => {
    const store = await restoreFrom([
      persistedTab({ agentTitleBaseline: 'fixing the tab title bug' }, 'Fix issue #98'),
    ])
    expect(store.get('t1')!.titleUnconfirmed).toBeUndefined()
    store.renameTab('t1', '⠙ Fixing the tab title bug')
    expect(store.get('t1')!.title).toBe('Fix issue #98')
  })

  it('the mark clears itself the moment the agent says anything', async () => {
    const store = await restoreFrom([persistedTab({})])
    expect(store.get('t1')!.titleUnconfirmed).toBe(true)
    store.renameTab('t1', 'Reviewing PR 96')
    expect(store.get('t1')!.titleUnconfirmed).toBeUndefined()
    expect(store.get('t1')!.title).toBe('Reviewing PR 96')
  })

  it('the fallback can never become sticky — it is a mark, not an owner', async () => {
    // #97 warns about exactly this: whatever lands must not itself become the
    // next permanent title. The mark holds no title and outranks nothing.
    const store = await restoreFrom([persistedTab({})])
    unpainted.add('pty-R')
    store.renameTab('t1', 'Reviewing PR 96')          // gated out — agent silent
    expect(store.get('t1')!.titleUnconfirmed).toBe(true)
    unpainted.delete('pty-R')
    store.renameTab('t1', 'Reviewing PR 96')
    expect(store.get('t1')!.title).toBe('Reviewing PR 96')
    expect(store.get('t1')!.titleUnconfirmed).toBeUndefined()
  })

  it('a shell-only tab is not marked — nothing gates it and the prompt repaints at once', async () => {
    const store = await restoreFrom([
      {
        id: 't2', domainId: 'd', title: '~/Work', cwd: '/w', activePaneId: 'p2', position: 0,
        tree: { kind: 'leaf', id: 'p2', sessionId: 'pty-S', paneKind: 'shell', cwd: '/w' },
        meta: {},
      },
    ])
    expect(store.get('t2')!.titleUnconfirmed).toBeUndefined()
  })
})

/**
 * The detection sweep used to fire a probe for EVERY leaf every 15s, whether
 * the agent session id was already known or not — and each probe is a process
 * walk plus an lsof, retried twice. At fleet scale that is ~160 subprocess
 * spawns per sweep spent re-learning settled ids.
 *
 * The rule that replaced it has to keep two things true at once: a pane still
 * converging must not be slowed down, and a pane that quietly changed identity
 * must still be noticed. These pin both directions.
 */
describe('detection sweep throttle', () => {
  const NOW = 1_000_000

  it('never throttles a pane whose id is not known yet', async () => {
    const { isDetectionProbeThrottled } = await import('./tab-store')
    // The convergence path: probed every tick, however recently we tried.
    const leaf = { sessionId: 'pty-1', paneKind: 'claude' as const }
    const justProbed = { ptySessionId: 'pty-1', at: NOW }
    expect(isDetectionProbeThrottled(leaf, justProbed, NOW + 10)).toBe(false)
  })

  it('throttles a settled pane, then lets it through on the slow cadence', async () => {
    const { isDetectionProbeThrottled, KNOWN_ID_REPROBE_MS } = await import('./tab-store')
    const leaf = { sessionId: 'pty-1', paneKind: 'claude' as const, claudeSessionId: 'sid-1' }
    const prev = { ptySessionId: 'pty-1', at: NOW }
    expect(isDetectionProbeThrottled(leaf, prev, NOW + KNOWN_ID_REPROBE_MS - 1)).toBe(true)
    // ...and re-probes eventually, so a human who exited claude and started it
    // again INSIDE this pane is still picked up.
    expect(isDetectionProbeThrottled(leaf, prev, NOW + KNOWN_ID_REPROBE_MS)).toBe(false)
  })

  it('a respawned PTY is probed at once, not on the slow cadence', async () => {
    const { isDetectionProbeThrottled } = await import('./tab-store')
    // Restore/restart replaces sessionId while the pane id survives. The old
    // entry describes a PTY that no longer exists, so it must not suppress.
    const leaf = { sessionId: 'pty-2', paneKind: 'claude' as const, claudeSessionId: 'sid-1' }
    const stale = { ptySessionId: 'pty-1', at: NOW }
    expect(isDetectionProbeThrottled(leaf, stale, NOW + 1)).toBe(false)
  })

  it('reads the codex id for codex panes, not the claude one', async () => {
    const { isDetectionProbeThrottled } = await import('./tab-store')
    const prev = { ptySessionId: 'pty-1', at: NOW }
    // A codex pane carrying only a claudeSessionId is NOT settled.
    const notSettled = { sessionId: 'pty-1', paneKind: 'codex' as const, claudeSessionId: 'x' }
    expect(isDetectionProbeThrottled(notSettled, prev, NOW + 1)).toBe(false)
    const settled = { sessionId: 'pty-1', paneKind: 'codex' as const, codexSessionId: 'c-1' }
    expect(isDetectionProbeThrottled(settled, prev, NOW + 1)).toBe(true)
  })
})

it('80 working agents do not persist spinner-only title frames', () => {
  vi.useFakeTimers()
  const tabs = Array.from({ length: 80 }, (_, i) => {
    const tab = tabStore.addTab({ sessionId: `perf-${i}`, domainId: 'd', cwd: '/', title: `Work ${i}`, paneKind: 'claude' })
    const pane = leaves(tab.tree)[0]
    tabStore.setPaneTitle(tab.id, pane.id, `⠋ Work ${i}`, { fromTerminal: true })
    return { tab, pane, i }
  })
  vi.advanceTimersByTime(1000)
  dbInserts.length = 0
  for (const frame of ['⠙', '⠹', '⠸', '⠼', '⠴']) {
    for (const { tab, pane, i } of tabs) {
      tabStore.setPaneTitle(tab.id, pane.id, `${frame} Work ${i}`, { fromTerminal: true })
      tabStore.renameTab(tab.id, `${frame} Work ${i}`)
    }
    vi.advanceTimersByTime(1000)
  }
  expect(dbInserts).toHaveLength(0)
  const { tab, pane } = tabs[0]
  tabStore.setPaneTitle(tab.id, pane.id, 'A different task', { fromTerminal: true })
  vi.advanceTimersByTime(1000)
  expect(dbInserts).toHaveLength(1)
  expect(tabStore.get(tab.id)?.title).toBe('A different task')
})

it('background graph workers preserve selection, recents and durable run ownership', () => {
  vi.useFakeTimers()
  const active = tabStore.addTab({ sessionId: 'human', domainId: 'd', cwd: '/', title: 'Human', paneKind: 'shell' })
  const graphRun = { id: 'run-one', name: 'Feature', nodeId: 'work' }
  const worker = tabStore.addTab({ sessionId: 'worker', domainId: 'd', cwd: '/', title: 'Work', paneKind: 'codex', activate: false, graphRun })
  expect(tabStore.snapshot().activeTabByDomain.d).toBe(active.id)
  expect(tabStore.get(worker.id)?.lastInteractionAt).toBeUndefined()
  vi.advanceTimersByTime(1000)
  expect(dbInserts.find(row => row.id === worker.id)?.meta).toMatchObject({ graphRun })
})

it('discovers both providers by PTY identity and preserves Claude-only callers', async () => {
  const { ptyManager } = await import('./pty-manager')
  const claude = tabStore.addTab({ sessionId: 'pty-claude', domainId: 'project', cwd: '/project', title: 'Claude', paneKind: 'claude' })
  const codex = tabStore.addTab({ sessionId: 'pty-codex', domainId: 'project', cwd: '/project', title: 'Codex Lead', paneKind: 'codex' })
  tabStore.setTabGroup(codex.id, 'Lead')
  tabStore.addTab({ sessionId: 'pty-shell', domainId: 'project', cwd: '/project', title: 'Shell', paneKind: 'shell' })
  tabStore.addTab({ sessionId: 'pty-dead', domainId: 'project', cwd: '/project', title: 'Exited', paneKind: 'codex' })
  vi.mocked(ptyManager.listSessions).mockReturnValue([
    { id: 'pty-claude', lastOutputAt: 10 },
    { id: 'pty-codex', lastOutputAt: 20 },
    { id: 'pty-shell', lastOutputAt: 30 },
  ] as ReturnType<typeof ptyManager.listSessions>)
  try {
    const agents = tabStore.listActiveAgentPanes()
    expect(agents).toHaveLength(2)
    expect(agents.find(p => p.kind === 'codex')).toMatchObject({ sessionId: 'pty-codex', tabId: codex.id, paneId: codex.activePaneId, group: 'Lead', domainId: 'project', tabTitle: 'Codex Lead' })
    expect(agents.find(p => p.kind === 'claude')).toMatchObject({ sessionId: 'pty-claude', tabId: claude.id })
    expect(tabStore.listActiveClaudePanes().map(p => p.sessionId)).toEqual(['pty-claude'])
  } finally {
    vi.mocked(ptyManager.listSessions).mockReturnValue([])
  }
})

it('uses a manually named single-agent tab as its stable discovery identity', async () => {
  const { ptyManager } = await import('./pty-manager')
  const tab = tabStore.addTab({ sessionId: 'stable-qa', domainId: 'project', cwd: '/', title: 'Claude', paneKind: 'claude' })
  vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'stable-qa', lastOutputAt: 1 }] as ReturnType<typeof ptyManager.listSessions>)
  try {
    tabStore.renameTabByUser(tab.id, 'BirdBite QA Monitor')
    tabStore.setPaneTitle(tab.id, tab.activePaneId, 'Investigating retry failure')
    expect(tabStore.listActiveAgentPanes()[0].title).toBe('BirdBite QA Monitor')
    tabStore.setPaneTitle(tab.id, tab.activePaneId, 'Reviewing another incident')
    expect(tabStore.listActiveAgentPanes()[0].title).toBe('BirdBite QA Monitor')
  } finally { vi.mocked(ptyManager.listSessions).mockReturnValue([]) }
})

describe('durable automatic agent identity', () => {
  const addAgent = (sessionId: string, extra = {}) => tabStore.addTab({
    sessionId, domainId: 'identity-project', cwd: '/engineering/lead', title: 'Task title',
    paneKind: 'codex', codexSessionId: `conversation-${sessionId}`, activate: false, ...extra,
  })
  const identityOf = (id: string) => leaves(tabStore.get(id)!.tree)[0].agentIdentity

  // The public source snapshot leaves the project's own graphs out (.hormesis/graphs), so there this case has nothing to read.
  it.skipIf(!existsSync('.hormesis/graphs/home-operations-console.json'))('creates the real console graph personas through the runner creation boundary and reserves collisions', async () => {
    const { createGraphAgentTab } = await import('./agent-graph/agent-pane')
    const { ptyManager } = await import('./pty-manager')
    const graph = JSON.parse(readFileSync('.hormesis/graphs/home-operations-console.json', 'utf8'))
    const expected = ['Martin N. — Interface Specialist', 'Ava V. — Telemetry Specialist', 'Nora E. — Agent Identity Specialist', 'Sam B. — Integration Specialist', 'Ellis A. — Independent Reviewer']
    const tabs = Object.entries(graph.nodes).map(([nodeId, raw]) => {
      const node = raw as { agent: 'claude' | 'codex'; brief: string }
      return createGraphAgentTab({ sessionId: nodeId, domainId: 'project', cwd: '/', title: `${nodeId} · Console`, paneKind: node.agent, activate: false, graphRun: { id: 'run', name: 'Console', nodeId } }, node.brief)
    })
    expect(tabs.map(tab => identityOf(tab.id)?.name)).toEqual(expected)
    vi.mocked(ptyManager.listSessions).mockReturnValue(tabs.map(tab => ({ id: leaves(tab.tree)[0].sessionId, lastOutputAt: 1 })) as ReturnType<typeof ptyManager.listSessions>)
    expect(tabStore.listActiveAgentPanes().map(p => p.displayName)).toEqual(expected)
    if (process.env.CONSOLE_IDENTITY_CAPTURE) writeFileSync(process.env.CONSOLE_IDENTITY_CAPTURE, JSON.stringify(tabStore.listActiveAgentPanes(), null, 2))
    const brief = graph.nodes.integrate.brief
    const duplicate = createGraphAgentTab({ sessionId: 'second-integrate', domainId: 'other', cwd: '/', title: 'integrate · Other run', paneKind: 'codex', activate: false }, brief)
    const identity = identityOf(duplicate.id)!
    expect(identity.name).toBe('Sam B. (2) — Integration Specialist')
    const delivered = bindAgentPersona(brief, identity)
    expect(delivered).toContain(`You are ${identity.name}.`)
    expect(delivered).not.toContain('You are Sam B. —')
    tabStore.setPaneTitle(duplicate.id, duplicate.activePaneId, 'New terminal frame', { fromTerminal: true })
    expect(identityOf(duplicate.id)).toEqual(identity)
    vi.mocked(ptyManager.listSessions).mockReturnValue([])
  })

  it('allocates on new tabs and splits across projects, reserving user and undo-close names', () => {
    const named = addAgent('one')
    const first = allocateAgentIdentity([]).name
    const userLabel = allocateAgentIdentity([first], 'Reviewer').name
    tabStore.renameTabByUser(named.id, userLabel)
    const next = addAgent('two', { domainId: 'another-project', agentRole: 'Engineering Lead' })
    expect(identityOf(named.id)?.name).toBe(first)
    const reserved = [first, userLabel]
    expect(identityOf(next.id)).toEqual(allocateAgentIdentity(reserved, 'Engineering Lead'))
    tabStore.removeTab(next.id)
    const split = tabStore.splitPane({ tabId: named.id, paneId: named.activePaneId, direction: 'right', newSessionId: 'split', newPaneKind: 'claude', agentRole: 'Reviewer' })!
    expect(leaves(split.tree)[1].agentIdentity?.name).toBe(allocateAgentIdentity([...reserved, allocateAgentIdentity(reserved).name], 'Reviewer').name)
    expect(leaves(split.tree)[0].agentIdentity?.name).toBe(first)
  })

  it('keeps identity through title frames, provider refresh and PTY replacement', () => {
    const graphRun = { id: 'run-identity', nodeId: 'identity', name: 'Console' }
    const tab = addAgent('refresh', { graphRun })
    const identity = identityOf(tab.id)
    tabStore.setPaneTitle(tab.id, tab.activePaneId, '⠋ Task one', { fromTerminal: true })
    tabStore.setPaneTitle(tab.id, tab.activePaneId, '⠙ Task one', { fromTerminal: true })
    tabStore.renameTab(tab.id, 'Task two')
    tabStore.renameTabByAgent(tab.id, 'Task three')
    tabStore.setLeafCodexSessionId(tab.id, tab.activePaneId, 'replacement-conversation', '/rollout.jsonl')
    tabStore.restartLeaf(tab.id, tab.activePaneId)
    const leaf = leaves(tabStore.get(tab.id)!.tree)[0]
    expect(leaf.sessionId).not.toBe('refresh')
    expect(leaf.agentIdentity).toEqual(identity)
    expect(leaf.id).toBe(tab.activePaneId)
    expect(tabStore.get(tab.id)?.graphRun).toEqual(graphRun)
  })

  it('persists the identity in tree JSON and rehydrates without renaming old panes', async () => {
    const tab = addAgent('persist', { agentRole: 'Identity Specialist' })
    const identity = identityOf(tab.id)
    tabStore.renameTabByUser(tab.id, 'My stable name')
    tabStore.flushPendingSync()
    const saved = JSON.parse(JSON.stringify(dbInserts.find(row => row.id === tab.id)))
    expect(leaves(saved.tree)[0].agentIdentity).toEqual(identity)
    dbRows.push(saved, { ...saved, id: 'legacy', title: 'BirdBite QA Monitor', activePaneId: 'legacy-pane', tree: { kind: 'leaf', id: 'legacy-pane', sessionId: 'legacy-session', paneKind: 'claude' } })
    vi.resetModules()
    tabStore = (await import('./tab-store')).tabStore
    tabStore.init()
    expect(identityOf(tab.id)).toEqual(identity)
    expect(tabStore.get(tab.id)?.title).toBe('My stable name')
    expect(tabStore.get('legacy')?.title).toBe('BirdBite QA Monitor')
    expect(identityOf('legacy')).toBeUndefined()
    const next = addAgent('after-restore')
    expect(identityOf(next.id)?.name).not.toBe(identity?.name)
  })

  it('exposes stable discovery display names with explicit user overrides and clearing', async () => {
    const { ptyManager } = await import('./pty-manager')
    const tab = addAgent('display')
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'display', lastOutputAt: 1 }] as ReturnType<typeof ptyManager.listSessions>)
    const display = () => tabStore.listActiveAgentPanes()[0].displayName
    try {
      const name = identityOf(tab.id)!.name
      expect(display()).toBe(name)
      tabStore.renameTabByUser(tab.id, 'BirdBite QA Monitor')
      tabStore.setPaneTitle(tab.id, tab.activePaneId, 'New task', { fromTerminal: true })
      expect(display()).toBe('BirdBite QA Monitor')
      tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'Pane user name')
      expect(display()).toBe('Pane user name')
      tabStore.setLeafUserTitle(tab.id, tab.activePaneId, null)
      tabStore.renameTabByUser(tab.id, '')
      expect(display()).toBe(name)
      expect(identityOf(tab.id)?.name).toBe(name)
    } finally { vi.mocked(ptyManager.listSessions).mockReturnValue([]) }
  })

  it.each(['claude', 'codex'] as const)('keeps %s identity when reopening a closed resumable agent', (paneKind) => {
    const tab = addAgent(`reopen-${paneKind}`, { paneKind, claudeSessionId: 'known-claude' })
    const identity = identityOf(tab.id)
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'User agent name')
    expect(tabStore.reclaimPaneCwds(new Set())).toContain(tab.cwd)
    tabStore.removeTab(tab.id)
    // 611: undo-close is still a resumable reference; cleanup cannot silently reclaim its folder.
    expect(tabStore.reclaimPaneCwds(new Set())).toContain(tab.cwd)
    expect(tabStore.paneAwake(tab.activePaneId)).toBe(true)
    const restored = tabStore.reopenLastClosed()!
    const leaf = leaves(tabStore.get(restored.tabId)!.tree)[0]
    expect(leaf.id).toBe(tab.activePaneId)
    expect(leaf.sessionId).not.toBe(`reopen-${paneKind}`)
    expect(leaf.agentIdentity).toEqual(identity)
    expect(leaf.userTitle).toBe('User agent name')
    expect(leaf[paneKind === 'claude' ? 'claudeSessionId' : 'codexSessionId']).toBe(
      paneKind === 'claude' ? 'known-claude' : `conversation-reopen-${paneKind}`,
    )
  })

  it('does not allocate identities for new shells or views', () => {
    const shell = tabStore.addTab({ sessionId: 'shell-identity', domainId: null, title: 'Shell', cwd: '/', paneKind: 'shell', activate: false })
    expect(identityOf(shell.id)).toBeUndefined()
    const view = tabStore.createViewPane({ viewKind: 'preview', domainId: null, activate: false })
    expect(identityOf(view.id)).toBeUndefined()
  })
})

describe('Home dock rename — the existing pane-name contract it relies on', () => {
  // HomeDockHeader commits through tabs.renamePane → setLeafUserTitle. These pin
  // the properties the dock promises: keyed by pane, beats provider titles,
  // survives a PTY restart and a relaunch, and empty clears it.
  it('a pane name beats provider and terminal titles, survives restart and relaunch, and clears on empty', async () => {
    const { ptyManager } = await import('./pty-manager')
    const tab = tabStore.addTab({ sessionId: 'pty-dock', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude' })
    const paneId = tab.activePaneId
    tabStore.setLeafUserTitle(tab.id, paneId, '  Reviewer  ')
    tabStore.renameTab(tab.id, '✳ Provider says something else')
    tabStore.setPaneTitle(tab.id, paneId, 'claude --resume', { fromTerminal: true })
    const leaf = () => leaves(tabStore.get(tab.id)!.tree).find(l => l.id === paneId)!
    expect(leaf().userTitle).toBe('Reviewer')
    expect(tabStore.get(tab.id)!.title).toBe('Reviewer')

    tabStore.restartLeaf(tab.id, paneId)
    expect(leaf().sessionId).not.toBe('pty-dock')
    expect(leaf().id).toBe(paneId)
    expect(leaf().userTitle).toBe('Reviewer')
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: leaf().sessionId, lastOutputAt: 1 }] as ReturnType<typeof ptyManager.listSessions>)
    try {
      expect(tabStore.listActiveAgentPanes()[0]).toMatchObject({ paneId, displayName: 'Reviewer', title: 'Reviewer' })
    } finally { vi.mocked(ptyManager.listSessions).mockReturnValue([]) }

    tabStore.flushPendingSync()
    const saved = [...dbInserts].reverse().find(r => r.id === tab.id)!
    dbRows.length = 0
    dbRows.push(saved)
    vi.resetModules()
    const relaunched = (await import('./tab-store')).tabStore
    relaunched.init()
    const restored = relaunched.get(tab.id)!
    expect(leaves(restored.tree).find(l => l.id === paneId)?.userTitle).toBe('Reviewer')
    expect(restored.title).toBe('Reviewer')

    relaunched.setLeafUserTitle(tab.id, paneId, '   ')
    expect(leaves(relaunched.get(tab.id)!.tree).find(l => l.id === paneId)?.userTitle).toBeUndefined()
    expect(relaunched.get(tab.id)!.userRenamed).toBe(false)
  })

  it('in a split, a pane name stays on its pane and the tab keeps its own name', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-L', domainId: 'd', cwd: '/w', title: 'Pair', paneKind: 'claude' })
    tabStore.splitPane({ tabId: tab.id, paneId: tab.activePaneId, direction: 'right', newSessionId: 'pty-R', newPaneKind: 'claude' })
    const [left, right] = leaves(tabStore.get(tab.id)!.tree)
    tabStore.setLeafUserTitle(tab.id, right.id, 'Right reviewer')
    const after = leaves(tabStore.get(tab.id)!.tree)
    expect(after.find(l => l.id === right.id)?.userTitle).toBe('Right reviewer')
    expect(after.find(l => l.id === left.id)?.userTitle).toBeUndefined()
    expect(tabStore.get(tab.id)!.title).not.toBe('Right reviewer')
  })
})

describe('TabStore — account profiles (S4)', () => {
  it('pins the account a claude pane was spawned on, at creation and on split', () => {
    spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
    spawnAccounts['pty-B2'] = 'acct_bbbbbbbb'
    const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude' })
    expect(tab.tree).toMatchObject({ accountProfileId: 'acct_bbbbbbbb' })
    const split = tabStore.splitPane({ tabId: tab.id, paneId: (tab.tree as { id: string }).id, direction: 'right', newSessionId: 'pty-B2', newPaneKind: 'claude' })!
    expect(leaves(split.tree).map((l) => l.accountProfileId)).toEqual(['acct_bbbbbbbb', 'acct_bbbbbbbb'])
    // A shell pane never carries one.
    const shell = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 's', paneKind: 'shell' })
    expect((shell.tree as { accountProfileId?: string }).accountProfileId).toBeUndefined()
  })

  it.each(['restore', 'restart', 'retry'] as const)('T4.3: %s resumes a pinned pane on ITS account and checks ITS transcript dir', async (operation) => {
    spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
    const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    const paneId = (tab.tree as { id: string }).id
    spawnOpts.length = 0
    resumeBases.length = 0
    if (operation === 'restore') restorePreviouslyLive()
    else if (operation === 'restart') tabStore.restartLeaf(tab.id, paneId)
    else tabStore.respawnLeaf(tab.id, paneId)
    const opts = spawnOpts.find((o) => o.kind === 'claude')
    expect(opts).toMatchObject({ autoCommand: 'claude --resume conv-b', accountProfileId: 'acct_bbbbbbbb' })
    expect(resumeBases).toContain('/accounts/acct_bbbbbbbb/projects')
    const { ensureAccountSessionResumable } = await import('./accounts/resume')
    expect(ensureAccountSessionResumable).toHaveBeenCalledWith('/r', 'conv-b', '/accounts/acct_bbbbbbbb/projects', [])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ accountProfileId: 'acct_bbbbbbbb', claudeSessionId: 'conv-b' })
  })

  it('T4.2: a pane that predates accounts restores on the implicit default, whatever the new-agent default is', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-legacy', domainId: 'd', cwd: '/r', title: 'old', paneKind: 'claude', claudeSessionId: 'conv-a' })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    expect((tab.tree as { accountProfileId?: string }).accountProfileId).toBeUndefined()
    spawnOpts.length = 0
    resumeBases.length = 0
    restorePreviouslyLive()
    expect(spawnOpts.find((o) => o.kind === 'claude')).toMatchObject({ accountProfileId: 'acct_default_claude' })
    expect(resumeBases).toContain('/accounts/acct_default_claude/projects')
  })

  describe('R1: an account that cannot serve the pane fails loudly, never a fresh session', () => {
    beforeEach(() => {
      missingAccountDirs.clear()
      for (const k of Object.keys(transcriptHolders)) delete transcriptHolders[k]
    })

    it.each(['restore', 'restart', 'retry'] as const)('%s with the account folder deleted shows the reason and spawns nothing', (operation) => {
      spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
      const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
      // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
      tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
      const paneId = (tab.tree as { id: string }).id
      missingAccountDirs.add('acct_bbbbbbbb')
      claudeResumable = false
      spawnOpts.length = 0
      if (operation === 'restore') expect(restorePreviouslyLive()).toBe(1)
      else if (operation === 'restart') tabStore.restartLeaf(tab.id, paneId)
      else tabStore.respawnLeaf(tab.id, paneId)
      expect(spawnOpts.filter((o) => o.kind === 'claude')).toEqual([])
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringMatching(/folder for account .* is missing/), claudeSessionId: 'conv-b', accountProfileId: 'acct_bbbbbbbb' })
    })

    it('unarchive/wake with the folder deleted surfaces the reason on the pane', () => {
      spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
      const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
      const paneId = (tab.tree as { id: string }).id
      expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toMatchObject({ ok: true })
      expect((tabStore.get(tab.id)!.tree as { archived?: unknown }).archived).toBeTruthy()
      missingAccountDirs.add('acct_bbbbbbbb')
      spawnOpts.length = 0
      const r = tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })
      expect(r.ok).toBe(false)
      expect(spawnOpts).toEqual([])
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringMatching(/missing/) })
      expect((tabStore.get(tab.id)!.tree as { archived?: unknown }).archived).toBeUndefined()
    })

    it('a conversation saved under ANOTHER account is not restarted fresh on this one', () => {
      spawnAccounts['pty-C'] = 'acct_cccccccc'
      const tab = tabStore.addTab({ sessionId: 'pty-C', domainId: 'd', cwd: '/r', title: 'C', paneKind: 'claude', claudeSessionId: 'conv-on-b' })
      // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
      tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
      transcriptHolders['conv-on-b'] = 'acct_bbbbbbbb'
      claudeResumable = false
      spawnOpts.length = 0
      expect(restorePreviouslyLive()).toBe(1)
      expect(spawnOpts.filter((o) => o.kind === 'claude')).toEqual([])
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringMatching(/could not be adopted from account "Label acct_bbbbbbbb"/), claudeSessionId: 'conv-on-b' })
    })

    it('a conversation that exists nowhere (never written) still starts fresh on its own account', () => {
      spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
      const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'never-written' })
      // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
      tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
      claudeResumable = false
      spawnOpts.length = 0
      expect(restorePreviouslyLive()).toBe(0)
      expect(spawnOpts.find((o) => o.kind === 'claude')).toMatchObject({ autoCommand: 'claude', accountProfileId: 'acct_bbbbbbbb' })
    })

    it('a successful retry clears the reason', () => {
      spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
      const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
      const paneId = (tab.tree as { id: string }).id
      missingAccountDirs.add('acct_bbbbbbbb')
      tabStore.respawnLeaf(tab.id, paneId)
      missingAccountDirs.clear()
      tabStore.respawnLeaf(tab.id, paneId)
      const leaf = tabStore.get(tab.id)!.tree as { spawnFailed?: boolean; spawnError?: string }
      expect(leaf.spawnFailed).toBeUndefined()
      expect(leaf.spawnError).toBeUndefined()
    })
  })

  it('T4.3: a pane whose account was removed shows an error instead of starting a fresh session anywhere', () => {
    spawnAccounts['pty-gone'] = 'acct_gonegone'
    const tab = tabStore.addTab({ sessionId: 'pty-gone', domainId: 'd', cwd: '/r', title: 'gone', paneKind: 'claude', claudeSessionId: 'conv-x' })
    // 437 r2: only live starts open a terminal at boot; this case pins the pane so its launch line is checked at restore.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    spawnOpts.length = 0
    expect(restorePreviouslyLive()).toBe(1)
    expect(spawnOpts.filter((o) => o.kind === 'claude')).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, claudeSessionId: 'conv-x', accountProfileId: 'acct_gonegone' })
  })

  it('437 r2: an ASLEEP pane whose account was removed restores with no terminal, and its wake shows the error, never a fresh session', () => {
    spawnAccounts['pty-gone'] = 'acct_gonegone'
    const tab = tabStore.addTab({ sessionId: 'pty-gone', domainId: 'd', cwd: '/r', title: 'gone', paneKind: 'claude', claudeSessionId: 'conv-x' })
    const paneId = (tab.tree as { id: string }).id
    spawnOpts.length = 0
    expect(restorePreviouslyLive()).toBe(0)
    expect(spawnOpts).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ restoring: true })
    expect(tabStore.revealPane(paneId)).toEqual({ ok: true, action: 'restore' })
    expect(spawnOpts.filter((o) => o.kind === 'claude')).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, claudeSessionId: 'conv-x', accountProfileId: 'acct_gonegone' })
  })
})

describe('TabStore.relaunchOnAccount (S4 slice 2)', () => {
  it('501: a failed provider replacement retains the old conversation and exposes Retry', () => {
    const tab = tabStore.addTab({ sessionId: 'failed-limit-pty', domainId: 'd', cwd: '/r', title: 'Limit lead', paneKind: 'claude', claudeSessionId: 'old-claude' })
    failNextSpawn = true
    expect(tabStore.reopenLimitWithProvider(tab.id, tab.activePaneId, 'codex').ok).toBe(false)
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, paneKind: 'claude', claudeSessionId: 'old-claude' })
  })
  it('501: reopens the same pane with the other provider, never resumes a foreign conversation', () => {
    const tab = tabStore.addTab({ sessionId: 'limited-pty', domainId: 'd', cwd: '/r', title: 'Limit lead', paneKind: 'claude', claudeSessionId: 'old-claude' })
    const paneId = tab.activePaneId
    expect(tabStore.reopenLimitWithProvider(tab.id, paneId, 'codex')).toMatchObject({ ok: true })
    expect(spawnOpts.at(-1)).toMatchObject({ kind: 'codex', autoCommand: 'codex' })
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ id: paneId, paneKind: 'codex', claudeSessionId: undefined, previousConversation: { provider: 'claude', sessionId: 'old-claude' } })
    expect(tabStore.reopenLimitWithProvider(tab.id, paneId, 'claude')).toMatchObject({ ok: true })
    expect(spawnOpts.at(-1)).toMatchObject({ kind: 'claude', autoCommand: 'claude --model opus' })
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ id: paneId, paneKind: 'claude', model: 'opus', codexSessionId: undefined })
  })
  it.each([['restartLeaf', false], ['respawnLeaf', false], ['restartLeaf', true], ['respawnLeaf', true]] as const)('501: %s restores failed-recovery receipts (spawn fails: %s)', async (method, fails) => {
    const { ptyManager } = await import('./pty-manager')
    const restore = vi.fn()
    const tab = tabStore.addTab({ sessionId: 'failed-pty', domainId: 'd', cwd: '/r', title: 'failed', paneKind: 'claude', claudeSessionId: 'old-claude' })
    failNextSpawn = true
    expect(tabStore.reopenLimitWithProvider(tab.id, tab.activePaneId, 'codex').ok).toBe(false)
    vi.mocked(ptyManager.holdInboxForReplacement).mockReturnValueOnce(restore)
    failNextSpawn = fails
    tabStore[method](tab.id, tab.activePaneId)
    expect(ptyManager.holdInboxForReplacement).toHaveBeenCalledWith('failed-pty', true)
    expect(restore).toHaveBeenCalledExactlyOnceWith(leaves(tabStore.get(tab.id)!.tree)[0].sessionId)
  })
  it('changes model with the same pane and conversation and retains it on subsequent resumes', () => {
    const tab = tabStore.addTab({ sessionId: 'model-pty', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-1' })
    const paneId = (tab.tree as { id: string }).id
    spawnOpts.length = 0
    expect(tabStore.relaunchOnAccount(tab.id, paneId, 'acct_bbbbbbbb', { dormant: false, model: 'claude-fable-5-1' })).toMatchObject({ ok: true })
    expect(spawnOpts.at(-1)).toMatchObject({ autoCommand: 'claude --resume conv-1 --model claude-fable-5-1' })
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ id: paneId, claudeSessionId: 'conv-1', model: 'claude-fable-5-1' })
    expect(tabStore.relaunchOnAccount(tab.id, paneId, 'acct_bbbbbbbb', { dormant: false })).toMatchObject({ ok: true })
    expect(spawnOpts.at(-1)).toMatchObject({ autoCommand: 'claude --resume conv-1 --model claude-fable-5-1' })
  })

  it("724b: a move the human asked for relaunches at the human tier and gets the wake grace", async () => {
    const tab = tabStore.addTab({ sessionId: 'human-move-pty', domainId: 'd', cwd: '/r', title: 'Lead', paneKind: 'claude', claudeSessionId: 'conv-1' })
    const paneId = (tab.tree as { id: string }).id
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.triggerDeferredAutoCommand).mockClear()
    const r = tabStore.relaunchOnAccount(tab.id, paneId, 'acct_bbbbbbbb', { dormant: false, human: true })
    expect(ptyManager.triggerDeferredAutoCommand).toHaveBeenCalledWith((r as { sessionId: string }).sessionId, false, 'human')
    expect(tabStore.wokeAt(paneId)).toBeDefined()
  })

  it('254: a suspended shell is rebound to the target without launching Claude; its later wake uses the target', async () => {
    const tab = tabStore.addTab({ sessionId: 'sleeping-pty', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-1' })
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.triggerDeferredAutoCommand).mockClear()
    vi.mocked(ptyManager.holdInboxForReplacement).mockReturnValueOnce(vi.fn())
    spawnOpts.length = 0
    const opts = { dormant: true, suspended: true }
    const r = tabStore.relaunchOnAccount(tab.id, (tab.tree as { id: string }).id, 'acct_bbbbbbbb', opts)
    expect(r).toMatchObject({ ok: true, sessionId: expect.any(String) })
    expect(spawnOpts).toEqual([expect.objectContaining({ accountProfileId: 'acct_bbbbbbbb', autoCommand: 'claude --resume conv-1', deferAutoCommand: true })])
    expect(ptyManager.markSuspended).toHaveBeenCalledWith(r.ok ? r.sessionId : '')
    expect(ptyManager.triggerDeferredAutoCommand).not.toHaveBeenCalled()
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ accountProfileId: 'acct_bbbbbbbb', claudeSessionId: 'conv-1' })
  })

  // 331 (571 × 578, interaction reviews: Codex item 1, Opus item 3): the suspended path released the old PTY, and the
  // release dropped what waited in its inbox ("replaced before delivery"). It now carries it, as respawn and restart do.
  describe('331: a suspended pane\'s waiting input crosses the move exactly once', () => {
    const suspendedTab = () => tabStore.addTab({ sessionId: 'asleep-331', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-331' })
    it('holds the inbox before the release and hands it to the successor once', async () => {
      const { ptyManager } = await import('./pty-manager')
      const order: string[] = []
      const restore = vi.fn((to: string | null) => { order.push(`restore:${to}`) })
      vi.mocked(ptyManager.holdInboxForReplacement).mockImplementationOnce((id: string) => { order.push(`hold:${id}`); return restore })
      vi.mocked(ptyManager.release).mockImplementationOnce((id: string) => { order.push(`release:${id}`) })
      const tab = suspendedTab()
      const r = tabStore.relaunchOnAccount(tab.id, tab.activePaneId, 'acct_bbbbbbbb', { dormant: true, suspended: true })
      expect(r).toMatchObject({ ok: true, sessionId: expect.any(String) })
      const next = r.ok ? r.sessionId : ''
      expect(order).toEqual(['hold:asleep-331', 'release:asleep-331', `restore:${next}`])
      expect(restore).toHaveBeenCalledExactlyOnceWith(next)
    })
    it('a failed spawn keeps it on the old session, retained for the pane\'s Retry', async () => {
      const { ptyManager } = await import('./pty-manager')
      const restore = vi.fn()
      vi.mocked(ptyManager.holdInboxForReplacement).mockReturnValueOnce(restore)
      const tab = suspendedTab()
      failNextSpawn = true
      expect(tabStore.relaunchOnAccount(tab.id, tab.activePaneId, 'acct_bbbbbbbb', { dormant: true, suspended: true })).toMatchObject({ ok: false })
      expect(restore).toHaveBeenCalledExactlyOnceWith('asleep-331')
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, sessionId: 'asleep-331' })
    })
    it('a delivery in flight (no hold) refuses the move before anything is released or re-pinned', async () => {
      const { ptyManager } = await import('./pty-manager')
      vi.mocked(ptyManager.release).mockClear()
      vi.mocked(ptyManager.holdInboxForReplacement).mockReturnValueOnce(null)
      const tab = suspendedTab()
      spawnOpts.length = 0
      expect(tabStore.relaunchOnAccount(tab.id, tab.activePaneId, 'acct_bbbbbbbb', { dormant: true, suspended: true })).toMatchObject({ ok: false, busy: true })
      expect(ptyManager.release).not.toHaveBeenCalled()
      expect(spawnOpts).toEqual([])
      expect((tabStore.get(tab.id)!.tree as { accountProfileId?: string }).accountProfileId).not.toBe('acct_bbbbbbbb')
    })
  })

  it('relaunches the same pane on the target account, resuming the same conversation, and fires it now', async () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-1' })
    const paneId = (tab.tree as { id: string }).id
    const { ptyManager } = await import('./pty-manager')
    spawnOpts.length = 0
    resumeBases.length = 0
    const r = tabStore.relaunchOnAccount(tab.id, paneId, 'acct_bbbbbbbb', { dormant: false })
    expect(r).toMatchObject({ ok: true, sessionId: expect.stringMatching(/^pty-/) })
    expect(spawnOpts).toEqual([expect.objectContaining({ kind: 'claude', autoCommand: 'claude --resume conv-1', accountProfileId: 'acct_bbbbbbbb' })])
    expect(resumeBases).toEqual(['/accounts/acct_bbbbbbbb/projects'])
    expect(ptyManager.triggerDeferredAutoCommand).toHaveBeenCalledWith((r as { sessionId: string }).sessionId)
    // S3-R1: the move is time-stamped so readings from the old account are not shown as the new one's.
    const movedAt = (tabStore.get(tab.id)!.tree as { accountMovedAt?: number }).accountMovedAt
    expect(movedAt).toBeGreaterThan(0)
    const leaf = tabStore.get(tab.id)!.tree as { id: string; accountProfileId?: string; claudeSessionId?: string; sessionId: string }
    expect(leaf).toMatchObject({ id: paneId, accountProfileId: 'acct_bbbbbbbb', claudeSessionId: 'conv-1', sessionId: (r as { sessionId: string }).sessionId })
  })

  it('a dormant pane is only re-pinned; nothing spawns', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-1' })
    spawnOpts.length = 0
    expect(tabStore.relaunchOnAccount(tab.id, (tab.tree as { id: string }).id, 'acct_bbbbbbbb', { dormant: true })).toEqual({ ok: true, sessionId: undefined })
    expect(spawnOpts).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ accountProfileId: 'acct_bbbbbbbb', sessionId: 'pty-A' })
  })

  it('a failed spawn leaves the error card, pinned to the target, and reports it', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-A', domainId: 'd', cwd: '/r', title: 'agent', paneKind: 'claude', claudeSessionId: 'conv-1' })
    failNextSpawn = true
    expect(tabStore.relaunchOnAccount(tab.id, (tab.tree as { id: string }).id, 'acct_bbbbbbbb', { dormant: false })).toMatchObject({ ok: false })
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, accountProfileId: 'acct_bbbbbbbb' })
  })

  it('refuses non-Claude panes', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-S', domainId: 'd', cwd: '/r', title: 'sh', paneKind: 'shell' })
    expect(tabStore.relaunchOnAccount(tab.id, (tab.tree as { id: string }).id, 'acct_bbbbbbbb', { dormant: false })).toMatchObject({ ok: false })
  })
})

describe('signin-fix: sign-in panes', () => {
  it('are plain shells marked with their account, found for focus, restored as `claude` on that account, and unmarked once signed in', async () => {
    const { ptyManager } = await import('./pty-manager')
    const tab = tabStore.addTab({ sessionId: 'pty-S', domainId: null, cwd: '/home', title: 'Sign in · MAX2', paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    expect(tab.tree).toMatchObject({ paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'pty-S' }] as never)
    expect(tabStore.findSignInPane('acct_bbbbbbbb')).toEqual({ tabId: tab.id, paneId: (tab.tree as { id: string }).id, domainId: null })
    expect(tabStore.findSignInPane('acct_cccccccc')).toBeNull()
    spawnOpts.length = 0
    restorePreviouslyLive()
    expect(spawnOpts.find((o) => o.kind === 'shell')).toMatchObject({ autoCommand: 'claude', accountProfileId: 'acct_bbbbbbbb' })
    tabStore.clearSignInFor('acct_bbbbbbbb')
    expect((tabStore.get(tab.id)!.tree as { signInFor?: string }).signInFor).toBeUndefined()
    vi.mocked(ptyManager.listSessions).mockReturnValue([])
  })
})

describe('193: sign-in panes are not agents', () => {
  it('a finished sign-in closes that account\'s sign-in panes, nothing else', () => {
    const signIn = tabStore.addTab({ sessionId: 'pty-S', domainId: null, cwd: '/home', title: 'Sign in · MAX2', paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    const other = tabStore.addTab({ sessionId: 'pty-O', domainId: null, cwd: '/home', title: 'Sign in · C', paneKind: 'shell', signInFor: 'acct_cccccccc' })
    expect(tabStore.closeSignInPanes('acct_bbbbbbbb')).toBe(1)
    expect(tabStore.get(signIn.id)).toBeFalsy()
    expect(tabStore.get(other.id)).toBeTruthy()
  })

  it('the detection sweep never promotes a sign-in shell to a claude agent (a plain shell still is)', async () => {
    vi.useFakeTimers()
    try {
      const { ptyManager } = await import('./pty-manager')
      const discovery = await import('./claude-discovery')
      vi.mocked(ptyManager.getPid).mockReturnValue(123)
      vi.mocked(discovery.findClaudeDescendantPid).mockResolvedValue(456)
      vi.mocked(discovery.resolveSessionIdForPid).mockResolvedValue('11111111-1111-4111-8111-111111111111')
      const signIn = tabStore.addTab({ sessionId: 'pty-S', domainId: null, cwd: '/home', title: 'Sign in · MAX2', paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
      const plain = tabStore.addTab({ sessionId: 'pty-P', domainId: null, cwd: '/home', title: 'zsh', paneKind: 'shell' })
      tabStore.captureClaudeSessionsForActivePanes()
      await vi.advanceTimersByTimeAsync(3500)
      expect(tabStore.get(signIn.id)!.tree).toMatchObject({ paneKind: 'shell' })
      expect((tabStore.get(signIn.id)!.tree as { claudeSessionId?: string }).claudeSessionId).toBeUndefined()
      expect(tabStore.get(plain.id)!.tree).toMatchObject({ paneKind: 'claude', claudeSessionId: '11111111-1111-4111-8111-111111111111' })
    } finally { vi.mocked((await import('./pty-manager')).ptyManager.getPid).mockReturnValue(null); vi.clearAllTimers(); vi.useRealTimers() }
  })

  it('boot: a legacy agent-style sign-in pane stops being an agent (converted or closed per the verdict)', () => {
    const conv = tabStore.addTab({ sessionId: 'pty-L1', domainId: null, cwd: '/home', title: 'Sign in · MAX2', paneKind: 'claude', claudeSessionId: 'phantom-1' })
    const gone = tabStore.addTab({ sessionId: 'pty-L2', domainId: null, cwd: '/home', title: 'Sign in · MAX3', paneKind: 'claude', claudeSessionId: 'phantom-2' })
    const agent = tabStore.addTab({ sessionId: 'pty-A', domainId: null, cwd: '/home', title: 'worker', paneKind: 'claude', claudeSessionId: 'real' })
    const r = tabStore.retireLegacySignInPanes((title) => title === 'Sign in · MAX2' ? { action: 'convert', signInFor: 'acct_bbbbbbbb' } : title === 'Sign in · MAX3' ? { action: 'close', profileId: 'acct_cccccccc' } : null)
    expect(r).toEqual({ closed: 1, converted: 1 })
    const leaf = tabStore.get(conv.id)!.tree as unknown as Record<string, unknown>
    expect(leaf).toMatchObject({ paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    expect(leaf.agentIdentity).toBeUndefined()
    expect(leaf.claudeSessionId).toBeUndefined()
    expect(tabStore.get(gone.id)).toBeFalsy()
    expect(tabStore.get(agent.id)!.tree).toMatchObject({ paneKind: 'claude', claudeSessionId: 'real' })
  })
})

describe('signin-fix r2', () => {
  afterEach(() => unsignedAccounts.clear())

  it.each(['restore', 'restart', 'retry'] as const)('R3: %s of a pane pinned to an account that is not signed in shows "Sign in first" instead of a stuck agent', (operation) => {
    spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
    const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
    // This case exercises an explicitly human-pinned startup agent.
    tabStore.setLeafKeepAlive(tab.id, tab.activePaneId, { by: 'human', at: Date.now(), reason: 'restore identity fixture' })
    const paneId = (tab.tree as { id: string }).id
    unsignedAccounts.add('acct_bbbbbbbb')
    spawnOpts.length = 0
    if (operation === 'restore') restorePreviouslyLive()
    else if (operation === 'restart') tabStore.restartLeaf(tab.id, paneId)
    else tabStore.respawnLeaf(tab.id, paneId)
    expect(spawnOpts.filter((o) => o.kind === 'claude')).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringMatching(/Sign in to .* first/), claudeSessionId: 'conv-b' })
    // Once signed in, Retry brings the agent back on that account.
    unsignedAccounts.clear()
    tabStore.respawnLeaf(tab.id, paneId)
    expect(spawnOpts.find((o) => o.kind === 'claude')).toMatchObject({ accountProfileId: 'acct_bbbbbbbb', autoCommand: 'claude --resume conv-b' })
  })

  it('R3: wake from archive refuses the same way; sign-in shells are exempt', () => {
    spawnAccounts['pty-B'] = 'acct_bbbbbbbb'
    const tab = tabStore.addTab({ sessionId: 'pty-B', domainId: 'd', cwd: '/r', title: 'B', paneKind: 'claude', claudeSessionId: 'conv-b' })
    const paneId = (tab.tree as { id: string }).id
    expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toMatchObject({ ok: true })
    unsignedAccounts.add('acct_bbbbbbbb')
    spawnOpts.length = 0
    expect(tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })).toMatchObject({ ok: false })
    expect(spawnOpts).toEqual([])
    expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringMatching(/first/) })
    const signIn = tabStore.addTab({ sessionId: 'pty-S', domainId: 'd', cwd: '/r', title: 'Sign in · B', paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    spawnOpts.length = 0
    tabStore.respawnLeaf(signIn.id, (signIn.tree as { id: string }).id)
    expect(spawnOpts.find((o) => o.kind === 'shell')).toMatchObject({ autoCommand: 'claude', accountProfileId: 'acct_bbbbbbbb' })
  })

  it('717: unarchiving a pane whose tree was reclaimed restores it first, then starts the agent', async () => {
    const { setTreeRestorer, RECLAIMED_SUFFIX } = await import('./worker-trees/reclaimed')
    const { mkdtempSync, rmSync, writeFileSync } = await import('fs')
    const root = mkdtempSync(`${(await import('os')).tmpdir()}/hw-717-pane-`)
    const tree = `${root}/tree`
    const tab = tabStore.addTab({ sessionId: 'pty-717', domainId: 'd', cwd: tree, title: 'R', paneKind: 'claude', claudeSessionId: 'conv-717' })
    const paneId = (tab.tree as { id: string }).id
    expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toMatchObject({ ok: true })
    expect(tabStore.paneAwake(paneId)).toBe(false)
    expect(tabStore.reclaimPaneCwds(new Set())).not.toContain(tree)
    expect(tabStore.reclaimPaneCwds(new Set([paneId]))).toContain(tree)
    const marker = () => writeFileSync(tree + RECLAIMED_SUFFIX, JSON.stringify({ tree, rescue: '/rescue/here', manifest: 'm', seal: 's' }))
    let finish!: (r: { ok: boolean; reason: string }) => void
    setTreeRestorer(() => new Promise((resolve) => { finish = resolve }))
    try {
      // Earlier cases leave "this start moved the pane" entries keyed by the mock's next PTY ids.
      for (const key of Object.keys(movedStarts)) delete movedStarts[key]
      marker(); spawnOpts.length = 0
      expect(tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })).toMatchObject({ ok: false, error: expect.stringContaining('/rescue/here') })
      expect(spawnOpts).toEqual([])
      rmSync(tree + RECLAIMED_SUFFIX); finish({ ok: true, reason: 'restored' }); await new Promise((r) => setImmediate(r))
      expect(spawnOpts).toHaveLength(1)
      expect((tabStore.get(tab.id)!.tree as { archived?: unknown }).archived).toBeUndefined()
      expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toMatchObject({ ok: true })
      marker(); spawnOpts.length = 0
      tabStore.unarchiveLeaf(tab.id, paneId, { fire: true })
      finish({ ok: false, reason: 'could not be restored. Its rescue is at /rescue/here' }); await new Promise((r) => setImmediate(r))
      expect(spawnOpts).toEqual([])
      expect(tabStore.get(tab.id)!.tree).toMatchObject({ spawnFailed: true, spawnError: expect.stringContaining('/rescue/here') })
    } finally { setTreeRestorer(null); rmSync(root, { recursive: true, force: true }) }
  })

  it('R1: a sign-in pane opened in a project lands in that project\'s tab list as its active tab, and is found there again', async () => {
    const { ptyManager } = await import('./pty-manager')
    const tab = tabStore.addTab({ sessionId: 'pty-S2', domainId: 'dom-shown', cwd: '/proj', title: 'Sign in · B', paneKind: 'shell', signInFor: 'acct_bbbbbbbb' })
    const snap = tabStore.snapshot()
    expect(snap.tabsByDomain['dom-shown']).toContain(tab.id)
    expect(snap.activeTabByDomain['dom-shown']).toBe(tab.id)
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'pty-S2' }] as never)
    expect(tabStore.findSignInPane('acct_bbbbbbbb')).toEqual({ tabId: tab.id, paneId: (tab.tree as { id: string }).id, domainId: 'dom-shown' })
    vi.mocked(ptyManager.listSessions).mockReturnValue([])
  })
})

describe('accounts-auto: attributing a running pane after import', () => {
  it('re-attributes an unpinned or default claude pane, never an explicitly pinned one', () => {
    const legacy = tabStore.addTab({ sessionId: 'pty-L', domainId: 'd', cwd: '/r', title: 'legacy', paneKind: 'claude' })
    expect(tabStore.attributeLeafAccount('pty-L', 'acct_iiiiiiii')).toBe(true)
    expect(tabStore.get(legacy.id)!.tree).toMatchObject({ accountProfileId: 'acct_iiiiiiii' })
    spawnAccounts['pty-P'] = 'acct_bbbbbbbb'
    const pinned = tabStore.addTab({ sessionId: 'pty-P', domainId: 'd', cwd: '/r', title: 'pinned', paneKind: 'claude' })
    expect(tabStore.attributeLeafAccount('pty-P', 'acct_iiiiiiii')).toBe(false)
    expect(tabStore.get(pinned.id)!.tree).toMatchObject({ accountProfileId: 'acct_bbbbbbbb' })
    tabStore.addTab({ sessionId: 'pty-SH', domainId: 'd', cwd: '/r', title: 'sh', paneKind: 'shell' })
    expect(tabStore.attributeLeafAccount('pty-SH', 'acct_iiiiiiii')).toBe(false)
    expect(tabStore.attributeLeafAccount('nope', 'acct_iiiiiiii')).toBe(false)
  })
})

describe('lead-107: promoteLead + lead spawn identity', () => {
  it('promoteLead files the tab under Lead and stamps a user-sourced Lead role, keeping the person and the PTY', () => {
    vi.useFakeTimers()
    const tab = tabStore.addTab({ sessionId: 'pty-lead', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude' })
    vi.advanceTimersByTime(1000)
    const before = tabStore.get(tab.id)!
    const person = leaves(before.tree)[0].agentIdentity!.name.split(' — ')[0]
    expect(leaves(before.tree)[0].agentIdentity).toMatchObject({ role: 'Agent', source: 'automatic' })
    const insertsBefore = dbInserts.length

    const result = tabStore.promoteLead(tab.activePaneId)
    expect(result).toEqual({
      tabId: tab.id, paneId: tab.activePaneId, group: 'Lead', changed: true,
      // 335: what the promotion replaced, for "Remove as lead".
      agentIdentity: { name: `${person} — Lead`, role: 'Lead', source: 'user', promotedFrom: { role: 'Agent', group: null } },
      displayName: `${person} — Lead`,
    })
    const after = tabStore.get(tab.id)!
    expect(after.group).toBe('Lead')
    const leaf = leaves(after.tree)[0]
    expect(leaf.agentIdentity).toEqual({ name: `${person} — Lead`, role: 'Lead', source: 'user', promotedFrom: { role: 'Agent', group: null } })
    // No restart: same PTY session, same pane id.
    expect(leaf.sessionId).toBe('pty-lead')
    expect(leaf.id).toBe(tab.activePaneId)
    // One persisted write (after the flush) carrying both the group and the identity.
    vi.advanceTimersByTime(1000)
    expect(dbInserts.length).toBe(insertsBefore + 1)
    expect(dbInserts[dbInserts.length - 1]).toMatchObject({ meta: expect.objectContaining({ group: 'Lead' }) })
    expect(JSON.stringify(dbInserts[dbInserts.length - 1])).toContain('"source":"user"')

    // Idempotent: a second promotion reports the state without writing.
    expect(tabStore.promoteLead(tab.activePaneId)).toMatchObject({ changed: false, group: 'Lead' })
    vi.advanceTimersByTime(1000)
    expect(dbInserts.length).toBe(insertsBefore + 1)
    vi.useRealTimers()
  })

  it('promoteLead takes a new person label and role, and an explicit rename still wins for display', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-prod', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'codex' })
    tabStore.setTabGroup(tab.id, 'Backend')
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'PROD Lead')
    const result = tabStore.promoteLead(tab.activePaneId, { name: 'PROD', role: 'PROD Lead' })
    expect(result).toMatchObject({ group: 'Lead', agentIdentity: { name: 'PROD — PROD Lead', role: 'PROD Lead', source: 'user' }, displayName: 'PROD Lead', changed: true })
    expect(tabStore.get(tab.id)!.group).toBe('Lead')
  })

  it('335: demoteLead puts a promoted lead back in the group and role it came from, in one write, PTY untouched', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-demote', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Backend dev' })
    tabStore.setTabGroup(tab.id, 'Backend')
    const person = leaves(tabStore.get(tab.id)!.tree)[0].agentIdentity!.name.split(' — ')[0]
    tabStore.promoteLead(tab.activePaneId)
    // A second promote (idempotent, or with a new role) keeps the ORIGINAL record, never "Lead".
    tabStore.promoteLead(tab.activePaneId, { role: 'PROD Lead' })
    expect(leaves(tabStore.get(tab.id)!.tree)[0].agentIdentity!.promotedFrom).toEqual({ role: 'Backend dev', group: 'Backend' })
    const r = tabStore.demoteLead(tab.activePaneId)
    expect(r).toMatchObject({ group: 'Backend', changed: true, agentIdentity: { name: `${person} — Backend dev`, role: 'Backend dev', source: 'user' } })
    const after = tabStore.get(tab.id)!
    expect(after.group).toBe('Backend')
    const leaf = leaves(after.tree)[0]
    expect(leaf.sessionId).toBe('pty-demote')
    expect(leaf.agentIdentity).not.toHaveProperty('promotedFrom')
    // Promote → demote → promote is a clean round trip.
    expect(tabStore.promoteLead(tab.activePaneId)).toMatchObject({ group: 'Lead', changed: true })
    expect(tabStore.demoteLead(tab.activePaneId)).toMatchObject({ group: 'Backend', changed: true })
  })

  it('335: demoting a lead with no record (spawned as a lead, filed under Lead/Leads) leaves it an Agent in Ungrouped', () => {
    const spawned = tabStore.addTab({ sessionId: 'pty-born-lead', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Lead', agentSource: 'user' })
    tabStore.setTabGroup(spawned.id, 'Leads')
    expect(tabStore.demoteLead(spawned.activePaneId)).toMatchObject({ group: null, changed: true, agentIdentity: { role: 'Agent', source: 'user' } })
    expect(tabStore.get(spawned.id)!.group).toBeUndefined()
    const filed = tabStore.addTab({ sessionId: 'pty-filed', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'codex', agentRole: 'Reviewer' })
    tabStore.setTabGroup(filed.id, 'Lead')
    expect(tabStore.demoteLead(filed.activePaneId)).toMatchObject({ group: null, changed: true, agentIdentity: { role: 'Reviewer' } })
  })

  it("674: demoting a promoted helper whose old role says 'lead' leaves no lead identity behind", () => {
    // BigLead spawned "Plugin launch lead" under Lead without lead:true (a helper, 674); the founder made it a lead, then not.
    const t = tabStore.addTab({ sessionId: 'pty-helper', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Plugin launch lead', spawnedByPaneId: 'big-lead' })
    tabStore.setTabGroup(t.id, 'Lead')
    const before = leaves(tabStore.get(t.id)!.tree)[0]
    expect(leadMembership({ group: 'Lead', agentIdentity: before.agentIdentity, spawnedBy: before.spawnedByPaneId })).toBeNull()
    tabStore.promoteLead(t.activePaneId)
    const promoted = leaves(tabStore.get(t.id)!.tree)[0]
    expect(leadMembership({ group: 'Lead', agentIdentity: promoted.agentIdentity, spawnedBy: promoted.spawnedByPaneId })).toBe('lead-group')
    expect(tabStore.demoteLead(t.activePaneId)).toMatchObject({ group: null, changed: true, agentIdentity: { role: 'Plugin launch lead', source: 'automatic' } })
    const after = leaves(tabStore.get(t.id)!.tree)[0]
    expect(leadMembership({ group: tabStore.get(t.id)!.group, agentIdentity: after.agentIdentity, spawnedBy: after.spawnedByPaneId })).toBeNull()
  })

  it("674 r2 (review): the approved regroup moves Daniel X. (2) out of Lead; he still gets Nora's notes, as before the move", async () => {
    const { leadOfPane } = await import('./lead-ownership')
    const { ptyManager } = await import('./pty-manager')
    vi.mocked(ptyManager.listSessions).mockReturnValue(['pty-big', 'pty-daniel', 'pty-nora', 'pty-daniel2'].map(id => ({ id, lastOutputAt: 1 })) as ReturnType<typeof ptyManager.listSessions>)
    const big = tabStore.addTab({ sessionId: 'pty-big', domainId: 'bb', cwd: '/w', title: 'BigLead', paneKind: 'claude' })
    tabStore.setTabGroup(big.id, 'Lead')
    const daniel = tabStore.addTab({ sessionId: 'pty-daniel', domainId: 'bb', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Fix track coordinator', spawnedByPaneId: big.activePaneId })
    tabStore.setTabGroup(daniel.id, 'Lead')
    const nora = tabStore.addTab({ sessionId: 'pty-nora', domainId: 'bb', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Builder', spawnedByPaneId: daniel.activePaneId })
    const owner = () => leadOfPane(nora.activePaneId, tabStore.listActiveAgentPanes())?.paneId
    expect(owner()).toBe(daniel.activePaneId)
    // The regroup's write: POST /api/tabs/:id/group → setTabGroup (no human flag).
    tabStore.setTabGroup(daniel.id, null)
    expect(leaves(tabStore.get(daniel.id)!.tree)[0].leftLeadAt).toBeGreaterThan(0)
    expect(owner()).toBe(daniel.activePaneId)
    // The human's own move out of Lead is his choice: no stamp, so the note goes up to BigLead as it always did.
    const daniel2 = tabStore.addTab({ sessionId: 'pty-daniel2', domainId: 'bb', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Fix track coordinator', spawnedByPaneId: big.activePaneId })
    tabStore.setTabGroup(daniel2.id, 'Lead')
    tabStore.setTabGroup(daniel2.id, null, { byHuman: true })
    expect(leaves(tabStore.get(daniel2.id)!.tree)[0].leftLeadAt).toBeUndefined()
    // A lead never gets the stamp: it is not a helper.
    tabStore.setTabGroup(big.id, null)
    expect(leaves(tabStore.get(big.id)!.tree)[0].leftLeadAt).toBeUndefined()
    vi.mocked(ptyManager.listSessions).mockReturnValue([])
  })

  it('335: demoteLead on a non-lead changes nothing; it refuses shells and unknown ids', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-plain2', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude' })
    tabStore.setTabGroup(tab.id, 'Backend')
    expect(tabStore.demoteLead(tab.activePaneId)).toMatchObject({ changed: false, group: 'Backend' })
    const shell = tabStore.addTab({ sessionId: 'pty-sh2', domainId: 'd', cwd: '/w', title: 'sh', paneKind: 'shell' })
    expect(tabStore.demoteLead(shell.activePaneId)).toBeNull()
    expect(tabStore.demoteLead('nope')).toBeNull()
  })

  it('promoteLead refuses non-agent panes and unknown ids', () => {
    const shell = tabStore.addTab({ sessionId: 'pty-sh', domainId: 'd', cwd: '/w', title: 'sh', paneKind: 'shell' })
    expect(tabStore.promoteLead(shell.activePaneId)).toBeNull()
    expect(tabStore.get(shell.id)!.group).toBeUndefined()
    expect(tabStore.promoteLead('nope')).toBeNull()
  })

  it('addTab agentSource:"user" makes the spawned role user-sourced (openClaudePane lead:true)', () => {
    const tab = tabStore.addTab({ sessionId: 'pty-spawn', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Lead', agentSource: 'user' })
    expect(leaves(tabStore.get(tab.id)!.tree)[0].agentIdentity).toMatchObject({ role: 'Lead', source: 'user' })
    const plain = tabStore.addTab({ sessionId: 'pty-plain', domainId: 'd', cwd: '/w', title: 'Claude', paneKind: 'claude', agentRole: 'Reviewer' })
    expect(leaves(tabStore.get(plain.id)!.tree)[0].agentIdentity).toMatchObject({ role: 'Reviewer', source: 'automatic' })
  })
})

describe('201: Memory UI hidden — a restored Memory tab is closed at boot', () => {
  const memoryLeaf = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'view', viewKind: 'memory', viewState: {} })
  const agentLeaf = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude', cwd: '/w' })
  async function relaunchWithSavedLayout() {
    dbRows.length = 0
    dbRows.push(
      { id: 'mem', domainId: 'd', title: 'Memory', cwd: '/w', activePaneId: 'mem-p', position: 0, tree: memoryLeaf('mem-p'), meta: {} },
      { id: 'split', domainId: 'd', title: 'worker', cwd: '/w', activePaneId: 'split-m', position: 1,
        tree: { kind: 'branch', id: 'split-b', direction: 'horizontal', a: agentLeaf('split-a'), b: memoryLeaf('split-m') }, meta: {} },
      { id: 'agent', domainId: 'd', title: 'lead', cwd: '/w', activePaneId: 'agent-p', position: 2, tree: agentLeaf('agent-p'), meta: {} },
    )
    vi.resetModules()
    const store = (await import('./tab-store')).tabStore
    store.init()
    return store
  }
  afterEach(() => { memoryFlags.memoryUi = false })

  it('flag OFF: the Memory tab is gone, a Memory pane in a split is removed, nothing else changes, and ⌘⇧T cannot bring it back', async () => {
    memoryFlags.memoryUi = false
    const store = await relaunchWithSavedLayout()
    expect(store.retireMemoryViewPanes()).toBe(2)
    expect(store.get('mem')).toBeFalsy()
    const split = store.get('split')!
    expect(leaves(split.tree).map(l => l.id)).toEqual(['split-a'])
    expect(split.activePaneId).toBe('split-a')
    expect(leaves(store.get('agent')!.tree).map(l => l.id)).toEqual(['agent-p'])
    expect(store.reopenLastClosed()).toBeNull()
  })

  it('boot calls it after hydrate and BEFORE any pane restores (main/index.ts)', () => {
    const boot = readFileSync('src/main/index.ts', 'utf8')
    const init = boot.indexOf('tabStore.init()'), retire = boot.indexOf('tabStore.retireMemoryViewPanes()'), restore = boot.indexOf('tabStore.restoreLeafSessions()')
    expect(init).toBeGreaterThan(-1)
    expect(retire).toBeGreaterThan(init)
    expect(restore).toBeGreaterThan(retire)
  })

  it('flag ON: every restored tab is kept as today', async () => {
    memoryFlags.memoryUi = true
    const store = await relaunchWithSavedLayout()
    expect(store.retireMemoryViewPanes()).toBe(0)
    expect(leaves(store.get('mem')!.tree).map(l => l.viewKind)).toEqual(['memory'])
    expect(leaves(store.get('split')!.tree).map(l => l.id)).toEqual(['split-a', 'split-m'])
  })
})

// ── 201: a shell pane running an agent is an agent pane ─────────────────
describe('shell pane running claude/codex (201)', () => {
  const claudeInFront = { foreground: 'claude' as const, state: 'present' as const, shellForeground: false }
  const agentGone = { foreground: null, state: 'absent' as const, shellForeground: true }
  async function labsShell() {
    const { ptyManager } = await import('./pty-manager')
    const discovery = await import('./claude-discovery')
    const tab = tabStore.addTab({ sessionId: 'pty-labs', domainId: 'labs', cwd: '/Work/HormesisLabs', title: 'LogRaven', paneKind: 'shell' })
    tabStore.setTabGroup(tab.id, 'Lead')
    const paneId = (tab.tree as { id: string }).id
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'pty-labs', lastOutputAt: 1 }] as ReturnType<typeof ptyManager.listSessions>)
    vi.mocked(ptyManager.getPid).mockImplementation((id: string) => (id === 'pty-labs' ? 4242 : null))
    // The measured reality (25 Sep): a claude is under the shell, but no .jsonl is open for lsof to find.
    vi.mocked(discovery.findClaudeDescendantPid).mockResolvedValue(5555)
    let seen: Record<string, unknown> = { foreground: null, state: 'absent', shellForeground: true }
    vi.mocked(discovery.shellAgentObservations).mockImplementation(async (pids: number[]) => new Map(pids.map((pid) => [pid, { ...seen, takenAt: Date.now() }])) as never)
    return { tab, paneId, ptyManager, discovery, set: (next: Record<string, unknown>) => { seen = next } }
  }
  const leafOf = (tabId: string) => tabStore.get(tabId)!.tree as import('../../shared/splitTree').LeafNode
  const nativePlatform = process.platform
  beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true }) })
  afterEach(() => {
    tabStore.stopClaudeDetectionSweep()
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: nativePlatform, configurable: true })
  })

  it.each([['win32', 10_000], ['darwin', 1_000]] as const)('checks shell promotion on %s every %i ms', async (platform, interval) => {
    vi.useFakeTimers()
    const h = await labsShell()
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    const observe = vi.mocked(h.discovery.shellAgentObservations)
    observe.mockClear()
    tabStore.startShellAgentPromotion()
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(observe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(observe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(interval)
    expect(observe).toHaveBeenCalledTimes(2)
  })

  it('a shell that starts claude is an agent pane within 2 s, in its project and group', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    tabStore.startClaudeDetectionSweep()
    expect(tabStore.listActiveAgentPanes()).toHaveLength(0)
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    expect(leafOf(h.tab.id).paneKind).toBe('claude')
    expect(tabStore.listActiveAgentPanes()).toEqual([expect.objectContaining({ paneId: h.paneId, kind: 'claude', domainId: 'labs', group: 'Lead', tabId: h.tab.id })])
    expect(h.ptyManager.setSessionKind).toHaveBeenCalledWith('pty-labs', 'claude')
    // Its conversation is resolved like any agent pane's (the pid file names it; see claude-discovery.pid-session).
    vi.mocked(h.discovery.resolveSessionIdForPid).mockResolvedValue('2a763963-f32b-4a0d-9da9-05756770d702')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(leafOf(h.tab.id).claudeSessionId).toBe('2a763963-f32b-4a0d-9da9-05756770d702')
    expect(leafOf(h.tab.id).paneKind).toBe('claude')
  })

  it('codex in the foreground promotes to codex', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    tabStore.startClaudeDetectionSweep()
    h.set({ ...claudeInFront, foreground: 'codex' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(leafOf(h.tab.id).paneKind).toBe('codex')
    expect(tabStore.listActiveAgentPanes()[0]).toMatchObject({ paneId: h.paneId, kind: 'codex', domainId: 'labs' })
  })

  it('when the agent exits the pane is a shell again: off the agent list, no conversation to resume', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    tabStore.startClaudeDetectionSweep()
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    expect(leafOf(h.tab.id).paneKind).toBe('claude')
    vi.mocked(h.discovery.findClaudeDescendantPid).mockResolvedValue(null)
    h.set(agentGone)
    await vi.advanceTimersByTimeAsync(3000)
    const leaf = leafOf(h.tab.id)
    expect(leaf.paneKind).toBe('shell')
    expect(leaf.promotedFrom).toBeUndefined()
    expect(leaf.claudeSessionId).toBeUndefined()
    expect(tabStore.listActiveAgentPanes()).toHaveLength(0)
    expect(h.ptyManager.setSessionKind).toHaveBeenLastCalledWith('pty-labs', 'shell')
  })

  it('a promoted pane restarts resuming its conversation, or as the shell it was when none was resolved', async () => {
    const h = await labsShell()
    tabStore.setLeafAgentKind(h.tab.id, h.paneId, 'pty-labs', 'claude')
    tabStore.respawnLeaf(h.tab.id, h.paneId)
    expect(spawnOpts.at(-1)).toMatchObject({ kind: 'shell' })
    expect(spawnOpts.at(-1)?.autoCommand).toBeUndefined()
    const again = leafOf(h.tab.id)
    tabStore.setLeafAgentKind(h.tab.id, h.paneId, again.sessionId, 'claude')
    tabStore.setLeafClaudeSessionId(h.tab.id, h.paneId, '2a763963-f32b-4a0d-9da9-05756770d702')
    tabStore.respawnLeaf(h.tab.id, h.paneId)
    expect(spawnOpts.at(-1)).toMatchObject({ kind: 'claude' })
    expect(String(spawnOpts.at(-1)?.autoCommand)).toContain('--resume 2a763963-f32b-4a0d-9da9-05756770d702')
  })

  it('a born claude pane whose agent exits is never demoted, and a sign-in pane is never promoted', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    const born = tabStore.addTab({ sessionId: 'pty-born', domainId: 'labs', cwd: '/Work/HormesisLabs', title: 'Born', paneKind: 'claude' })
    const signIn = tabStore.addTab({ sessionId: 'pty-sign', domainId: 'labs', cwd: '/', title: 'Sign in', paneKind: 'shell', signInFor: 'acct' })
    vi.mocked(h.ptyManager.getPid).mockReturnValue(4242)
    h.set(agentGone)
    tabStore.startClaudeDetectionSweep()
    await vi.advanceTimersByTimeAsync(3000)
    expect(leafOf(born.id).paneKind).toBe('claude')
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    expect(leafOf(signIn.id).paneKind).toBe('shell')
  })
})

// ── 211: a promoted pane is a named agent, titled by its conversation ─────
describe('promoted pane identity and title (211)', () => {
  const PROMPT = 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs'
  const CONVERSATION = '2a763963-f32b-4a0d-9da9-05756770d702'
  const claudeInFront = { foreground: 'claude' as const, state: 'present' as const, shellForeground: false }
  const agentGone = { foreground: null, state: 'absent' as const, shellForeground: true }
  const leafOf = (tabId: string) => tabStore.get(tabId)!.tree as import('../../shared/splitTree').LeafNode
  async function labsShell() {
    const { ptyManager } = await import('./pty-manager')
    const discovery = await import('./claude-discovery')
    // No group: the founder's pane was an unnamed, ungrouped worker.
    const tab = tabStore.addTab({ sessionId: 'pty-labs', domainId: 'labs', cwd: '/Work/HormesisLabs', title: 'HormesisLabs', paneKind: 'shell' })
    const paneId = (tab.tree as { id: string }).id
    vi.mocked(ptyManager.listSessions).mockReturnValue([{ id: 'pty-labs', lastOutputAt: 1 }] as ReturnType<typeof ptyManager.listSessions>)
    vi.mocked(ptyManager.getPid).mockImplementation((id: string) => (id === 'pty-labs' ? 4242 : null))
    vi.mocked(discovery.findClaudeDescendantPid).mockResolvedValue(5555)
    vi.mocked(discovery.resolveSessionIdForPid).mockResolvedValue(null)
    vi.mocked(discovery.readClaudeConversationTitleForId).mockResolvedValue(null)
    let seen: Record<string, unknown> = agentGone
    vi.mocked(discovery.shellAgentObservations).mockImplementation(async (pids: number[]) => new Map(pids.map((pid) => [pid, { ...seen, takenAt: Date.now() }])) as never)
    // The shell titles itself with its prompt, as zsh's precmd does.
    tabStore.setPaneTitle(tab.id, paneId, PROMPT, { fromTerminal: true })
    return { tab, paneId, discovery, set: (next: Record<string, unknown>) => { seen = next } }
  }
  const nativePlatform = process.platform
  beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true }) })
  afterEach(() => {
    tabStore.stopClaudeDetectionSweep()
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: nativePlatform, configurable: true })
  })

  it('takes a spawned agent\'s identity, and its title from the conversation, never the shell prompt', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    expect(tabStore.get(h.tab.id)!.title).toBe(PROMPT.slice(0, 40))
    tabStore.startClaudeDetectionSweep()
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    const promoted = leafOf(h.tab.id)
    expect(promoted.paneKind).toBe('claude')
    // The same pipeline a spawned agent gets: a person label and the neutral Agent role.
    expect(promoted.agentIdentity).toMatchObject({ role: 'Agent', source: 'automatic' })
    expect(promoted.agentIdentity!.name).toMatch(/^\S+ \S\. — Agent$/)
    const row = () => tabStore.listActiveAgentPanes().find((p) => p.paneId === h.paneId)!
    expect(row().displayName).toBe(promoted.agentIdentity!.name)
    expect(row().title).not.toBe(PROMPT)
    expect(tabStore.get(h.tab.id)!.title).toBe(promoted.agentIdentity!.name)
    // Its shell still speaks (a prompt redraw): it never names the agent.
    tabStore.setPaneTitle(h.tab.id, h.paneId, PROMPT, { fromTerminal: true })
    expect(leafOf(h.tab.id).title).toBeUndefined()
    // The conversation is resolved, and its title names the pane and the tab.
    vi.mocked(h.discovery.resolveSessionIdForPid).mockResolvedValue(CONVERSATION)
    vi.mocked(h.discovery.readClaudeConversationTitleForId).mockImplementation(async (id: string) => (id === CONVERSATION ? 'Finish LogRaven landing page and buy flow' : null))
    await vi.advanceTimersByTimeAsync(11_000)
    expect(leafOf(h.tab.id).claudeSessionId).toBe(CONVERSATION)
    expect(leafOf(h.tab.id).title).toBe('Finish LogRaven landing page and buy flow')
    expect(row().title).toBe('Finish LogRaven landing page and buy flow')
    expect(tabStore.get(h.tab.id)!.title).toBe('Finish LogRaven landing page and buy flow'.slice(0, 40))
    // The conversation's title moves with the work; the sweep follows it.
    vi.mocked(h.discovery.readClaudeConversationTitleForId).mockResolvedValue('Ship the buy flow')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(leafOf(h.tab.id).title).toBe('Ship the buy flow')
  })

  it('demotion gives the shell its own title back; a re-promotion is the same named agent', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    tabStore.startClaudeDetectionSweep()
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    const name = leafOf(h.tab.id).agentIdentity!.name
    vi.mocked(h.discovery.findClaudeDescendantPid).mockResolvedValue(null)
    h.set(agentGone)
    await vi.advanceTimersByTimeAsync(3000)
    const leaf = leafOf(h.tab.id)
    expect(leaf.paneKind).toBe('shell')
    expect(leaf.title).toBe(PROMPT)
    expect(leaf.shellTitle).toBeUndefined()
    expect(tabStore.get(h.tab.id)!.title).toBe(PROMPT.slice(0, 40))
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    expect(leafOf(h.tab.id).agentIdentity!.name).toBe(name)
  })

  it('setting its tab group to Lead makes it a lead, like any agent', async () => {
    vi.useFakeTimers()
    const h = await labsShell()
    tabStore.startClaudeDetectionSweep()
    h.set(claudeInFront)
    await vi.advanceTimersByTimeAsync(2000)
    const { rowLeadMembership } = await import('../../shared/lead-membership')
    const row = () => tabStore.listActiveAgentPanes().find((p) => p.paneId === h.paneId)!
    expect(rowLeadMembership(row())).toBeNull()
    tabStore.setTabGroup(h.tab.id, 'Lead')
    expect(rowLeadMembership(row())).toBe('lead-group')
    // The map's one-click "Make lead" is promoteLead: the group AND a user-sourced Lead role on the same identity.
    const person = leafOf(h.tab.id).agentIdentity!.name.split(' — ')[0]
    tabStore.setTabGroup(h.tab.id, null)
    expect(tabStore.promoteLead(h.paneId)).toMatchObject({ group: 'Lead', agentIdentity: { name: `${person} — Lead`, role: 'Lead', source: 'user' } })
    expect(rowLeadMembership(row())).toBe('lead-group')
  })

  it('a claude pane still wearing a shell prompt is named by its conversation', async () => {
    const discovery = await import('./claude-discovery')
    const tab = tabStore.addTab({ sessionId: 'pty-born', domainId: 'labs', cwd: '/Work/HormesisLabs', title: 'Born', paneKind: 'claude', claudeSessionId: CONVERSATION })
    const paneId = (tab.tree as { id: string }).id
    // The measured leaf (704088f0): a claude pane whose title is the prompt its shell printed between two runs.
    leafOf(tab.id).title = PROMPT
    vi.mocked(discovery.readClaudeConversationTitleForId).mockResolvedValue('Finish LogRaven landing page and buy flow')
    tabStore.startClaudeDetectionSweep()
    await vi.waitFor(() => expect(leafOf(tab.id).title).toBe('Finish LogRaven landing page and buy flow'))
    expect(paneId).toBeTruthy()
  })
})

// ── 211c: a Lead shell pane resumes the conversation the human picked ─────
describe('resumeConversationInShellPane (211c)', () => {
  const CONV = '2a763963-f32b-4a0d-9da9-05756770d702'
  const leafOf = (tabId: string) => tabStore.get(tabId)!.tree as import('../../shared/splitTree').LeafNode
  function leadShell() {
    const tab = tabStore.addTab({ sessionId: 'pty-lead-shell', domainId: 'labs', cwd: '/Work/HormesisLabs', title: '✳ Finish LogRaven landing page and buy f', paneKind: 'shell' })
    tabStore.setTabGroup(tab.id, 'Lead')
    return { tab, paneId: (tab.tree as { id: string }).id }
  }

  it('the shell pane becomes that conversation\'s Claude agent, in place: same tab and group, named, resuming it', async () => {
    const { ptyManager } = await import('./pty-manager')
    const h = leadShell()
    spawnOpts.length = 0
    const r = tabStore.resumeConversationInShellPane(h.tab.id, h.paneId, { sessionId: CONV, title: 'Finish LogRaven landing page and buy flow', accountProfileId: 'acct_default_claude' })
    expect(r).toMatchObject({ ok: true })
    const leaf = leafOf(h.tab.id)
    expect(leaf).toMatchObject({ id: h.paneId, paneKind: 'claude', claudeSessionId: CONV, accountProfileId: 'acct_default_claude', promotedFrom: 'shell', title: 'Finish LogRaven landing page and buy flow' })
    expect(leaf.agentIdentity).toMatchObject({ role: 'Agent', source: 'automatic' })
    expect(tabStore.get(h.tab.id)!.group).toBe('Lead')
    expect(killed).toContain('pty-lead-shell')
    expect(spawnOpts).toHaveLength(1)
    expect(spawnOpts[0]).toMatchObject({ kind: 'claude', autoCommand: `claude --resume ${CONV}` })
    // 451 r5: the human's pick is human demand from its first trigger (never a memory-gated background wake).
    expect(ptyManager.triggerDeferredAutoCommand).toHaveBeenCalledWith((r as { sessionId: string }).sessionId, false, 'human')
  })

  it('refused, and the shell untouched, when another pane already holds that conversation', () => {
    const h = leadShell()
    tabStore.addTab({ sessionId: 'pty-owner', domainId: 'labs', cwd: '/Work/HormesisLabs', title: 'Owner', paneKind: 'claude', claudeSessionId: CONV })
    spawnOpts.length = 0
    const killedBefore = killed.length
    const r = tabStore.resumeConversationInShellPane(h.tab.id, h.paneId, { sessionId: CONV, title: 'x', accountProfileId: 'acct_default_claude' })
    expect(r).toMatchObject({ ok: false })
    expect(leafOf(h.tab.id)).toMatchObject({ paneKind: 'shell', sessionId: 'pty-lead-shell' })
    expect(leafOf(h.tab.id).claudeSessionId).toBeUndefined()
    expect(spawnOpts).toHaveLength(0)
    expect(killed.length).toBe(killedBefore)
  })
})

// ── 269 r2: the agent's verifier reproductions (VERDICT.md F2, F3), verbatim ──

describe('alex269 independent cwd ownership probes',()=>{
  const SID='01a0e8c3-6ed5-7920-ae22-f4c58d9e0df8'
  const add=(pty:string,cwd:string)=>tabStore.addTab({sessionId:pty,domainId:'d',cwd,title:'codex',paneKind:'codex'})
  beforeEach(()=>{vi.useFakeTimers();spawnedAtMs=1000;codexDiscoveryState.rolloutExists=true})
  afterEach(()=>{codexDiscoveryState.detectResult=null;codexDiscoveryState.cliSessions={};vi.useRealTimers()})

  it('a same-cwd unbound sibling remains ambiguous when it started more than ten minutes earlier',async()=>{
    const a=add('old-unbound','/same-repo'),b=add('new','/same-repo')
    const {ptyManager}=await import('./pty-manager')
    const spy=vi.spyOn(ptyManager,'getSpawnedAt').mockImplementation(id=>id==='old-unbound'?1000:12*60000)
    try {
      expect((tabStore as any).unboundCodexSibling((b.tree as any).id,'/same-repo',12*60000)).toBe(true)
      codexDiscoveryState.detectResult={sessionId:SID,rolloutPath:'/sessions/old-lazy.jsonl',startedAtMs:12*60000+500}
      tabStore.scheduleCodexSessionDetection(b.id,(b.tree as any).id,'new','/same-repo')
      await vi.advanceTimersByTimeAsync(11000)
      console.log('OLD-UNBOUND',(tabStore.get(a.id)!.tree as any).codexSessionId,(tabStore.get(b.id)!.tree as any).codexSessionId)
      expect((tabStore.get(b.id)!.tree as any).codexSessionId).toBeUndefined()
    } finally {spy.mockRestore()}
  })

  it('a realpath-equivalent unbound sibling prevents a cwd guess',async()=>{
    const fs=await import('fs'),os=await import('os'),path=await import('path')
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'alex269-cwd-')))
    const alias=path.join(dir,'alias'),real=path.join(dir,'real');fs.mkdirSync(real);fs.symlinkSync(real,alias)
    try {
      add('alias',alias);const b=add('real',real)
      expect((tabStore as any).unboundCodexSibling((b.tree as any).id,real,1000)).toBe(true)
      codexDiscoveryState.detectResult={sessionId:SID,rolloutPath:'/sessions/sibling.jsonl',startedAtMs:2000}
      tabStore.scheduleCodexSessionDetection(b.id,(b.tree as any).id,'real',real)
      await vi.advanceTimersByTimeAsync(11000)
      expect((tabStore.get(b.id)!.tree as any).codexSessionId).toBeUndefined()
    } finally {fs.rmSync(dir,{recursive:true,force:true})}
  })

  it('a hook accepts the realpath cwd of a pane launched through an alias',async()=>{
    const fs=await import('fs'),os=await import('os'),path=await import('path')
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'alex269-hook-cwd-')))
    const alias=path.join(dir,'alias'),real=path.join(dir,'real');fs.mkdirSync(real);fs.symlinkSync(real,alias)
    try {
      add('alias',alias);codexDiscoveryState.cliSessions={[SID]:real}
      expect(tabStore.bindCodexSessionFromHook('alias',SID)).toBe('bound')
    } finally {fs.rmSync(dir,{recursive:true,force:true})}
  })
})

// 480 case 4 (24 Oct): an agent's openClaudePane stamped its new worker's tab as the human opening it
// (`markTabOpened`: lastInteractionAt = now, count 2). The archive read that as "you typed here 58m ago", a 24 h keep:
// the agent (2) (spawned by the PM at 07:53:01), the agent (2) and every lane reviewer the lead spawned stayed live.
describe('480: a pane an agent opened is not the human engaging with it', () => {
  it('spawnedByPaneId (an agent called openClaudePane) or openedBy agent: no interaction stamp; the human opening one still stamps', () => {
    const byAgent = tabStore.addTab({ sessionId: 'pty-isaac', domainId: 'hw', cwd: '/w', title: 'Isaac D. (2)', paneKind: 'claude', spawnedByPaneId: 'pane-pm' })
    expect(tabStore.get(byAgent.id)!.lastInteractionAt).toBeUndefined()
    expect(tabStore.get(byAgent.id)!.interactionCount).toBeUndefined()
    const reviewer = tabStore.addTab({ sessionId: 'pty-omar', domainId: 'hw', cwd: '/w', title: 'Omar E. (2)', paneKind: 'codex', openedBy: 'agent' })
    expect(tabStore.get(reviewer.id)!.lastInteractionAt).toBeUndefined()
    const byHuman = tabStore.addTab({ sessionId: 'pty-human', domainId: 'hw', cwd: '/w', title: 'New agent', paneKind: 'claude' })
    expect(tabStore.get(byHuman.id)!.lastInteractionAt).toBeGreaterThan(0)
    expect(tabStore.get(byHuman.id)!.interactionCount).toBe(2)
  })

  it('the human engaging with an agent-opened pane later still counts', () => {
    const byAgent = tabStore.addTab({ sessionId: 'pty-grace', domainId: 'hw', cwd: '/w', title: 'Grace B. (2)', paneKind: 'claude', spawnedByPaneId: 'pane-pm' })
    tabStore.setActivePane(byAgent.id, byAgent.activePaneId)
    expect(tabStore.get(byAgent.id)!.lastInteractionAt).toBeGreaterThan(0)
  })
})

// 516 A (27 Oct): BirdBite's four finished workers were refused "you typed here 11–21 h ago" though nobody typed in them.
// Their tabs carry lastInteractionAt = spawn time (5 s before the first transcript line) and count 2: release322, built
// before 480, ran markTabOpened for an agent's openClaudePane. Opening, activating or focusing a pane is the human LOOKING;
// the archive's "you typed here" now reads `lastTypedAt`, which only a keystroke stamps.
describe('N3 (359): a lead with a recorded role is listed in Recent by its role, not by its last task', () => {
  // the agent's real shape (workspace.agents.list, 5 Dec): Lead group, identity "the agent — Marketing Lead" (source user), and
  // Claude Code's own terminal title "✳ Hormesis Marketing format study". Recent named her by that title, so the founder
  // could not tell which agent was the marketing lead.
  const uma = () => {
    const tab = tabStore.addTab({ sessionId: 'pty-uma', domainId: 'mk', cwd: '/Work/HomeroomMarketing', title: '✳ Hormesis Marketing format study', paneKind: 'claude' })
    tabStore.promoteLead(tab.activePaneId, { name: 'Uma D.', role: 'Marketing Lead' })
    tabStore.markTabInteraction(tab.id)
    return tab
  }
  const row = (tabId: string) => tabStore.listRecentAgentTabs(10).find((r) => r.tabId === tabId)

  it('her row reads "Uma D. — Marketing Lead", and the terminal title is her last task', () => {
    const tab = uma()
    expect(row(tab.id)).toMatchObject({ title: 'Uma D. — Marketing Lead', task: 'Hormesis Marketing format study' })
  })

  it("a new terminal title or the agent's own rename moves her last task, never her name", () => {
    const tab = uma()
    tabStore.renameTab(tab.id, '⠋ Launch checklist for Saturday')
    expect(row(tab.id)).toMatchObject({ title: 'Uma D. — Marketing Lead', task: 'Launch checklist for Saturday' })
    tabStore.renameTabByAgent(tab.id, 'Format study round 2')
    expect(row(tab.id)).toMatchObject({ title: 'Uma D. — Marketing Lead', task: 'Format study round 2' })
  })

  it('a name the human set always wins: the tab renamed, or the pane renamed', () => {
    const tab = uma()
    tabStore.renameTabByUser(tab.id, 'BirdBite marketing')
    expect(row(tab.id)).toMatchObject({ title: 'BirdBite marketing' })
    expect(row(tab.id)?.task).toBeUndefined()
    tabStore.renameTabByUser(tab.id, '')
    tabStore.setLeafUserTitle(tab.id, tab.activePaneId, 'Marketing (BirdBite)')
    expect(row(tab.id)).toMatchObject({ title: 'Marketing (BirdBite)' })
    expect(row(tab.id)?.task).toBeUndefined()
  })

  it('a worker, and a lead with no recorded role, keep their titles', () => {
    const worker = tabStore.addTab({ sessionId: 'pty-uma-a', domainId: 'mk', cwd: '/Work/HomeroomMarketing', title: 'BirdBite marketing (reports to Uma)', paneKind: 'claude', agentRole: 'BirdBite marketing' })
    const bigLead = tabStore.addTab({ sessionId: 'pty-big', domainId: 'bb', cwd: '/Work/BirdBite', title: 'BirdBite BigLead', paneKind: 'claude' })
    tabStore.setTabGroup(bigLead.id, 'Lead')
    tabStore.markTabInteraction(worker.id)
    tabStore.markTabInteraction(bigLead.id)
    expect(row(worker.id)).toMatchObject({ title: 'BirdBite marketing (reports to Uma)' })
    expect(row(bigLead.id)).toMatchObject({ title: 'BirdBite BigLead' })
    expect(row(worker.id)?.task).toBeUndefined()
  })
})

describe('516 A: only a keystroke stamps the typed clock', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('opening, activating and focusing a tab leave it unset; a keystroke sets it, even inside the engagement throttle', () => {
    vi.setSystemTime(new Date(5_000_000))
    const tab = tabStore.addTab({ sessionId: 'pty-516a', domainId: 'hw', cwd: '/w', title: 'Maya Z. (2)', paneKind: 'claude' })
    tabStore.setActiveTab('hw', tab.id)
    tabStore.setActivePane(tab.id, tab.activePaneId)
    expect(tabStore.get(tab.id)!.lastInteractionAt).toBe(5_000_000)
    expect(tabStore.get(tab.id)!.lastTypedAt).toBeUndefined()
    vi.setSystemTime(new Date(5_005_000))
    tabStore.markInteractionBySession('pty-516a')
    expect(tabStore.get(tab.id)!.lastTypedAt).toBe(5_005_000)
    expect(tabStore.get(tab.id)!.interactionCount, 'the Recent list keeps its own throttle').toBe(2)
  })

  it('is persisted with the tab, so it survives a restart', () => {
    vi.setSystemTime(new Date(6_000_000))
    const tab = tabStore.addTab({ sessionId: 'pty-516b', domainId: 'hw', cwd: '/w', title: 'Elina Z. (2)', paneKind: 'claude', spawnedByPaneId: 'pane-lead' })
    tabStore.markInteractionBySession('pty-516b')
    tabStore.flushPendingSync()
    expect([...dbInserts].reverse().find((row) => row.id === tab.id)?.meta).toEqual(expect.objectContaining({ lastTypedAt: 6_000_000 }))
  })
})


it('498: public bulk scope batches real store mutations while persistence remains complete', () => {
  const tabs = Array.from({ length: 20 }, (_, i) => tabStore.addTab({ sessionId: `batch-pty-${i}`, domainId: 'd', cwd: '/synthetic', title: `Batch ${i}` }))
  batchBroadcasts.enabled = true; batchBroadcasts.send.mockClear()
  try {
    tabStore.batchChanges(() => { for (let i = 0; i < 1161; i++) tabStore.setTabGroup(tabs[i % tabs.length].id, `group-${i}`) })
    // release325: since 514 every row change also carries its tab's tier projection, after the rows
    // (tab-change-batch.498.test.ts), so the one flush is one message per channel.
    expect(batchBroadcasts.send.mock.calls.map((c) => c[0])).toEqual(['tabs:changed', 'tabs:tiers-changed'])
    expect(batchBroadcasts.send.mock.calls[0][1]).toHaveLength(20)
    expect(batchBroadcasts.send.mock.calls[1][1]).toHaveLength(20)
    expect(tabStore.get(tabs[0].id)?.group).toBe('group-1160')
    tabStore.flushPendingSync()
    expect(dbInserts.find(row => row.id === tabs[0].id)?.meta).toEqual(expect.objectContaining({ group: 'group-1160' }))
  } finally { batchBroadcasts.enabled = false }
})

it('495 disconnected project restores asleep, retains cwd and conversation, and refuses a wake without spawning elsewhere', () => {
  const cwd = '/Volumes/DefinitelyAbsent495/Project'
  const tab = tabStore.addTab({ sessionId: 'old-offline', domainId: 'drive-project', cwd, title: 'Offline', paneKind: 'codex', codexSessionId: 'saved-conversation' })
  const paneId = tab.activePaneId
  spawnOpts.length = 0
  restorePreviouslyLive()
  const found = tabStore.findPaneById(paneId)!
  expect(found.leaf).toMatchObject({ restoring: true, codexSessionId: 'saved-conversation', spawnError: expect.stringContaining('Drive not connected') })
  expect(found.leaf.archived).toBeFalsy()
  expect(tabStore.wakeAsleep(paneId, 'human')).toBeNull()
  expect(spawnOpts).toHaveLength(0)
})

it('495 reconnect retry restores the saved conversation once and clears the asleep entry', async () => {
  const availability = await import('./work-volume/availability')
  const cwd = '/Volumes/DefinitelyAbsent495/Project'
  const tab = tabStore.addTab({ sessionId: 'offline-retry', domainId: 'drive-project', cwd, title: 'Reconnect', paneKind: 'codex', codexSessionId: 'same-conversation' })
  restorePreviouslyLive()
  spawnOpts.length = 0
  const connected = vi.spyOn(availability, 'externalPathIssue').mockReturnValue(null)
  try {
    tabStore.respawnLeaf(tab.id, tab.activePaneId)
    expect(spawnOpts).toHaveLength(1)
    expect(tabStore.findPaneById(tab.activePaneId)!.leaf).toMatchObject({ codexSessionId: 'same-conversation', restoring: undefined, spawnError: undefined })
    expect(tabStore.wakeAsleep(tab.activePaneId, 'human')).toBeNull()
    expect(spawnOpts).toHaveLength(1)
  } finally { connected.mockRestore() }
})

describe('505 helper attachment entry points', () => {
  it('lead spawn, promotion and re-promotion request the same attachment boundary', async () => {
    helperAttach.mockClear()
    const spawned = tabStore.addTab({ sessionId: 's505', domainId: 'd', cwd: '/w', title: 'Lead', paneKind: 'claude', agentRole: 'Lead', agentSource: 'user', model: 'claude-fable-5-1' })
    await vi.dynamicImportSettled()
    expect(helperAttach).toHaveBeenCalledWith(spawned.activePaneId)
    const ordinary = tabStore.addTab({ sessionId: 'o505', domainId: 'd', cwd: '/w', title: 'Worker', paneKind: 'claude', model: 'fable' })
    helperAttach.mockClear()
    tabStore.promoteLead(ordinary.activePaneId)
    await vi.dynamicImportSettled()
    expect(helperAttach).toHaveBeenCalledWith(ordinary.activePaneId)
    helperAttach.mockClear()
    tabStore.promoteLead(ordinary.activePaneId)
    await vi.dynamicImportSettled()
    expect(helperAttach).toHaveBeenCalledWith(ordinary.activePaneId)
  })
})

describe('521 · the 15 s sweep reads a Codex rollout head for a title once, then only when the rollout changed', () => {
  const ID = '019f6a46-0521-7d90-9d96-9478c99a69d0'
  const line = (o: unknown) => JSON.stringify(o)
  const meta = line({ type: 'session_meta', payload: { id: ID, cwd: '/p' } })
  const user = (text: string) => line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
  const said = (text: string) => line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-521-')); codexTitleReads.n = 0 })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  /** One codex pane bound to `rollout`; `sweep` is what each 15 s tick runs for it (startClaudeDetectionSweep). */
  const pane = (rollout: string) => {
    const tab = tabStore.addTab({ sessionId: 'pty-521', domainId: 'p', cwd: '/p', title: 'p • codex', paneKind: 'codex', codexSessionId: ID, activate: false })
    tabStore.replaceTabTree(tab.id, { ...tab.tree, codexRolloutPath: rollout } as typeof tab.tree, tab.activePaneId)
    const sweep = () => (tabStore as unknown as { maybeAutoTitleCodexPane(t: string, p: string): Promise<void> }).maybeAutoTitleCodexPane(tab.id, tab.activePaneId)
    const leaf = () => leaves(tabStore.get(tab.id)!.tree)[0]
    // Asleep as a restart leaves it (437 r2): `restoring` on the leaf, and its restore entry suspended.
    const sleep = () => {
      tabStore.replaceTabTree(tab.id, { ...leaf(), restoring: true } as typeof tab.tree, tab.activePaneId)
      ;(tabStore as unknown as { restoringPanes: Map<string, { tabId: string; suspend: boolean }> }).restoringPanes.set(tab.activePaneId, { tabId: tab.id, suspend: true })
    }
    return { sweep, sleep, leaf, paneId: tab.activePaneId, title: () => leaf().title }
  }
  const write = (name: string, lines: string[]) => { const p = join(dir, name); writeFileSync(p, lines.join('\n') + '\n'); return p }

  it('an untitled rollout that has not changed is not read again; the line that names the work is read and titles the pane', async () => {
    const rollout = write('untitled.jsonl', [meta, user('<environment_context>…</environment_context>'), said('ready')])
    const p = pane(rollout)
    for (let i = 0; i < 5; i++) await p.sweep()
    expect(codexTitleReads.n).toBe(1)
    writeFileSync(rollout, user('wire the 521 fix') + '\n', { flag: 'a' })
    await p.sweep()
    expect(codexTitleReads.n).toBe(2)
    expect(p.title()).toBe('wire the 521 fix')
    for (let i = 0; i < 3; i++) await p.sweep()
    expect(codexTitleReads.n).toBe(2)
  })

  it('a head whose answer can no longer change is read once: a role-guide first prompt, or 60 lines with none', async () => {
    const guide = pane(write('guide.jsonl', [meta, user('Hormesis Workspace worker role guide'), said('ok')]))
    for (let i = 0; i < 4; i++) await guide.sweep()
    expect(codexTitleReads.n).toBe(1)
    expect(guide.title()).not.toBe('Hormesis Workspace worker role guide')
    codexTitleReads.n = 0
    const long = pane(write('long.jsonl', [meta, ...Array.from({ length: 70 }, (_, i) => said(`step ${i}`))]))
    for (let i = 0; i < 4; i++) await long.sweep()
    expect(codexTitleReads.n).toBe(1)
  })

  it('a final answer is read again when its file is truncated and rewritten at the same mtime (review X2)', async () => {
    const rollout = write('truncated.jsonl', [meta, ...Array.from({ length: 70 }, () => said('old content'))])
    const p = pane(rollout)
    const before = statSync(rollout)
    await p.sweep()
    expect(codexTitleReads.n).toBe(1)
    writeFileSync(rollout, [meta, user('New replacement task')].join('\n') + '\n')
    utimesSync(rollout, before.atime, before.mtime)
    await p.sweep()
    expect(codexTitleReads.n).toBe(2)
    expect(p.title()).toBe('New replacement task')
  })

  it('a final answer outlives appends (the lines that decided it are the same), but not a rewrite that grows the file', async () => {
    const rollout = write('guide-grows.jsonl', [meta, user('Hormesis Workspace worker role guide'), said('ok')])
    const p = pane(rollout)
    await p.sweep()
    for (let i = 0; i < 3; i++) {
      writeFileSync(rollout, said(`turn ${i}`) + '\n', { flag: 'a' })
      await p.sweep()
    }
    expect(codexTitleReads.n).toBe(1)
    const grown = statSync(rollout).size
    writeFileSync(rollout, [meta, user('the real task'), ...Array.from({ length: 10 }, () => said('x'.repeat(50)))].join('\n') + '\n')
    expect(statSync(rollout).size).toBeGreaterThan(grown)
    await p.sweep()
    expect(codexTitleReads.n).toBe(2)
    expect(p.title()).toBe('the real task')
  })

  it('a pane with no terminal is not read: asleep (review X3), asleep after its work was queued, or archived', async () => {
    const asleep = pane(write('asleep.jsonl', [meta, user('<environment_context>waiting')]))
    asleep.sleep()
    for (let i = 0; i < 3; i++) await asleep.sweep()
    const queued = pane(write('queued.jsonl', [meta, user('<environment_context>waiting')]))
    const work = queued.sweep()
    queued.sleep()
    await work
    const archived = pane(write('archived.jsonl', [meta, user('<environment_context>waiting')]))
    tabStore.replaceTabTree(tabStore.findPaneById(archived.paneId)!.tabId, { ...archived.leaf(), archived: { at: Date.now(), reason: 'idle' } } as ReturnType<typeof archived.leaf>, archived.paneId)
    for (let i = 0; i < 3; i++) await archived.sweep()
    expect(codexTitleReads.n).toBe(0)
  })

  it('a pane woken from sleep is read again and titled by the next sweep', async () => {
    const p = pane(write('woken.jsonl', [meta, user('<environment_context>…</environment_context>'), user('pick up the 521 review')]))
    p.sleep()
    await p.sweep()
    expect(codexTitleReads.n).toBe(0)
    expect(tabStore.wakeAsleep(p.paneId, 'background')).not.toBeNull()
    expect(p.leaf().restoring).toBeFalsy()
    await p.sweep()
    expect(codexTitleReads.n).toBe(1)
    expect(p.title()).toBe('pick up the 521 review')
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

describe('N6 (359): the Org page\'s tab is "Keys", also when it was opened before', () => {
  // The founder (5 Dec) on the sidebar row "Hormesis Labs": "is this where we generally keep the keys? It's not obvious at
  // all". The row, rail button and new tab now say "Keys"; a tab opened before still wears the org's name until restored.
  async function restoreFrom(rows: Array<Record<string, unknown>>) {
    dbRows.length = 0
    dbRows.push(...rows)
    vi.resetModules()
    const mod = await import('./tab-store')
    mod.tabStore.init()
    return mod.tabStore
  }
  const orgTab = (id: string, title: string, meta: Record<string, unknown> = {}, viewKind = 'org') => ({
    id, domainId: 'd', title, cwd: '/w', activePaneId: `${id}-p`, position: 0,
    tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind: 'view', viewKind, viewState: {} }, meta,
  })

  it('an Org page tab opened under either build\'s org name comes back as "Keys"', async () => {
    const store = await restoreFrom([orgTab('founder', 'Hormesis Labs'), orgTab('public', 'Organisation')])
    expect(store.get('founder')?.title).toBe('Keys')
    expect(store.get('public')?.title).toBe('Keys')
  })

  it('a name the human gave it, and any other tab with those words, are kept', async () => {
    const store = await restoreFrom([
      orgTab('renamed', 'Hormesis Labs', { userRenamed: true }),
      orgTab('reports', 'Hormesis Labs', {}, 'reports'),
      { ...orgTab('agent', 'Organisation'), tree: { kind: 'leaf', id: 'agent-p', sessionId: 'agent-s', paneKind: 'claude', cwd: '/w' } },
    ])
    expect(store.get('renamed')?.title).toBe('Hormesis Labs')
    expect(store.get('reports')?.title).toBe('Hormesis Labs')
    expect(store.get('agent')?.title).toBe('Organisation')
  })
})
