import { describe, expect, it } from 'vitest'
import type { GraphRunView } from './graph-model'
import {
  DEFAULT_OVERVIEW_DISCLOSURE, OVERVIEW_ACTIONS, activityCountLabel, activityCounts, agentActivity, groupReveal, homeOverview,
  overviewProjectOrder, overviewSpawnRequest, readOverviewDisclosure, writeOverviewDisclosure, type OverviewAgentInput, type OverviewProjectInput,
} from './home-overview-model'

const NOW = 1_800_000_000_000
const projects: OverviewProjectInput[] = [
  { id: 'billy', name: 'BirdBite', createdAt: '2026-05-01T00:00:00Z' },
  { id: 'hw', name: 'HormesisWorkspace', createdAt: '2026-04-01T00:00:00Z' },
]
const pane = (i: number, extra: Partial<OverviewAgentInput> = {}): OverviewAgentInput =>
  ({ paneId: `pane-${i}`, sessionId: `pty-${i}`, tabId: `tab-${i}`, title: `Agent ${i}`, projectId: 'billy', group: 'Team', state: 'idle', ...extra })
const oldIdle = (n: number, from = 0) => Array.from({ length: n }, (_, i) => pane(from + i, { paneId: `idle-${i}`, title: `Quiet ${i}` }))

describe('honest activity counts', () => {
  it('names only states that a member records, never idle for unconfirmed activity', () => {
    expect(['working', 'awaiting', 'blocked'].map(agentActivity)).toEqual(['active', 'active', 'active'])
    expect(agentActivity('idle')).toBe('idle')
    expect(['starting', 'unknown', 'gone', '', 'something-new'].map(agentActivity)).toEqual(Array(5).fill('unknown'))
    const two = [pane(1, { state: 'working' }), pane(2, { state: 'blocked' }), ...oldIdle(32, 3)]
    expect(activityCountLabel(activityCounts(two))).toBe('1 working · 1 waiting · 32 idle')
    expect(activityCountLabel(activityCounts(oldIdle(32)))).toBe('32 idle')
    // 416: starting is its own count, never working and never "no updates" (PM ruling); monitoring likewise (card fc90687e).
    expect(activityCountLabel(activityCounts([pane(1, { state: 'working' }), pane(2, { state: 'starting' }), pane(3, { state: 'gone' })]))).toBe('1 working · 1 starting · 1 with no updates yet')
    expect(activityCountLabel(activityCounts([pane(1, { state: 'working' }), pane(2, { state: 'monitoring' }), pane(3, { state: 'monitoring' })]))).toBe('1 working · 2 monitoring')
    expect(activityCountLabel(activityCounts([]))).toBe('No agents')
  })

  it('names a hidden set by its shared state and says more when it is mixed', () => {
    expect(groupReveal('Team', { total: 32, active: 0, idle: 32, unknown: 0 })).toEqual({ hidden: 32, noun: 'idle', label: 'Show 32 idle', ariaLabel: 'Show 32 idle agents in Team' })
    expect(groupReveal('Team', { total: 1, active: 0, idle: 0, unknown: 1 })).toMatchObject({ noun: 'unconfirmed', ariaLabel: 'Show 1 unconfirmed agent in Team' })
    expect(groupReveal('Team', { total: 3, active: 0, idle: 2, unknown: 1 })).toMatchObject({ noun: 'more', label: 'Show 3 more', ariaLabel: 'Show 3 more agents in Team' })
    expect(groupReveal('Team', { total: 0, active: 0, idle: 0, unknown: 0 })).toBeUndefined()
  })
})

describe('never-empty overview descriptor', () => {
  it('returns every project for 2 projects and 0 agents, with nothing synthesized', () => {
    const o = homeOverview({ projects, agents: [], now: NOW })
    expect(o.kind).toBe('projects')
    expect(o.projects.map(p => [p.name, p.summary, p.groups.length])).toEqual([['HormesisWorkspace', 'No agents', 0], ['BirdBite', 'No agents', 0]])
    expect(o.activeWork).toEqual({ agents: 0, runs: 0 })
    expect(o.actions).toEqual([])
    expect(o.unassigned).toBeUndefined()
    expect(o.recent).toEqual([])
  })

  it('keeps all-idle projects with 32 old panes as collapsed summaries, revealed only on request', () => {
    const agents = oldIdle(32)
    const o = homeOverview({ projects, agents, now: NOW })
    const team = o.projects.find(p => p.id === 'billy')!.groups[0]
    expect(team).toMatchObject({ key: 'billy::Team', summary: '32 idle', expanded: false, revealed: false, shown: [] })
    expect(team.members).toHaveLength(32)
    expect(team.reveal).toMatchObject({ label: 'Show 32 idle', ariaLabel: 'Show 32 idle agents in Team' })
    expect(team.showOnMap).toBeUndefined()
    const revealed = homeOverview({ projects, agents, now: NOW, disclosure: { ...DEFAULT_OVERVIEW_DISCLOSURE, expandedGroups: ['billy::Team'], revealedGroups: ['billy::Team'] } }).projects[1].groups[0]
    expect(revealed.shown.map(m => m.key)).toEqual(agents.map(a => a.paneId))
    expect(revealed.reveal).toBeUndefined()
    expect(revealed.showOnMap).toEqual({ label: 'Show idle on map', ariaLabel: 'Show idle agents in Team on map', target: 'idle-0' })
    expect(o.activeWork).toEqual({ agents: 0, runs: 0 })
  })

  it('shows active, recent and selected members by default and counts unknown activity separately', () => {
    const agents = [pane(1, { state: 'working' }), pane(2, { state: 'starting' }), pane(3), pane(4), pane(5, { state: 'gone' })]
    const o = homeOverview({ projects, agents, now: NOW, recent: { 'tab-3': NOW - 60_000, 'tab-4': NOW - 2 * 86_400_000 }, selectedPaneId: 'pane-5' })
    const team = o.projects[1].groups[0]
    expect(team.counts).toEqual({ total: 5, active: 1, idle: 2, unknown: 1, starting: 1 }) // 416: starting apart
    expect(team.summary).toBe('1 working · 1 starting · 2 idle · 1 with no updates yet')
    expect(team.shown.map(m => m.key)).toEqual(['pane-1', 'pane-3', 'pane-5'])
    expect(team.reveal).toMatchObject({ hidden: 2, noun: 'more' })
  })

  it('lists recent agents from recorded panes only, newest first, ignoring future and unknown tabs', () => {
    const agents = [pane(1), pane(2, { displayName: 'Lior · Home owner' }), pane(3)]
    const o = homeOverview({ projects, agents, now: NOW, recent: { 'tab-1': NOW - 5_000, 'tab-2': NOW - 1_000, 'tab-3': NOW + 60_000, 'tab-closed': NOW } })
    expect(o.recent.map(m => [m.key, m.title])).toEqual([['pane-2', 'Lior · Home owner'], ['pane-1', 'Agent 1']])
    expect(o.recent[0].agent).toBe(agents[1])
    expect(homeOverview({ projects, agents, now: NOW, recent: { 'tab-1': NOW, 'tab-2': NOW, 'tab-3': NOW }, recentLimit: 2 }).recent).toHaveLength(2)
  })

  it('offers Add a project and Start an agent only with zero non-trashed projects', () => {
    const empty = homeOverview({ projects: [{ id: 'old', name: 'Old', trashedAt: '2026-09-01T00:00:00Z' }], agents: [], now: NOW })
    expect(empty.kind).toBe('no-projects')
    expect(empty.projects).toEqual([])
    expect(empty.actions.map(a => [a.id, a.label])).toEqual([['add-project', 'Add a project'], ['start-agent', 'Start an agent']])
    expect(homeOverview({ projects, agents: [], now: NOW }).actions).toEqual([])
    expect(overviewSpawnRequest('billy')).toEqual({ domainId: 'billy', paneKind: 'claude' })
  })

  it('shows panes without a registered project honestly, and moves them on first project arrival', () => {
    const agents = [pane(1, { projectId: 'billy', state: 'working' })]
    const before = homeOverview({ projects: [], agents, now: NOW })
    expect(before).toMatchObject({ kind: 'no-projects', projects: [], activeWork: { agents: 1, runs: 0 } })
    expect(before.unassigned).toMatchObject({ id: null, name: 'No project', summary: '1 working' })
    const after = homeOverview({ projects: [projects[0]], agents, now: NOW })
    expect(after).toMatchObject({ kind: 'projects', actions: [] })
    expect(after.projects.map(p => [p.id, p.summary])).toEqual([['billy', '1 working']])
    expect(after.unassigned).toBeUndefined()
  })

  it('keeps project, group and member order stable through activity changes and appends arrivals', () => {
    const agents = [pane(1, { group: 'Backend' }), pane(2, { group: null }), pane(3, { group: 'Backend' }), pane(4, { group: 'Alpha' })]
    const order = { 'pane-3': 0, 'pane-1': 1 }
    const shape = (o: ReturnType<typeof homeOverview>) => o.projects.map(p => [p.id, p.groups.map(g => [g.name, g.members.map(m => m.key)])])
    const quiet = homeOverview({ projects, agents, now: NOW, order })
    const busy = homeOverview({ projects, agents: agents.map((a, i) => ({ ...a, state: i % 2 ? 'working' : 'blocked' })), now: NOW, order, recent: { 'tab-4': NOW } })
    expect(shape(busy)).toEqual(shape(quiet))
    expect(shape(quiet)[1]).toEqual(['billy', [['Alpha', ['pane-4']], ['Backend', ['pane-3', 'pane-1']], ['Ungrouped', ['pane-2']]]])
    const arrived = overviewProjectOrder([...projects, { id: 'new', name: 'Aardvark', createdAt: '2026-09-14T12:00:00Z' }])
    expect(arrived.map(p => p.id)).toEqual(['hw', 'billy', 'new'])
    expect(overviewProjectOrder([...projects, { id: 'pinned', name: 'Pinned', pinOrder: 5, createdAt: '2026-09-14T00:00:00Z' }, { id: 'arch', name: 'Archived', isActive: false, pinOrder: 9 }]).map(p => p.id)).toEqual(['pinned', 'hw', 'billy', 'arch'])
  })

  it('counts distinct active, non-archived runs as current work', () => {
    const run = (runId: string, extra: Partial<GraphRunView> = {}) => ({ runId, graph: 'g', root: '/r', nodes: {}, edges: {}, verifies: {}, ...extra }) as GraphRunView
    const o = homeOverview({ projects, agents: [], now: NOW, runs: [run('a'), run('a'), run('b', { finished: { ok: true, at: 1 } } as Partial<GraphRunView>), { ...run('c'), archivedAt: 1 } as GraphRunView] })
    expect(o.activeWork.runs).toBe(1)
  })

  it('opens Done today only on request and lists the newest first', () => {
    const doneToday = [{ id: 'a', task: 'Older', at: NOW - 9_000 }, { id: 'b', task: 'Newer', at: NOW - 1_000 }]
    expect(homeOverview({ projects, agents: [], now: NOW, doneToday }).doneToday).toMatchObject({ count: 2, open: false })
    expect(homeOverview({ projects, agents: [], now: NOW, doneToday, disclosure: { ...DEFAULT_OVERVIEW_DISCLOSURE, doneTodayOpen: true } }).doneToday.items.map(d => d.task)).toEqual(['Newer', 'Older'])
  })

  it('persists disclosure defensively', () => {
    const d = { expandedGroups: ['billy::Team'], revealedGroups: ['billy::Team'], doneTodayOpen: true }
    expect(readOverviewDisclosure(writeOverviewDisclosure(d))).toEqual(d)
    for (const raw of [null, '', '{', '{"version":2,"expandedGroups":["x"]}', 'x'.repeat(70_000)]) expect(readOverviewDisclosure(raw)).toEqual(DEFAULT_OVERVIEW_DISCLOSURE)
    expect(readOverviewDisclosure(JSON.stringify({ version: 1, expandedGroups: ['a', 'a', 3, null], revealedGroups: 'nope', doneTodayOpen: 'yes' }))).toEqual({ expandedGroups: ['a'], revealedGroups: [], doneTodayOpen: false })
    expect(OVERVIEW_ACTIONS.every(a => a.label && a.detail)).toBe(true)
  })
})
