import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEATURES } from '../../shared/feature-flags'
import { trackTempDir } from '../test-support/temp-dirs'

/**
 * 558: the live-agent suspension sweep over the founder's fleet SHAPE (1 Nov: 1,386 agent panes, 52 live, 196 asleep,
 * 1,138 archived; his log reads `live=51–52 budget=60 … candidates=0` on every pass while one pass burns ~22 % of a core).
 *
 * The REAL sweep (tab-store `suspensionSweep`) and the REAL obligation gather (`agent-gc-host` gather + snapshot,
 * `agent-gc.evaluatePane`) run over an in-memory fleet; only the stores and the disk are stubbed. Every scenario's
 * DECISION — what the picker picks, what the archiver is offered and how many it is asked for, the pass's return value
 * and the Health slot row — is compared with `suspension-sweep.558.expected.json`, which was RECORDED ON THE BASE
 * (auto/release328.1-integration @ 06de7dac) before any 558 change: a pane suspended there is suspended here, a pane kept
 * there is kept here. Re-record only on purpose: `SWEEP_558_RECORD=<file> npx vitest run <this file>`.
 * 640 (14 Nov) re-recorded on purpose: the one change is L37, integrator of `passed` lane-4 updated 40 h ago, which no longer
 * holds its slot (`agent-gc.ts laneHoldsSlot`: a lead's or integrator's move pins it 24 h, as every other lane state).
 */

const F = vi.hoisted(() => {
  const NOW = 1_800_000_000_000
  const MIN = 60_000
  const H = 60 * MIN
  const pad = (n: number, w: number) => String(n).padStart(w, '0')
  const projects = ['/proj/hw', '/proj/bb', '/proj/rs', '/proj/lr']

  interface Pane {
    paneId: string; sessionId: string; conv: string; kind: 'claude' | 'codex'; tier: 'live' | 'asleep' | 'archived'
    tabCwd: string; leafCwd?: string; busy: boolean; visible: boolean; lastOutputAt: number; lastVisibleAt: number
    humanActedAt: number; typedAt: number; draft?: boolean; resumable: boolean; transcript: boolean
    edits: 'clean' | 'dirty' | 'unknown'; archivedAt: number
  }
  const panes: Pane[] = []
  const idleAges = [20_000, 3 * MIN, 7 * MIN, 12 * MIN, 25 * MIN, 35 * MIN, 50 * MIN, 95 * MIN, 3 * H, 8 * H, 26 * H]
  for (let i = 0; i < 52; i++) {
    const id = `L${pad(i, 2)}`
    const kind = i % 9 === 4 ? 'codex' as const : 'claude' as const
    panes.push({
      paneId: id, sessionId: `pty-${id}`, conv: `conv-${id}`, kind, tier: 'live',
      tabCwd: projects[i % projects.length], ...(i % 4 === 0 ? { leafCwd: `/wt/${id}` } : {}),
      busy: i < 13, visible: i === 13 || i === 14,
      lastOutputAt: i < 13 ? NOW - 2_000 : NOW - idleAges[i % idleAges.length] - i * 1_000,
      lastVisibleAt: NOW - ((i * 7919) % 997) * MIN,
      humanActedAt: i % 5 === 0 ? NOW - 5 * MIN : i % 5 === 1 ? NOW - 15 * MIN : i % 5 === 2 ? NOW - 3 * H : 0,
      typedAt: i % 7 === 0 ? NOW - 20 * MIN : i % 7 === 3 ? NOW - 4 * H : 0,
      ...(i % 6 === 0 ? {} : { draft: i % 11 === 0 }),
      resumable: ![17, 29, 41].includes(i), transcript: i % 3 !== 0,
      edits: [18, 22, 30, 33, 44, 49].includes(i) ? 'dirty' : i === 26 ? 'unknown' : 'clean', archivedAt: 0,
    })
  }
  for (let i = 0; i < 196; i++) {
    const id = `S${pad(i, 3)}`
    panes.push({
      paneId: id, sessionId: `pty-${id}`, conv: `conv-${id}`, kind: i % 10 === 0 ? 'codex' : 'claude', tier: 'asleep',
      tabCwd: projects[i % projects.length], ...(i % 2 === 0 ? { leafCwd: `/wt/${id}` } : {}),
      busy: false, visible: false, lastOutputAt: NOW - (2 + (i % 40)) * H, lastVisibleAt: NOW - (5 + i) * H,
      humanActedAt: 0, typedAt: 0, resumable: true, transcript: i % 4 !== 0, edits: i % 13 === 0 ? 'dirty' : 'clean', archivedAt: 0,
    })
  }
  for (let i = 0; i < 1138; i++) {
    const id = `A${pad(i, 4)}`
    panes.push({
      paneId: id, sessionId: `pty-${id}`, conv: `conv-${id}`, kind: i % 8 === 0 ? 'codex' : 'claude', tier: 'archived',
      tabCwd: projects[i % projects.length], ...(i % 3 === 0 ? { leafCwd: `/wt/${id}` } : {}),
      busy: false, visible: false, lastOutputAt: 0, lastVisibleAt: 0, humanActedAt: 0, typedAt: 0, resumable: true,
      // His fleet: 435 of 1,034 Claude panes carry a session id with no transcript in any root.
      transcript: i % 5 >= 2, edits: i % 17 === 0 ? 'dirty' : 'clean', archivedAt: NOW - (1 + (i % 300)) * H,
    })
  }
  const byId = new Map(panes.map((p) => [p.paneId, p]))
  const bySession = new Map(panes.map((p) => [p.sessionId, p]))
  const byConv = new Map(panes.map((p) => [p.conv, p]))

  const ref = (id: string) => ({ paneId: id, sessionId: `pty-${id}`, title: id })
  type Item = { id: string; at: number; updatedAt: number; kind: string; status: string; text: string; truncated: boolean; source: ReturnType<typeof ref>; target: ReturnType<typeof ref>; replyTo?: string; closed?: { at: number } }
  const item = (id: string, from: string, to: string, agoMs: number, over: Partial<Item> = {}): Item => (
    { id, at: NOW - agoMs, updatedAt: NOW - agoMs, kind: 'delegation', status: 'delivered', text: 'x', truncated: false, source: ref(from), target: ref(to), ...over })
  const interactions: Item[] = [
    item('d1', 'L00', 'L16', 2 * H), item('d2', 'L00', 'L23', 30 * MIN), item('d3', 'L00', 'L31', 5 * H), item('d4', 'L00', 'L38', 20 * H),
    item('d5', 'L00', 'L47', 10 * MIN), item('r1', 'L15', 'L35', 4 * H, { kind: 'review' }), item('r2', 'L15', 'L36', 40 * MIN, { kind: 'review' }),
    item('d6', 'L20', 'A0003', 30 * H), item('d7', 'L20', 'A0010', 2 * H), item('d8', 'A0005', 'L40', 6 * H), item('d9', 'L19', 'L42', 3 * H),
    item('d9r', 'L42', 'L19', 2 * H, { kind: 'message', replyTo: 'd9' }), item('m1', 'L21', 'L43', 1 * H, { kind: 'message' }),
    item('d10', 'L00', 'L44', 80 * H), item('d11', 'L27', 'S004', 9 * H), item('d12', 'L50', 'L51', 3 * H, { closed: { at: NOW - H } }),
    item('d13', 'L28', 'L33', 26 * H), item('d14', 'S010', 'L39', 12 * H),
    ...Array.from({ length: 300 }, (_, n) => item(`f${n}`, `A${pad(n * 3 % 1138, 4)}`, `A${pad((n * 7 + 1) % 1138, 4)}`, (1 + n % 70) * H, { kind: n % 2 ? 'message' : 'delegation' })),
  ]
  const lane = (id: string, state: string, owner: string, reviewer: string, agoMs: number, over: { integrator?: string; lead?: string } = {}) => ({
    id, state, owner: { paneId: owner }, reviewer: { paneId: reviewer },
    ...(over.integrator ? { integrator: { paneId: over.integrator } } : {}), ...(over.lead ? { lead: { paneId: over.lead } } : {}), updatedAt: NOW - agoMs,
  })
  const lanes = [
    lane('lane-1', 'working', 'L19', 'L27', H), lane('lane-2', 'reviewing', 'L29', 'L25', 3 * H), lane('lane-3', 'assigned', 'L34', 'L27', 30 * H),
    lane('lane-4', 'passed', 'L37', 'L50', 40 * H, { integrator: 'L37', lead: 'L15' }), lane('lane-5', 'delivered', 'L41', 'L46', 2 * H),
    lane('lane-6', 'escalated', 'L45', 'L27', 5 * H, { lead: 'L48' }), lane('lane-7', 'dropped', 'L30', 'L27', 4 * H),
    lane('lane-8', 'working', 'A0007', 'L22', 2 * H), lane('lane-9', 'merged', 'L44', 'L27', 6 * H),
  ]
  const runs = [
    { runId: 'run-1', graph: 'g', launchedBy: { paneId: 'L21' }, nodes: { a: { state: 'running', paneId: 'L24' }, b: { state: 'passed', paneId: 'A0011' } } },
    { runId: 'run-2', graph: 'g', finished: { reason: 'completed', ok: true }, nodes: { x: { state: 'passed', paneId: 'L32' } } },
    { runId: 'run-3', graph: 'g', interrupted: true, orphanedAt: NOW - H, nodes: { y: { state: 'running', paneId: 'L39' } } },
  ]
  const ledger = {
    assignments: [{ id: 'a1', state: 'active', lead: { paneId: 'L15' }, next: 'o1' }, { id: 'a2', state: 'paused', lead: { paneId: 'L21' }, next: 'o2' }],
    obligations: [
      { id: 'o1', owner: { paneId: 'L45' }, kind: 'review', state: 'sent', capability: { state: 'live' } },
      { id: 'o2', owner: { paneId: 'A0012' }, kind: 'fix', state: 'sent', capability: { state: 'dead' } },
    ],
  }
  /** Per-pane reads the gather made, by pane tier (the cost 558 removes). */
  const work = { transcript: [] as string[], resumable: [] as string[], ownEdits: [] as string[], git: [] as string[], history: 0 }
  /** Rows a scenario sees; a scenario may transform them (e.g. everything working). */
  const view = { rows: (rows: unknown[]) => rows }
  /** Set in beforeAll: a file inside the suite's temp userData. */
  const files = { resumablePath: '' }
  return { files, NOW, MIN, H, panes, byId, bySession, byConv, interactions, lanes, runs, ledger, work, view }
})

const userData = trackTempDir(mkdtempSync(join(tmpdir(), 'sweep-558-')))

import { setMemoryBudgetTarget } from './memory-budget'
vi.mock('electron', () => ({ app: { getPath: () => userData }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }) }))
vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [] }) }))
vi.mock('./database', () => {
  const fakeDb: Record<string, unknown> = {}
  for (const m of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete', 'set', 'values']) fakeDb[m] = () => fakeDb
  fakeDb.all = () => []
  fakeDb.run = () => ({ changes: 1, lastInsertRowid: 0 })
  fakeDb.transaction = (fn: (tx: typeof fakeDb) => void) => fn(fakeDb)
  return { getDb: () => fakeDb, terminalTabs: {}, tasks: {}, domains: {} }
})
vi.mock('./pty-manager', () => {
  const liveish = () => F.panes.filter((p) => p.tier !== 'archived')
  const rows = () => F.view.rows(liveish().map((p) => ({
    sessionId: p.sessionId, kind: p.kind, visible: p.visible, lastVisibleAt: p.lastVisibleAt, lastOutputAt: p.lastOutputAt,
    lastHumanInputAt: p.humanActedAt, lastHumanActedAt: p.humanActedAt, busy: p.busy, suspended: p.tier === 'asleep',
  }))) as Array<{ sessionId: string; busy: boolean; visible: boolean; suspended: boolean }>
  return {
    ptyManager: {
      refreshAgentResidents: async () => {},
      create: () => { throw new Error('no spawns in this fleet') },
      kill: () => {}, release: () => {}, getPid: () => null, getSpawnedAt: () => null, getAssignedClaudeSessionId: () => null,
      attachJournal: () => {}, hasAgentPainted: () => true, triggerDeferredAutoCommand: () => true, humanReveal: () => 'queued',
      getPtyUsage: () => ({ used: 248, max: null, level: 'ok' }), setAgentBudgetReclaimer: () => {}, setArchivedWaker: () => {},
      markSuspended: () => {}, inboxPending: () => 0,
      listSessions: () => liveish().map((p) => ({ id: p.sessionId, lastOutputAt: p.lastOutputAt, lastAgentOutputAt: p.lastOutputAt, lastHumanInputAt: p.humanActedAt, lastHumanActedAt: p.humanActedAt })),
      getSuspensionSnapshot: () => rows(),
      getSuspensionCounts: () => ({ liveAgents: rows().filter((r) => !r.suspended).length, suspendedAgents: rows().filter((r) => r.suspended).length }),
      getAgentStates: () => Object.fromEntries(rows().map((r) => [r.sessionId, r.busy ? 'working' : 'idle'])),
      composerDraft: (sid: string) => F.bySession.get(sid)?.draft,
    },
  }
})
// These lifecycle tests supply synthetic conversation identities. Mock the account
// resume boundary; real discovery/copy/wake is covered by account-move-wake.569.test.ts.
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: (_cwd: string, id: string) => F.byConv.get(id)?.resumable ?? false,
}))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: async () => null,
  resolveSessionIdForPid: async () => null,
  claudeSessionFileExists: () => true,
  readSessionCwdForId: () => null,
  isSameProjectTree: (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`),
  ensureSessionResumableFromCwd: (_cwd: string, id: string) => F.byConv.get(id)?.resumable ?? false,
  findResumableSessionFromCwd: async (_cwd: string, id: string) => {
    const p = F.byConv.get(id)
    if (p) F.work.resumable.push(p.paneId)
    // A path that exists (agent-gc-host's isResumable stats it), so resumable evidence is visible to a judgement.
    return p?.transcript ? F.files.resumablePath : null
  },
}))
vi.mock('./codex-discovery', () => ({
  findCodexSessionForCwd: async () => null,
  resolveCodexRolloutPath: (path: string | undefined, id: string) => (F.byConv.get(id)?.resumable === false ? null : path ?? `/sessions/rollout-${id}.jsonl`),
  codexSessionsRootExists: () => true,
  readCodexSessionTitle: async () => null,
  readCodexTitleHead: async () => null,
}))
vi.mock('./conversation-tail', async (orig) => ({
  ...(await orig<typeof import('./conversation-tail')>()),
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => {
    const p = F.byConv.get(sessionId)
    if (p) F.work.transcript.push(p.paneId)
    return p?.transcript ? `/projects/x/${sessionId}.jsonl` : null
  },
}))
vi.mock('./pane-own-edits', async (orig) => ({
  ...(await orig<typeof import('./pane-own-edits')>()),
  repoDirtRead: (cwd: string) => { F.work.git.push(cwd); return { at: Date.now(), value: Promise.resolve('not-repo' as const) } },
  ownEditsOf: async ({ transcriptPath, cwd }: { transcriptPath: string | null; cwd?: string }) => {
    const conv = transcriptPath?.split('/').pop()?.replace(/\.jsonl$/, '') ?? ''
    // A pane with no transcript is read by its tree alone: counted as unattributed ('?').
    F.work.ownEdits.push(F.byConv.get(conv)?.paneId ?? `?${cwd ?? ''}`)
    const edits = F.byConv.get(conv)?.edits ?? 'clean'
    return edits === 'dirty' ? { kind: 'dirty' as const, files: ['src/a.ts'], detail: 'edited src/a.ts' }
      : edits === 'unknown' ? { kind: 'unknown' as const, detail: 'edit ownership unknown' } : { kind: 'clean' as const }
  },
}))
vi.mock('./agent-interactions', async (orig) => ({
  ...(await orig<typeof import('./agent-interactions')>()),
  interactions: () => ({
    list: async () => F.interactions.slice(-200),
    historySince: async (since: number) => { F.work.history++; return F.interactions.filter((i) => i.at >= since || (i.closed?.at ?? 0) >= since) },
  }),
}))
vi.mock('./agent-graph/runner', async (orig) => ({
  ...(await orig<typeof import('./agent-graph/runner')>()),
  restoreRunHistory: async () => {},
  getRunStatus: () => F.runs,
  graphNodeFacts: () => null,
}))
vi.mock('./agent-graph/review-return/obligation-runtime', async (orig) => ({
  ...(await orig<typeof import('./agent-graph/review-return/obligation-runtime')>()),
  obligationRuntime: () => ({ ledger: { snapshot: () => F.ledger } }),
}))
vi.mock('./lanes/host', async (orig) => ({ ...(await orig<typeof import('./lanes/host')>()), lanes: () => ({ list: () => F.lanes }) }))
vi.mock('./agent-liveness-wiring', async (orig) => ({ ...(await orig<typeof import('./agent-liveness-wiring')>()), agentLivenessHost: () => ({ livenessOf: () => undefined }) }))

type Demand = 'background' | 'queued' | 'spawn' | 'human'
interface Scenario { name: string; budget: number; idle: number; demand: Demand; incoming: number; allBusy?: boolean; archives?: boolean }

/** Prefs × demand × pressure: the founder's own pass first (live 52 under 60, idle sleep at 30 min). */
const SCENARIOS: Scenario[] = [
  { name: 'founder: under budget, idle timer 30 min', budget: 60, idle: 30, demand: 'background', incoming: 0 },
  { name: 'founder: under budget, idle timer 30 min, archiver frees one', budget: 60, idle: 30, demand: 'background', incoming: 0, archives: true },
  { name: 'over budget (45), idle timer 30 min', budget: 45, idle: 30, demand: 'background', incoming: 0 },
  { name: 'over budget (45), idle timer off (5 min floor)', budget: 45, idle: 0, demand: 'background', incoming: 0, archives: true },
  { name: 'over budget (45), idle timer 2000 min: nobody past the floor', budget: 45, idle: 2000, demand: 'background', incoming: 0 },
  { name: 'under budget, idle timer 2000 min: nobody past the timer', budget: 60, idle: 2000, demand: 'background', incoming: 0 },
  { name: 'at budget, a spawn waits', budget: 52, idle: 30, demand: 'spawn', incoming: 1 },
  { name: 'at budget, two wakes queued', budget: 52, idle: 30, demand: 'queued', incoming: 2 },
  { name: 'at budget, the human asks', budget: 52, idle: 30, demand: 'human', incoming: 1 },
  { name: 'at budget, the human asks, idle timer off', budget: 52, idle: 0, demand: 'human', incoming: 1, archives: true },
  { name: 'at budget, a spawn waits while every agent works', budget: 52, idle: 30, demand: 'spawn', incoming: 1, allBusy: true },
  { name: 'over budget (45) while every agent works', budget: 45, idle: 30, demand: 'background', incoming: 0, allBusy: true },
]

let tabStore: typeof import('./tab-store').tabStore
let settings: typeof import('./settings')
let picks: { last: string[] | null }

beforeAll(async () => {
  F.files.resumablePath = join(userData, 'resumable.jsonl')
  writeFileSync(F.files.resumablePath, '{}\n')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(F.NOW)
  picks = { last: null }
  const susp = await import('./agent-suspension')
  const realPick = susp.pickSuspensionCandidates
  vi.spyOn(susp, 'pickSuspensionCandidates').mockImplementation((...args) => { const out = realPick(...args); picks.last = out; return out })
  settings = await import('./settings')
  tabStore = (await import('./tab-store')).tabStore
  tabStore.init()
  for (const p of F.panes) {
    const tab = tabStore.addTab({
      sessionId: p.sessionId, domainId: 'd', cwd: p.tabCwd, title: p.paneId, paneKind: p.kind, paneId: p.paneId, activate: false,
      ...(p.kind === 'claude' ? { claudeSessionId: p.conv } : { codexSessionId: p.conv }),
    })
    const found = tabStore.findPaneById(p.paneId)!
    if (p.leafCwd) found.leaf.cwd = p.leafCwd
    const row = tabStore.get(tab.id)! as { lastTypedAt?: number; lastInteractionAt?: number }
    row.lastTypedAt = p.typedAt || undefined
    row.lastInteractionAt = 0
    if (p.tier === 'archived') {
      const res = tabStore.archiveLeaf(tab.id, p.paneId, 'manual')
      if (!res.ok) throw new Error(`could not archive ${p.paneId}: ${res.error}`)
      const leaf = tabStore.findPaneById(p.paneId)!.leaf as { archived?: { at: number } }
      leaf.archived!.at = p.archivedAt
    }
  }
}, 120_000)

// The repo's setup file restores real timers after every test (src/test/setup.ts): the fleet's clock is set per test.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(F.NOW)
})

afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks() })

interface Decision { name: string; picks: string[]; offered: Array<[string[], Record<string, unknown>]>; returned: boolean; slotBlockers: unknown }

async function run(s: Scenario): Promise<{ decision: Decision; work: typeof F.work }> {
  const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: s.budget, idleSuspendMinutes: s.idle, scrollbackMB: 16 } as never)
  F.view.rows = s.allBusy ? (rows) => (rows as Array<{ suspended: boolean }>).map((r) => (r.suspended ? r : { ...r, busy: true })) : (rows) => rows
  F.work.transcript = []; F.work.resumable = []; F.work.ownEdits = []; F.work.git = []; F.work.history = 0
  picks.last = null
  // A fresh pass: no 5 min ration from the previous scenario, no no-progress hold.
  tabStore.setObligationSource(null)
  const offered: Decision['offered'] = []
  tabStore.setSuspensionArchiver(async (ids, opts) => {
    offered.push([ids, opts as Record<string, unknown>])
    // Refuse the second and third offered pane with a keep, so the Health slot row carries the archiver's reasons too.
    const kept = ids.slice(1, 3).map((paneId) => ({ paneId, outcome: 'skipped' as const, detail: 'kept', keeps: [{ code: 'monitor-or-loop' as const, detail: 'tail -f' }] }))
    return { archived: s.archives && ids.length ? 1 : 0, kept }
  })
  try {
    const returned = await tabStore.suspensionSweep(s.incoming, s.demand)
    return {
      decision: { name: s.name, picks: picks.last ?? [], offered, returned, slotBlockers: s.demand === 'background' ? null : tabStore.getSlotBlockers() },
      work: { ...F.work, transcript: [...F.work.transcript], resumable: [...F.work.resumable], ownEdits: [...F.work.ownEdits], git: [...F.work.git] },
    }
  } finally {
    perf.mockRestore()
    F.view.rows = (rows) => rows
  }
}

const EXPECTED_PATH = join(__dirname, 'suspension-sweep.558.expected.json')

describe('558 M1: the suspension sweep decides exactly as before over the founder-shape fleet', () => {
  it('fleet shape: 1,386 agent panes, 52 live, 196 asleep, 1,138 archived', () => {
    expect(tabStore.listActiveAgentPanes()).toHaveLength(248)
    expect(tabStore.listArchivedAgentPanes()).toHaveLength(1138)
    expect(F.panes.filter((p) => p.tier === 'live')).toHaveLength(52)
  })

  it('every scenario: same picks, same offer, same want, same return, same Health slot row', async () => {
    const decisions: Decision[] = []
    const reads: Record<string, unknown> = {}
    for (const s of SCENARIOS) {
      const { decision, work } = await run(s)
      decisions.push(decision)
      const byTier = (ids: string[]) => ({ live: ids.filter((id) => id.startsWith('L')).length, asleep: ids.filter((id) => id.startsWith('S')).length, archived: ids.filter((id) => id.startsWith('A')).length, unattributed: ids.filter((id) => id.startsWith('?')).length })
      reads[s.name] = { transcript: byTier(work.transcript), resumable: byTier(work.resumable), ownEdits: byTier(work.ownEdits), gitCwds: work.git.length, historyReads: work.history }
    }
    const record = process.env.SWEEP_558_RECORD
    if (record) writeFileSync(record, `${JSON.stringify(decisions, null, 1)}\n`)
    // The per-pane reads each pass made (558's before/after numbers): SWEEP_558_READS=<file>.
    if (process.env.SWEEP_558_READS) writeFileSync(process.env.SWEEP_558_READS, `${JSON.stringify(reads, null, 1)}\n`)
    const expected = JSON.parse(readFileSync(EXPECTED_PATH, 'utf8')) as Decision[]
    expect(decisions).toEqual(expected)
  }, 120_000)

  // 724 r3: the founder's own request never carried memory red (only background passes read the lowered budget), so a
  // pane woken under 30 min ago could not yield to it.
  it('724: at memory red a human ask tells the archiver, through the real sweep; otherwise it does not', async () => {
    const human = SCENARIOS.find((s) => s.name === 'at budget, the human asks, idle timer off')!
    expect((await run(human)).decision.offered[0][1]).not.toHaveProperty('memoryRed')
    setMemoryBudgetTarget(1)
    try { expect((await run(human)).decision.offered[0][1]).toMatchObject({ demand: 'human', memoryRed: true }) }
    finally { setMemoryBudgetTarget(null) }
  }, 120_000)

  // 724b (Opus review N1): with every pane protected, a waiting human retries every second, and every retry read the
  // fleet's obligations again before finding nothing had changed.
  it('724b: a refused waiter pass is not read again until something changes or the back-off ends', async () => {
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 52, idleSuspendMinutes: 30, scrollbackMB: 16 } as never)
    let offered = 0
    tabStore.setObligationSource(null)
    tabStore.setSuspensionArchiver(async () => { offered++; return { archived: 0, kept: [] } })
    F.work.history = 0
    const started = Date.now()
    const ms: number[] = []
    try {
      for (let second = 0; second < 15; second++) {
        vi.setSystemTime(started + second * 1000)
        const t = performance.now()
        await tabStore.suspensionSweep(1, 'human')
        ms.push(performance.now() - t)
      }
      if (process.env.SWEEP_724B) writeFileSync(process.env.SWEEP_724B, JSON.stringify({ reads: F.work.history, offered, totalMs: ms.reduce((a, b) => a + b, 0), ms }))
      // The first pass offers, the second finds the same offer under the hold; after that nothing is read.
      expect(F.work.history).toBe(2)
      vi.setSystemTime(started + 17_000)
      await tabStore.suspensionSweep(1, 'human')
      expect(F.work.history).toBe(3)
    } finally { perf.mockRestore(); vi.setSystemTime(F.NOW) }
  }, 120_000)

  // Q2 (358, PM ruling 4 Dec, T-NGNM32): an URGENT waiter's pass reaches below the 5 min floor, through the real sweep and
  // the real obligation gather; a normal spawn's pass over the same fleet does not.
  it('Q2: when only agents idle under 5 min could give a slot, an urgent waiter\'s pass offers them (longest idle first, kept ones never) and wants one; a normal spawn\'s offers none', async () => {
    const perf = vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 52, idleSuspendMinutes: 0, scrollbackMB: 16 } as never)
    // Every live pane idle 5 min or more is working: what is left to give went quiet under the floor.
    F.view.rows = (rows) => (rows as Array<{ suspended: boolean; lastOutputAt: number }>).map((r) => (r.suspended || F.NOW - r.lastOutputAt < 5 * F.MIN ? r : { ...r, busy: true }))
    const offered: Array<[string[], Record<string, unknown>]> = []
    tabStore.setObligationSource(null)
    tabStore.setSuspensionArchiver(async (ids, opts) => { offered.push([ids, opts as Record<string, unknown>]); return { archived: 0, kept: [] } })
    try {
      await tabStore.suspensionSweep(1, 'spawn')
      expect(offered, 'a normal waiter never reaches below the floor').toEqual([])
      await tabStore.suspensionSweep(1, 'spawn', 1)
      expect(offered).toHaveLength(1)
      const [ids, opts] = offered[0]
      expect(opts).toMatchObject({ floorMs: 0, want: 1, demand: 'spawn', reclaim: true })
      expect(ids.length).toBeGreaterThan(0)
      const pane = (id: string) => F.panes.find((p) => p.sessionId === id)!
      for (const id of ids) {
        const p = pane(id)
        expect(F.NOW - p.lastOutputAt).toBeLessThan(5 * F.MIN)
        expect(p.visible || p.busy || !p.resumable || F.NOW - p.humanActedAt < 10 * F.MIN).toBe(false)
      }
      const ages = ids.map((id) => F.NOW - pane(id).lastOutputAt)
      expect(ages).toEqual([...ages].sort((a, b) => b - a))
      // Kept ones are never offered: the one typed in 5 min ago (L45), and every pane that owes something.
      expect(ids).not.toContain('pty-L45')
      const owing = (tabStore.getSlotBlockers() as { reasons: Record<string, number> }).reasons
      expect(Object.keys(owing).length).toBeGreaterThan(0)
    } finally { perf.mockRestore(); F.view.rows = (rows) => rows }
  }, 120_000)

  it('the fixture is decision-sensitive: obligations hold panes in and out of the offer', async () => {
    const expected = JSON.parse(readFileSync(EXPECTED_PATH, 'utf8')) as Decision[]
    // Some scenario offers panes, some refuses every pane, and a waiter's Health row names owed reasons.
    expect(expected.some((d) => d.offered.length && d.offered[0][0].length > 1)).toBe(true)
    expect(expected.some((d) => !d.offered.length)).toBe(true)
    const reasons = expected.flatMap((d) => Object.keys((d.slotBlockers as { reasons?: Record<string, number> } | null)?.reasons ?? {}))
    for (const code of ['open-lane', 'unanswered-handoff', 'unstaged-work', 'open-obligation', 'graph-node-open', 'coordinator']) expect(reasons).toContain(code)
  })
})

describe('558 M1: a pass reads per-pane evidence only for the rows it can read', () => {
  const tierOf = (id: string) => (id.startsWith('?') ? 'unattributed' : F.byId.get(id)?.tier)

  it('the founder pass (52 live under 60, idle sleep at 30 min) reads no archived or asleep pane: only quiet live panes past the timer', async () => {
    const { decision, work } = await run(SCENARIOS[0])
    const pastTimer = new Set(F.panes.filter((p) => p.tier === 'live' && !p.busy && !p.visible && F.NOW - p.lastOutputAt >= 30 * F.MIN).map((p) => p.paneId))
    const attributed = [...work.transcript, ...work.resumable, ...work.ownEdits.filter((id) => !id.startsWith('?'))]
    expect(attributed.filter((id) => tierOf(id) !== 'live')).toEqual([])
    expect(attributed.filter((id) => !pastTimer.has(id))).toEqual([])
    expect(work.ownEdits.length).toBe(pastTimer.size)
    expect(work.history).toBe(1)
    expect(decision.picks.length).toBeGreaterThan(0)
  })

  it.each([
    'over budget (45), idle timer 2000 min: nobody past the floor',
    'at budget, a spawn waits while every agent works',
    'over budget (45) while every agent works',
  ])('%s: no row can be read, so no gather at all', async (name) => {
    const { work } = await run(SCENARIOS.find((s) => s.name === name)!)
    expect(work).toEqual({ transcript: [], resumable: [], ownEdits: [], git: [], history: 0 })
  })

  it('a waiter reads every quiet live pane (its Health row counts them), still no archived or asleep one', async () => {
    const { work } = await run(SCENARIOS.find((s) => s.demand === 'spawn')!)
    const quiet = F.panes.filter((p) => p.tier === 'live' && !p.busy && !p.visible)
    expect(work.ownEdits.length).toBe(quiet.length)
    expect([...work.transcript, ...work.resumable].filter((id) => tierOf(id) !== 'live')).toEqual([])
  })
})

describe('558 r2: the archive and prune APIs on named panes read only those panes (PM: agents.archive / agents.prune hung > 120 s)', () => {
  // pane-archive-host.ts gatherArchive called deps.gatherGc() over every pane even for a dry run on two named panes
  // (evaluatePanes, archivePanes, runArchivePlan, and agent-gc-host previewSuspend / prepareSuspend); agent-gc
  // executePrune re-gathered the whole fleet per pane. Those callers judge only the named panes (`gcOnly`).
  const NAMED: string[][] = [
    ['L15', 'L16'], ['L18', 'L22'], ['L19', 'L25'], ['L21', 'L24'], ['L35', 'L45'], ['L00', 'L13'], ['L26', 'L30'],
    ['L33', 'L44', 'L49'], ['L17', 'L29', 'L41'], ['L40', 'L42', 'L43'], ['S004', 'S010', 'A0003', 'A0007'],
    F.panes.filter((p) => p.tier === 'live').map((p) => p.paneId),
  ]
  async function archiveDeps(full: boolean) {
    const { gatherGc } = await import('./agent-gc-host')
    const host = await import('./pane-archive-host')
    return {
      host,
      deps: {
        gatherGc: full ? () => gatherGc() : (scope?: Parameters<typeof gatherGc>[0]) => gatherGc(scope),
        readProcessRows: async () => [],
        scheduleEvidence: async () => ({ active: false, evidence: [] }),
        lastMessageReport: async () => null,
        now: () => F.NOW,
      } as unknown as import('./pane-archive-host').ArchiveHostDeps,
    }
  }
  const resetWork = () => { F.work.transcript = []; F.work.resumable = []; F.work.ownEdits = []; F.work.git = []; F.work.history = 0 }

  it('archive dry run (evaluatePanes) on named panes: the same verdict, keeps and reasons with the scoped gather as with the full one', async () => {
    const scoped = await archiveDeps(false)
    const full = await archiveDeps(true)
    for (const ids of NAMED) {
      for (const rules of ['agent', 'human'] as const) {
        const a = await scoped.host.evaluatePanes(ids, rules, 'pty-L00', scoped.deps)
        const b = await full.host.evaluatePanes(ids, rules, 'pty-L00', full.deps)
        expect(a).toEqual(b)
      }
    }
  }, 120_000)

  it('a dry run on two named panes reads those two, no other pane', async () => {
    const scoped = await archiveDeps(false)
    resetWork()
    await scoped.host.evaluatePanes(['L15', 'L16'], 'agent', null, scoped.deps)
    const read = new Set([...F.work.transcript, ...F.work.resumable, ...F.work.ownEdits.filter((id) => !id.startsWith('?'))])
    expect([...read].sort()).toEqual(['L15', 'L16'])
    expect(F.work.ownEdits).toHaveLength(2)
  })

  it('prune\'s per-pane re-check (executePrune → gather({ paneIds })) judges the pane as the full gather does', async () => {
    const { gatherGc, liveGcSnapshotNow } = await import('./agent-gc-host')
    const { evaluatePane } = await import('./agent-gc')
    const all = liveGcSnapshotNow(await gatherGc())
    const codes = new Set<string>()
    for (const id of NAMED.flat()) {
      const one = liveGcSnapshotNow(await gatherGc({ paneIds: new Set([id]) }))
      const pane = (s: typeof one) => s.panes.find((p) => p.paneId === id)!
      for (const olderThanMs of [0, 30 * F.MIN]) {
        const opts = { action: 'suspend' as const, olderThanMs }
        const want = evaluatePane(all, pane(all), opts)
        expect(evaluatePane(one, pane(one), opts)).toEqual(want)
        for (const e of want.exclusions) codes.add(e.code)
        if (!want.exclusions.length) codes.add('candidate')
      }
    }
    // Sensitive to the pane's own evidence: dirt read from its edits, a resumable conversation, and plain candidates.
    for (const code of ['unstaged-work', 'not-resumable', 'candidate']) expect(codes).toContain(code)
  }, 120_000)
})

describe('ALIGN r2 (REVIEW-ALIGN-MERGE-CODEX 3): the idle-clock shadow is the founder\'s diagnostic', () => {
  const flags = FEATURES as { founderTools: boolean; idleClockV2: boolean }
  const shipped = flags.founderTools
  const shadowOf = () => (tabStore as unknown as { idleShadow: unknown }).idleShadow
  const clearShadow = () => { (tabStore as unknown as { idleShadow: unknown }).idleShadow = null }
  afterEach(() => { flags.founderTools = shipped; tabStore.setIdleShadowPolicy(null) })

  it('public (founderTools off, idleClockV2 off): a sweep computes no shadow and asks no archive-policy read for it; the decision is the founder build\'s', async () => {
    expect(flags.idleClockV2).toBe(false)
    const policy = vi.fn(async () => new Map())
    tabStore.setIdleShadowPolicy(policy as never)
    flags.founderTools = true
    clearShadow()
    const founder = await run(SCENARIOS[0])
    await new Promise((r) => setTimeout(r, 0)) // the policy read is in the background
    expect(shadowOf()).not.toBeNull() // the founder build keeps its diagnostic
    flags.founderTools = false
    clearShadow(); policy.mockClear()
    const pub = await run(SCENARIOS[0])
    await new Promise((r) => setTimeout(r, 0))
    expect(shadowOf()).toBeNull()
    expect(policy).not.toHaveBeenCalled()
    expect(pub.decision).toEqual(founder.decision)
  })
})
