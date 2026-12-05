/**
 * 196 provider marks, SURFACES.md sections D, E, F: every surface that names an agent carries the provider mark
 * beside the name, from the pane's kind / provenance, never from its title. Each surface is checked for Claude AND
 * Codex, with titles that name the OTHER provider so a title-derived mark would fail.
 *
 * The file queries the DOM only (`[data-provider-mark]`), so on a tree without the mark it fails on the assertion,
 * not on an import. New fields (FeedItem.whoPaneId, InspectorSubject.paneId, WorkPanel scopePaneId, PacketLayer
 * providerOf) are passed through casts for the same reason.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminalStore, type TerminalTab } from './stores/terminalStore'
import { useDomainStore } from './stores/domainStore'
import { __resetAgentPaneStates } from './stores/agentPaneStates'
import { AccountsSettings } from './components/shared/AccountsSettings'
import { GraphCanvas } from './views/GraphCanvas'
import { AgentGraphView } from './views/AgentGraph'
import { AgentInteractions } from './views/AgentInteractions'
import { ClaudeSessionBrowser } from './components/shared/ClaudeSessionBrowser'
import { ArchivePreviewOverlay } from './components/shared/ArchivePreviewOverlay'
import { HomeOverview } from './views/HomeOverview'
import { DEFAULT_OVERVIEW_DISCLOSURE, homeOverview, type OverviewAgentInput } from './views/home-overview-model'
import { WorkPanel } from './components/workpanel/WorkPanel'
import type { WorkRow } from './views/home-work-model'
import { HomeInspector } from './views/home/Inspector'
import type { InspectorSubject } from './views/home/inspector-model'
import { EventFeed } from './views/home/EventFeed'
import { pushFeed, __resetFeedForTest, type FeedItem } from './views/home/event-stream'
import { PacketLayer } from './views/home/PacketLayer'
import { SurfacesPopOut } from './components/surfaces/SurfacesPopOut'
import { SurfaceView } from './views/SurfaceView'
import { BUILTIN_VIEWERS, type Surface } from '../shared/surfaces'
import { StatusBoard } from './components/surfaces/StatusBoard'
import type { BoardRow, StatusBoardData } from '../shared/lanes'
import { ObligationPanel } from './components/supervision/ObligationPanel'
import type { ObligationStatus } from '../shared/obligations'
import { getView } from './views/registry'
import './views/Pulse'
import type { Domain } from '../shared/types'

type P = 'claude' | 'codex'
const OTHER: Record<P, string> = { claude: 'Codex', codex: 'Claude' }
const BOTH: P[] = ['claude', 'codex']
/** The provider marks inside an element, in document order. */
const marks = (el: Element | null | undefined) => [...(el?.querySelectorAll('[data-provider-mark]') ?? [])].map(m => m.getAttribute('data-provider-mark'))
/** A one-leaf agent tab; its title names the OTHER provider, so only the kind can give the right mark. */
const tab = (paneId: string, kind: P | 'shell', title = kind === 'shell' ? 'zsh' : `${OTHER[kind as P]} helper`): TerminalTab =>
  ({ id: `tab-${paneId}`, domainId: 'd1', cwd: '/w', title, tree: { kind: 'leaf', id: paneId, sessionId: `s-${paneId}`, paneKind: kind }, activePaneId: paneId }) as TerminalTab
const seedTabs = (...tabs: TerminalTab[]) => useTerminalStore.setState({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])) })

beforeEach(() => {
  __resetAgentPaneStates()
  __resetFeedForTest()
  useTerminalStore.setState({ tabs: {} })
  useDomainStore.setState({ domains: [] })
  try { localStorage.clear() } catch { /* private mode */ }
})
afterEach(() => { cleanup(); __resetAgentPaneStates() })

// D1 (command palette tab entries) is built inside WorkspaceLayout; it is covered where the layout is mounted, not here.

describe('D2 AccountsSettings', () => {
  it('marks the agent list (Claude) and a failed move (Codex, resolved from its pane)', async () => {
    const snapshot = { defaultId: 'acct_a', profiles: [{ id: 'acct_a', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }] }
    const chip = { id: 'acct_a', label: 'acct_a', isDefault: true, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: null, workers: { live: 1, working: 0 }, email: 'me@example.test' }
    ;(window as unknown as { workspace: unknown }).workspace = {
      accounts: {
        list: vi.fn(async () => ({ ok: true, snapshot })), chips: vi.fn(async () => ({ planUsageEnabled: true, chips: [chip] })),
        onChanged: vi.fn(() => () => undefined), capacity: vi.fn(async () => null), autoSwitch: { get: vi.fn(async () => ({ enabled: false, profileIds: [], thresholdPercent: 95 })) },
        droppedMoves: vi.fn(async () => [{ paneId: 'p-cx', title: 'Claude-named worker', fromId: 'acct_a', toId: 'acct_b', toLabel: 'B', reason: 'transcript missing', at: 1 }]),
      },
      getPath: async () => '/home',
      claudePlanUsageStatus: async () => ({ enabled: true, install: 'installed', chained: false }),
      agentPanes: async () => [
        { sessionId: 's-cl', tabId: 't', paneId: 'p-cl', projectId: null, projectName: 'HW', title: 'Codex-named lead', state: 'idle', provider: 'claude', accountProfileId: 'acct_a' },
        { sessionId: 's-cx', tabId: 't', paneId: 'p-cx', projectId: null, projectName: 'HW', title: 'Claude-named worker', state: 'idle', provider: 'codex', accountProfileId: 'acct_b' },
      ],
    }
    render(<AccountsSettings />)
    const row = (await screen.findByText('me@example.test')).closest('li')!
    await waitFor(() => expect(marks(row.querySelector('.accounts-row-moves'))).toEqual(['codex']))
    fireEvent.click(within(row).getByRole('button', { name: /1 agent/ }))
    const item = within(screen.getByRole('list', { name: 'Agents on Default Claude' })).getByText('Codex-named lead').closest('li')!
    expect(marks(item)).toEqual(['claude'])
  })
})

describe('E1/E2 GraphCanvas', () => {
  const nodes = { implement: { state: 'running', attempts: 0, agent: 'codex', paneId: 'pty-1' }, review: { state: 'pending', attempts: 0, agent: 'claude' } }
  it.each(BOTH)('the node card and the inspector show the %s mark from the node agent', (p) => {
    const id = p === 'codex' ? 'implement' : 'review'
    render(<GraphCanvas nodes={nodes} edges={{ implement: [], review: ['implement'] }} verifies={{}} />)
    const card = screen.getByRole('button', { name: new RegExp(`^${id}:`) })
    expect(marks(card)).toEqual([p])
    fireEvent.click(card)
    expect(marks(screen.getByRole('complementary', { name: 'Node inspector' }).querySelector('dd'))).toEqual([p])
  })
})

describe('E3 AgentGraph run activity links', () => {
  it('each working / waiting node link carries its node agent mark', async () => {
    seedTabs({ id: 'viewer', domainId: null, cwd: '/repo', title: 'Graphs', tree: { kind: 'leaf', id: 'view', sessionId: '' }, activePaneId: 'view' } as TerminalTab)
    const run = { runId: 'r1', root: '/repo', graph: 'Queue', graphId: '/repo/q.json', startedAt: 1, activityCheckedAt: Date.now(), edges: {}, verifies: {},
      nodes: { impl: { state: 'running', attempts: 0, agent: 'codex', paneId: 'p1', liveAgentState: 'working' }, rev: { state: 'running', attempts: 0, agent: 'claude', paneId: 'p2', liveAgentState: 'awaiting' } } }
    Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [] })), status: vi.fn(async () => ({ runs: [run] })) } })
    render(<AgentGraphView tabId="viewer" paneId="view" visible state={{ runId: 'r1' }} />)
    const activity = await screen.findByLabelText('Run agent activity')
    const link = (name: string) => [...activity.querySelectorAll('button')].find(b => b.textContent?.endsWith(name))
    await waitFor(() => expect(link('impl')).toBeTruthy())
    expect(marks(link('impl'))).toEqual(['codex'])
    expect(marks(link('rev'))).toEqual(['claude'])
  })
})

describe('E4-E6 AgentInteractions', () => {
  // p1 is a Claude pane titled "Codex lead", p2 a Codex pane titled "Claude worker": only the pane kind can be right.
  const source = { sessionId: 's1', paneId: 'p1', projectId: 'a', title: 'Codex lead' }
  const target = { sessionId: 's2', paneId: 'p2', projectId: 'b', title: 'Claude worker' }
  function mount() {
    Object.assign(window, { workspace: { ...window.workspace,
      agentInteractions: vi.fn().mockResolvedValue([{ id: 'm1', at: 10, updatedAt: 10, kind: 'review', status: 'delivered', text: 'Verify the fix', truncated: false, source, target }]),
      agentPanes: vi.fn().mockResolvedValue([
        { ...source, tabId: 't1', projectName: 'A', state: 'idle', provider: 'claude' },
        { ...target, tabId: 't2', projectName: 'B', state: 'idle', provider: 'codex' },
      ]),
      graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    } })
    return render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  }
  it('E6 open requests: source and target each carry their own mark', async () => {
    mount()
    // 223: open requests are a toolbar chip + drawer; a drawer row is source line, then target line.
    fireEvent.click(await screen.findByRole('button', { name: /^\d+ open$/ }))
    await waitFor(() => expect(marks(screen.getByRole('dialog', { name: 'Open requests' }).querySelector('.home-drawer-row')!)).toEqual(['claude', 'codex']))
  })
  it('E4/E5 message log: the SVG node and the history row carry the marks', async () => {
    mount()
    await screen.findByRole('button', { name: /^\d+ open$/ })
    fireEvent.click(await screen.findByRole('button', { name: 'Message log' }))
    await waitFor(() => expect(marks(screen.getByRole('button', { name: 'Open Codex lead' }))).toEqual(['claude']))
    expect(marks(screen.getByRole('button', { name: 'Open Claude worker' }))).toEqual(['codex'])
    const history = screen.getByLabelText('Interaction history').querySelector('.font-medium')!
    expect(marks(history)).toEqual(['claude', 'codex'])
  })
})

describe('E9/E10 ClaudeSessionBrowser', () => {
  it.each(BOTH)('a %s session row and an external %s process carry the mark (the text badge is gone)', async (p) => {
    localStorage.setItem('claudeSessions.runningDrawerOpen', 'true')
    Object.assign(window.workspace, {
      listClaudeSessions: vi.fn(async () => [{ sessionId: 'x', cwd: `/w/${OTHER[p].toLowerCase()}-folder`, createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), preview: 'hi', messageCount: 1, filePath: '/f', agent: p }]),
      listActiveClaudeProcesses: vi.fn(async () => [{ pid: 42, cwd: `/w/${OTHER[p].toLowerCase()}-ext`, ppid: null, command: 'agent', sessionId: null, agent: p }]),
      agents: { active: vi.fn(async () => []) },
    })
    render(<ClaudeSessionBrowser domains={[]} onResume={vi.fn()} onMigrate={vi.fn()} onAdopt={vi.fn()} onClose={vi.fn()} />)
    const session = (await screen.findByText(`${OTHER[p].toLowerCase()}-folder`)).closest('span')!
    expect(marks(session)).toEqual([p])
    const external = (await screen.findByText(`${OTHER[p].toLowerCase()}-ext`)).closest('span')!
    expect(marks(external)).toEqual([p])
  })
})

describe('E11/E12 ArchivePreviewOverlay', () => {
  const item = (paneId: string, kind: 'claude' | 'codex' | 'shell', title: string) => ({ paneId, tabId: `tab-${paneId}`, title, projectId: 'd1', group: null, kind, state: 'idle', idleMs: 3_600_000, reasons: [], keeps: [] })
  beforeEach(() => {
    useDomainStore.setState({ domains: [{ id: 'd1', name: 'BirdBite', isActive: true } as Domain] })
    seedTabs(tab('cl', 'claude'), tab('cx', 'codex'), tab('sh', 'shell'))
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
      archive: {
        preview: vi.fn(async () => ({ planId: 'plan', tier: 2, olderThanMs: 1, pty: { used: 1, max: 511, level: 'ok' }, summary: 's',
          willArchive: [item('cl', 'claude', 'Codex-named'), item('cx', 'codex', 'Claude-named'), item('sh', 'shell', 'a shell')], keeping: [], archivedRecently: [] })),
        run: vi.fn(async () => ({ ok: true, results: [
          { paneId: 'cl', title: 'Codex-named', outcome: 'archived', detail: 'archived' },
          { paneId: 'cx', title: 'Claude-named', outcome: 'archived', detail: 'archived' },
          { paneId: 'sh', title: 'a shell', outcome: 'archived', detail: 'archived' },
        ] })),
        counts: vi.fn(async () => null),
      },
      tabs: { unarchivePane: vi.fn() },
    }
  })
  it('E11 item heading: agents carry their mark instead of "· claude" text; a shell keeps its kind word and no mark', async () => {
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    const heading = (title: string) => screen.getByText(title).closest('div')!
    await screen.findByText('Codex-named')
    expect(marks(heading('Codex-named'))).toEqual(['claude'])
    expect(marks(heading('Claude-named'))).toEqual(['codex'])
    expect(marks(heading('a shell'))).toEqual([])
    expect(heading('Codex-named')).not.toHaveTextContent('· claude')
  })
  it('E12 last-run outcomes: Claude and Codex panes carry their mark, the shell none', async () => {
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Archive 3 panes' }))
    const outcomes = await screen.findByRole('region', { name: 'Last archive run' })
    const line = (title: string) => within(outcomes).getByText(title).closest('span')!
    expect(marks(line('Codex-named'))).toEqual(['claude'])
    expect(marks(line('Claude-named'))).toEqual(['codex'])
    expect(marks(line('a shell'))).toEqual([])
  })
})

describe('F1 HomeOverview agent row', () => {
  it('each active agent row carries its own mark from its pane', () => {
    seedTabs(tab('lead', 'claude'), tab('rev', 'codex'))
    const agents: OverviewAgentInput[] = [
      { paneId: 'lead', sessionId: 's-lead', tabId: 'tab-lead', title: 'Codex helper', projectId: 'billy', group: 'Team', state: 'working' },
      { paneId: 'rev', sessionId: 's-rev', tabId: 'tab-rev', title: 'Claude helper', projectId: 'billy', group: 'Team', state: 'blocked' },
    ]
    const NOW = 1_800_000_000_000
    // Recent (keyed by tab) lists both agents as rows without depending on group disclosure.
    const overview = homeOverview({ projects: [{ id: 'billy', name: 'BirdBite', createdAt: '2026-05-01' }], agents, recent: { 'tab-lead': NOW - 10_000, 'tab-rev': NOW - 20_000 }, now: NOW, disclosure: DEFAULT_OVERVIEW_DISCLOSURE })
    render(<HomeOverview overview={overview} now={1_800_000_000_000} onSelectAgent={vi.fn()} onAddProject={vi.fn()} onStartAgent={vi.fn()} onToggleGroup={vi.fn()} onRevealGroup={vi.fn()} onToggleDoneToday={vi.fn()} />)
    const row = (t: string) => screen.getAllByText(t).map(e => e.closest('.home-overview-agent')).find(Boolean)!
    expect(marks(row('Codex helper'))).toEqual(['claude'])
    expect(marks(row('Claude helper'))).toEqual(['codex'])
  })
})

describe('F2/F4 WorkPanel', () => {
  const fns = () => ({ onToggleOpen: vi.fn(), onToggleGroup: vi.fn(), onSort: vi.fn(), onSelect: vi.fn(), onOpen: vi.fn(), onShow: vi.fn(), onNeedsYou: vi.fn(), canShow: () => true })
  it('a delivery row marks sender and owner from their panes; a graph row uses its recorded provider; "Work for X" marks X', () => {
    seedTabs(tab('p-lior', 'codex'), tab('p-sam', 'claude'))
    const rows: WorkRow[] = [
      { id: 'fix', source: 'delivery', task: 'Fix overlap', group: 'Working', state: 'Working', glyph: 'working', at: 1, owner: { paneId: 'p-sam', sessionId: 's-sam', title: 'Sam' }, sender: { paneId: 'p-lior', sessionId: 's-lior', title: 'Lior' } },
      { id: 'node', source: 'graph', task: 'Run node', group: 'Working', state: 'Working', glyph: 'working', at: 2, provider: 'codex', owner: { paneId: 'p-none', sessionId: 's-none', title: 'Nodey' } },
    ]
    render(<WorkPanel rows={rows} now={10} open closedGroups={[]} sort="newest" scopeLabel="Sam" {...({ scopePaneId: 'p-sam' } as object)} {...fns()} />)
    const meta = (id: string) => document.querySelector(`[data-work-row="${id}"] .home-work-owner`)!
    expect(marks(meta('fix'))).toEqual(['codex', 'claude'])
    expect(marks(meta('node'))).toEqual(['codex'])
    expect(marks(screen.getByText(/Work for/).closest('p'))).toEqual(['claude'])
  })
})

describe('F5 HomeInspector header', () => {
  it.each(BOTH)('an inspected %s agent shows its mark beside the title', (p) => {
    seedTabs(tab('pane-x', p))
    const subject = { key: 'n1', kind: 'agent', title: `${OTHER[p]} helper`, projectId: null, paneId: 'pane-x', rect: { x: 0, y: 0, w: 10, h: 10 }, members: [], pinned: false, locked: false, human: [], waits: [] } as unknown as InspectorSubject
    render(<HomeInspector subject={subject} now={1} onClose={vi.fn()} />)
    expect(marks(document.querySelector('.home-inspector-title'))).toEqual([p])
  })
})

describe('F6 EventFeed', () => {
  it('who and whom each carry their pane mark', () => {
    seedTabs(tab('p-owner', 'codex'), tab('p-rev', 'claude'))
    const now = Date.now()
    pushFeed([{ id: 'e1', at: now, kind: 'delivered', icon: 'sends-to', tone: 'ok', who: 'Claude helper', whom: 'Codex helper', what: 'tree r2', ...({ whoPaneId: 'p-owner', whomPaneId: 'p-rev' } as object) } as FeedItem], now)
    render(<EventFeed onJump={() => {}} now={now} reducedMotion />)
    const names = [...document.querySelectorAll('.rts-line b')]
    expect(names.map(n => marks(n))).toEqual([['codex'], ['claude']])
  })
})

describe('F8 PacketLayer off-screen marker', () => {
  it.each(BOTH)('the recipient name carries its %s mark', (p) => {
    const box = (id: string) => (id === 'far' ? { left: 1000, top: 0, right: 1020, bottom: 20 } : { left: -10, top: -10, right: 10, bottom: 10 })
    const { container } = render(<svg><PacketLayer zoom={1} traceOf={() => undefined} boxOf={box} nameOf={() => `${OTHER[p]} helper`} viewport={{ left: -50, top: -50, right: 150, bottom: 150 }}
      events={[{ id: 'e', from: 'near', to: 'far', kind: 'message', at: Date.now() }]} {...({ providerOf: (id: string) => (id === 'far' ? p : null) } as object)} /></svg>)
    expect(marks(container.querySelector('[data-edge-marker]'))).toEqual([p])
  })
})

const surface = (p: P): Surface => ({
  id: 's1', viewer: 'queue', kind: 'live', title: 'Queue', key: 'queue', version: 1, supersedes: null, supersededBy: null, primary: false, live: true, content: { data: { depth: 1 } }, history: [],
  provenance: { paneId: 'p1', sessionId: 's', tabId: 't1', agentName: `${OTHER[p]} helper`, provider: p, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: '/w', git: null },
  createdAt: '2026-09-15T18:34:00.000Z', updatedAt: '2026-09-15T18:34:00.000Z', seenAt: 't',
} as Surface)

describe('F9 SurfacesPopOut title', () => {
  it.each(BOTH)('the agent name in the title carries the %s mark from provenance', (p) => {
    Object.assign(window.workspace, { surfaces: { seen: vi.fn(async () => ({})), pin: vi.fn(), onUpdated: vi.fn(() => () => {}) }, readTextFile: vi.fn(async () => ({ ok: true, text: '' })) })
    render(<SurfacesPopOut surfaces={[surface(p)]} viewers={BUILTIN_VIEWERS} agentName={`${OTHER[p]} helper`} now={Date.now()} onClose={() => {}} />)
    const h2 = screen.getAllByRole('heading', { level: 2 }).find(h => h.textContent?.includes('surfaces'))
    expect(marks(h2)).toEqual([p])
  })
})

describe('F10 SurfaceView header', () => {
  it.each(BOTH)('the pane header names the agent with its %s mark', async (p) => {
    Object.assign(window.workspace, { surfaces: { get: vi.fn(async () => ({ surface: surface(p) })), viewers: vi.fn(async () => ({ viewers: BUILTIN_VIEWERS })), onUpdated: vi.fn(() => () => {}), seen: vi.fn() }, readTextFile: vi.fn(async () => ({ ok: true, text: '' })) })
    render(<SurfaceView tabId="t" paneId="v" visible state={{ surfaceId: 's1' }} />)
    const head = await waitFor(() => { const h = document.querySelector('.surface-pane-head span'); if (!h) throw new Error('no header'); return h })
    expect(marks(head)).toEqual([p])
  })
})

describe('F11 StatusBoard', () => {
  it('the lead and each owner → reviewer avatar carry their pane marks', async () => {
    seedTabs(tab('p-lead', 'claude'), tab('p-o', 'codex'), tab('p-r', 'claude'))
    const NOW = Date.now()
    const row: BoardRow = { id: 'a', title: 'Lane a', state: 'reviewing', round: 1, maxRounds: 3, owner: { paneId: 'p-o', name: 'Claude-ish owner' }, reviewer: { paneId: 'p-r', name: 'Codex-ish reviewer' }, integrator: null,
      waitingOn: 'reviewer', since: NOW - 60_000, stalled: null, gate: 'green', patch: null, report: null, review: null, required: [] } as BoardRow
    const data = { kind: 'lane-board', updatedAt: NOW, project: 'hw', release: 1, lead: { paneId: 'p-lead', name: 'Codex-ish lead' }, note: '', counts: {} as StatusBoardData['counts'], rows: [row], decisions: [] } as StatusBoardData
    render(<StatusBoard data={data} now={NOW} />)
    expect(marks(document.querySelector('.lane-board-title'))).toEqual(['claude'])
    await waitFor(() => expect(marks(document.querySelector('.lane-board-who'))).toEqual(['codex', 'claude']))
  })
})

describe('F12 ObligationPanel next actor', () => {
  it('each next actor carries its recorded provider mark', async () => {
    const actor = (provider: P, paneId: string) => ({ paneId, ptyId: 'pty', provider, providerSessionId: 'c' })
    const assignment = (id: string, provider: P) => ({ assignmentId: id, obligationId: `o-${id}`, state: 'active', owner: actor(provider, `pane-${id}`), nextActor: actor(provider, `pane-${id}`), kind: 'repair', candidate: 'h', attempt: 'a',
      deliveryState: 'unavailable', awaited: 'ack', ackBy: 1, checkpointBy: 2, label: id, capability: { state: 'unavailable', wakeAckProven: false, reason: 'r' }, automaticallySupervised: false, blocker: null })
    const state = { assignments: [assignment('one', 'claude'), assignment('two', 'codex')], escalations: [], monitorError: null, nativeWakeEnabled: false } as unknown as ObligationStatus
    window.workspace.obligations = { status: vi.fn(async () => state), recover: vi.fn() } as never
    render(<ObligationPanel />)
    const line = async (paneId: string) => (await screen.findByText(new RegExp(paneId))).closest('div')!
    expect(marks(await line('pane-one'))).toEqual(['claude'])
    expect(marks(await line('pane-two'))).toEqual(['codex'])
  })
})

describe('F13 Pulse active agents', () => {
  it('each active agent carries the mark of its pane', async () => {
    seedTabs(tab('p-cl', 'claude'), tab('p-cx', 'codex'))
    Object.assign(window.workspace, {
      agents: { active: vi.fn(async () => [
        { tabId: 'tab-p-cl', paneId: 'p-cl', domainId: null, title: 'Codex helper', tabTitle: 't', tabColorId: null },
        { tabId: 'tab-p-cx', paneId: 'p-cx', domainId: null, title: 'Claude helper', tabTitle: 't', tabColorId: null },
      ]) },
      listTasks: vi.fn(async () => []), listDomains: vi.fn(async () => []), tabs: { onChange: vi.fn(() => () => {}) },
    })
    const Pulse = getView('pulse')!.component
    render(<Pulse tabId="t" paneId="v" visible state={{ sections: { agents: { open: true } } }} />)
    const cl = (await screen.findByText('Codex helper')).closest('span')!
    expect(marks(cl)).toEqual(['claude'])
    expect(marks(screen.getByText('Claude helper').closest('span'))).toEqual(['codex'])
  })
})

void act
