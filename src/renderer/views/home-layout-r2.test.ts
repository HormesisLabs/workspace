import { expect, it } from 'vitest'
import { homeMapModel } from './home-map-model'
import { contentBox, pointAlongRoute } from './home-traffic'
import { homeProjectRegions } from './home-default-layout'
import { arrangeHome, emptyLayout, moveLayout, nodeLayoutKey } from './home-layout'
import type { GraphRunView } from './graph-model'

const now = 100000
const run = (id: string, domainId = 'a', liveAgentState = 'working'): GraphRunView => ({ runId: id, graph: id, domainId, root: `/${domainId}`, activityCheckedAt: now, nodes: { work: { paneId: id, state: 'running', liveAgentState: liveAgentState as any, attempts: 1 } }, edges: {}, verifies: {} })
it('places badges by travelled distance through bends, never by the removed nested bus coordinates', () => {
  const points = [{ x: 10, y: 20 }, { x: 10, y: 80 }, { x: 210, y: 80 }, { x: 210, y: 200 }]
  expect(pointAlongRoute(points, .35)).toEqual({ x: 83, y: 80 })
  expect(pointAlongRoute(points, 0)).toEqual(points[0])
  expect(pointAlongRoute(points, 1)).toEqual(points[3])
})
it('uses actual node extents for separated default project regions, including the workers of nested runs', () => {
  // Addendum 12: runs are not cards; their workers are ordinary members with a run glyph.
  const parent = run('parent'), child = { ...run('child'), parentRunId: 'parent', parentNodeId: 'work' }
  const runs = [parent, child, run('other', 'b')]
  const agents = [['parent', 'a'], ['child', 'a'], ['other', 'b']].map(([id, projectId]) => ({ paneId: id, sessionId: `s-${id}`, title: id, projectId, projectName: projectId, state: 'working' }))
  const model = arrangeHome(homeMapModel(runs, agents, [], { now, layoutWidth: 1600, expandedRuns: ['parent', 'child', 'other'] }), emptyLayout())
  expect(model.nodes.map(n => n.kind)).toEqual(['agent', 'agent', 'agent'])
  expect(model.nodes.every(n => n.runGlyph)).toBe(true)
  const regions = homeProjectRegions(model)
  for (const region of regions) {
    expect(region.left).toBeGreaterThanOrEqual(0); expect(region.top).toBeGreaterThanOrEqual(0)
    for (const n of model.nodes.filter(n => n.projectKey === region.key)) {
      const box = contentBox(n)
      expect(box.left).toBeGreaterThanOrEqual(region.left); expect(box.right).toBeLessThanOrEqual(region.left + region.width)
      expect(box.top).toBeGreaterThanOrEqual(region.top); expect(box.bottom).toBeLessThanOrEqual(region.bottom)
    }
  }
  expect(regions[0].left + regions[0].width).toBeLessThan(regions[1].left)
})
it('keeps manually placed cards exact when priority changes on a poll', () => {
  // Addendum 12: the 8 runs are no longer cards or a per-project run budget; their workers are the cards.
  let runs = Array.from({ length: 8 }, (_, i) => run(`r${i}`, 'a', i === 7 ? 'blocked' : 'working'))
  const agents = (list: GraphRunView[]) => list.map(r => ({ paneId: r.runId, sessionId: `s-${r.runId}`, title: r.runId, projectId: 'a', projectName: 'a', state: r.nodes.work.liveAgentState as string }))
  const options = { now, layoutWidth: 1600 }
  let layout = emptyLayout()
  const initial = arrangeHome(homeMapModel(runs, agents(runs), [], options), layout)
  const target = initial.nodes.find(n => n.id === 'r0')!, key = nodeLayoutKey(target)
  layout = moveLayout(layout, key, { x: 90, y: -30 })
  const saved = { ...layout.positions[key] }
  // An agent card is drawn relative to its group header, so compare with an unchanged poll rather than the raw anchor.
  const placed = arrangeHome(homeMapModel(runs, agents(runs), [], options), layout).nodes.find(n => nodeLayoutKey(n) === key)!
  runs = runs.toReversed().map(r => r.runId === 'r6' ? run('r6', 'a', 'blocked') : r)
  const polled = arrangeHome(homeMapModel(runs, agents(runs), [], { ...options, expandedProjects: ['a'] }), layout)
  expect(polled.nodes.filter(n => n.kind === 'run')).toHaveLength(0)
  expect(polled.nodes.filter(n => n.kind === 'agent')).toHaveLength(8)
  expect(layout.positions[key]).toEqual(saved)
  expect(placed.x).toBe(saved.x)
  expect(polled.nodes.find(n => nodeLayoutKey(n) === key)).toMatchObject({ x: placed.x, y: placed.y })
})
