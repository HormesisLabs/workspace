import { expect, it } from 'vitest'
import { homeMapModel } from './home-map-model'
import type { GraphRunView } from './graph-model'
it('runs are never map nodes (Addendum 12): a node agent is an ordinary member with a run glyph, idle agents are members too, and no run links are drawn', () => {
  const run: GraphRunView = { runId: 'run', graph: 'Repair', root: '/project', startedAt: Date.now(), nodes: { work: { state: 'running', attempts: 1, paneId: 'p' }, verify: { state: 'pending', attempts: 0 } }, edges: {}, verifies: { verify: 'work' } }
  const agents = [{ sessionId: 's', paneId: 'p', title: 'Work', state: 'working' }, { sessionId: 'idle', paneId: 'idle', title: 'Idle', state: 'idle' }]
  for (const options of [{}, { expandedRuns: ['run'] }]) {
    const model = homeMapModel([run, { ...run, runId: 'old', finished: { ok: true, at: 1 } }], agents, [], options)
    expect(model.nodes.map(n => [n.id, n.kind])).toEqual([['p', 'agent'], ['idle', 'agent']])
    expect(model.regions).toEqual([])
    expect(model.links).toEqual([])
    expect(model.nodes[0].runGlyph).toMatchObject({ runId: 'run', nodeId: 'work' })
    expect(model.nodes[1].runGlyph).toBeUndefined()
  }
})
it('a quiet peer is a member either way; a delivered handoff draws the message arrow', () => {
  const lead = { sessionId: 'lead', paneId: 'lead', title: 'Lead', state: 'idle' }
  const worker = { sessionId: 'worker', paneId: 'worker', title: 'Worker', state: 'working' }
  const receipt = { id: 'm', at: 1, updatedAt: 1, source: lead, target: worker, kind: 'review' as const, status: 'delivered' as const, text: 'Review', truncated: false }
  expect(homeMapModel([], [lead, worker], []).nodes).toHaveLength(2)
  const model = homeMapModel([], [lead, worker], [receipt], { now: 2 })
  expect(model.nodes).toHaveLength(2)
  expect(model.links).toEqual([expect.objectContaining({ from: 'lead', to: 'worker', kind: 'message', count: 1 })])
})

it('decays human recency without considering terminal output, and keeps attention/pins largest', async () => {
  const { relevance } = await import('./home-map-model')
  const now = 10_000_000
  const fresh = relevance('idle', now, false, now)
  const older = relevance('idle', now - 1_800_000, false, now)
  expect(fresh.radius).toBeGreaterThan(older.radius)
  expect(fresh.opacity).toBeGreaterThan(older.opacity)
  expect(relevance('awaiting', undefined, false, now).radius).toBe(44)
  expect(relevance('idle', undefined, true, now).radius).toBe(44)
  expect(relevance('working', undefined, false, now).radius).toBeGreaterThan(relevance('idle', undefined, false, now).radius)
})
it('includes recently used quiet agents, groups each project once, and does not move nodes as scores decay', () => {
  const now = 10_000_000
  const agents = [{ sessionId: 'a', paneId: 'a', tabId: 'a', projectId: 'project', projectName: 'Project', title: 'Lead', state: 'idle' }, { sessionId: 'b', paneId: 'b', tabId: 'b', projectId: 'project', projectName: 'Project', title: 'Worker', state: 'working' }]
  const first = homeMapModel([], agents, [], { now, recent: { a: now } })
  const later = homeMapModel([], agents, [], { now: now + 1_800_000, recent: { a: now } })
  expect(first.groups.filter(g => g.kind === 'project')).toHaveLength(1)
  expect(first.nodes).toHaveLength(2)
  expect(later.nodes.map(n => [n.id, n.x, n.y])).toEqual(first.nodes.map(n => [n.id, n.x, n.y]))
  expect(later.nodes.find(n => n.id === 'a')!.radius).toBeLessThan(first.nodes.find(n => n.id === 'a')!.radius!)
})

it('search, selection and group disclosure never change layout membership', () => {
  const agents = [{ sessionId: 'codex', paneId: 'codex', title: 'Persistent Codex QA', projectName: 'BirdBite', state: 'starting' }]
  // Every non-archived agent is a member; low-relevance members are compressed in place, not hidden.
  expect(homeMapModel([], agents, []).nodes.map(n => n.id)).toEqual(['codex'])
  expect(homeMapModel([], agents, [], { query: 'codex qa' }).nodes.map(n => n.id)).toEqual(['codex'])
  expect(homeMapModel([], agents, [], { selectedPaneId: 'codex' }).nodes.map(n => n.id)).toEqual(['codex'])
  expect(homeMapModel([], agents, [], { expandedGroups: ['BirdBite::Ungrouped'] }).nodes.map(n => n.id)).toEqual(['codex'])
  expect(homeMapModel([], [{ ...agents[0], archived: true } as never], []).nodes).toEqual([])
})

it('uses a receipt far older than the window only as history, not as an arrow', () => {
  const now = 100_000_000
  const lead = { sessionId: 'lead', paneId: 'lead', title: 'Lead', state: 'working' }
  const worker = { sessionId: 'worker', paneId: 'worker', title: 'Worker', state: 'working' }
  const receipt = { id: 'm', at: now - 3 * 86_400_000, updatedAt: 1, source: lead, target: worker, kind: 'review' as const, status: 'delivered' as const, text: 'Review', truncated: false }
  expect(homeMapModel([], [lead, worker], [receipt], { now }).links).toEqual([])
  expect(homeMapModel([], [lead, worker], [receipt], { now, messageWindowMs: 7 * 86_400_000 }).links).toHaveLength(1)
})

it('shows the real cross-project handoff: an unidentified sender stays unidentified, a recorded coordinator carries its run badge', () => {
  const now = 50_000_000
  const orch = { sessionId: 'orch-s', paneId: 'orch', tabId: 'o', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Lead', title: 'Orchestrator', state: 'working' }
  const lead = { sessionId: 'lead-s', paneId: 'lead', tabId: 'l', projectId: 'bb', projectName: 'BirdBite', group: 'Lead', title: 'BirdBite Codex Lead', state: 'idle' }
  const worker = { sessionId: 'w-s', paneId: 'w', tabId: 'w', projectId: 'bb', projectName: 'BirdBite', title: 'rendering_edges', state: 'working' }
  const run = { runId: 'r', graph: 'Pipeline completion', root: '/bb', domainId: 'bb', activityCheckedAt: now, launchedBy: { sessionId: 'lead-s', paneId: 'lead', title: 'BirdBite Codex Lead' },
    nodes: { rendering_edges: { state: 'running', attempts: 0, paneId: 'w', liveAgentState: 'working' } }, edges: {}, verifies: {} } as never
  const external = { id: 'ef8f6e82', at: now - 60_000, updatedAt: now, source: { sessionId: 'external', title: 'Unidentified caller' }, target: orch, kind: 'delegation' as const, status: 'delivered' as const, text: 'Home work', truncated: false }
  const identified = { ...external, id: 'next', source: lead }
  const model = homeMapModel([run], [orch, lead, worker], [external, identified], { now })
  const ids = model.nodes.map(n => n.id)
  expect(ids).not.toContain('card:r')
  expect(ids).toContain('lead')
  expect(ids).not.toContain('external')
  expect(model.unknownHistory.flatMap(c => c.items)).toEqual([external])
  // Addendum 12: the worker is an ordinary member with a run glyph; the run rides on its coordinator as a badge.
  expect(model.nodes.find(n => n.id === 'w')?.runGlyph).toMatchObject({ runId: 'r', nodeId: 'rendering_edges' })
  expect(model.nodes.find(n => n.id === 'lead')?.runBadges?.map(b => b.runId)).toEqual(['r'])
  expect(model.links.some(l => l.kind === 'manages')).toBe(false)
  const messages = model.links.filter(l => l.kind === 'message')
  expect(messages.map(l => [l.from, l.to])).toEqual(expect.arrayContaining([['lead', 'orch']]))
  expect(messages.every(l => l.crossProject || l.from === 'external')).toBe(true)
  expect(model.groups.filter(g => g.kind === 'project').map(g => g.title)).toEqual(['BirdBite', 'HormesisWorkspace'])
})

it('collapses a group to its counts without moving other projects\' agents unpredictably', () => {
  const agents = [
    { sessionId: 'a', paneId: 'a', projectId: 'p', projectName: 'P', group: 'Backend', title: 'A', state: 'working' },
    { sessionId: 'b', paneId: 'b', projectId: 'p', projectName: 'P', group: 'Backend', title: 'B', state: 'awaiting' },
  ]
  const open = homeMapModel([], agents, [])
  const closed = homeMapModel([], agents, [], { collapsedGroups: ['p::Backend'] })
  expect(open.nodes).toHaveLength(2)
  expect(closed.nodes).toHaveLength(1)
  expect(closed.nodes[0].kind).toBe('group')
  expect(closed.groups.find(g => g.kind === 'group')).toMatchObject({ collapsed: true, working: 1, needs: 0, waiting: 1, total: 2 })
})

it('a recorded subgraph rides on its parent run owner when its supervising node has no pane; no boundary, card or link is drawn', () => {
  const now = 70_000_000
  const parent = { runId: 'p', graph: 'Console', graphId: 'g', root: '/hw', domainId: 'hw', startedAt: now - 1000, activityCheckedAt: now, launchedBy: { sessionId: 'lead-s', paneId: 'lead', title: 'Lead' },
    nodes: { console: { state: 'running', attempts: 0, paneId: 'c', liveAgentState: 'working' }, integrate: { state: 'pending', attempts: 0 } }, edges: { integrate: ['console'] }, verifies: {} } as never
  const child = { runId: 'k', graph: 'Fast switching', root: '/hw', domainId: 'hw', parentRunId: 'p', parentNodeId: 'integrate', startedAt: now - 500, activityCheckedAt: now,
    nodes: { switching: { state: 'running', attempts: 0, paneId: 's', liveAgentState: 'working' } }, edges: {}, verifies: {} } as never
  const unrelated = { runId: 'u', graph: 'Other', root: '/hw', domainId: 'hw', startedAt: now - 2000, activityCheckedAt: now, nodes: { a: { state: 'pending', attempts: 0 } }, edges: {}, verifies: {} } as never
  const agents = ['lead', 'c', 's'].map(p => ({ sessionId: `${p}-s`, paneId: p, projectId: 'hw', projectName: 'HW', title: p, state: 'working' }))
  const model = homeMapModel([parent, child, unrelated], agents, [], { now })
  expect(model.nodes.filter(n => n.kind === 'run' || n.kind === 'node')).toEqual([])
  expect(model.regions).toEqual([])
  expect(model.links.some(l => l.kind === 'manages')).toBe(false)
  // The unrelated run has no recorded owner, so it gets no fabricated host.
  expect(model.nodes.find(n => n.id === 'lead')?.runBadges?.map(b => b.runId).sort()).toEqual(['k', 'p'])
  expect(model.nodes.find(n => n.id === 's')?.runGlyph).toMatchObject({ runId: 'k' })
  expect(model.nodes.find(n => n.id === 'c')?.runGlyph).toMatchObject({ runId: 'p' })
})

it('shows a recorded graph step as passed or being checked in the owner badge even when its pane is idle', () => {
  const now = 80_000_000
  const run = { runId: 'r', graph: 'G', root: '/p', domainId: 'p', activityCheckedAt: now, launchedBy: { sessionId: 'pa', paneId: 'pa', title: 'pa' },
    nodes: { a: { state: 'passed', attempts: 0, paneId: 'pa', liveAgentState: 'idle' }, b: { state: 'awaiting-verify', attempts: 0, paneId: 'pb', liveAgentState: 'idle' }, b_review: { state: 'running', attempts: 0, paneId: 'pr', liveAgentState: 'working' } },
    edges: { b: ['a'], b_review: ['b'] }, verifies: { b_review: 'b' } } as never
  const agents = ['pa', 'pb', 'pr'].map(p => ({ sessionId: p, paneId: p, title: p, state: p === 'pr' ? 'working' : 'idle' }))
  const model = homeMapModel([run], agents, [], { now, expandedRuns: ['r'] })
  expect(model.nodes.filter(n => n.kind === 'node')).toEqual([])
  const [badge] = model.nodes.find(n => n.id === 'pa')!.runBadges!
  expect(badge.steps.map(s => [s.name, s.state]).sort()).toEqual([['a', 'passed'], ['b review', 'running'], ['b', 'verify']])
  expect(badge.steps.find(s => s.id === 'b_review')?.checks).toBe('b')
  expect(model.nodes.filter(n => n.runGlyph).map(n => n.id).sort()).toEqual(['pa', 'pb', 'pr'])
})
