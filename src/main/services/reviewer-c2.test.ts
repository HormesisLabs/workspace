import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { pickSuspensionCandidates, suspensionFloorMs, type SuspensionRow } from './agent-suspension'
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

const inboxCounts = new Map<string,number>()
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
    inboxPending: (id:string) => inboxCounts.get(id) ?? 0,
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


const MIN = 60_000
const prefs = {liveAgentBudget:1,idleSuspendMinutes:20}
afterEach(() => {
  host.setDecisionSource(null)
  host.setNeedsYouSource(() => 0)
  inboxCounts.clear()
})

describe.each(['spawn','queued'] as const)('669c C2 %s slot demand', demand => {
  async function sweep(p: FakePane, overrides: Partial<SuspensionRow> = {}) {
    const row: SuspensionRow = {sessionId:p.sessionId,kind:p.kind, visible:p.visible ?? false,busy:p.state==='working',
      lastVisibleAt:0,lastOutputAt:NOW-p.idleMs,lastHumanInputAt:p.lastHumanInputAt ?? 0,
      obligations:p.obligationOwner ? ['open-obligation'] : [],suspended:false,resumable:true,...overrides}
    const offered=pickSuspensionCandidates([row],prefs,NOW,1,demand)
    if (!offered.length) return {offered,archived:0}
    const pass=await host.archiveForSuspensionSweep(offered,{floorMs:suspensionFloorMs(prefs,demand),reclaim:true,want:1,demand},deps)
    return {offered,archived:pass.archived}
  }
  it.each(['pending judge card','open question for this pane','parked incoming message'] as const)('keeps a pane idle 6 minutes with a %s',async reason=>{
    const p=add({paneId:'reviewer',idleMs:6*MIN})
    if(reason==='pending judge card') host.setDecisionSource(()=>new Set([p.paneId]))
    if(reason==='open question for this pane') host.setNeedsYouSource(x=>x.paneId===p.paneId?1:0)
    if(reason==='parked incoming message') inboxCounts.set(p.sessionId,1)
    const result=await sweep(p)
    expect(result.archived,reason+' '+JSON.stringify(result)).toBe(0)
    expect(p.archived).toBeUndefined()
  })
  it.each([['under five',5*MIN-1,0,0],['at five',5*MIN,0,1],
    ['key within ten',6*MIN,NOW-10*MIN+1,0],['key at ten',6*MIN,NOW-10*MIN,1]] as const)('%s',async(_label,idleMs,lastHumanInputAt,expected)=>{
    const p=add({paneId:'ordinary',idleMs,lastHumanInputAt})
    expect((await sweep(p)).archived).toBe(expected)
  })
  it.each(['visible','working','owed','unknown obligations','keep alive'])('keeps %s',async reason=>{
    const p=add({paneId:'ordinary',idleMs:6*MIN, visible:reason==='visible',state:reason==='working'?'working':'idle',
      obligationOwner:reason==='owed', ...(reason==='keep alive'? {keepAlive:{reason:'human',at:NOW,by:'human'}}:{})})
    expect((await sweep(p,reason==='unknown obligations'?{obligations:undefined}:{})).archived).toBe(0)
  })
})
