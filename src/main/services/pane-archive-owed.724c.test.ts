import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ScheduleEvidence } from './pane-archive-signals'
import { trackTempDir } from '../test-support/temp-dirs'

// 724c: scenario U of the founder.354 by-hand checks (tmp/next191/release354/hand-checks/out-U), on the LIVE snapshot
// path: the real interaction gather (`gatherGc`), the real live snapshot (`liveGcSnapshotNow`), the real archive snapshot
// (`archiveSnapshotNow`) and the real budget sweep (`archiveForSuspensionSweep`, the pass that slept l1 at 20:56:29Z:
// "slept by budget (policy rules)"). Only the stores are fakes: the tab tree, the PTYs, and the interaction store, which
// hands back the two records exactly as the rig's workspace.db held them (delegation aaeec1dc and w1's automatic reply).

const userData = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-724c-')))
const M = 60_000
let NOW = Date.now()

interface FakePane {
  paneId: string; tabId: string; sessionId: string; title: string; idleMs: number
  lead?: boolean; spawnedByPaneId?: string
  archived?: { at: number; reason: string }
}
const fleet = new Map<string, FakePane>()
const live = () => [...fleet.values()].filter((p) => !p.archived)
type Stored = Record<string, unknown> & { id: string; at: number }
let stored: Stored[] = []

vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./pane-archive-log', () => ({ appendArchiveEvents: () => {} }))
vi.mock('./toast', () => ({ pushToast: () => {}, permissionCardOpen: () => false }))
vi.mock('./settings', () => ({ getArchivePrefsSync: () => ({ autoArchive: true, archiveIdleMinutes: 120, archiveTierHours: 24 }) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    // The live snapshot's reads (`liveGcSnapshotNow`).
    getAgentStates: () => Object.fromEntries(live().map((p) => [p.sessionId, 'idle'])),
    getSuspensionSnapshot: () => live().map((p) => ({ sessionId: p.sessionId, kind: 'claude', visible: false, suspended: false, busy: false, lastVisibleAt: 0, lastOutputAt: NOW - p.idleMs })),
    listSessions: () => live().map((p) => ({ id: p.sessionId, lastOutputAt: NOW - p.idleMs, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: 0, lastHumanActedAt: 0 })),
    hungReleased: () => false,
    capacityStopOf: () => null,
    activityAt: (sid: string) => { const p = live().find((x) => x.sessionId === sid); return p ? NOW - p.idleMs : undefined },
    composerDraft: () => false,
    // The archive host's reads.
    getPtyUsage: () => ({ used: live().length, max: 10, level: 'ok' }),
    getSessionRuntime: (sid: string) => { const p = live().find((x) => x.sessionId === sid); return p ? { kind: 'claude', pid: Number(sid.replace(/\D/g, '')) || 1, visible: false, lastVisibleAt: 0, lastOutputAt: NOW - p.idleMs, lastAgentOutputAt: NOW - p.idleMs, lastHumanInputAt: 0, lastWorkEvidenceAt: 0, activityAt: NOW - p.idleMs } : null },
    setPtyHoldingSummary: () => {},
    setPtyPressureListener: () => {},
    inboxPending: () => 0,
    budgetHold: () => null,
    lastHumanInputAnyAt: () => 0,
  },
}))
vi.mock('./tab-store', () => {
  const row = (p: FakePane) => ({
    tabId: p.tabId, paneId: p.paneId, sessionId: p.sessionId, kind: 'claude', claudeSessionId: `conv-${p.paneId}`, codexSessionId: null,
    displayName: p.title, title: p.title, group: p.lead ? 'Lead' : 'Testing', spawnedByPaneId: p.spawnedByPaneId, domainId: 'proj', cwd: `/rig/${p.paneId}`,
  })
  return {
    tabStore: {
      listActiveAgentPanes: () => live().map(row),
      listArchivedAgentPanes: () => [...fleet.values()].filter((p) => p.archived).map((p) => ({ ...row(p), archived: true, archivedAt: p.archived!.at, archiveReason: p.archived!.reason })),
      findPaneById: (id: string) => { const p = fleet.get(id); return p ? { tabId: p.tabId, leaf: { id, paneKind: 'claude', cwd: `/rig/${id}`, sessionId: p.sessionId, claudeSessionId: `conv-${id}`, spawnedByPaneId: p.spawnedByPaneId, ...(p.archived ? { archived: p.archived } : {}) } } : null },
      findPaneBySessionId: (sid: string) => { const p = [...fleet.values()].find((x) => x.sessionId === sid); return p ? { tabId: p.tabId, leaf: { id: p.paneId } } : null },
      get: (tabId: string) => ({ id: tabId, cwd: '/rig', group: [...fleet.values()].find((p) => p.tabId === tabId)?.lead ? 'Lead' : 'Testing' }),
      getLandingTabs: () => ({ focusedTabId: 't-focus', projectActiveTabIds: new Set<string>() }),
      archiveLeaf: vi.fn((_tabId: string, paneId: string, reason: string) => { fleet.get(paneId)!.archived = { at: NOW, reason }; return { ok: true } }),
      wokeAt: () => undefined,
      listLiveShellPanes: () => [],
      listArchivedPanes: () => [],
      focusedPaneSessionId: () => null,
    },
  }
})
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => stored, historySince: async (since: number) => stored.filter((i) => i.at >= since) }) }))
vi.mock('./agent-graph/runner', async (orig) => ({ ...(await orig<typeof import('./agent-graph/runner')>()), restoreRunHistory: async () => {}, getRunStatus: () => [], graphNodeFacts: () => null }))
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: () => ({ ledger: { snapshot: () => ({ assignments: [], obligations: [] }) } }) }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('./pane-own-edits', () => ({ ownEditsOf: async () => ({ kind: 'clean' }), repoDirtRead: () => ({ at: Date.now(), value: Promise.resolve('not-repo') }), trackedDirt: () => 'not-repo', clearOwnEditsCache: () => {} }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ projectsDirFor: () => '/rig/projects', profileForClaudeSession: () => null }) }))
vi.mock('./claude-discovery', () => ({ findResumableSessionFromCwd: async (_cwd: string, id: string) => join(userData, `${id}.jsonl`) }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: () => null }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: async () => null }))
vi.mock('./pane-archive-signals', async (orig) => ({
  ...(await orig<typeof import('./pane-archive-signals')>()),
  finalReportKind: () => null,
  readProcessRows: async () => [],
  TranscriptScheduleReader: class { async evidenceFor() { return { active: false, evidence: [] } } },
}))

const host = await import('./pane-archive-host')
const { gatherGc } = await import('./agent-gc-host')

/** The ps table: each live pane's shell and its claude. */
const processRows = () => live().flatMap((p, n) => { const shell = Number(p.sessionId.replace(/\D/g, '')) || 1; return [{ pid: shell, ppid: 1, comm: '-zsh', command: '-zsh' }, { pid: 60_000 + n, ppid: shell, comm: 'claude', command: 'claude' }] })
const deps: import('./pane-archive-host').ArchiveHostDeps = {
  gatherGc, // REAL: the interaction store read and its mapping into the snapshot
  readProcessRows: async () => processRows(),
  scheduleEvidence: async (): Promise<ScheduleEvidence> => ({ active: false, evidence: [], processFallbackSafe: true }),
  lastMessageReport: async () => null,
  now: () => NOW,
}

const ids = { l1: '3e07b69b-e85b-4e08-9eca-c92fe5ce8f64', l2: 'e2840db7-7672-4fe2-8f91-df60a5fdc7f4', w1: '2bdf4427-9625-4971-9a64-ff997da21d12' }
const endpoint = (p: FakePane) => ({ sessionId: p.sessionId, paneId: p.paneId, tabId: p.tabId, projectId: 'proj', title: p.title, cwd: `/rig/${p.paneId}` })

/** Scenario U at the sweep that slept l1: l1 and l2 idle 31 min, w1 put to sleep by the human 29 min ago. */
function scenarioU(replyText: string | null, over: { closed?: boolean } = {}) {
  NOW = Date.now()
  fleet.clear()
  const l1: FakePane = { paneId: ids.l1, tabId: 't-l1', sessionId: 'pty-101', title: 'soak U l1', idleMs: 31 * M, lead: true }
  const l2: FakePane = { paneId: ids.l2, tabId: 't-l2', sessionId: 'pty-102', title: 'soak U l2', idleMs: 31 * M, lead: true }
  const w1: FakePane = { paneId: ids.w1, tabId: 't-w1', sessionId: 'pty-103', title: 'soak U w1', idleMs: 30 * M, spawnedByPaneId: ids.l1, archived: { at: NOW - 29 * M, reason: 'manual' } }
  for (const p of [l1, l2, w1]) fleet.set(p.paneId, p)
  for (const p of [l1, l2, w1]) writeFileSync(join(userData, `conv-${p.paneId}.jsonl`), '{}\n') // each conversation is on disk: resumable
  const sent = NOW - 31 * M
  // As stored (workspace.db seq 11 and 15), times moved to now.
  stored = [{
    source: endpoint(l1), target: endpoint(w1), kind: 'delegation', id: 'aaeec1dc-fabd-4dce-ad78-cb3b57e88500', at: sent, updatedAt: sent + 1108, status: 'delivered', truncated: false, taskId: 'T-460ZV3',
    text: 'This is a budget test hand-off from l1. It is NOT finished: you will get the rest later. For now reply with exactly: ACK w1, waiting. Do not write any line that starts with DELIVERED, NOT DELIVERED, DONE or VERDICT, and do not report the task finished.',
    confirmation: 'transcript', delivery: { mode: 'turn-start', at: sent + 1108 }, reported: { at: sent + 2396, line: replyText ?? '' },
    ...(over.closed ? { closed: { at: sent + 3000, by: 'delivered', evidence: 'turn: DELIVERED' } } : {}),
  }]
  if (replyText !== null) stored.push({
    source: endpoint(w1), target: endpoint(l1), kind: 'reply', replyTo: 'aaeec1dc-fabd-4dce-ad78-cb3b57e88500', automaticReply: true,
    text: replyText, id: 'e02f2d31-69e3-4df4-b6a5-0ff6d488668a', at: sent + 2399, updatedAt: sent + 3408, status: 'delivered', truncated: false, confirmation: 'hook',
  })
  return { l1, l2, w1 }
}

const sweep = (u: ReturnType<typeof scenarioU>) => host.archiveForSuspensionSweep([u.l1.sessionId, u.l2.sessionId], { floorMs: 30 * M, want: 2 }, deps)

beforeEach(() => { host.__resetRefusedForTest(); host.__resetArchivePlans() })

describe('724c · scenario U on the live snapshot path: a lead stays awake while its asleep worker still owes it an answer', () => {
  it('RED on 3049a6a34 (founder.354): w1 acknowledged ("ACK w1, waiting.") and was put to sleep; the 30 min sweep keeps l1, coordinating; l2 sleeps', async () => {
    const u = scenarioU('ACK w1, waiting.')
    const r = await sweep(u)
    expect(fleet.get(ids.l2)!.archived).toBeDefined()
    expect(fleet.get(ids.l1)!.archived).toBeUndefined()
    const kept = r.kept.find((k) => k.paneId === ids.l1)
    expect(kept?.keeps?.map((k) => k.detail).join('; ')).toMatch(/a lead that is coordinating \(soak U w1 owes it an answer to a hand-off\)/)
  })

  it('a NOT DELIVERED that is work in flight (434e) is no answer either: l1 is kept', async () => {
    const u = scenarioU('Step 1 is in.\nNOT DELIVERED T-460ZV3: waiting on the rest of the brief from l1')
    await sweep(u)
    expect(fleet.get(ids.l1)!.archived).toBeUndefined()
  })

  it('no reply at all: l1 is kept (724b r3, unchanged)', async () => {
    const u = scenarioU(null)
    await sweep(u)
    expect(fleet.get(ids.l1)!.archived).toBeUndefined()
  })

  it('control: an answer that ends the task reached l1 ("DELIVERED T-460ZV3: …"); with nothing else in flight it sleeps', async () => {
    const u = scenarioU('All done.\nDELIVERED T-460ZV3: the hand-off is finished')
    await sweep(u)
    expect(fleet.get(ids.l1)!.archived).toBeDefined()
  })

  it('control: an ACK and then the hand-off closed: l1 sleeps', async () => {
    const u = scenarioU('ACK w1, waiting.', { closed: true })
    await sweep(u)
    expect(fleet.get(ids.l1)!.archived).toBeDefined()
  })

  it('control: a reply with no answer line at all still reads as the answer (724b r3, unchanged): l1 sleeps', async () => {
    const u = scenarioU('Here is what I found: the config is fine.')
    await sweep(u)
    expect(fleet.get(ids.l1)!.archived).toBeDefined()
  })
})
