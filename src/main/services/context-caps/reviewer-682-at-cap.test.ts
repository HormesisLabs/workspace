import { expect, it, vi } from 'vitest'
import { DEFAULT_CONTEXT_CAPS } from '../../../shared/context-caps'
import { ContextCapsHost, type AccountFacts, type CapsState, type ContextCapsDeps, type LaneFacts, type PaneFacts, type RotationCardInput, type RotationPick, type WallCardInput, type WallPick } from './host'

const T0 = 1_700_000_000_000
const pane = (over: Partial<PaneFacts> = {}): PaneFacts => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', name: 'Norah Z. — Accounts', roleLabel: 'Accounts', group: 'Backend', lead: false,
  projectId: 'proj', projectPath: '/w', cwd: '/w', conversationId: 'c1', account: 'acct', state: 'idle', lastAgentOutputAt: T0 - 15 * 60_000, protectedPane: false, ...over,
})

interface Fake { deps: ContextCapsDeps; notices: string[]; lines: string[]; rotated: string[]; compacts: string[]; cards: WallCardInput[]; rotationCards: RotationCardInput[]; ticker: string[]; withdrawn: string[]; pauses: Array<[string, boolean, string[]]>; holds: Array<[string, boolean]>; events: string[]; state: CapsState | null; decide: (d: WallPick | 'expired' | 'answered') => void; decideRotation: (d: RotationPick | 'expired' | 'answered') => void; requests: Array<{ dies: string[] }> }
/** Default: a 1M window reported by the harness, 700k/turn (70 %: over the 60 % share). */
function fake(opts: { panes?: PaneFacts[]; lanes?: Record<string, LaneFacts[]>; lastInput?: number; hourInput?: number; now?: () => number; rotate?: boolean; account?: Partial<AccountFacts> | null; handoff?: string | null; rotateOk?: boolean; window?: number | null; openWork?: Map<string, Array<{ code: string; detail: string }>> | null; dies?: string[]; compact?: 'typed' | 'withdrawn' | 'failed' } = {}): Fake {
  const f: Fake = { notices: [], lines: [], rotated: [], compacts: [], cards: [], rotationCards: [], ticker: [], withdrawn: [], pauses: [], holds: [], events: [], state: null, decide: () => {}, decideRotation: () => {}, requests: [], deps: null! }
  const acct = (): AccountFacts | null => opts.account === null ? null : { id: 'acct', label: 'Default Claude', tokensLeft: null, tokensPerHour: null, hoursToReset: null, wallAt: null, weekLeftPercent: 50, ...(opts.account ?? {}) }
  let now = opts.now ?? (() => T0)
  f.deps = {
    now: () => now(),
    // 236 made the A/B the default; these tests are the `handoff` mode's (the A/B has its own: handoff-compact.test.ts).
    caps: () => ({ ...DEFAULT_CONTEXT_CAPS, atCap: 'handoff' }),
    setCaps: () => {},
    usage: async () => new Map([['c1', { lastAt: T0 - 60_000, lastInput: opts.lastInput ?? 700_000, lastFresh: 5_000, hourInput: opts.hourInput ?? 5_000_000, hourFresh: 100_000, hourOut: 20_000, hourMessages: 20 }]]),
    panes: () => opts.panes ?? [pane()],
    contextWindow: () => opts.window === null ? null : { size: opts.window ?? 1_000_000, source: 'claude-statusline' },
    openWork: async () => opts.openWork === undefined ? new Map() : opts.openWork,
    compact: async (p, cmd) => { f.compacts.push(`${p.paneId}: ${cmd}`); return opts.compact ?? 'typed' },
    ask: async (p, text) => { f.notices.push(`${p.paneId}: ${text}`); return 'typed' },
    handoffPath: () => '/w/tmp/handoff/Norah Z..md',
    noteStat: () => null,
    paneBound: async () => opts.dies ?? [],
    rotationCard: async (input) => { f.rotationCards.push(input); return { id: `rcard${f.rotationCards.length}`, decided: new Promise((res) => { f.decideRotation = res }) } },
    lanes: (id) => opts.lanes?.[id] ?? [],
    account: () => acct(),
    accounts: () => { const a = acct(); return a ? [a] : [] },
    printInPane: (p, line) => { f.lines.push(`${p.paneId}: ${line}`) },
    ticker: (n) => { f.ticker.push('text' in n ? n.text : `${n.account.label} ${n.level.level} (was ${n.previous}): ${n.actions.join(' · ')}`) },
    withdrawCard: (id) => { f.withdrawn.push(id) },
    setPause: (id, on, except) => { f.pauses.push([id, on, except]) },
    setLaneHold: (id, on) => { f.holds.push([id, on]) },
    notify: async (p, text) => { f.notices.push(`${p.paneId}: ${text}`); return 'delivered' },
    readHandoff: () => opts.handoff === undefined || opts.handoff === null ? null : { path: '/w/tmp/handoff/Norah Z..md', text: opts.handoff },
    transcriptPath: async () => '/t/c1.jsonl',
    rotate: async (req) => { f.rotated.push(req.pane.paneId); f.requests.push({ dies: req.dies }); return opts.rotateOk === false ? { ok: false, error: 'boom' } : { ok: true, recordPath: '/r/p1.json', successor: { paneId: 'p2', sessionId: 's2', name: req.pane.name }, lanesMoved: ['165/x'] } },
    wallCard: async (input) => { f.cards.push(input); return { id: `card${f.cards.length}`, decided: new Promise((res) => { f.decide = res }) } },
    rolePackPath: () => '/skill/SKILL.md',
    telemetry: (e) => f.events.push(String(e.event)),
    loadState: () => f.state,
    saveState: (s) => { f.state = JSON.parse(JSON.stringify(s)) },
    inbox: () => {},
    liveRotation: () => opts.rotate !== false,
  }
  void now
  return f
}


it.each(['ab','compact','handoff-compact','handoff'] as const)('a lead cannot be rotated in %s mode', async atCap=>{
  const f = fake({panes:[pane({lead:true,roleLabel:'PROD Lead'})],lastInput:20000,hourInput:50000000,handoff:'ready',rotate:true})
  f.deps.caps=()=>({...DEFAULT_CONTEXT_CAPS,atCap})
  f.deps.random=()=>0
  const h=new ContextCapsHost(f.deps)
  await h.tick()
  await h.tick()
  expect(f.rotated).toEqual([])
  expect((await h.snapshot()).proposals[0]?.action).toBe('compact')
})
const ports = vi.hoisted(() => ({ queue: vi.fn(), record: vi.fn(), archiveEvent: vi.fn(), owner: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-236-unused' } }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getAgentStates:()=>({s1:'idle'}), listSessions:()=>[{id:'s1',lastAgentOutputAt:1}], queueInput: ports.queue, create: () => 'new-session', kill: vi.fn() } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes:()=>[{kind:'claude',paneId:'p1',sessionId:'s1',tabId:'t1',group:'Ops',displayName:'Ana — Coordinator',agentIdentity:{role:'Coordinator',source:'user'},fleetId:'release-fleet',fleetRole:'chief',spawnedByPaneId:'parent',claudeSessionId:'c1',domainId:null}], findPaneById: (...args: unknown[]) => ports.owner(...args) ?? ({ leaf: { agentIdentity: { name: 'Norah Z.', role: 'Accounts', source: 'automatic' } } }), archiveLeaf: () => ({ ok: true }), addTab: () => ({ id: 'new-tab', activePaneId: 'successor' }), setAgentIdentity: vi.fn(), setTabGroup: vi.fn(), markRotated: vi.fn() } }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: vi.fn() }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ rebindParty: () => [] }), setCapacityHoldResolver: vi.fn() }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('../accounts/capacity-host', () => ({ capacityForProfile: vi.fn() }))
vi.mock('../accounts/account-facts', () => ({ accountFacts: vi.fn() }))
vi.mock('../retire-host', () => ({ buildRecord: async () => ({ reason: 'context cap', transcriptPath: '/t/c1.jsonl' }), liveRetireDeps: { record: {} }, writeRecord: (r: unknown) => { ports.record(r); return '/r/rec.json' } }))
vi.mock('../pane-archive-host', () => ({ logArchiveEvent: ports.archiveEvent }))
vi.mock('../judge-service', () => ({ awaitJudge: vi.fn(), listJudge: () => [], postJudgeCard: vi.fn(), withdrawJudge: vi.fn() }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../settings', () => ({ getContextCapsPrefsSync: vi.fn(), setContextCapsPrefs: vi.fn() }))
vi.mock('../agent-gc-host', () => ({ liveGcSnapshot: vi.fn() }))
vi.mock('../accounts/profiles', () => ({ accountStore: vi.fn() }))
vi.mock('../accounts/chips-host', () => ({ setCapacityLevelsProvider: vi.fn() }))

import { livePanes } from './live'
it('a recorded fleet chief stays in place at the default cap setting after two ineffective compactions',async()=>{
  const f=fake({panes:livePanes(),lastInput:20000,hourInput:50000000,handoff:'ready',rotate:true})
  f.deps.caps=()=>DEFAULT_CONTEXT_CAPS
  f.deps.loadState=()=>({compactions:{p1:{count:2,lastAt:T0-120000,contextBefore:null}}}) as never
  const h=new ContextCapsHost(f.deps)
  await h.tick(); await h.tick()
  expect(f.rotated).toEqual([])
})
