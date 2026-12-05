import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { GcPane, GcSnapshot } from './agent-gc'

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
  lastHumanInputAt?: number
  visible?: boolean
  archived?: { at: number; reason: string }
  keepAlive?: { reason: string; at: number; by: 'agent' | 'human' }
  /** Commands the agent runs (its children). */
  children?: string[]
  /** Commands the pane's shell runs beside the agent. */
  shellChildren?: string[]
  /** The agent process has exited; the shell is still there. */
  noAgent?: boolean
  obligationOwner?: boolean
}

const fleet = new Map<string, FakePane>()
const pty = { used: 0, max: 10 as number | null, level: 'ok' as 'ok' | 'high' | 'full' }
let holdingProvider: (() => string) | null = null
// r2 author: the copied fixture never reads it; this read keeps the typecheck (noUnusedLocals) clean.
export const __holdingProvider = (): (() => string) | null => holdingProvider
const toasts: Array<{ severity: string; title: string; detail?: string }> = []
let restoreArchived: string[] = []
let dirtySharedTree = false
/** How many panes share the dirty tree. 1 = the pane owns its dirt. */
let treeSharers = 1
const restoreReviews = new Map<string, unknown>()
let nextPty = 100

const livePanes = () => [...fleet.values()].filter((p) => !p.archived)
const syncPty = () => {
  pty.used = livePanes().length
  pty.level = !pty.max ? 'ok' : pty.used >= pty.max ? 'full' : pty.used >= Math.ceil(pty.max * 0.8) ? 'high' : 'ok'
}

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-pane-archive-host-test' } }))
vi.mock('fs', async (orig) => ({ ...(await orig<typeof import('fs')>()), appendFileSync: vi.fn(), mkdirSync: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: (t: { severity: string; title: string; detail?: string }) => toasts.push(t) }))
vi.mock('./settings', () => ({ getArchivePrefsSync: vi.fn(() => ({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 })) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    getPtyUsage: () => ({ ...pty }),
    getSessionRuntime: (id: string) => {
      const p = livePanes().find((x) => x.sessionId === id)
      return p ? { kind: p.kind, pid: Number(id.replace(/\D/g, '')) || 1, visible: !!p.visible, lastVisibleAt: 0, lastOutputAt: NOW - p.idleMs, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: p.lastHumanInputAt ?? 0 } : null
    },
    setPtyHoldingSummary: (fn: (() => string) | null) => { holdingProvider = fn },
    setPtyPressureListener: () => {},
  },
}))
vi.mock('./tab-store', () => {
  const asRow = (p: FakePane) => ({
    tabId: p.tabId, paneId: p.paneId, sessionId: p.sessionId, kind: p.kind, claudeSessionId: `conv-${p.paneId}`, codexSessionId: null,
    displayName: p.title, group: null, domainId: 'proj', cwd: '/proj', title: p.title, tabTitle: p.title, tabColorId: null, lastActivityMs: 0,
  })
  return {
    tabStore: {
      listActiveAgentPanes: () => livePanes().map(asRow),
      listArchivedAgentPanes: () => [...fleet.values()].filter((p) => p.archived).map((p) => ({ ...asRow(p), archived: true, archivedAt: p.archived!.at, archiveReason: p.archived!.reason })),
      findPaneById: (id: string) => { const p = fleet.get(id); return p ? { tabId: p.tabId, leaf: { id, paneKind: p.kind, keepAlive: p.keepAlive, sessionId: p.sessionId } } : null },
      findPaneBySessionId: (sid: string) => { const p = [...fleet.values()].find((x) => x.sessionId === sid); return p ? { tabId: p.tabId, leaf: { id: p.paneId, keepAlive: p.keepAlive } } : null },
      get: (tabId: string) => ({ id: tabId, cwd: '/proj' }),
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
    },
  }
})
vi.mock('./agent-gc-host', () => ({
  gatherGc: vi.fn(async () => ({ interactions: [] })),
  liveGcSnapshotNow: vi.fn((): GcSnapshot => ({
    now: NOW,
    panes: [...fleet.values()].map((p) => ({
      paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, kind: p.kind, title: p.title, projectId: 'proj', group: null,
      state: p.archived ? 'idle' : p.state, suspended: !!p.archived, archived: !!p.archived, visible: !!p.visible, pinned: false,
      conversationId: `conv-${p.paneId}`, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: p.lastHumanInputAt ?? 0, lastOutputAt: NOW - p.idleMs,
    })),
    runs: [],
    interactions: [],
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

const schedules = new Map<string, { active: boolean; evidence: string[] }>()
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
  scheduleEvidence: async (p) => schedules.get(p.paneId) ?? { active: false, evidence: [] },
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
  dirtySharedTree = false
  treeSharers = 1
  restoreReviews.clear()
  fleet.clear()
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
})


// ── 308 verifier probe (the agent) ─────────────────────────────────────────────
// The patched tab-store reclaimer (tab-store.ts:440-441) turns ANY explicit spawn — an agent's openClaudePane included —
// into enforceLiveAgentBudget(n, 'human'). That selects (a) suspensionFloorMs(prefs, 'human') = 60 s and (b) the
// archiver's second pass under `demand` rules. This probe feeds those exact parameters with a pane the founder typed
// into 10 min ago, idle 3 min, owing a review: before 308 an agent spawn reclaimed as background and could not take it.
describe('308 probe · an AGENT spawn reclaims under human demand', () => {
  it('pure picker: spawn (human) demand offers a pane idle 3 min that the founder typed in 10 min ago; background does not', async () => {
    const { pickSuspensionCandidates } = await import('./agent-suspension')
    const prefs = { liveAgentBudget: 1, idleSuspendMinutes: 0 }
    const rows = [{ sessionId: 's-lead', kind: 'claude' as const, visible: false, lastVisibleAt: NOW - 10 * 60_000, lastOutputAt: NOW - 3 * 60_000, lastHumanInputAt: NOW - 10 * 60_000, busy: false, suspended: false, resumable: true, obligations: ['open-obligation'] }]
    const spawnAsHuman = pickSuspensionCandidates(rows, prefs, NOW, 1, 'human')
    const asBackground = pickSuspensionCandidates(rows, prefs, NOW, 1, 'background')
    console.log('PROBE picker human=', JSON.stringify(spawnAsHuman), 'background=', JSON.stringify(asBackground))
    expect(asBackground).toEqual([])
    expect(spawnAsHuman).toEqual(['s-lead'])
  })

  it('archiver: the same pane is ARCHIVED under the parameters a spawn now gets, kept under the pre-308 background ones', async () => {
    const { suspensionFloorMs } = await import('./agent-suspension')
    host.__resetRefusedForTest()
    const lead = add({ paneId: 'founder-lead', idleMs: 3 * 60_000, lastHumanInputAt: NOW - 10 * 60_000, obligationOwner: true })
    const prefs = { liveAgentBudget: 60, idleSuspendMinutes: 0 }
    const bg = await host.archiveForSuspensionSweep([lead.sessionId], { floorMs: suspensionFloorMs(prefs, 'background'), want: 1, reclaim: true }, deps)
    console.log('PROBE background archived=', bg.archived, 'keeps=', JSON.stringify(bg.kept.map((k) => k.keeps?.map((c) => c.code))))
    expect(bg.archived).toBe(0)
    const spawn = await host.archiveForSuspensionSweep([lead.sessionId], { floorMs: suspensionFloorMs(prefs, 'human'), want: 1, demand: 'human' }, deps)
    console.log('PROBE spawn-as-human archived=', spawn.archived, 'floorMs=', suspensionFloorMs(prefs, 'human'))
    // 724 (founder, 28 Nov): a human's ask no longer sleeps a pane others are waiting on (it owes a review here); the
    // ask waits for an eligible idle worker instead. Before 724 this was 1.
    expect(spawn.archived).toBe(0)
    expect(fleet.get('founder-lead')!.archived).toBeUndefined()
    expect(spawn.kept.flatMap((k) => (k.keeps ?? []).map((c) => c.code))).toContain('waited-on')
  })
})

// ── 308 r2 (author): the same pane under the parameters a SPAWN gets now — kept ─────────────────────────────────────
// the agent's cases above stay as they are: they pin what a real HUMAN's ask does (191). A spawn reclaims under its own
// `spawn` demand: the 30 min floor, the background's reclaim rules (2 h human window; only waiting-on-others yields),
// no `demand` second pass. The founder's lead, idle 3 min, typed in 10 min ago, owing a review, is kept.
describe('308 r2 probe · an AGENT spawn reclaims under its own demand and keeps the founder\'s lead', () => {
  it('pure picker: spawn demand offers nothing', async () => {
    const { pickSuspensionCandidates } = await import('./agent-suspension')
    const prefs = { liveAgentBudget: 1, idleSuspendMinutes: 0 }
    const rows = [{ sessionId: 's-lead', kind: 'claude' as const, visible: false, lastVisibleAt: NOW - 10 * 60_000, lastOutputAt: NOW - 3 * 60_000, lastHumanInputAt: NOW - 10 * 60_000, busy: false, suspended: false, resumable: true, obligations: ['open-obligation'] }]
    expect(pickSuspensionCandidates(rows, prefs, NOW, 1, 'spawn')).toEqual([])
  })

  it('archiver: under the spawn parameters the lead is kept, not archived', async () => {
    const { suspensionFloorMs } = await import('./agent-suspension')
    host.__resetRefusedForTest()
    const lead = add({ paneId: 'founder-lead-r2', idleMs: 3 * 60_000, lastHumanInputAt: NOW - 10 * 60_000, obligationOwner: true })
    const prefs = { liveAgentBudget: 60, idleSuspendMinutes: 0 }
    const spawn = await host.archiveForSuspensionSweep([lead.sessionId], { floorMs: suspensionFloorMs(prefs, 'spawn'), want: 1, demand: 'spawn', reclaim: true }, deps)
    // 548: anything queued for a slot sleeps idle agents down to 10 min (it was 30); 669: 5 min. The lead (idle 3 min) is still kept.
    expect(suspensionFloorMs(prefs, 'spawn')).toBe(5 * 60_000)
    expect(spawn.archived).toBe(0)
    expect(fleet.get('founder-lead-r2')!.archived).toBeUndefined()
  })
})
