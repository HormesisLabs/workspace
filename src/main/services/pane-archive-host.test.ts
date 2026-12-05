import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { GcPane, GcSnapshot } from './agent-gc'
import type { ScheduleEvidence } from './pane-archive-signals'

// The live archive GC over an in-memory fleet: tiers escalate with PTY usage,
// every pane is re-checked against live state right before it is archived,
// hard keeps hold under pressure, and panes restore archived are woken when
// something structural needs them running.

let NOW = 1_800_000_000_000 // 257 r2: the starvation regression advances the clock
const H = 3_600_000

interface FakePane {
  paneId: string
  tabId: string
  sessionId: string
  kind: 'claude' | 'codex'
  title: string
  state: GcPane['state']
  idleMs: number
  lead?: boolean
  /** 724 r3: the leaf's identity, when a test needs one that `lead` does not make. */
  identity?: { name: string; role: string; source: 'user'; promotedFrom?: { role: string } }
  spawnedByPaneId?: string
  /** 335 r2: the persisted genuine work clock (LeafNode.lastWorkAt). */
  lastWorkAt?: number
  /** 335 r3: the live session's work evidence (pty-manager lastWorkEvidenceAt); a human keystroke counts, as in production. */
  workEvidenceAt?: number
  lastHumanInputAt?: number
  visible?: boolean
  archived?: { at: number; reason: string; archivedTierAt?: number }
  keepAlive?: { reason: string; at: number; by: 'agent' | 'human' }
  /** Commands the agent runs (its children). */
  children?: string[]
  /** Commands the pane's shell runs beside the agent. */
  shellChildren?: string[]
  /** The agent process has exited; the shell is still there. */
  noAgent?: boolean
  obligationOwner?: boolean
  /** 327: messages its inbox holds, not yet delivered (ptyManager.inboxPending). */
  pending?: number
  /** 472: the pane survives without a PTY runtime record. */
  missingRuntime?: boolean
  /** 437 r2: restored asleep with no terminal (tab-store `restoringAsleep`). */
  asleep?: boolean
  /** 645: when a message or the human last woke it (tab-store `wokeAt`). */
  wokeAt?: number
  /** 724b r3: asleep with its terminal (a bare shell holding a deferred resume). */
  suspended?: boolean
  /** 724b r3: waiting on the live-agent budget for a slot (pty-manager `budgetHold`). */
  queued?: boolean
}

const fleet = new Map<string, FakePane>()
/** 315: tabId → the graph node its pane ran (tab meta `graphRun`). */
const graphRuns = new Map<string, { id: string; name: string; nodeId: string }>()
const pty = { used: 0, max: 10 as number | null, level: 'ok' as 'ok' | 'high' | 'full' }
let holdingProvider: (() => string) | null = null
const toasts: Array<{ severity: string; title: string; detail?: string }> = []
let restoreArchived: string[] = []
let dirtySharedTree = false
/** How many panes share the dirty tree. 1 = the pane owns its dirt. */
let treeSharers = 1
const restoreReviews = new Map<string, unknown>()
let nextPty = 100
/** 653: the PTY session of the pane the human is focused on (tab-store `focusedPaneSessionId`). */
let focusedSession: string | null = null
/** 724b r3: the hand-offs the live snapshot carries (sent, replied, closed). */
let gcInteractions: GcSnapshot['interactions'] = []

const livePanes = () => [...fleet.values()].filter((p) => !p.archived)
const syncPty = () => {
  pty.used = livePanes().length
  pty.level = !pty.max ? 'ok' : pty.used >= pty.max ? 'full' : pty.used >= Math.ceil(pty.max * 0.8) ? 'high' : 'ok'
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-pane-archive-host-test' } }))
// 508: the log goes through its own module (a file-level vi.mock('fs') never reached the host's fs import, so this suite
// used to append to a real archive.jsonl under the mocked userData path).
const archiveLog = vi.hoisted(() => vi.fn())
vi.mock('./pane-archive-log', () => ({ appendArchiveEvents: archiveLog }))
const processWarnings = vi.hoisted(() => vi.fn())
// 653: the info lines too (each sleep's log line with its reason).
const processInfo = vi.hoisted(() => vi.fn())
vi.mock('./logger', () => ({ getLogger: () => ({ info: processInfo, warn: processWarnings, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: (t: { severity: string; title: string; detail?: string }) => toasts.push(t) }))
vi.mock('./settings', () => ({ getArchivePrefsSync: vi.fn(() => ({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 })) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    getPtyUsage: () => ({ ...pty }),
    getSessionRuntime: (id: string) => {
      const p = livePanes().find((x) => x.sessionId === id)
      return p && !p.missingRuntime ? { kind: p.kind, pid: Number(id.replace(/\D/g, '')) || 1, visible: !!p.visible, lastVisibleAt: 0, lastOutputAt: NOW - p.idleMs, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: p.lastHumanInputAt ?? 0, lastWorkEvidenceAt: p.workEvidenceAt ?? p.lastHumanInputAt ?? 0 } : null
    },
    setPtyHoldingSummary: (fn: (() => string) | null) => { holdingProvider = fn },
    setPtyPressureListener: () => {},
    inboxPending: (id: string) => [...fleet.values()].find((x) => x.sessionId === id)?.pending ?? 0,
    budgetHold: (id: string) => (livePanes().some((x) => x.sessionId === id && x.queued) ? { live: 10, budget: 10, tier: 'background', position: 1, priority: 0 } : null),
  },
}))
vi.mock('./tab-store', () => {
  const asRow = (p: FakePane) => ({
    tabId: p.tabId, paneId: p.paneId, sessionId: p.sessionId, kind: p.kind, claudeSessionId: `conv-${p.paneId}`, codexSessionId: null,
    displayName: p.title, group: p.lead ? 'Lead' : null, spawnedByPaneId: p.spawnedByPaneId, domainId: 'proj', cwd: '/proj', title: p.title, tabTitle: p.title, tabColorId: null, lastActivityMs: 0,
  })
  return {
    tabStore: {
      listActiveAgentPanes: () => livePanes().map(asRow),
      listArchivedAgentPanes: () => [...fleet.values()].filter((p) => p.archived).map((p) => ({ ...asRow(p), archived: true, archivedAt: p.archived!.at, archiveReason: p.archived!.reason, ...(p.archived!.archivedTierAt ? { archivedTierAt: p.archived!.archivedTierAt } : {}) })),
      setMainLeads: vi.fn(() => 0),
      setArchiveTier: vi.fn((paneId: string, at: number | null) => { const p = fleet.get(paneId); if (!p?.archived) return false; p.archived = { ...p.archived, archivedTierAt: at ?? undefined }; return true }),
      findPaneById: (id: string) => { const p = fleet.get(id); return p ? { tabId: p.tabId, leaf: { id, paneKind: p.kind, keepAlive: p.keepAlive, agentIdentity: p.identity ?? (p.lead ? { name: p.title, role: 'Lead', source: 'user' } : undefined), sessionId: p.sessionId, lastWorkAt: p.lastWorkAt, ...(p.archived ? { archived: p.archived } : {}) } } : null },
      findPaneBySessionId: (sid: string) => { const p = [...fleet.values()].find((x) => x.sessionId === sid); return p ? { tabId: p.tabId, leaf: { id: p.paneId, keepAlive: p.keepAlive } } : null },
      get: (tabId: string) => ({ id: tabId, cwd: '/proj', ...(graphRuns.has(tabId) ? { graphRun: graphRuns.get(tabId) } : {}) }),
      getLandingTabs: () => ({ focusedTabId: null, projectActiveTabIds: new Set<string>() }),
      listLiveShellPanes: () => [],
      listArchivedPanes: () => [...fleet.values()].filter((p) => p.archived).map((p) => ({ tabId: p.tabId, paneId: p.paneId, kind: p.kind, title: p.title, domainId: 'proj', group: null, archivedAt: p.archived!.at, reason: p.archived!.reason })),
      archiveLeaf: vi.fn((_tabId: string, paneId: string, reason: string) => {
        const p = fleet.get(paneId)!
        p.archived = { at: NOW, reason }
        syncPty()
        return { ok: true }
      }),
      unarchiveLeaf: vi.fn((_tabId: string, paneId: string) => {
        const p = fleet.get(paneId)!
        if (!p.archived) return { ok: true, already: true, sessionId: p.sessionId }
        p.archived = undefined
        p.sessionId = `pty-${nextPty++}`
        syncPty()
        return { ok: true, sessionId: p.sessionId }
      }),
      setLeafKeepAlive: vi.fn((_tabId: string, paneId: string, k: FakePane['keepAlive'] | null) => { const p = fleet.get(paneId); if (!p) return false; p.keepAlive = k ?? undefined; return true }),
      getArchivedCounts: () => ({ total: [...fleet.values()].filter((p) => p.archived).length, byProject: {} }),
      setArchivedRestoreReview: (paneId: string, review: unknown) => { restoreReviews.set(paneId, review); return true },
      takeRestoreArchivedPaneIds: () => { const ids = restoreArchived; restoreArchived = []; return ids },
      wokeAt: (paneId: string) => fleet.get(paneId)?.wokeAt,
      focusedPaneSessionId: () => focusedSession,
    },
  }
})
vi.mock('./agent-gc-host', () => ({
  gatherGc: vi.fn(async () => ({ interactions: [] })),
  liveGcSnapshotNow: vi.fn((): GcSnapshot => ({
    now: NOW,
    panes: [...fleet.values()].map((p) => ({
      paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, kind: p.kind, title: p.title, projectId: 'proj', group: p.lead ? 'Lead' : null,
      state: p.archived ? 'idle' : p.state, suspended: !!p.archived || !!p.suspended, archived: !!p.archived, visible: !!p.visible, pinned: false,
      conversationId: `conv-${p.paneId}`, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: p.lastHumanInputAt ?? 0, lastOutputAt: NOW - p.idleMs,
      ...(p.asleep ? { asleep: true } : {}),
    })),
    runs: [],
    interactions: gcInteractions,
    assignments: [...fleet.values()].filter((p) => p.obligationOwner).map((p) => ({ id: `as-${p.paneId}`, state: 'active' as const, leadPaneId: 'someone-else', next: { id: 'o', ownerPaneId: p.paneId, kind: 'review', state: 'open', capability: 'live' } })),
    isResumable: () => true,
    hasUnstagedWork: () => dirtySharedTree,
    unstagedWorkSharers: () => treeSharers,
    unstagedWorkDetail: () => "uncommitted changes in shared working tree; edit ownership unknown",
  })),
}))
// The REAL process-tree code (paneProcessTasks) over a process table built from
// the fake fleet; only the ps call and transcript reads are stubbed.
vi.mock('./pane-archive-signals', async (orig) => ({
  ...(await orig<typeof import('./pane-archive-signals')>()),
  finalReportKind: () => null,
  readProcessRows: async () => [],
  TranscriptScheduleReader: class { async evidenceFor() { return { active: false, evidence: [] } } },
}))

import * as host from './pane-archive-host'
import { tabStore } from './tab-store'
import { getArchivePrefsSync } from './settings'

const schedules = new Map<string, ScheduleEvidence>()
/** A ps table for the live fleet: shell (pid from the session id) → agent → children. */
function processRows() {
  const rows: Array<{ pid: number; ppid: number; comm: string; command: string }> = []
  let next = 50_000
  for (const p of livePanes()) {
    const shell = Number(p.sessionId.replace(/\D/g, '')) || 1
    rows.push({ pid: shell, ppid: 1, comm: '-zsh', command: '-zsh' })
    const agent = next++
    if (!p.noAgent) rows.push({ pid: agent, ppid: shell, comm: p.kind, command: p.kind })
    for (const command of p.children ?? []) rows.push({ pid: next++, ppid: p.noAgent ? shell : agent, comm: command.split(' ')[0], command })
    for (const command of p.shellChildren ?? []) rows.push({ pid: next++, ppid: shell, comm: command.split(' ')[0], command })
  }
  return rows
}

const deps: host.ArchiveHostDeps = {
  gatherGc: async () => ({ interactions: [] }),
  readProcessRows: async () => processRows(),
  scheduleEvidence: async (p) => schedules.get(p.paneId) ?? { active: false, evidence: [], processFallbackSafe: true },
  lastMessageReport: async () => null,
  now: () => NOW,
}

function add(p: Partial<FakePane> & { paneId: string }): FakePane {
  const full: FakePane = { tabId: `t-${p.paneId}`, sessionId: `pty-${nextPty++}`, kind: 'claude', title: p.paneId, state: 'idle', idleMs: 5 * H, ...p }
  fleet.set(full.paneId, full)
  syncPty()
  return full
}

beforeEach(() => {
  processWarnings.mockClear()
  dirtySharedTree = false
  treeSharers = 1
  gcInteractions = []
  restoreReviews.clear()
  fleet.clear()
  graphRuns.clear()
  schedules.clear()
  toasts.length = 0
  restoreArchived = []
  pty.max = 10
  holdingProvider = null
  vi.mocked(getArchivePrefsSync).mockReturnValue({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 })
  vi.mocked(tabStore.archiveLeaf).mockClear()
  host.__resetArchivePlans()
  host.startPaneArchiveGc(deps)
  host.stopPaneArchiveGc()
  // 645 r2: the tier hides nothing until Home's pins are reported; these suites run as after the renderer said "none".
  host.setMapPinnedPanes?.([])
})

describe('tier 1 — the timer', () => {
  it('archives eligible panes idle past the setting and keeps the rest', async () => {
    add({ paneId: 'old', idleMs: 5 * H })
    add({ paneId: 'fresh', idleMs: 30 * 60_000 })
    add({ paneId: 'busy', state: 'working' })
    const r = await host.runArchivePass('timer', deps)
    expect(r).toMatchObject({ tier: 1, archived: 1 })
    expect(fleet.get('old')!.archived).toMatchObject({ reason: 'idle' })
    expect(fleet.get('fresh')!.archived).toBeUndefined()
    expect(fleet.get('busy')!.archived).toBeUndefined()
  })

  it('437 r2: never proposes an asleep pane with no terminal (nothing to free); it stays asleep, not archived', async () => {
    add({ paneId: 'old', idleMs: 5 * H })
    add({ paneId: 'sleeper', idleMs: 9 * H, asleep: true })
    const r = await host.runArchivePass('timer', deps)
    expect(r).toMatchObject({ tier: 1, archived: 1 })
    expect(fleet.get('sleeper')!.archived).toBeUndefined()
    expect(vi.mocked(tabStore.archiveLeaf).mock.calls.some(c => c[1] === 'sleeper')).toBe(false)
  })

  it('does nothing when the policy is off', async () => {
    vi.mocked(getArchivePrefsSync).mockReturnValue({ autoArchive: false, archiveIdleMinutes: 120, archiveTierHours: 24 })
    add({ paneId: 'old' })
    expect(await host.runArchivePass('timer', deps)).toMatchObject({ tier: null, archived: 0 })
  })
})

describe('tier 2 — PTY pressure', () => {
  it('drops the idle floor to 30m, archives only what brings usage under target, lowest keep-score first, never a hard keep', async () => {
    pty.max = 10
    for (let i = 0; i < 6; i++) add({ paneId: `idle${i}`, idleMs: (40 + i * 10) * 60_000 }) // 40..90 min idle
    // A draft: the human typed (1h ago) after the agent last spoke (6h ago).
    add({ paneId: 'draft', idleMs: 6 * H, lastHumanInputAt: NOW - H })
    add({ paneId: 'monitor', idleMs: 8 * H, children: ['tail -f deploy.log'] })
    add({ paneId: 'loop', idleMs: 7 * H })
    schedules.set('loop', { active: true, evidence: ['ScheduleWakeup due in 12m'] })
    expect(pty).toMatchObject({ used: 9, level: 'high' })
    const r = await host.runArchivePass('pressure', deps)
    expect(r.tier).toBe(2)
    // 9 used, target floor(10*0.7)=7 → release 2: the two longest idle eligible panes.
    const archived = [...fleet.values()].filter((p) => p.archived).map((p) => p.paneId).sort()
    expect(archived).toEqual(['idle4', 'idle5'])
    expect(fleet.get('draft')!.archived).toBeUndefined()
    expect(fleet.get('monitor')!.archived).toBeUndefined()
    expect(fleet.get('loop')!.archived).toBeUndefined()
    expect(fleet.get('idle4')!.archived!.reason).toBe('budget')
  })
})

describe('exhaustion — a spawn failed while the count reads ok', () => {
  it('runs at the pressure tier (30m floor) and frees a batch, never a hard keep', async () => {
    pty.max = 100 // 4 used: level ok, yet the kernel refused a spawn
    add({ paneId: 'idle40', idleMs: 40 * 60_000 })
    add({ paneId: 'idle50', idleMs: 50 * 60_000 })
    add({ paneId: 'draft', idleMs: 3 * H, lastHumanInputAt: NOW - H })
    add({ paneId: 'busy', state: 'working' })
    const r = await host.runArchivePass('exhausted', deps)
    expect(r.tier).toBe(2)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId).sort()).toEqual(['idle40', 'idle50'])
  })
})

describe('tier 3 — still over budget', () => {
  it('warns with what holds the terminals and hands the explanation to the spawn guard', async () => {
    pty.max = 3
    add({ paneId: 'w1', state: 'working' })
    add({ paneId: 'w2', state: 'blocked' })
    add({ paneId: 'm', children: ['npm run dev'] })
    expect(pty.level).toBe('full')
    const r = await host.runArchivePass('pressure', deps)
    expect(r).toMatchObject({ tier: 3, archived: 0 })
    expect(r.holding).toBe('Holding terminals: 2 working or asking, 1 monitors or loops')
    expect(holdingProvider?.()).toBe(r.holding)
    expect(toasts[0]).toMatchObject({ severity: 'error', title: 'Out of terminals: 3/3' })
  })
})

describe('preview → run', () => {
  it('re-checks each pane immediately before archiving: one that started working is skipped with its keeps', async () => {
    add({ paneId: 'a' })
    add({ paneId: 'b' })
    const preview = await host.previewArchive({}, deps)
    expect(preview.willArchive.map((p) => p.paneId).sort()).toEqual(['a', 'b'])
    fleet.get('b')!.state = 'working'
    const run = await host.runArchivePlan({ planId: preview.planId, paneIds: ['a', 'b'] }, deps)
    expect(run.ok).toBe(true)
    expect(run.results.find((r) => r.paneId === 'a')).toMatchObject({ outcome: 'archived' })
    expect(run.results.find((r) => r.paneId === 'b')).toMatchObject({ outcome: 'skipped', keeps: [{ code: 'live-state' }] })
  })

  it('claims panes: a second run of the same plan is refused, and foreign panes are rejected', async () => {
    add({ paneId: 'a' })
    add({ paneId: 'kept', state: 'working' })
    const preview = await host.previewArchive({}, deps)
    expect(preview.keeping.map((k) => k.paneId)).toEqual(['kept'])
    expect((await host.runArchivePlan({ planId: preview.planId, paneIds: ['kept'] }, deps)).error).toMatch(/not proposed/)
    await host.runArchivePlan({ planId: preview.planId, paneIds: ['a'] }, deps)
    expect((await host.runArchivePlan({ planId: preview.planId, paneIds: ['a'] }, deps)).error).toMatch(/already claimed/)
  })

  it('lists recently archived panes and unarchive round-trips', async () => {
    add({ paneId: 'a' })
    await host.runArchivePass('timer', deps)
    const preview = await host.previewArchive({}, deps)
    expect(preview.archivedRecently.map((a) => a.paneId)).toEqual(['a'])
    const [res] = host.unarchivePanes(['a'])
    expect(res.ok).toBe(true)
    expect(fleet.get('a')!.archived).toBeUndefined()
    expect(host.archivedCounts().total).toBe(0)
  })
})

describe('manual and API archive', () => {
  it('a human can archive a visible, recently active pane but not one with a draft', async () => {
    add({ paneId: 'shown', visible: true, idleMs: 60_000 })
    add({ paneId: 'draft', idleMs: 2 * H, lastHumanInputAt: NOW - 60_000 })
    const out = await host.archivePanes(['shown', 'draft'], 'human', null, deps)
    expect(out.find((o) => o.paneId === 'shown')).toMatchObject({ outcome: 'archived' })
    expect(out.find((o) => o.paneId === 'draft')).toMatchObject({ outcome: 'skipped', keeps: [expect.objectContaining({ code: 'human-input' })] })
    expect(fleet.get('shown')!.archived).toMatchObject({ reason: 'manual' })
  })

  it('a dry run by id reports without archiving', async () => {
    add({ paneId: 'loop' })
    schedules.set('loop', { active: true, evidence: ['CronCreate job c5f36212 (17 7,19 * * *) not deleted'] })
    const [r] = await host.evaluatePanes(['loop'], 'agent', null, deps)
    expect(r).toMatchObject({ wouldArchive: false, keeps: [{ code: 'monitor-or-loop', detail: 'CronCreate job c5f36212 (17 7,19 * * *) not deleted' }] })
    expect(tabStore.archiveLeaf).not.toHaveBeenCalled()
  })
})

describe('suspend paths go through the hard keeps', () => {
  const survivors = () => {
    add({ paneId: 'monitor', idleMs: 9 * H, children: ['tail -f deploy.log'] })
    add({ paneId: 'loop', idleMs: 8 * H })
    schedules.set('loop', { active: true, evidence: ['ScheduleWakeup due in 12m'] })
    add({ paneId: 'kept', idleMs: 7 * H, keepAlive: { reason: 'watching the deploy', at: NOW - H, by: 'agent' } })
    add({ paneId: 'draft', idleMs: 6 * H, lastHumanInputAt: NOW - H })
  }

  it('the live-agent budget sweep passes over monitor, loop, keep-alive and draft panes and archives the next eligible ones', async () => {
    survivors()
    add({ paneId: 'plain1', idleMs: 5 * H })
    add({ paneId: 'plain2', idleMs: 4 * H })
    add({ paneId: 'plain3', idleMs: 3 * H })
    // LRU order puts the four keeps first; the sweep wants two.
    const ids = ['monitor', 'loop', 'kept', 'draft', 'plain1', 'plain2', 'plain3'].map((p) => fleet.get(p)!.sessionId)
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 5 * 60_000, want: 2 }, deps)
    expect(r.archived).toBe(2)
    expect(r.kept.map((k) => [k.paneId, k.keeps?.[0].code])).toEqual([['monitor', 'monitor-or-loop'], ['loop', 'monitor-or-loop'], ['kept', 'keep-alive'], ['draft', 'human-input']])
    expect([...fleet.values()].filter((p) => p.archived).map((p) => [p.paneId, p.archived!.reason])).toEqual([['plain1', 'suspend'], ['plain2', 'suspend']])
  })

  // Q2c (RC 358 interaction review, required fix 2): the below-floor pass gathers asynchronously; C1 can release a
  // never-briefed pane's slot during that gather. The sweep's live recheck is asked at the act, after the gather.
  it('Q2c: a below-floor sleep is rechecked at the act: a slot freed during the gather stops it', async () => {
    add({ paneId: 'young1', idleMs: 2 * 60_000 })
    add({ paneId: 'young2', idleMs: 60_000 })
    const ids = ['young1', 'young2'].map((p) => fleet.get(p)!.sessionId)
    let freed = false
    const c1: host.ArchiveHostDeps = { ...deps, readProcessRows: async () => { freed = true; return processRows() } }
    const stopped = await host.archiveForSuspensionSweep(ids, { floorMs: 0, want: 2, demand: 'spawn', reclaim: true, stillShort: () => !freed }, c1)
    expect(stopped.archived).toBe(0)
    expect([...fleet.values()].filter((p) => p.archived)).toEqual([])
    // Short by one slot: after one sleep the recheck (run before every act) reads the slot freed, and the second stays awake.
    const sleeping = (): number => [...fleet.values()].filter((p) => p.archived).length
    const once = await host.archiveForSuspensionSweep(ids, { floorMs: 0, want: 2, demand: 'spawn', reclaim: true, stillShort: () => sleeping() < 1 }, deps)
    expect(once.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['young1'])
  })

  // 191: at live=60/60 every idle incumbent was held by a debt or a shared
  // dirty tree and the founder's PM was refused. A human's ask gets a second
  // pass that yields those — and still never a hard keep.
  it('a HUMAN demand takes what the policy refused, LRU first, but never a monitor, loop, keep-alive, draft or the pane on screen', async () => {
    survivors()
    dirtySharedTree = true
    treeSharers = 244
    add({ paneId: 'onscreen', idleMs: 10 * H, visible: true, obligationOwner: true })
    add({ paneId: 'owes', idleMs: 5 * H, obligationOwner: true })
    // Shared dirt, active inside the 2 h hold: the background keeps it, a human's ask does not.
    add({ paneId: 'dirty', idleMs: 1.5 * H })
    const ids = ['onscreen', 'monitor', 'loop', 'kept', 'draft', 'owes', 'dirty'].map((p) => fleet.get(p)!.sessionId)
    const background = await host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 1 }, deps)
    expect(background.archived).toBe(0)
    const once = await host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 1, demand: 'human' }, deps)
    expect(once.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['dirty'])
    const all = await host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 8, demand: 'human' }, deps)
    expect(all.archived).toBe(0)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['dirty'])
    // 724: `owes` is awaited by another agent, which a human's ask no longer sets aside; `dirty` is already archived.
    expect(all.kept.map((k) => [k.paneId, k.detail === 'kept' ? k.keeps?.[0].code : k.detail])).toEqual([
      ['onscreen', 'visible'], ['monitor', 'monitor-or-loop'], ['loop', 'monitor-or-loop'], ['kept', 'keep-alive'], ['draft', 'human-input'], ['owes', 'waited-on'], ['dirty', 'already archived'],
    ])
  })

  it('a HUMAN demand never takes a pane that alone owns uncommitted work (191 verification)', async () => {
    dirtySharedTree = true
    treeSharers = 1
    add({ paneId: 'owner', idleMs: 9 * H })
    const r = await host.archiveForSuspensionSweep([fleet.get('owner')!.sessionId], { floorMs: 60_000, want: 1, demand: 'human' }, deps)
    expect(r.archived).toBe(0)
    expect(r.kept.map((k) => k.keeps?.map((c) => c.code))).toEqual([['unstaged-work']])
  })

  it('a HUMAN demand takes a pane the policy would take before any pane the policy refused', async () => {
    add({ paneId: 'owes', idleMs: 9 * H, obligationOwner: true })
    add({ paneId: 'free', idleMs: 1 * H })
    const ids = ['owes', 'free'].map((p) => fleet.get(p)!.sessionId)
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 1, demand: 'human' }, deps)
    expect(r.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['free'])
  })

  it('gathers once per batch of wanted panes, not once per candidate, and still rechecks live state before each act', async () => {
    survivors()
    for (let i = 0; i < 4; i++) add({ paneId: `plain${i}`, idleMs: (5 - i) * H })
    let gathers = 0
    const counting: host.ArchiveHostDeps = { ...deps, readProcessRows: async () => { gathers++; return processRows() } }
    const ids = ['monitor', 'loop', 'kept', 'draft', 'plain0', 'plain1', 'plain2', 'plain3'].map((p) => fleet.get(p)!.sessionId)
    // Eight candidates, eight wanted: one gather (the candidate module made eight).
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 5 * 60_000, want: 8 }, counting)
    expect(r.archived).toBe(4)
    expect(r.kept.map((k) => k.paneId)).toEqual(['monitor', 'loop', 'kept', 'draft'])
    expect(gathers).toBe(1)
    // A pane archived earlier in the same sweep is seen by the recheck of the
    // next one: asking for it again finds it already archived, not re-archived.
    vi.mocked(tabStore.archiveLeaf).mockClear()
    gathers = 0
    const again = await host.archiveForSuspensionSweep(ids, { floorMs: 5 * 60_000, want: 8 }, counting)
    expect(again.archived).toBe(0)
    expect(tabStore.archiveLeaf).not.toHaveBeenCalled()
    expect(gathers).toBe(1)
  })

  it('an all-keeps LRU head costs one gather (548: it was one per wanted batch)', async () => {
    survivors()
    for (let i = 0; i < 4; i++) add({ paneId: `plain${i}`, idleMs: (5 - i) * H })
    let gathers = 0
    const counting: host.ArchiveHostDeps = { ...deps, readProcessRows: async () => { gathers++; return processRows() } }
    const keepsFirst = ['monitor', 'loop', 'kept', 'draft', 'plain0', 'plain1', 'plain2', 'plain3'].map((p) => fleet.get(p)!.sessionId)
    const r = await host.archiveForSuspensionSweep(keepsFirst, { floorMs: 5 * 60_000, want: 2 }, counting)
    expect(r.archived).toBe(2)
    expect(gathers).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['plain0', 'plain1'])
    gathers = 0
    const plainFirst = ['plain2', 'plain3', 'monitor', 'loop'].map((p) => fleet.get(p)!.sessionId)
    const r2 = await host.archiveForSuspensionSweep(plainFirst, { floorMs: 5 * 60_000, want: 2 }, counting)
    expect(r2.archived).toBe(2)
    expect(gathers).toBe(1)
  })

  // HW_SWEEP_BENCH=1 npx vitest run pane-archive-host.test.ts — the sweep's
  // cost at a fleet pinned at the budget: 200 live panes (1000 ps rows), the
  // LRU head 32 monitors, 8 wanted. Prints gathers and wall time; no assertion
  // on time, so it never flakes a gate.
  it.skipIf(!process.env.HW_SWEEP_BENCH)('bench: an all-keeps sweep over a 200-pane fleet', async () => {
    for (let i = 0; i < 200; i++) add({ paneId: `m${i}`, idleMs: (9 - (i % 4)) * H, children: i < 32 ? ['tail -f deploy.log', 'node watch.js', 'sleep 300'] : ['sleep 300', 'node idle.js'] })
    let gathers = 0
    const counting: host.ArchiveHostDeps = { ...deps, readProcessRows: async () => { gathers++; return processRows() } }
    const ids = Array.from({ length: 32 }, (_, i) => fleet.get(`m${i}`)!.sessionId)
    const rowsN = processRows().length
    const laps: number[] = []
    let r: Awaited<ReturnType<typeof host.archiveForSuspensionSweep>> = { archived: 0, kept: [] }
    for (let lap = 0; lap < 5; lap++) {
      const t0 = performance.now()
      r = await host.archiveForSuspensionSweep(ids, { floorMs: 5 * 60_000, want: 8 }, counting)
      laps.push(performance.now() - t0)
    }
    console.log(`[sweep-bench] psRows=${rowsN} archived=${r.archived} kept=${r.kept.length} gathersPerSweep=${gathers / 5} wallMs=${laps.map((n) => n.toFixed(1)).join('/')}`)
    expect(r.archived).toBe(0)
  })

  it('agent-gc prune suspend (checkAndArchiveNow) refuses the same four and archives a plain pane', async () => {
    survivors()
    add({ paneId: 'plain', idleMs: 5 * H })
    for (const paneId of ['monitor', 'loop', 'kept', 'draft']) {
      const g = await host.gatherArchive(deps, new Set([paneId]))
      expect(host.checkAndArchiveNow(g, paneId, 2 * H, 'policy', 'suspend')).toMatchObject({ outcome: 'skipped' })
    }
    const g = await host.gatherArchive(deps, new Set(['plain']))
    expect(host.checkAndArchiveNow(g, 'plain', 2 * H, 'policy', 'suspend')).toMatchObject({ outcome: 'archived' })
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['plain'])
  })
})

describe('the whole shell subtree keeps a pane (review 3)', () => {
  it('the timer archives none of: vite after claude exited, tail -f beside claude, a Codex background command', async () => {
    add({ paneId: 'vite', idleMs: 5 * H, noAgent: true, shellChildren: ['node node_modules/.bin/vite --port 5173'] })
    add({ paneId: 'tail', idleMs: 5 * H, shellChildren: ['tail -f build.log'] })
    add({ paneId: 'codexbg', kind: 'codex', idleMs: 5 * H, children: ['node /repo/node_modules/.bin/vitest --watch mcp-server'] })
    add({ paneId: 'mcponly', idleMs: 5 * H, children: ['/usr/local/bin/node /Users/x/Work/HormesisWorkspace/dist/mcp-server/server.js', 'caffeinate -i -t 300'] })
    const r = await host.runArchivePass('timer', deps)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['mcponly'])
    expect(r.archived).toBe(1)
    const [vite, tail, codexbg] = await host.evaluatePanes(['vite', 'tail', 'codexbg'], 'agent', null, deps)
    expect(vite.keeps.map((k) => k.code)).toEqual(['shell-busy'])
    expect(tail.keeps.map((k) => k.code)).toEqual(['shell-busy'])
    expect(codexbg.keeps).toEqual([{ code: 'monitor-or-loop', detail: 'live child process: node /repo/node_modules/.bin/vitest --watch mcp-server' }])
  })
})

describe("an idle Claude's own wake poll is not a monitor (324)", () => {
  it('a pane whose agent holds only its wake poll and the MCP server gets no keep and is archived; another hook-toast kind still keeps', async () => {
    const poll = '/usr/local/bin/node /Users/x/Library/Application Support/hormesis-workspace/hook-toast.js poll'
    add({ paneId: 'pollonly', idleMs: 5 * H, children: [poll, '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js'] })
    add({ paneId: 'shpoll', idleMs: 5 * H, children: [`/bin/sh -c "/usr/local/bin/node" "/Users/x/Library/Application Support/hormesis-workspace/hook-toast.js" poll # hormesis-workspace-toast`] })
    add({ paneId: 'permission', idleMs: 5 * H, children: ['/usr/local/bin/node /Users/x/Library/Application Support/hormesis-workspace/hook-toast.js permission'] })
    const [pollonly, shpoll, permission] = await host.evaluatePanes(['pollonly', 'shpoll', 'permission'], 'human', null, deps)
    expect(pollonly.keeps).toEqual([])
    expect(shpoll.keeps).toEqual([])
    expect(permission.keeps.map((k) => k.code)).toEqual(['monitor-or-loop'])
    expect(await host.archivePanes(['pollonly'], 'human', null, deps)).toMatchObject([{ paneId: 'pollonly', outcome: 'archived' }])
  })
})

describe('keep-alive over the API (review 5)', () => {
  it('an agent sets and clears keep-alive on its own pane only', () => {
    const me = add({ paneId: 'me' })
    add({ paneId: 'other', keepAlive: { reason: 'agent set', at: NOW, by: 'agent' } })
    expect(host.handleKeepAliveRequest({ reason: 'watching deploy' }, me.sessionId, NOW)).toMatchObject({ status: 200, body: { paneId: 'me', ok: true } })
    expect(fleet.get('me')!.keepAlive).toMatchObject({ reason: 'watching deploy', by: 'agent' })
    expect(host.handleKeepAliveRequest({ paneId: 'other', off: true }, me.sessionId, NOW).status).toBe(403)
    expect(fleet.get('other')!.keepAlive).toBeDefined()
    expect(host.handleKeepAliveRequest({ reason: 'x' }, null, NOW).status).toBe(403)
    expect(host.handleKeepAliveRequest({ off: true }, me.sessionId, NOW).status).toBe(200)
    expect(fleet.get('me')!.keepAlive).toBeUndefined()
  })

  it("a human's keep-alive cannot be cleared or replaced over the API, so the archive scenario fails", async () => {
    const x = add({ paneId: 'x', keepAlive: { reason: 'human pinned', at: NOW - H, by: 'human' } })
    expect(host.handleKeepAliveRequest({ off: true }, x.sessionId, NOW).status).toBe(409)
    expect(host.handleKeepAliveRequest({ reason: 'short', until: NOW + 1000 }, x.sessionId, NOW).status).toBe(409)
    expect(fleet.get('x')!.keepAlive).toMatchObject({ by: 'human', reason: 'human pinned' })
    const [out] = await host.archivePanes(['x'], 'agent', null, deps)
    expect(out).toMatchObject({ outcome: 'skipped', keeps: [expect.objectContaining({ code: 'keep-alive' })] })
  })
})

describe('restore reconcile', () => {
  it('retains open obligations and schedules without starting their archived agents', async () => {
    add({ paneId: 'plain', archived: { at: NOW, reason: 'startup' } })
    add({ paneId: 'owes', archived: { at: NOW, reason: 'startup' }, obligationOwner: true })
    add({ paneId: 'cron', archived: { at: NOW, reason: 'budget' } })
    schedules.set('cron', { active: true, evidence: ['CronCreate job 1 not deleted'] })
    restoreArchived = ['plain', 'owes', 'cron']
    const r = await host.reconcileRestoreArchived(deps)
    expect(r.checked).toBe(3)
    expect(r.woken).toEqual([])
    expect(restoreReviews.get('owes')).toMatchObject({ keeps: expect.arrayContaining([expect.objectContaining({ code: 'open-obligation' })]) })
    expect(restoreReviews.has('cron')).toBe(true)
    expect(fleet.get('plain')!.archived).toBeDefined()
    expect(fleet.get('owes')!.archived).toBeDefined()
    expect(fleet.get('owes')!.obligationOwner).toBe(true)
  })
})

 describe('shared dirty restore replay', () => {
  it('preserves all 60 archived conversations and ownership uncertainty without a single PTY launch', async () => {
    dirtySharedTree = true
    for (let i = 0; i < 60; i++) add({ paneId: `dirty-${i}`, archived: { at: NOW, reason: 'startup' } })
    restoreArchived = [...fleet.keys()]
    const identities = [...fleet.values()].map(p => p.sessionId)
    const before = vi.mocked(tabStore.unarchiveLeaf).mock.calls.length
    const result = await host.reconcileRestoreArchived(deps)
    expect(result.woken).toEqual([])
    expect(vi.mocked(tabStore.unarchiveLeaf).mock.calls.length).toBe(before)
    expect([...fleet.values()].map(p => p.sessionId)).toEqual(identities)
    expect([...fleet.values()].every(p => !!p.archived)).toBe(true)
    expect(restoreReviews.size).toBe(60)
    expect(restoreReviews.get('dirty-0')).toMatchObject({ keeps: expect.arrayContaining([expect.objectContaining({ code: 'unstaged-work', detail: expect.stringContaining('ownership unknown') })]) })
  })
})

// 257 · the founder's 60/60: ~59 idle panes, every one opened or typed into in the last 24 h, so the policy
// refused 24 of 24 and a background wake waited forever. The budget pass uses its own rules (2 h human
// window, waiting-on-others yields); drafts, monitors, keep-alives, the screen and live turns still hold.
describe('257 · a background budget pass frees a slot at 60/60', () => {
  it('suspends an idle, long-untouched pane; never a draft, monitor, keep-alive, busy or recently touched one', async () => {
    for (let i = 0; i < 50; i++) add({ paneId: `idle${i}`, idleMs: 5 * H, lastHumanInputAt: NOW - (7 + i / 10) * H })
    for (let i = 0; i < 4; i++) add({ paneId: `recent${i}`, idleMs: H, lastHumanInputAt: NOW - 30 * 60_000 - H })
    add({ paneId: 'draft', idleMs: 6 * H, lastHumanInputAt: NOW - H })
    add({ paneId: 'monitor', idleMs: 9 * H, children: ['tail -f deploy.log'] })
    add({ paneId: 'kept', idleMs: 7 * H, keepAlive: { reason: 'watching the deploy', at: NOW - H, by: 'agent' } })
    add({ paneId: 'busy', idleMs: 0, state: 'working' })
    add({ paneId: 'onscreen', idleMs: 10 * H, visible: true })
    add({ paneId: 'last', idleMs: 5 * H, lastHumanInputAt: NOW - 8 * H })
    expect(livePanes()).toHaveLength(60)
    // The picker's order puts the protected panes first, as it did in the founder's log.
    const protectedFirst = ['draft', 'monitor', 'kept', 'busy', 'onscreen', 'recent0', 'recent1', 'recent2', 'recent3']
    const ids = [...protectedFirst, ...Array.from({ length: 50 }, (_, i) => `idle${i}`), 'last'].map((p) => fleet.get(p)!.sessionId)
    host.__resetRefusedForTest()
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 5 * 60_000, want: 1, reclaim: true }, deps)
    expect(r.archived).toBe(1)
    const archived = [...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)
    // 516: inside the 32-pane window (9 protected + idle0..idle22) the lowest keep-score goes first: the input that faded
    // most, idle22 (typed 9.2 h ago), not the LRU head.
    expect(archived).toEqual(['idle22'])
    for (const p of protectedFirst) expect(fleet.get(p)!.archived).toBeUndefined()
  })
})

describe('724 · the budget sleeps the longest idle first', () => {
  it('the worker idle longest goes, whatever the offer order or the keep-score says', async () => {
    host.__resetRefusedForTest()
    // `older` scores higher to keep (it holds a conversation the human wrote in), and has still been idle three times longer.
    const newer = add({ paneId: 'newer', idleMs: 3 * H })
    const older = add({ paneId: 'older', idleMs: 10 * H, lastHumanInputAt: NOW - 12 * H })
    const r = await host.archiveForSuspensionSweep([newer.sessionId, older.sessionId], { floorMs: 5 * 60_000, want: 1, reclaim: true }, deps)
    expect(r.archived).toBe(1)
    expect(fleet.get('older')!.archived).toBeDefined()
    expect(fleet.get('newer')!.archived).toBeUndefined()
  })
})

describe('724 r2 · a human waiting for a slot', () => {
  const ask = (ids: string[], more: { memoryRed?: boolean } = {}) => host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 1, demand: 'human', ...more }, deps)

  it('32 leads ahead of one eligible worker: the worker sleeps, every lead stays', async () => {
    host.__resetRefusedForTest()
    const leads = Array.from({ length: 32 }, (_, i) => add({ paneId: `lead${i}`, lead: true }))
    const worker = add({ paneId: 'worker' })
    expect((await ask([...leads, worker].map((p) => p.sessionId))).archived).toBe(1)
    expect(fleet.get('worker')!.archived).toBeDefined()
    expect(leads.filter((p) => fleet.get(p.paneId)!.archived)).toEqual([])
  })

  it('a worker restarted 24 min ago: the human waits; at memory red it yields', async () => {
    host.__resetRefusedForTest()
    const w = add({ paneId: 'restarted', wokeAt: NOW - 24 * 60_000 })
    expect((await ask([w.sessionId])).archived).toBe(0)
    expect((await ask([w.sessionId], { memoryRed: true })).archived).toBe(1)
  })

  it('a worker with an open founder card: the human waits', async () => {
    host.__resetRefusedForTest()
    const w = add({ paneId: 'carded' })
    host.setDecisionSource?.(() => new Set(['carded']))
    try { expect((await ask([w.sessionId])).archived).toBe(0) }
    finally { host.setDecisionSource?.(() => new Set()) }
  })

  it('a worker that owes a hand-off another agent waits on: the human waits', async () => {
    host.__resetRefusedForTest()
    const w = add({ paneId: 'owing', obligationOwner: true })
    expect((await ask([w.sessionId])).archived).toBe(0)
  })
})

describe('724 r3', () => {
  it('a PROD Lead promoted from an Inspector, outside the Lead group, is not slept for a spawn (restore calls it a lead)', async () => {
    host.__resetRefusedForTest()
    const prod = add({ paneId: 'prod-lead', identity: { name: 'Ava V.', role: 'PROD Lead', source: 'user', promotedFrom: { role: 'Inspector' } } })
    const r = await host.archiveForSuspensionSweep([prod.sessionId], { floorMs: 5 * 60_000, want: 1, demand: 'spawn', reclaim: true }, deps)
    expect(r.archived).toBe(0)
    expect(fleet.get('prod-lead')!.archived).toBeUndefined()
  })

  it("the governor's memory pass never takes a Lead-group agent; an idle worker still goes", async () => {
    add({ paneId: 'its-lead', lead: true })
    expect((await host.runArchivePass('memory', deps)).archived).toBe(0)
    add({ paneId: 'plain' })
    expect((await host.runArchivePass('memory', deps)).archived).toBe(1)
    expect(fleet.get('plain')!.archived).toBeDefined()
    expect(fleet.get('its-lead')!.archived).toBeUndefined()
  })
})

describe('724b · the last-resort passes take eligible workers before any lead', () => {
  const fill = () => {
    add({ paneId: 'old-lead', lead: true, idleMs: 96 * H })
    for (let i = 0; i < 9; i++) add({ paneId: `worker${i}`, idleMs: 4 * H })
    pty.max = 10; syncPty()
  }
  for (const trigger of ['exhausted', 'timer'] as const) {
    it(`${trigger} at 10 of 10: the 96 h idle lead stays while a worker is eligible`, async () => {
      fill()
      const r = await host.runArchivePass(trigger, deps)
      expect(r.archived).toBeGreaterThan(0)
      expect(fleet.get('old-lead')!.archived).toBeUndefined()
    })
  }

  it('with only leads eligible, a lead may still go (the last resort)', async () => {
    add({ paneId: 'lead-a', lead: true, idleMs: 96 * H })
    add({ paneId: 'lead-b', lead: true, idleMs: 20 * H })
    pty.max = 2; syncPty()
    expect((await host.runArchivePass('exhausted', deps)).archived).toBeGreaterThan(0)
  })
})

// Founder, 30 Nov: "leads should stay awake as long as they're coordinating".
describe('724b · the idle timer keeps a coordinating lead', () => {
  const idleSweep = (ids: string[]) => host.archiveForSuspensionSweep(ids, { floorMs: 30 * 60_000, want: 8 }, deps)
  for (const [name, run] of [['idle sweep', (ids: string[]) => idleSweep(ids)], ['timer pass', () => host.runArchivePass('timer', deps)]] as const) {
    it(`${name}: a Lead-group pane with a live worker it spawned stays; with nothing in flight it may sleep`, async () => {
      host.__resetRefusedForTest()
      const lead = add({ paneId: 'coordinating', lead: true, idleMs: 31 * H })
      const worker = add({ paneId: 'its-worker', spawnedByPaneId: 'coordinating', state: 'working' })
      await run([lead.sessionId, worker.sessionId])
      expect(fleet.get('coordinating')!.archived).toBeUndefined()
      fleet.delete('its-worker')
      host.__resetRefusedForTest()
      await run([lead.sessionId])
      expect(fleet.get('coordinating')!.archived).toBeDefined()
    })
  }
})

// 724b r3 (Codex review of 1596740): the reviewer's probes, through the idle sweep and the timer pass.
describe('724b r3 · a lead coordinates by its workers\' agents and the hand-offs it is owed', () => {
  const idleSweep = (ids: string[]) => host.archiveForSuspensionSweep(ids, { floorMs: 30 * 60_000, want: 8 }, deps)
  const passes = [['idle sweep', (ids: string[]) => idleSweep(ids)], ['timer pass', () => host.runArchivePass('timer', deps)]] as const
  const pinned = { reason: 'test: judge the lead, not its worker', at: NOW, by: 'human' as const }
  for (const [name, run] of passes) {
    it(`${name}: a worker it spawned whose agent exited to its shell, with nothing open, keeps no 4 h idle lead awake`, async () => {
      host.__resetRefusedForTest()
      const lead = add({ paneId: 'lead', lead: true, idleMs: 4 * H })
      // Kept alive itself, so the timer pass judges the lead beside it rather than archiving the worker first.
      add({ paneId: 'exited', spawnedByPaneId: 'lead', state: 'gone', noAgent: true, idleMs: 4 * H, keepAlive: pinned })
      await run([lead.sessionId])
      expect(fleet.get('lead')!.archived).toBeDefined()
    })
    it(`${name}: a worker queued for a slot keeps it; one asleep with nothing open does not`, async () => {
      host.__resetRefusedForTest()
      const lead = add({ paneId: 'lead', lead: true, idleMs: 4 * H })
      const w = add({ paneId: 'waiting', spawnedByPaneId: 'lead', state: 'idle', suspended: true, queued: true, idleMs: 4 * H, keepAlive: pinned })
      await run([lead.sessionId])
      expect(fleet.get('lead')!.archived).toBeUndefined()
      w.queued = false
      host.__resetRefusedForTest()
      await run([lead.sessionId])
      expect(fleet.get('lead')!.archived).toBeDefined()
    })
    it(`${name}: an archived worker it delegated to that owes it an answer keeps it, though it has spoken since; answered, it may sleep`, async () => {
      host.__resetRefusedForTest()
      // The lead spoke 3 h ago, after its worker was archived (5 h ago): past both passes' floors (30 min, 120 min).
      const lead = add({ paneId: 'lead', lead: true, idleMs: 3 * H })
      const w = add({ paneId: 'helper', idleMs: 5 * H, archived: { at: NOW - 5 * H, reason: 'idle' } })
      gcInteractions.push({ id: 'd1', kind: 'delegation', status: 'delivered', at: NOW - 6 * H, updatedAt: NOW - 6 * H, source: { paneId: 'lead', sessionId: lead.sessionId }, target: { paneId: 'helper', sessionId: w.sessionId, title: 'helper' } })
      await run([lead.sessionId])
      expect(fleet.get('lead')!.archived).toBeUndefined()
      gcInteractions.push({ id: 'r1', kind: 'reply', status: 'delivered', at: NOW - 5 * H - 60_000, updatedAt: NOW - 5 * H - 60_000, replyTo: 'd1', source: { paneId: 'helper', sessionId: w.sessionId }, target: { paneId: 'lead', sessionId: lead.sessionId } })
      host.__resetRefusedForTest()
      await run([lead.sessionId])
      expect(fleet.get('lead')!.archived).toBeDefined()
    })
  }
})

// 257 r2 (VERDICT-257, the agent): the budget's rules apply to reclamation for a background wake only, and the bounded
// attempt window must reach past candidates it keeps refusing.
describe('257 r2 · reclamation only, and progress past repeated refusals', () => {
  it('32 refused quiet monitors ahead of an archivable pane: the REAL order + REAL bounded archiver frees a slot on the next attempt', async () => {
    const { suspensionOrder, pickSuspensionCandidates } = await import('./agent-suspension')
    host.__resetRefusedForTest()
    const start = NOW
    const good = add({ paneId: 'eligible', idleMs: 6 * 60_000 })
    for (let i = 0; i < 32; i++) add({ paneId: `monitor${i}`, children: ['tail -f /fixture/log'] })
    for (let i = 0; i < 27; i++) add({ paneId: `shown${i}`, visible: true })
    expect(livePanes()).toHaveLength(60)
    const attempts: Array<{ minute: number; index: number; archived: number }> = []
    try {
      for (let minute = 0; minute <= 60; minute += 10) {
        NOW = start + minute * 60_000
        // Recurring short work: it finishes six minutes before each attempt, so it stays in the recent-work group.
        const rows = livePanes().map((p) => ({ sessionId: p.sessionId, kind: p.kind, visible: !!p.visible, busy: false, suspended: false, resumable: true, obligations: [] as string[], lastVisibleAt: start - (p === good ? 30 : 10) * H, lastOutputAt: NOW - p.idleMs, lastHumanInputAt: 0 }))
        const want = pickSuspensionCandidates(rows, { liveAgentBudget: 60, idleSuspendMinutes: 0 }, NOW, 1).length
        const ordered = suspensionOrder(rows, 300_000, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)
        const r = await host.archiveForSuspensionSweep(ordered, { floorMs: 300_000, want, reclaim: true }, deps)
        attempts.push({ minute, index: ordered.indexOf(good.sessionId), archived: r.archived })
        if (r.archived) break
      }
    } finally { NOW = start }
    expect(attempts[0]).toMatchObject({ index: 32, archived: 0 }) // the head is 32 refused monitors
    expect(attempts).toHaveLength(2) // the next attempt reaches it
    expect(good.archived).toBeDefined()
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['eligible'])
  })

  it('idle-timeout housekeeping (no reclamation) keeps the policy: a pane touched 1 h ago is kept (516: 2 h window)', async () => {
    host.__resetRefusedForTest()
    const p = add({ paneId: 'touched', idleMs: 5 * H, lastHumanInputAt: NOW - H })
    const r = await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 120 * 60_000, want: 1 }, deps)
    expect(r.archived).toBe(0)
    expect(r.kept[0].keeps?.map((k) => k.code)).toContain('recent-human-input')
  })

  it("a human's ask keeps the policy first pass: it skips the pane touched 1 h ago and takes the untouched one", async () => {
    host.__resetRefusedForTest()
    const a = add({ paneId: 'A', idleMs: 5 * H, lastHumanInputAt: NOW - H })
    const b = add({ paneId: 'B', idleMs: 5 * H })
    const r = await host.archiveForSuspensionSweep([a.sessionId, b.sessionId], { floorMs: 60_000, want: 1, demand: 'human', reclaim: true }, deps)
    expect(r.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['B'])
  })
})

// 548: the 22:53 log line: 4 waiting, 4 offered, 1 freed. Every pick the archiver refused was the whole offer, because the
// picker's 30 min floor and 2 h human window left nothing behind it.
describe('548 · four waiters, four refused picks, four slots', () => {
  it('the REAL order + REAL archiver frees 4 past 4 refused panes', async () => {
    const { suspensionFloorMs, suspensionOrder, pickSuspensionCandidates } = await import('./agent-suspension')
    host.__resetRefusedForTest()
    const refused = [
      add({ paneId: 'kept0', idleMs: 5 * H, keepAlive: { reason: 'rig', at: NOW, by: 'human' } }),
      add({ paneId: 'kept1', idleMs: 5 * H, keepAlive: { reason: 'rig', at: NOW, by: 'agent' } }),
      add({ paneId: 'kept2', idleMs: 5 * H, children: ['tail -f /fixture/log'] }),
      add({ paneId: 'kept3', idleMs: 5 * H, children: ['tail -f /fixture/log'] }),
    ]
    const idle = ['a', 'b', 'c', 'd'].map((id) => add({ paneId: id, idleMs: 12 * 60_000, lastHumanInputAt: NOW - 13 * 60_000 }))
    for (const demand of ['spawn', 'queued'] as const) {
      for (const p of idle) p.archived = undefined
      host.__resetRefusedForTest()
      const rows = livePanes().map((p) => ({ sessionId: p.sessionId, kind: p.kind, visible: false, busy: false, suspended: false, resumable: true, obligations: [] as string[], lastVisibleAt: 0, lastOutputAt: NOW - p.idleMs, lastHumanInputAt: p.lastHumanInputAt ?? 0 }))
      const prefs = { liveAgentBudget: 8, idleSuspendMinutes: 30 }
      const floorMs = suspensionFloorMs(prefs, demand)
      const want = pickSuspensionCandidates(rows, prefs, NOW, 4, demand).length
      const ordered = suspensionOrder(rows, floorMs, NOW, demand, { reclaim: true }).map((r) => r.sessionId)
      const r = await host.archiveForSuspensionSweep(ordered, { floorMs, want, demand, reclaim: true }, deps)
      expect(r.archived).toBe(4)
      expect(idle.every((p) => p.archived)).toBe(true)
      expect(refused.every((p) => !p.archived)).toBe(true)
    }
  })

  it('548: a pass gathers once, however many panes refuse (one gather was ~60 s on the 30 Oct fleet; want 1, offered 4 cost 5)', async () => {
    host.__resetRefusedForTest()
    const ids = [0, 1, 2, 3].map((i) => add({ paneId: `refused${i}`, idleMs: 5 * H, children: ['tail -f /fixture/log'] }).sessionId)
    const gatherGc = vi.fn(deps.gatherGc)
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 10 * 60_000, want: 1, demand: 'spawn', reclaim: true }, { ...deps, gatherGc })
    expect(r.kept).toHaveLength(4)
    expect(gatherGc).toHaveBeenCalledTimes(1)
  })

  it('a waiter never sleeps a pane the human typed in 9 min ago', async () => {
    host.__resetRefusedForTest()
    const p = add({ paneId: 'typing', idleMs: 12 * 60_000, lastHumanInputAt: NOW - 9 * 60_000 })
    const r = await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 10 * 60_000, want: 1, demand: 'spawn', reclaim: true }, deps)
    expect(r.archived).toBe(0)
    expect(r.kept[0].keeps?.map((k) => k.code)).toContain('recent-human-input')
  })
})

// 257 r3 (VERDICT-257-r2, the agent): fairness without a timeout, and bounded memory.
describe('257 r3 · round-robin retry and bounded refusal memory', () => {
  it('oversubscribed: 192 protected monitors ahead of a pane whose monitor ended — tried within ceil(N/32) passes', async () => {
    const { suspensionOrder, pickSuspensionCandidates } = await import('./agent-suspension')
    host.__resetRefusedForTest()
    const start = NOW
    const target = add({ paneId: 'changed', idleMs: 6 * 60_000, children: ['tail -f /fixture/log'] })
    expect((await host.archiveForSuspensionSweep([target.sessionId], { floorMs: 300_000, want: 1, reclaim: true }, deps)).archived).toBe(0)
    target.children = [] // its monitor ended
    for (let i = 0; i < 192; i++) add({ paneId: `quiet-monitor-${i}`, children: ['tail -f /fixture/log'] })
    const passes: Array<{ minute: number; index: number; archived: number }> = []
    try {
      for (let minute = 1; minute <= 121; minute += 5) {
        NOW = start + minute * 60_000
        const rows = livePanes().map((p) => ({ sessionId: p.sessionId, kind: p.kind, visible: false, busy: false, suspended: false, resumable: true, obligations: [] as string[], lastVisibleAt: start - (p === target ? 30 : 10) * H, lastOutputAt: NOW - p.idleMs, lastHumanInputAt: 0 }))
        const ordered = suspensionOrder(rows, 300_000, NOW, 'background', { reclaim: true }).map((r) => r.sessionId)
        const want = pickSuspensionCandidates(rows, { liveAgentBudget: 60, idleSuspendMinutes: 0 }, NOW, 1).length
        const r = await host.archiveForSuspensionSweep(ordered, { floorMs: 300_000, want, reclaim: true }, deps)
        passes.push({ minute, index: ordered.indexOf(target.sessionId), archived: r.archived })
        if (target.archived) break
      }
    } finally { NOW = start }
    expect(target.archived).toBeDefined()
    expect(passes.length).toBeLessThanOrEqual(Math.ceil(193 / 32))
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['changed']) // never a monitor
  }, 60_000) // 193 panes through the real gather + evaluate, several passes

  it('a lone candidate refused a moment ago is retried at once when its monitor ends', async () => {
    host.__resetRefusedForTest()
    const p = add({ paneId: 'changing', children: ['tail -f /fixture/log'] })
    expect((await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 300_000, want: 1, reclaim: true }, deps)).archived).toBe(0)
    p.children = []
    expect((await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 300_000, want: 1, reclaim: true }, deps)).archived).toBe(1)
  })

  it('refusal memory follows the live panes on every call and never exceeds its cap', async () => {
    host.__resetRefusedForTest()
    for (let batch = 0; batch < 32; batch++) {
      fleet.clear()
      const ids: string[] = []
      for (let j = 0; j < 32; j++) ids.push(add({ paneId: `churn-${batch}-${j}`, keepAlive: { reason: 'fixture', at: NOW, by: 'agent' } }).sessionId)
      await host.archiveForSuspensionSweep(ids, { floorMs: 300_000, want: 1, reclaim: true }, deps)
      expect(host.__refusalMemorySizeForTest()).toBeLessThanOrEqual(32) // only the live batch
    }
    fleet.clear()
    await host.archiveForSuspensionSweep([], { floorMs: 300_000, want: 1 }, deps) // a NON-reclamation call prunes too
    expect(host.__refusalMemorySizeForTest()).toBe(0)
    expect(host.REFUSAL_MEMORY_CAP).toBe(1024)
    host.__resetRefusedForTest(16) // the same eviction at a size the fixture can run quickly
    const many: string[] = []
    for (let j = 0; j < 40; j++) many.push(add({ paneId: `cap-${j}`, keepAlive: { reason: 'fixture', at: NOW, by: 'agent' } }).sessionId)
    await host.archiveForSuspensionSweep(many, { floorMs: 300_000, want: 1, reclaim: true, maxAttempts: many.length }, deps)
    // 257b: panes in the current offer are never evicted (eviction must not restart the round-robin)…
    expect(host.__refusalMemorySizeForTest()).toBe(40)
    // …and once they are no longer offered, the cap applies, oldest first.
    await host.archiveForSuspensionSweep([], { floorMs: 300_000, want: 1 }, deps)
    expect(host.__refusalMemorySizeForTest()).toBe(16)
    host.__resetRefusedForTest()
  })
})

// 257b (VERDICT-257-r3, the agent): the refusal memory is bounded, but evicting a pane that is still being offered made
// it look "never tried" again, so a protected prefix longer than the cap restarted ahead of an eligible tail forever.
// Traversal progress must not depend on eviction.
describe('257b · cap eviction never restarts the round-robin', () => {
  const held = (id: string) => add({ paneId: id, children: ['tail -f /fixture/log'] })
  const act = (ids: string[]) => host.archiveForSuspensionSweep(ids, { floorMs: 300_000, want: 8, reclaim: true }, deps)

  it('cap 64: 96 protected panes ahead of an eligible tail — reached within ceil(97/32) passes, never a protected one', async () => {
    host.__resetRefusedForTest(64)
    const prefix = Array.from({ length: 96 }, (_, i) => held(`prefix-${i}`))
    const target = add({ paneId: 'cap-tail' })
    const offer = [...prefix, target].map((p) => p.sessionId)
    let passes = 0
    for (let pass = 1; pass <= 8 && !target.archived; pass++) { await act(offer); passes = pass }
    host.__resetRefusedForTest()
    expect(target.archived).toBeDefined()
    expect(passes).toBeLessThanOrEqual(Math.ceil(97 / 32))
    expect(prefix.some((p) => p.archived)).toBe(false)
  }, 60_000)

  it('the memory stays bounded: panes no longer offered are still evicted at the cap, oldest first', async () => {
    host.__resetRefusedForTest(64)
    const all = Array.from({ length: 96 }, (_, i) => held(`cap-${i}`))
    for (let i = 0; i < all.length; i += 32) await act(all.slice(i, i + 32).map((p) => p.sessionId))
    expect(host.__refusalMemorySizeForTest()).toBe(64)
    fleet.clear()
    await host.archiveForSuspensionSweep([], { floorMs: 300_000, want: 1 }, deps)
    expect(host.__refusalMemorySizeForTest()).toBe(0)
    host.__resetRefusedForTest()
  }, 60_000)
})

// 315 (2) + (2b) through the real gather and evaluation: the founder's debug-capture-queue "capture" node — a Claude pane
// whose only child is Workspace's hook-toast.js poll, whose run is over (archived by the 310 cleanup), whose brief never
// reached it, and whose transcript was never written.
describe('315: a never-started node pane of a run that is over', () => {
  const POLL = '/usr/local/bin/node /Users/alexmorgan/Library/Application Support/hormesis-workspace/hook-toast.js poll'
  const MISSING = { active: true, unreadable: true as const, missing: true as const, evidence: ['transcript not found; cannot prove no schedule'] }
  const nodeDeps = (facts: { over: boolean; briefed: boolean } | null): host.ArchiveHostDeps => ({ ...deps, graphNodeFacts: () => facts })
  const capture = () => {
    add({ paneId: 'capture', idleMs: 5 * H, children: [POLL] })
    graphRuns.set('t-capture', { id: 'r_muqgi0c0_nacq', name: 'debug-capture-queue', nodeId: 'capture' })
    schedules.set('capture', MISSING)
  }

  it('is archivable: the poll is not a monitor, and no turn ran so no schedule can exist', async () => {
    capture()
    const [e] = await host.evaluatePanes(['capture'], 'agent', null, nodeDeps({ over: true, briefed: false }))
    expect(e.keeps).toEqual([])
    expect(e.wouldArchive).toBe(true)
  })

  it('stays kept when its brief was delivered (a turn may have run), or its run is live, or the pane is no graph node', async () => {
    capture()
    for (const facts of [{ over: true, briefed: true }, { over: false, briefed: false }]) {
      const [e] = await host.evaluatePanes(['capture'], 'agent', null, nodeDeps(facts))
      expect(e.keeps.map((k) => k.code)).toEqual(['monitor-or-loop'])
      expect(e.keeps[0].detail).not.toMatch(/hook-toast/) // the poll is never named as the reason
    }
    graphRuns.clear()
    const [e] = await host.evaluatePanes(['capture'], 'agent', null, nodeDeps({ over: true, briefed: false }))
    expect(e.keeps.map((k) => k.code)).toEqual(['monitor-or-loop'])
  })
})

describe('315 (5): archivePanes with a waiver sets aside only the keeps it names', () => {
  it('a pane kept only by "cannot prove no schedule" is archived with the force waiver; a live child process is not', async () => {
    const { forceWaivable } = await import('./agent-graph/stale-run-cleanup')
    add({ paneId: 'briefed', idleMs: 5 * H })
    schedules.set('briefed', { active: true, unreadable: true, missing: true, evidence: ['transcript not found; cannot prove no schedule'] })
    add({ paneId: 'sleeper', idleMs: 5 * H, children: ['sleep 600'] })
    expect((await host.archivePanes(['briefed', 'sleeper'], 'agent', null, deps)).map((r) => r.outcome)).toEqual(['skipped', 'skipped'])
    const r = await host.archivePanes(['briefed', 'sleeper'], 'agent', null, deps, forceWaivable)
    expect(r[0]).toMatchObject({ paneId: 'briefed', outcome: 'archived' })
    expect(r[0].detail).toMatch(/waived monitor-or-loop/)
    expect(r[1]).toMatchObject({ paneId: 'sleeper', outcome: 'skipped', keeps: [expect.objectContaining({ code: 'monitor-or-loop', detail: expect.stringMatching(/^live child process: sleep 600/) })] })
  })
})

describe('319 · the Archived tier pass', () => {
  const asleep = (paneId: string, sleptAgo: number, o: Partial<FakePane> = {}) => add({ paneId, idleMs: sleptAgo, archived: { at: NOW - sleptAgo, reason: 'idle' }, ...o })

  it('stamps asleep panes past the tier window with nothing keeping them; leaves the young, the kept and the retired', async () => {
    asleep('old', 30 * H)
    asleep('young', 3 * H)
    asleep('owes', 30 * H, { obligationOwner: true })
    asleep('retired', 30 * H, { archived: { at: NOW - 30 * H, reason: 'retire' } })
    const r = await host.runArchiveTierPass(deps)
    expect(r.promoted).toBe(1)
    expect(fleet.get('old')!.archived!.archivedTierAt).toBe(NOW)
    for (const id of ['young', 'owes', 'retired']) expect(fleet.get(id)!.archived!.archivedTierAt, id).toBeUndefined()
    // It never archives a live pane or wakes an asleep one.
    expect(tabStore.archiveLeaf).not.toHaveBeenCalled()
  })

  it('a pending wake-up in the transcript keeps it (the evidence is read for each named asleep pane)', async () => {
    asleep('loop', 30 * H)
    schedules.set('loop', { active: true, evidence: ['ScheduleWakeup in 20 min'] })
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(0)
    expect(fleet.get('loop')!.archived!.archivedTierAt).toBeUndefined()
  })

  // 508: the founder-scale rig's worst dock key (release324, all three of the agent's runs) is the first tier pass: 1,161
  // promotions each opened, appended and closed archive.jsonl synchronously (57 % of a 177 ms main block). One write a pass.
  it('a pass that promotes many panes writes the archive log once, every event in order', async () => {
    for (let i = 0; i < 40; i++) asleep(`p${i}`, 30 * H)
    archiveLog.mockClear()
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(40)
    expect(archiveLog).toHaveBeenCalledTimes(1)
    expect(archiveLog.mock.calls[0][0].map((e: { event: string; paneId: string }) => [e.event, e.paneId])).toEqual(Array.from({ length: 40 }, (_, i) => ['archive-tier', `p${i}`]))
  })

  it('the window is the setting; the policy switch turns it off; an already tiered pane is not re-stamped', async () => {
    asleep('a', 5 * H)
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(0)
    vi.mocked(getArchivePrefsSync).mockReturnValue({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 4 })
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(1)
    vi.mocked(tabStore.setArchiveTier).mockClear()
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(0)
    expect(tabStore.setArchiveTier).not.toHaveBeenCalled()
    asleep('b', 30 * H)
    vi.mocked(getArchivePrefsSync).mockReturnValue({ autoArchive: false, archiveIdleMinutes: 120, archiveTierHours: 4 })
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(0)
  })
})

// 645 (founder, 17 Nov: "still hiding agents that shouldn't be hidden"): on release338 the tier hid every lead but the
// main one, the live integrator and standing consultants filed under Lead; and BirdBite's standing Codex reviewer was
// archived 10-30 s after each verdict, then woken by the next delivery (tmp/next191/645-hidden-agents/FINDINGS.md).
describe('645 · sleep never hides a lead; a pane just woken is not put back to sleep', () => {
  const asleep = (paneId: string, sleptAgo: number, o: Partial<FakePane> = {}) => add({ paneId, idleMs: sleptAgo, archived: { at: NOW - sleptAgo, reason: 'suspend' }, ...o })
  beforeEach(() => host.setDecisionSource?.(null))

  it('a lead that is not the main lead stays out of the Archived tier; a lead already hidden comes back out, still asleep', async () => {
    add({ paneId: 'main-lead', lead: true, idleMs: 10 * 60_000, lastWorkAt: NOW - 10 * 60_000 })
    asleep('v41-lead', 9 * 24 * H, { lead: true, lastWorkAt: NOW - 9 * 24 * H })
    asleep('mail-lead', 10 * 24 * H, { lead: true, lastWorkAt: NOW - 10 * 24 * H, archived: { at: NOW - 10 * 24 * H, reason: 'suspend', archivedTierAt: NOW - 9 * 24 * H } })
    asleep('worker', 30 * H)
    archiveLog.mockClear()
    vi.mocked(tabStore.unarchiveLeaf).mockClear()
    const r = await host.runArchiveTierPass(deps)
    expect(r).toMatchObject({ promoted: 1, released: 1 })
    expect(fleet.get('worker')!.archived!.archivedTierAt).toBe(NOW)
    expect(fleet.get('v41-lead')!.archived).toMatchObject({ reason: 'suspend' })
    expect(fleet.get('v41-lead')!.archived!.archivedTierAt).toBeUndefined()
    expect(fleet.get('mail-lead')!.archived).toMatchObject({ reason: 'suspend' })
    expect(fleet.get('mail-lead')!.archived!.archivedTierAt).toBeUndefined()
    expect(tabStore.unarchiveLeaf).not.toHaveBeenCalled()
    const events = archiveLog.mock.calls[0][0] as Array<{ event: string; paneId: string; passed?: string[]; keeps?: string[] }>
    expect(events.find((e) => e.event === 'archive-tier')).toMatchObject({ paneId: 'worker', passed: expect.arrayContaining(['not a lead (or archived by hand)']) })
    expect(events.find((e) => e.event === 'archive-tier-release')).toMatchObject({ paneId: 'mail-lead', keeps: ['lead'] })
  })

  it("a pane whose judge card or Needs-you ask waits on the founder is not hidden (pane or session id); the source is read once a pass", async () => {
    const carded = asleep('carded', 30 * H)
    const asked = asleep('asked', 30 * H)
    asleep('plain', 30 * H)
    const source = vi.fn(() => new Set(['carded', asked.sessionId]))
    host.setDecisionSource?.(source)
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(1)
    expect(fleet.get('plain')!.archived!.archivedTierAt).toBe(NOW)
    for (const p of [carded, asked]) expect(fleet.get(p.paneId)!.archived!.archivedTierAt, p.paneId).toBeUndefined()
    expect(source).toHaveBeenCalledTimes(1)
  })

  it('645 r2: until Home reports its pins nothing new is hidden; a pinned pane is never hidden once they are', async () => {
    host.setMapPinnedPanes?.(null)
    asleep('pinned', 30 * H)
    asleep('plain', 30 * H)
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(0)
    host.setMapPinnedPanes?.(['pinned'])
    expect((await host.runArchiveTierPass(deps)).promoted).toBe(1)
    expect(fleet.get('plain')!.archived!.archivedTierAt).toBe(NOW)
    expect(fleet.get('pinned')!.archived!.archivedTierAt).toBeUndefined()
  })

  it('645 r2: an unreadable judge / Needs-you source hides nothing new and releases nothing for it', async () => {
    asleep('carded', 30 * H)
    asleep('was-hidden', 30 * H, { archived: { at: NOW - 30 * H, reason: 'suspend', archivedTierAt: NOW - 5 * H } })
    host.setDecisionSource?.(() => { throw new Error('judge store locked') })
    const r = await host.runArchiveTierPass(deps)
    expect(r).toMatchObject({ promoted: 0, released: 0 })
    expect(fleet.get('carded')!.archived!.archivedTierAt).toBeUndefined()
    expect(fleet.get('was-hidden')!.archived!.archivedTierAt).toBe(NOW - 5 * H)
  })

  it('the budget does not re-archive a pane a message woke 3 min ago; at memory red it may', async () => {
    const quill = add({ paneId: 'quill', kind: 'codex', idleMs: 3 * 60_000, wokeAt: NOW - 3 * 60_000 })
    host.__resetRefusedForTest()
    const kept = await host.archiveForSuspensionSweep([quill.sessionId], { floorMs: 0, want: 1, reclaim: true }, deps)
    expect(kept.archived).toBe(0)
    expect(kept.kept[0].keeps?.map((k) => k.code)).toContain('recent-wake')
    archiveLog.mockClear()
    const red = await host.archiveForSuspensionSweep([quill.sessionId], { floorMs: 0, want: 1, reclaim: true, memoryRed: true }, deps)
    expect(red.archived).toBe(1)
    expect(archiveLog.mock.calls[0][0][0]).toMatchObject({ event: 'archive', paneId: 'quill', reason: 'suspend', source: 'budget', rules: 'suspend' })
  })

  it("the lanes' finished-reviewer archive (by id, no caller) waits out the grace; an agent naming the pane does not", async () => {
    const quill = add({ paneId: 'quill', kind: 'codex', idleMs: 60_000, wokeAt: NOW - 3 * 60_000 })
    const [held] = await host.archivePanes(['quill'], 'agent', undefined, deps, undefined, false, { source: 'lane-reviewer' })
    expect(held).toMatchObject({ outcome: 'skipped', keeps: [expect.objectContaining({ code: 'recent-wake' })] })
    quill.wokeAt = NOW - 16 * 60_000
    archiveLog.mockClear()
    const [done] = await host.archivePanes(['quill'], 'agent', undefined, deps, undefined, false, { source: 'lane-reviewer' })
    expect(done).toMatchObject({ outcome: 'archived' })
    expect(archiveLog.mock.calls[0][0][0]).toMatchObject({ reason: 'api', source: 'lane-reviewer', rules: 'agent' })
    const lead = add({ paneId: 'its-lead', lead: true, idleMs: 60_000 })
    add({ paneId: 'worker', idleMs: 60_000, wokeAt: NOW - 60_000 })
    const [byName] = await host.archivePanes(['worker'], 'agent', lead.sessionId, deps)
    expect(byName).toMatchObject({ outcome: 'archived' })
  })
})

// 515: on the founder's release322 (27 Oct) every tier pass read the transcript of all ~1,179 tiered panes through a
// 512-entry reader LRU, so each pass re-read up to GBs of unchanged transcripts on main (2–3 s stalls every 5 min).
// Nothing a transcript says can take a pane out of the tier (`TIER_RELEASE` holds no transcript keep), so a tiered pane
// is re-judged from live facts only; panes still waiting for the tier keep their reader state from pass to pass.
describe('515 · a tier pass reads no tiered transcript, and the rest only from where it was left', () => {
  const PANES = 600
  const asleep = (paneId: string) => add({ paneId, idleMs: 30 * H, archived: { at: NOW - 30 * H, reason: 'idle' } })
  const iso = (at: number) => new Date(at).toISOString()
  const say = (at: number, text: string) => JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'
  const wakeup = (at: number) => JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_w', name: 'ScheduleWakeup', input: { delaySeconds: 1200, reason: 'poll' } }] } }) + '\n'
  const files = new Map<string, { data: Buffer; mtimeMs: number; ino: number }>()
  const io = { bytes: 0, evidence: 0, finals: 0, stats: 0 }
  const pathOf = (paneId: string) => `/t/${paneId}.jsonl`
  const write = (paneId: string, text: string) => {
    const f = files.get(pathOf(paneId))
    files.set(pathOf(paneId), { data: Buffer.concat([f?.data ?? Buffer.alloc(0), Buffer.from(text)]), mtimeMs: (f?.mtimeMs ?? NOW) + 1, ino: f?.ino ?? files.size + 1 })
  }
  const statOf = async (p: string) => { io.stats++; const f = files.get(p); if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return { size: f.data.length, mtimeMs: f.mtimeMs, ino: f.ino } }

  /** The live wiring's shape over in-memory transcripts: the REAL reader (configured as the host configures its own),
   *  every byte it reads counted. */
  async function deps515(): Promise<host.ArchiveHostDeps> {
    const { TranscriptScheduleReader: Reader } = await vi.importActual<typeof import('./pane-archive-signals')>('./pane-archive-signals')
    const reader = new Reader({
      stat: statOf,
      readRange: async (p, start, end) => { io.bytes += end - start; return files.get(p)!.data.subarray(start, end).toString('utf8') },
      maxEntries: (host as { ARCHIVE_READER_MAX_ENTRIES?: number }).ARCHIVE_READER_MAX_ENTRIES,
    })
    return {
      ...deps,
      scheduleEvidence: async (p, now) => { io.evidence++; return reader.evidenceFor(files.has(pathOf(p.paneId)) ? pathOf(p.paneId) : null, now) },
      lastMessageReport: async () => { io.finals++; return null },
    }
  }

  beforeEach(() => {
    files.clear()
    Object.assign(io, { bytes: 0, evidence: 0, finals: 0, stats: 0 })
    for (let i = 0; i < PANES; i++) {
      asleep(`p${i}`)
      // Six transcripts are over one 4 MB read chunk; the rest are 20 KB.
      write(`p${i}`, i % 100 === 0
        ? Array.from({ length: 1100 }, (_, j) => say(NOW - 40 * H + j, 'x'.repeat(4000))).join('')
        : Array.from({ length: 20 }, (_, j) => say(NOW - 40 * H + j, 'x'.repeat(900))).join(''))
    }
  })

  const delta = async <T>(fn: () => Promise<T>) => {
    const before = { ...io }
    const r = await fn()
    return { r, bytes: io.bytes - before.bytes, evidence: io.evidence - before.evidence, finals: io.finals - before.finals, stats: io.stats - before.stats }
  }
  const total = () => [...files.values()].reduce((s, f) => s + f.data.length, 0)

  it('tiered panes are re-judged from live facts only: no transcript of theirs is read, changed or not', async () => {
    const d = await deps515()
    const first = await delta(() => host.runArchiveTierPass(d))
    expect(first.r.promoted).toBe(PANES)
    expect(first.bytes).toBeGreaterThanOrEqual(total()) // read once to promote (a chunk boundary re-reads its torn line)
    // release325.1: the counter is live (516 renamed lastMessageIsFinal → lastMessageReport; a stale key counted nothing).
    expect(first.finals).toBeGreaterThan(0)

    const unchanged = await delta(() => host.runArchiveTierPass(d))
    expect(unchanged.r).toEqual({ promoted: 0, kept: 0, released: 0 })
    expect({ bytes: unchanged.bytes, evidence: unchanged.evidence, finals: unchanged.finals, stats: unchanged.stats }).toEqual({ bytes: 0, evidence: 0, finals: 0, stats: 0 })

    // A wake-up or more text in a tiered transcript is not a release keep: still nothing read, nothing released ...
    write('p9', wakeup(NOW))
    write('p7', say(NOW, 'one more line'))
    const changed = await delta(() => host.runArchiveTierPass(d))
    expect({ bytes: changed.bytes, evidence: changed.evidence, released: changed.r.released }).toEqual({ bytes: 0, evidence: 0, released: 0 })
    // ... while a live fact still takes a tiered pane back out, on the same pass that reads nothing.
    fleet.get('p3')!.keepAlive = { reason: 'the human pinned it', at: NOW, by: 'human' }
    const released = await delta(() => host.runArchiveTierPass(d))
    expect({ bytes: released.bytes, released: released.r.released }).toEqual({ bytes: 0, released: 1 })
    expect(fleet.get('p3')!.archived!.archivedTierAt).toBeUndefined()
  })

  it('after a restart (a fresh reader) the first tier pass reads no tiered transcript', async () => {
    await host.runArchiveTierPass(await deps515())
    const r = await delta(async () => host.runArchiveTierPass(await deps515()))
    expect({ bytes: r.bytes, evidence: r.evidence, released: r.r.released }).toEqual({ bytes: 0, evidence: 0, released: 0 })
  })

  it('panes still waiting for the tier keep their reader state across passes: unchanged reads 0 bytes, an append only itself', async () => {
    for (let i = 0; i < PANES; i++) write(`p${i}`, wakeup(NOW)) // a pending wake-up keeps each one out of the tier
    const d = await deps515()
    expect((await host.runArchiveTierPass(d)).kept).toBe(PANES)
    const unchanged = await delta(() => host.runArchiveTierPass(d))
    expect({ kept: unchanged.r.kept, bytes: unchanged.bytes }).toEqual({ kept: PANES, bytes: 0 })
    const appended = say(NOW, 'one more line')
    write('p7', appended)
    const one = await delta(() => host.runArchiveTierPass(d))
    expect(one.bytes).toBe(Buffer.byteLength(appended))
  })
})

// 327 (325 budget P1 2): suspending a pane releases its terminal, and the terminal's inbox dies with it — every message
// waiting for the agent (or released to it with no receipt yet) was rejected. A message is input the pane waits for, so
// no automatic pass suspends it: not the timer, not the budget's reclamation, not a human's demand for a slot.
describe('327: a pane with messages waiting is never suspended automatically', () => {
  it('630: explicit history archive lifts only pending-messages and forwards preservation to the mutation', async () => {
    add({ paneId: 'waiting', idleMs: 9 * H, pending: 2 })
    const waive = (k: { code: string }) => k.code === 'pending-messages'
    expect((await host.archivePanes(['waiting'], 'agent', undefined, deps))[0].outcome).toBe('skipped')
    expect((await host.evaluatePanes(['waiting'], 'agent', undefined, deps, waive))[0].wouldArchive).toBe(true)
    expect((await host.archivePanes(['waiting'], 'agent', undefined, deps, waive, true))[0].outcome).toBe('archived')
    expect(tabStore.archiveLeaf).toHaveBeenLastCalledWith(fleet.get('waiting')!.tabId, 'waiting', 'api', true)
  })

  it('a HUMAN demand (which yields debts like an open obligation) keeps a pane whose inbox holds a message', async () => {
    add({ paneId: 'owes', idleMs: 9 * H, obligationOwner: true, pending: 1 })
    const r = await host.archiveForSuspensionSweep([fleet.get('owes')!.sessionId], { floorMs: 60_000, want: 1, demand: 'human' }, deps)
    expect(r.archived).toBe(0)
    expect(tabStore.archiveLeaf).not.toHaveBeenCalled()
    expect(r.kept.flatMap((k) => k.keeps?.map((c) => c.code) ?? [])).toContain('pending-messages')
  })

  it('the budget\'s reclamation and the timer pass keep it too; the same pane with an empty inbox sleeps', async () => {
    add({ paneId: 'waiting', idleMs: 9 * H, pending: 2 })
    add({ paneId: 'empty', idleMs: 9 * H })
    const ids = ['waiting', 'empty'].map((p) => fleet.get(p)!.sessionId)
    const r = await host.archiveForSuspensionSweep(ids, { floorMs: 60_000, want: 2, demand: 'spawn', reclaim: true }, deps)
    expect(r.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['empty'])
    await host.runArchivePass('timer', deps)
    expect(fleet.get('waiting')!.archived).toBeUndefined()
  })

  it('once its messages are delivered (the inbox is empty) the pane may sleep', async () => {
    const p = add({ paneId: 'later', idleMs: 9 * H, pending: 1 })
    expect((await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 60_000, want: 1, demand: 'human' }, deps)).archived).toBe(0)
    p.pending = 0
    expect((await host.archiveForSuspensionSweep([p.sessionId], { floorMs: 60_000, want: 1, demand: 'human' }, deps)).archived).toBe(1)
  })

  it('the human\'s own archive from the menu may still take it (its senders are told it was not delivered)', async () => {
    add({ paneId: 'mine', idleMs: 9 * H, pending: 1 })
    const out = await host.archivePanes(['mine'], 'human', null, deps)
    expect(out.map((o) => o.outcome)).toEqual(['archived'])
  })
})


// 335 r2: the verifier's host probes (probe335-tier-host), adopted as regressions; then the rest of the release path.
it('335 verifier: an already-tiered lead with new live work returns from Archived', async () => {
  fleet.set('old', { paneId: 'old', tabId: 't-old', sessionId: 'pty-old', kind: 'claude', title: 'Old lead', state: 'idle', idleMs: 72 * H, lead: true, archived: { at: NOW - 48 * H, reason: 'idle', archivedTierAt: NOW - H } })
  fleet.set('new', { paneId: 'new', tabId: 't-new', sessionId: 'pty-new', kind: 'claude', title: 'New lead', state: 'idle', idleMs: H, lead: true })
  fleet.set('worker', { paneId: 'worker', tabId: 't-worker', sessionId: 'pty-worker', kind: 'claude', title: 'Worker', state: 'working', idleMs: 0, spawnedByPaneId: 'old' })
  const { planArchiveTier } = await import('./pane-archive')
  const snapshot = host.archiveSnapshotNow(await host.gatherArchive(deps, new Set(['old'])))
  const policy = planArchiveTier(snapshot, { olderThanMs: 24 * H, paneIds: new Set(['old']) })
  expect(policy.keeping.some(p => p.paneId === 'old')).toBe(true)
  expect(policy.promote.some(p => p.paneId === 'old')).toBe(false)
  await host.runArchiveTierPass(deps)
  expect(fleet.get('old')!.archived!.archivedTierAt).toBeUndefined()
})

it('335 verifier: main lead succession clears an earlier Archived stamp', async () => {
  fleet.set('old', { paneId: 'old', tabId: 't-old', sessionId: 'pty-old', kind: 'claude', title: 'Only surviving lead', state: 'idle', idleMs: 72 * H, lead: true, archived: { at: NOW - 48 * H, reason: 'idle', archivedTierAt: NOW - H } })
  // The former main lead was closed/demoted. This is now the only project lead.
  const { planArchiveTier } = await import('./pane-archive')
  const snapshot = host.archiveSnapshotNow(await host.gatherArchive(deps, new Set(['old'])))
  const policy = planArchiveTier(snapshot, { olderThanMs: 24 * H, paneIds: new Set(['old']) })
  expect(policy.keeping.some(p => p.paneId === 'old')).toBe(true)
  expect(policy.promote.some(p => p.paneId === 'old')).toBe(false)
  await host.runArchiveTierPass(deps)
  expect(fleet.get('old')!.archived!.archivedTierAt).toBeUndefined()
})

describe('335 r2 · the tier pass re-judges tiered panes (F2) and reads the genuine work clock (F1)', () => {
  const tieredLead = (id: string, o: Partial<FakePane> = {}): FakePane => ({ paneId: id, tabId: `t-${id}`, sessionId: `pty-${id}`, kind: 'claude', title: id, state: 'idle', idleMs: 72 * H, lead: true, archived: { at: NOW - 48 * H, reason: 'idle', archivedTierAt: NOW - H }, ...o })
  it('a worker question or approval waiting on a tiered lead takes it back out; the pane stays asleep', async () => {
    fleet.set('main', { paneId: 'main', tabId: 't-main', sessionId: 'pty-main', kind: 'claude', title: 'Main', state: 'idle', idleMs: H, lead: true })
    fleet.set('asked', tieredLead('asked'))
    host.setNeedsYouSource((p) => (p.paneId === 'asked' ? 1 : 0))
    try {
      const r = await host.runArchiveTierPass(deps)
      expect(r.released).toBe(1)
      expect(fleet.get('asked')!.archived).toMatchObject({ reason: 'idle' })
      expect(fleet.get('asked')!.archived!.archivedTierAt).toBeUndefined()
    } finally { host.setNeedsYouSource(() => 0) }
  })
  it('a tiered pane nothing holds stays tiered on every later pass (no flapping), and the main lead is never tiered', async () => {
    fleet.set('main', { paneId: 'main', tabId: 't-main', sessionId: 'pty-main', kind: 'claude', title: 'Main', state: 'idle', idleMs: H, lead: true, lastWorkAt: NOW - H })
    // 645: a stale LEAD no longer stays tiered (leads are never hidden); a stale worker is the pane nothing holds.
    fleet.set('stale', tieredLead('stale', { lead: false }))
    for (let i = 0; i < 2; i++) expect(await host.runArchiveTierPass(deps)).toMatchObject({ released: 0 })
    expect(fleet.get('stale')!.archived!.archivedTierAt).toBe(NOW - H)
    expect(fleet.get('main')!.archived).toBeUndefined()
  })
  it('F1 through the host snapshot: a lead put to sleep recently never beats one that WORKED more recently', async () => {
    // A worked 26 h ago and slept at 25 h; B last worked 10 days ago but was put to sleep only 25 h ago too (same stamp),
    // and the GC snapshot lists both with lastAgentOutputAt = their archive stamp.
    // (this fleet mock lists an archived pane's clocks as NOW - idleMs, so idleMs plays the archive stamp)
    fleet.set('a', { ...tieredLead('a', { lastWorkAt: NOW - 26 * H, idleMs: 25 * H }), archived: { at: NOW - 25 * H, reason: 'idle' } })
    fleet.set('b', { ...tieredLead('b', { lastWorkAt: NOW - 240 * H, idleMs: 24.9 * H }), archived: { at: NOW - 24.9 * H, reason: 'idle' } })
    const { mainLeads } = await import('./pane-archive')
    const snap = host.archiveSnapshotNow(await host.gatherArchive(deps, new Set(['a', 'b'])))
    expect(snap.gc.panes.find((p) => p.paneId === 'b')!.lastAgentOutputAt).toBeGreaterThan(snap.gc.panes.find((p) => p.paneId === 'a')!.lastAgentOutputAt)
    expect(snap.signals.get('a')!.workedAt).toBe(NOW - 26 * H)
    expect(mainLeads(snap).get('proj')).toBe('a')
  })
})

// 335 r4: every lead is gathered as context, so the live main lead's work clock is seen (r3 gathered only the candidates,
// and the most recent STALE lead won "main" and stayed); the pick is published on the leaves (founder: never hidden).
describe('335 r4 · the main lead is picked from every lead, and published', () => {
  it('a live lead that worked an hour ago is main and setMainLeads names it; 645: the stale asleep lead sleeps but is not hidden', async () => {
    fleet.set('big', { paneId: 'big', tabId: 't-big', sessionId: 'pty-big', kind: 'claude', title: 'BigLead', state: 'idle', idleMs: H, lead: true, workEvidenceAt: NOW - H })
    fleet.set('old', { paneId: 'old', tabId: 't-old', sessionId: 'pty-old', kind: 'claude', title: 'V4', state: 'idle', idleMs: 50 * H, lead: true, lastWorkAt: NOW - 50 * H, archived: { at: NOW - 48 * H, reason: 'idle' } })
    vi.mocked(tabStore.setMainLeads).mockClear()
    await host.runArchiveTierPass(deps)
    // 335 r4 had it tiered ("unused leads archived", 5 Oct); the founder's 24 Oct and 17 Nov rulings reverse that (645).
    expect(fleet.get('old')!.archived).toMatchObject({ reason: 'idle' })
    expect(fleet.get('old')!.archived!.archivedTierAt).toBeUndefined()
    expect(vi.mocked(tabStore.setMainLeads).mock.calls.at(-1)?.[0]).toEqual(new Set(['big']))
  })

  it('335 r6 (R5-F4): a main lead the human archived by hand is not published as main on this or a later pass; the next lead is', async () => {
    fleet.set('big', { paneId: 'big', tabId: 't-big', sessionId: 'pty-big', kind: 'claude', title: 'BigLead', state: 'idle', idleMs: 3 * H, lead: true, lastWorkAt: NOW - 3 * H, archived: { at: NOW - 3 * H, reason: 'manual' } })
    fleet.set('next', { paneId: 'next', tabId: 't-next', sessionId: 'pty-next', kind: 'claude', title: 'V4', state: 'idle', idleMs: 5 * H, lead: true, lastWorkAt: NOW - 5 * H, archived: { at: NOW - 5 * H, reason: 'idle' } })
    for (let i = 0; i < 2; i++) {
      vi.mocked(tabStore.setMainLeads).mockClear()
      await host.runArchiveTierPass(deps)
      expect(vi.mocked(tabStore.setMainLeads).mock.calls.at(-1)?.[0]).toEqual(new Set(['next']))
    }
  })

  it('a pass with nothing to tier still names the main lead: the only lead, asleep 3 h (under the tier window), is flagged', async () => {
    fleet.set('big', { paneId: 'big', tabId: 't-big', sessionId: 'pty-big', kind: 'claude', title: 'BigLead', state: 'idle', idleMs: 3 * H, lead: true, lastWorkAt: NOW - 3 * H, archived: { at: NOW - 3 * H, reason: 'idle' } })
    vi.mocked(tabStore.setMainLeads).mockClear()
    await host.runArchiveTierPass(deps)
    expect(fleet.get('big')!.archived!.archivedTierAt).toBeUndefined()
    expect(vi.mocked(tabStore.setMainLeads).mock.calls.at(-1)?.[0]).toEqual(new Set(['big']))
  })
})

// 344: only the explicit human Sleep may opt into a recent process snapshot.
it.each(['human', 'agent'] as const)('334b process fallback authorization for %s', async rules => {
  add({ paneId: 'sleep-334b' })
  const readProcessRows = vi.fn(async () => processRows())
  await host.archivePanes(['sleep-334b'], rules, null, { ...deps, readProcessRows })
  expect(readProcessRows).toHaveBeenCalledWith({ humanSleep: rules === 'human' })
})

it('334b background gathers do not request a stale process fallback', async () => {
  const readProcessRows = vi.fn(async () => processRows())
  await host.gatherArchive({ ...deps, readProcessRows })
  expect(readProcessRows).toHaveBeenCalledWith({})
})

describe('472 process evidence fallback', () => {
  it('archives a stale pane without a runtime when its transcript proves no schedule', async () => {
    add({ paneId: 'gone', state: 'gone', missingRuntime: true })
    const g = await host.gatherArchive(deps)
    expect(host.checkAndArchiveNow(g, 'gone', 2 * H, 'policy', 'suspend').outcome).toBe('archived')
    expect(processWarnings).toHaveBeenCalledWith(expect.stringMatching(/pane=gone session=pty-\d+ pid=none error=PTY runtime missing/))
  })

  it('uses negative transcript evidence after ps fails, but keeps cron, loop and unreadable transcripts', async () => {
    for (const paneId of ['idle', 'cron', 'loop', 'unknown']) add({ paneId })
    schedules.set('cron', { active: true, evidence: ['CronCreate job c1 not deleted'] })
    schedules.set('loop', { active: true, evidence: ['/loop mode since 07:00'] })
    schedules.set('unknown', { active: true, unreadable: true, evidence: ['transcript unreadable'] })
    const g = await host.gatherArchive({ ...deps, readProcessRows: async () => { throw new Error('ps EACCES') } })
    expect(host.checkAndArchiveNow(g, 'idle', 2 * H, 'policy', 'suspend').outcome).toBe('archived')
    expect(processWarnings).toHaveBeenCalledWith(expect.stringMatching(/pane=idle session=pty-\d+ pid=\d+ error=ps EACCES/))
    for (const id of ['cron', 'loop', 'unknown']) {
      expect(host.checkAndArchiveNow(g, id, 2 * H, 'policy', 'suspend')).toMatchObject({ outcome: 'skipped', keeps: [expect.objectContaining({ code: 'monitor-or-loop' })] })
    }
  })
})

it('640: no terminal is no process: a missing runtime alone keeps nothing (616 C), an active or unreadable schedule still keeps', async () => {
  for (const paneId of ['nt-plain', 'nt-unproven', 'nt-cron', 'nt-unknown']) add({ paneId, state: 'gone', missingRuntime: true })
  // Readable and empty, but not marked safe for the process fallback: before 640 the missing runtime alone kept it for good.
  schedules.set('nt-unproven', { active: false, evidence: [] })
  schedules.set('nt-cron', { active: true, evidence: ['CronCreate job c1 not deleted'] })
  schedules.set('nt-unknown', { active: true, unreadable: true, evidence: ['transcript unreadable'] })
  const g = await host.gatherArchive(deps)
  expect(host.checkAndArchiveNow(g, 'nt-plain', 2 * H, 'policy', 'suspend').outcome).toBe('archived')
  expect(host.checkAndArchiveNow(g, 'nt-unproven', 2 * H, 'policy', 'suspend').outcome).toBe('archived')
  for (const id of ['nt-cron', 'nt-unknown']) {
    expect(host.checkAndArchiveNow(g, id, 2 * H, 'policy', 'suspend')).toMatchObject({ outcome: 'skipped', keeps: [expect.objectContaining({ code: 'monitor-or-loop' })] })
  }
})

it('472 a real hung process read times out, retries once, then permits transcript fallback', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { ProcessSnapshotReader } = await import('./process-snapshot')
  const run = promisify(execFile)
  const read = vi.fn(async (): Promise<import('./process-snapshot').SnapshotRow[]> => {
    await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 50, killSignal: 'SIGKILL' })
    throw new Error('hung child unexpectedly exited')
  })
  const reader = new ProcessSnapshotReader(read)
  add({ paneId: 'idle' })
  add({ paneId: 'cron' })
  schedules.set('cron', { active: true, evidence: ['CronCreate job c1 not deleted'] })
  const g = await host.gatherArchive({ ...deps, readProcessRows: async () => (await reader.get()).rows })
  expect(read).toHaveBeenCalledTimes(2)
  expect(g.processes).toHaveProperty('error')
  expect(host.checkAndArchiveNow(g, 'idle', 2 * H, 'policy', 'suspend').outcome).toBe('archived')
  expect(host.checkAndArchiveNow(g, 'cron', 2 * H, 'policy', 'suspend').outcome).toBe('skipped')
})

it('488 diagnoses unchanged missing-runtime evidence once across sweeps, then again on a state change', async () => {
  add({ paneId: '488-warning', missingRuntime: true })
  for (let n = 0; n < 3; n++) host.archiveSnapshotNow(await host.gatherArchive(deps))
  expect(processWarnings).toHaveBeenCalledTimes(1)
  schedules.set('488-warning', { active: true, evidence: ['new cron job'] })
  host.archiveSnapshotNow(await host.gatherArchive(deps))
  expect(processWarnings).toHaveBeenCalledTimes(2)
})

// 516 item 2: "evidence not gathered" was the 30 min gather floor (17 of 17 such panes on 27 Oct were active ≤ 20 min), and
// an unreadable transcript on a live pane kept it for good. The first is labelled for what it is; the second is a retry.
describe('516 · monitor evidence: not checked vs. not readable', () => {
  beforeEach(() => host.__resetScheduleFailuresForTest())
  const unreadable: ScheduleEvidence = { active: true, unreadable: true, evidence: ['transcript unreadable (EACCES); cannot prove no schedule'] }
  const monitorKeep = async (id: string) => (await host.evaluatePanes([id], 'agent', null, deps))[0].keeps.find((k) => k.code === 'monitor-or-loop')

  it('a pane active 10 min ago is "not checked", with why, not "evidence not gathered"', async () => {
    add({ paneId: 'busy', idleMs: 10 * 60_000 })
    const preview = await host.previewArchive({}, deps)
    const keep = preview.keeping.find((k) => k.paneId === 'busy')!.keeps.find((k) => k.code === 'monitor-or-loop')
    expect(keep?.detail).toBe('monitor/loop not checked: active in the last 30m (transcripts are read once a pane is idle that long)')
  })

  it('an unreadable transcript keeps a live pane for two reads, then three reads over 10 min decide on its process tree', async () => {
    add({ paneId: 'u' })
    schedules.set('u', unreadable)
    const start = NOW
    try {
      expect(await monitorKeep('u')).toBeDefined()
      NOW = start + 5 * 60_000
      expect(await monitorKeep('u')).toBeDefined()
      NOW = start + 10 * 60_000
      expect(await monitorKeep('u')).toBeUndefined()
    } finally { NOW = start }
  })

  it('three quick reads (a dry run spammed) are not enough: the span counts too', async () => {
    add({ paneId: 'u' })
    schedules.set('u', unreadable)
    for (let i = 0; i < 5; i++) expect(await monitorKeep('u')).toBeDefined()
  })

  it('a live child process still keeps it after the fallback', async () => {
    add({ paneId: 'u', children: ['sleep 600'] })
    schedules.set('u', unreadable)
    const start = NOW
    try {
      for (const m of [0, 5, 10, 15]) { NOW = start + m * 60_000; expect(await monitorKeep('u')).toBeDefined() }
    } finally { NOW = start }
  })

  it('a readable read in between starts the count again', async () => {
    add({ paneId: 'u' })
    const start = NOW
    try {
      schedules.set('u', unreadable)
      await monitorKeep('u'); NOW = start + 5 * 60_000; await monitorKeep('u')
      schedules.set('u', { active: false, evidence: [], processFallbackSafe: true }); NOW = start + 6 * 60_000
      expect(await monitorKeep('u')).toBeUndefined()
      schedules.set('u', unreadable); NOW = start + 11 * 60_000
      expect(await monitorKeep('u')).toBeDefined()
    } finally { NOW = start }
  })
})

// 516 item 4: when the budget is full and a spawn waits, the sweep sleeps the LEAST VALUABLE idle panes (keep-score order,
// soft keeps only under the budget's own rules), never a hard-kept one, and says so once, without a sound, with Undo.
describe('516 · budget-driven sleep: keep-score order and a notice with Undo', () => {
  beforeEach(() => host.__resetRefusedForTest())

  it('of two idle panes offered in LRU order, the lower keep-score sleeps first', async () => {
    const lead = add({ paneId: 'lead', lead: true })
    const plain = add({ paneId: 'plain' })
    const r = await host.archiveForSuspensionSweep([lead.sessionId, plain.sessionId], { floorMs: 30 * 60_000, want: 1, demand: 'spawn', reclaim: true }, deps)
    expect(r.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['plain'])
  })

  it('a queued spawn is admitted without touching a hard-kept pane', async () => {
    const busy = add({ paneId: 'busy', state: 'working' })
    const draft = add({ paneId: 'draft', lastHumanInputAt: NOW - 60_000, idleMs: 2 * H })
    const loop = add({ paneId: 'loop', children: ['sleep 600'] })
    const free = add({ paneId: 'free' })
    const r = await host.archiveForSuspensionSweep([busy, draft, loop, free].map((p) => p.sessionId), { floorMs: 30 * 60_000, want: 1, demand: 'spawn', reclaim: true }, deps)
    expect(r.archived).toBe(1)
    expect([...fleet.values()].filter((p) => p.archived).map((p) => p.paneId)).toEqual(['free'])
  })

  it('one notice per sweep names what slept and carries Undo; Undo wakes them', async () => {
    const a = add({ paneId: 'a' }), b = add({ paneId: 'b' })
    await host.archiveForSuspensionSweep([a.sessionId, b.sessionId], { floorMs: 30 * 60_000, want: 2, demand: 'spawn', reclaim: true }, deps)
    const notice = toasts.filter((t) => t.title.startsWith('Slept'))
    expect(notice).toHaveLength(1)
    expect(notice[0]).toMatchObject({ title: 'Slept 2 idle agents to make room', silent: true, nativeFallback: false })
    expect((notice[0] as { quiet?: boolean }).quiet).toBeUndefined() // r2: a quiet notice is never shown
    const undo = (notice[0] as { actions?: Array<{ label: string; action: string }> }).actions?.find((x) => x.label === 'Undo')
    expect(undo?.action).toMatch(/^archive-sweep-undo:/)
    expect(host.undoSweep(undo!.action.slice('archive-sweep-undo:'.length))).toBe(2)
    expect(fleet.get('a')!.archived).toBeUndefined()
    expect(fleet.get('b')!.archived).toBeUndefined()
  })

  it('a sweep that sleeps nothing says nothing', async () => {
    const busy = add({ paneId: 'busy', state: 'working' })
    await host.archiveForSuspensionSweep([busy.sessionId], { floorMs: 30 * 60_000, want: 1, demand: 'spawn', reclaim: true }, deps)
    expect(toasts.filter((t) => t.title.startsWith('Slept'))).toHaveLength(0)
  })
})

describe('516 B · the report a turn ended on reaches the signals', () => {
  it('DELIVERED is `delivered`; NOT DELIVERED is a final report that still waits on something', async () => {
    add({ paneId: 'd' })
    add({ paneId: 'n' })
    const g = await host.gatherArchive({ ...deps, lastMessageReport: async (p) => (p.paneId === 'd' ? 'delivered' : 'not-delivered') })
    const s = host.archiveSnapshotNow(g)
    expect(s.signals.get('d')).toMatchObject({ finalReport: true, delivered: true })
    expect(s.signals.get('n')).toMatchObject({ finalReport: true, delivered: false })
  })
})

describe('653 · critical memory: idle panes on screen may sleep (BirdBite, 18 Nov 04:45Z)', () => {
  const CRIT = 'kernel memory pressure is critical'
  const MIN = 60_000
  afterEach(() => { host.setDecisionSource?.(null); focusedSession = null })

  /** The BirdBite tab on screen (its lead, three idle workers, a carded one, one typed in a minute ago, the one the human
   *  is in) and the two off-screen panes the 04:45Z log shows refused (keep-alive, working). */
  function birdbite() {
    const off = [
      add({ paneId: 'off-alive', idleMs: 40 * MIN, keepAlive: { reason: 'watching a deploy', at: NOW - H, by: 'agent' } }),
      add({ paneId: 'off-busy', state: 'working', idleMs: 0 }),
    ]
    const shown = [
      add({ paneId: 'bb-lead', lead: true, visible: true, idleMs: 20 * MIN }),
      add({ paneId: 'bb-w1', visible: true, idleMs: 20 * MIN }),
      add({ paneId: 'bb-w2', visible: true, idleMs: 25 * MIN }),
      add({ paneId: 'bb-w3', visible: true, idleMs: 30 * MIN }),
      add({ paneId: 'bb-carded', visible: true, idleMs: 30 * MIN }),
      add({ paneId: 'bb-typed', visible: true, idleMs: 20 * MIN, lastHumanInputAt: NOW - MIN }),
      add({ paneId: 'bb-focused', visible: true, idleMs: 45 * MIN }),
    ]
    host.setDecisionSource?.(() => new Set(['bb-carded']))
    focusedSession = fleet.get('bb-focused')!.sessionId
    host.__resetRefusedForTest()
    // The picker's order: off screen first, then on screen, the focused pane last.
    return [...off, ...shown].map((p) => p.sessionId)
  }
  const archivedOrder = () => vi.mocked(tabStore.archiveLeaf).mock.calls.map((c) => c[1])

  it('plain red: nothing on screen sleeps (the 18 Nov refusal); critical: the idle workers do, the focused pane last', async () => {
    const offer = birdbite()
    const red = await host.archiveForSuspensionSweep(offer, { floorMs: 5 * MIN, want: 8, reclaim: true, memoryRed: true }, deps)
    expect(red.archived).toBe(0)
    expect(red.kept.find((k) => k.paneId === 'bb-w1')?.keeps?.map((k) => k.code)).toContain('visible')

    archiveLog.mockClear()
    vi.mocked(tabStore.archiveLeaf).mockClear()
    host.__resetRefusedForTest()
    const crit = await host.archiveForSuspensionSweep(offer, { floorMs: 5 * MIN, want: 8, reclaim: true, memoryRed: true, memoryCritical: CRIT }, deps)
    expect(crit.archived).toBe(4)
    expect(archivedOrder().slice(0, 3).sort()).toEqual(['bb-w1', 'bb-w2', 'bb-w3'])
    expect(archivedOrder()[3]).toBe('bb-focused')
    // Asleep, in place: the mutation is told it is the critical rule (it re-reads memory there).
    expect(tabStore.archiveLeaf).toHaveBeenCalledWith('t-bb-w1', 'bb-w1', 'suspend', false, { memoryCritical: true })
    // Never: the lead, the carded pane, the one typed in a minute ago, and the off-screen keeps.
    const keptBy = Object.fromEntries(crit.kept.map((k) => [k.paneId, k.keeps?.map((x) => x.code) ?? [k.detail]]))
    expect(keptBy['bb-lead']).toEqual(['lead'])
    expect(keptBy['bb-carded']).toEqual(['needs-you'])
    expect(keptBy['bb-typed']).toEqual(expect.arrayContaining(['recent-human-input']))
    expect(keptBy['off-alive']).toContain('keep-alive')
    expect(keptBy['off-busy']).toContain('live-state')
    for (const id of ['bb-lead', 'bb-carded', 'bb-typed', 'off-alive', 'off-busy']) expect(fleet.get(id)!.archived, id).toBeUndefined()
  })

  it('each sleep is logged with its reason: the rules, what was set aside, and why the pass ran', async () => {
    const offer = birdbite()
    archiveLog.mockClear()
    processInfo.mockClear()
    await host.archiveForSuspensionSweep(offer, { floorMs: 5 * MIN, want: 1, reclaim: true, memoryRed: true, memoryCritical: CRIT }, deps)
    const events = archiveLog.mock.calls.map((c) => c[0][0]).filter((e) => e.event === 'archive')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ source: 'budget', rules: 'memory', reason: 'suspend', why: `critical memory: ${CRIT}` })
    expect(events[0].yielded).toEqual(expect.arrayContaining(['visible']))
    const line = processInfo.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith(`[archive] ${events[0].paneId}`))
    expect(line).toContain('(memory rules)')
    expect(line).toContain('set aside: ')
    expect(line).toContain('on screen: asleep in place, wakes on a click, a key or a message')
    expect(line).toContain(`why: critical memory: ${CRIT}`)
  })

  it('a slot waiter or a human ask never takes the screen, critical or not', async () => {
    const offer = birdbite()
    for (const demand of ['spawn', 'queued', 'human'] as const) {
      host.__resetRefusedForTest()
      const r = await host.archiveForSuspensionSweep(offer, { floorMs: 5 * MIN, want: 8, demand, reclaim: true, memoryRed: true, memoryCritical: CRIT }, deps)
      expect(r.archived, demand).toBe(0)
    }
  })

  it('r2 (review): an idle lead and a carded pane OFF screen stay awake at critical memory; 724: at plain red it stays too', async () => {
    const lead = add({ paneId: 'off-lead', lead: true, idleMs: 40 * MIN })
    const carded = add({ paneId: 'off-carded', idleMs: 40 * MIN })
    host.setDecisionSource?.(() => new Set(['off-carded']))
    host.__resetRefusedForTest()
    const crit = await host.archiveForSuspensionSweep([lead.sessionId, carded.sessionId], { floorMs: 5 * MIN, want: 2, reclaim: true, memoryRed: true, memoryCritical: CRIT }, deps)
    expect(crit.archived).toBe(0)
    expect(Object.fromEntries(crit.kept.map((k) => [k.paneId, k.keeps?.map((x) => x.code)]))).toEqual({ 'off-lead': ['lead'], 'off-carded': ['needs-you'] })
    host.__resetRefusedForTest()
    const red = await host.archiveForSuspensionSweep([lead.sessionId], { floorMs: 5 * MIN, want: 1, reclaim: true, memoryRed: true }, deps)
    expect(red.archived).toBe(0)
  })

  it('cards unreadable: nothing on screen sleeps (no pane can be shown card-free)', async () => {
    const offer = birdbite()
    host.setDecisionSource?.(() => { throw new Error('judge store locked') })
    const r = await host.archiveForSuspensionSweep(offer, { floorMs: 5 * MIN, want: 8, reclaim: true, memoryRed: true, memoryCritical: CRIT }, deps)
    expect(r.archived).toBe(0)
  })
})

describe('L1 r2 · idleShadowPolicyKeeps: the archive policy judged under each idle clock, acting on nothing (review r1 item 2)', () => {
  const MIN = 60_000
  it('a monitor is kept by monitor-or-loop on the new clock; a genuinely idle pane has no keep; the old clock reads both as recent', async () => {
    archiveLog.mockClear() // earlier suites' archives are on the same mock
    const monitor = add({ paneId: 'monitor', idleMs: 3 * H, children: ['tail -f deploy.log'] })
    const idle = add({ paneId: 'idle', idleMs: 3 * H })
    add({ paneId: 'fresh', idleMs: 5 * MIN }) // the project's last-used pane, outside the shadow
    const clocks = new Map([
      [monitor.sessionId, { legacy: NOW - MIN, work: NOW - 3 * H }],
      [idle.sessionId, { legacy: NOW - MIN, work: NOW - 3 * H }],
      ['pty-gone', { legacy: NOW - MIN, work: NOW - 3 * H }],
    ])
    const r = await host.idleShadowPolicyKeeps(clocks, 20 * MIN, deps)
    expect(r.get(monitor.sessionId)?.work).toContain('monitor-or-loop')
    expect(r.get(idle.sessionId)?.work).toEqual([])
    expect(r.get(idle.sessionId)?.legacy).toContain('recent-activity')
    expect(r.get('pty-gone')).toBeNull() // no pane: not judged, never "nothing keeps it"
    expect(tabStore.archiveLeaf).not.toHaveBeenCalled()
    expect(archiveLog).not.toHaveBeenCalled()
  })

  it('a failed gather judges nobody', async () => {
    const idle = add({ paneId: 'idle', idleMs: 3 * H })
    const r = await host.idleShadowPolicyKeeps(new Map([[idle.sessionId, { legacy: NOW - MIN, work: NOW - 3 * H }]]), 20 * MIN, { ...deps, gatherGc: async () => { throw new Error('gc down') } })
    expect(r.get(idle.sessionId)).toBeNull()
  })
})
