import { describe, expect, it } from 'vitest'
import type { GraphRunView } from './graph-model'
import { STALE_RUN_MS, durationShort, homeRunBadges, runHostPane, runOnMap, runSteps, runTitle } from './home-run-badges'
import { homeMapModel, type HomeAgent } from './home-map-model'

const NOW = 1_000_000_000
const run = (runId: string, extra: Partial<GraphRunView> = {}): GraphRunView => ({
  root: '/repo', domainId: 'p1', runId, graph: 'prod-daily-report', graphId: '/repo/.hormesis/graphs/daily.json', startedAt: NOW - 600_000,
  launchedBy: { sessionId: 's-lead', paneId: 'lead', title: 'BIG LEAD' },
  nodes: { report: { state: 'running', attempts: 0, paneId: 'worker', promptAt: NOW - 500_000 }, check: { state: 'pending', attempts: 0 } },
  edges: { report: [], check: ['report'] }, verifies: { check: 'report' }, ...extra,
})
const agent = (paneId: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, title: paneId, projectId: 'p1', projectName: 'BirdBite', state: 'working', ...extra } as HomeAgent)

describe('which runs reach the map', () => {
  it('in-progress runs only: finished, stopped, interrupted, archived and stale (>12 h without progress) stay off', () => {
    expect(runOnMap(run('live'), NOW)).toBe(true)
    expect(runOnMap(run('done', { finished: { ok: true, at: NOW - 1, reason: 'completed' } }), NOW)).toBe(false)
    expect(runOnMap(run('stopped', { finished: { ok: false, at: NOW - 1, reason: 'stopped' } }), NOW)).toBe(false)
    expect(runOnMap(run('cut', { interrupted: true }), NOW)).toBe(false)
    expect(runOnMap({ ...run('arch'), archivedAt: NOW - 5 } as GraphRunView, NOW)).toBe(false)
    const old = NOW - STALE_RUN_MS - 1
    const stale = run('stale', { startedAt: old, nodes: { report: { state: 'running', attempts: 0, promptAt: old } }, edges: { report: [] }, verifies: {} })
    expect(runOnMap(stale, NOW)).toBe(false)
    // A recent event is progress.
    expect(runOnMap({ ...stale, events: [{ at: NOW - 60_000, kind: 'report', text: '' }] }, NOW)).toBe(true)
  })
})

describe('badge content', () => {
  it('human title, pipeline in dependency order with reviewer steps, and a recorded hold as needs-you', () => {
    expect(runTitle({ graph: 'prod-daily-report' })).toBe('Daily report')
    expect(runTitle({ graph: 'x', title: 'BirdBite daily report' })).toBe('BirdBite daily report')
    const held = run('r', { nodes: { report: { state: 'passed', attempts: 0 }, check: { state: 'running', attempts: 0, agentState: 'blocked' } } })
    expect(runSteps(held, NOW)).toEqual([{ id: 'report', name: 'report', state: 'passed' }, { id: 'check', name: 'check', state: 'held', checks: 'report' }])
    const { byHost } = homeRunBadges([held], NOW)
    expect(byHost.get('lead')![0]).toMatchObject({ title: 'Daily report', needsYou: 1, hostPaneId: 'lead', owner: { title: 'BIG LEAD' }, elapsedMs: 600_000 })
  })

  it('usual time is the median of the last 5 comparable completed runs', () => {
    const history = [3, 9, 9, 10, 40, 2].map((min, i) => run(`h${i}`, { startedAt: NOW - 10 * 86_400_000 + i, finished: { ok: true, at: NOW - 10 * 86_400_000 + i + min * 60_000, reason: 'completed' } }))
    const [badge] = homeRunBadges([run('now'), ...history], NOW).byHost.get('lead')!
    expect(badge.usualMs).toBe(9 * 60_000)
    expect(durationShort(badge.usualMs!)).toBe('9 min')
    expect(durationShort(125 * 60_000)).toBe('2 h 5 min')
  })

  it('a subgraph is hosted by its supervising node pane, else by its parent run owner; node panes get a glyph', () => {
    const parent = run('parent')
    const child = run('child', { launchedBy: undefined, parentRunId: 'parent', parentNodeId: 'report', nodes: { build: { state: 'running', attempts: 0, paneId: 'builder' } }, edges: { build: [] }, verifies: {} })
    expect(runHostPane(child, [parent, child])).toBe('worker')
    const orphanParentNode = run('child2', { launchedBy: undefined, parentRunId: 'parent', parentNodeId: 'check', nodes: { build: { state: 'running', attempts: 0 } }, edges: { build: [] }, verifies: {} })
    expect(runHostPane(orphanParentNode, [parent, orphanParentNode])).toBe('lead')
    const { glyphs } = homeRunBadges([parent, child], NOW)
    expect(glyphs.get('builder')).toMatchObject({ runId: 'child', nodeId: 'build' })
  })

  it('needs-you runs sort first, then newest', () => {
    const a = run('a', { startedAt: NOW - 100 })
    const b = run('b', { startedAt: NOW - 900, nodes: { report: { state: 'running', attempts: 0, agentState: 'awaiting' } }, edges: { report: [] }, verifies: {} })
    const c = run('c', { startedAt: NOW - 50 })
    expect(homeRunBadges([a, b, c], NOW).byHost.get('lead')!.map(x => x.runId)).toEqual(['b', 'c', 'a'])
  })
})

describe('homeMapModel with runs off the map (Addendum 12)', () => {
  it('emits no run or node map nodes, regions or run links; the badge sits on the owner and the node agent stays in its group', () => {
    const model = homeMapModel([run('r1')], [agent('lead', { group: 'Lead' }), agent('worker', { group: 'Backend' })], [], { now: NOW })
    expect(model.nodes.filter(n => n.kind === 'run' || n.kind === 'node')).toEqual([])
    expect(model.regions).toEqual([])
    expect(model.links.filter(l => ['manages', 'contains', 'dependency', 'verification'].includes(l.kind))).toEqual([])
    const lead = model.nodes.find(n => n.id === 'lead')!
    expect(lead.runBadges?.map(b => b.runId)).toEqual(['r1'])
    const worker = model.nodes.find(n => n.id === 'worker')!
    expect(worker).toMatchObject({ kind: 'agent', runGlyph: { runId: 'r1', nodeId: 'report' } })
    expect(model.groups.some(g => g.kind === 'group' && g.title === 'Backend' && g.total === 1)).toBe(true)
  })

  it('an idle owner keeps its badge; a finished run leaves no badge, glyph or run count', () => {
    const idleLead = agent('lead', { state: 'idle' }), idleWorker = agent('worker', { state: 'idle', group: 'Backend' })
    expect(homeMapModel([run('r1')], [idleLead], [], { now: NOW }).nodes.find(n => n.id === 'lead')?.runBadges).toHaveLength(1)
    const finished = homeMapModel([run('r1', { finished: { ok: true, at: NOW - 5, reason: 'completed' } })], [idleLead, idleWorker], [], { now: NOW })
    expect(finished.nodes.find(n => n.id === 'lead')?.runBadges).toBeUndefined()
    expect(finished.nodes.find(n => n.id === 'worker')?.runGlyph).toBeUndefined()
    expect(finished.groups.find(g => g.kind === 'project')?.hiddenActiveRuns).toBeUndefined()
  })

  it('every non-archived agent is a group member (no hidden idle); an archived row stays out', () => {
    const old = agent('old', { state: 'idle', group: 'Backend' }), gone = { ...agent('gone', { state: 'idle', group: 'Backend' }), archived: true } as HomeAgent
    const model = homeMapModel([], [agent('busy', { group: 'Backend' }), old, gone], [], { now: NOW })
    expect(model.nodes.filter(n => n.kind === 'agent').map(n => n.id).toSorted()).toEqual(['busy', 'old'])
    expect(model.groups.find(g => g.kind === 'group' && g.title === 'Backend')).toMatchObject({ shown: 2, hiddenActivity: expect.objectContaining({ total: 0 }) })
  })
})
