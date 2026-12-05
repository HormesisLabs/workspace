import { describe, expect, it } from 'vitest'
import type { GraphRunView } from '../../views/graph-model'
import type { TerminalTab } from '../../stores/terminalStore'
import { buildGraphCatalog, graphCategorySummary, heldOrder, loadGraphsOpen, runLastActivity, runNeedsYou, saveGraphsOpen } from './graph-catalog'

const lib = (id: string, name = id, schedule?: string) => ({ id, path: `/r/.hormesis/graphs/${id}.json`, graph: { name, ...(schedule ? { schedule } : {}) } })
const run = (runId: string, id: string, extra: Partial<GraphRunView> = {}): GraphRunView =>
  ({ root: '/r', runId, graph: id, graphId: `/r/.hormesis/graphs/${id}.json`, nodes: {}, edges: {}, verifies: {}, ...extra })
const done = (at: number) => ({ finished: { ok: true, at, reason: 'completed' as const }, startedAt: at - 1 })

describe('buildGraphCatalog', () => {
  it('puts running, needs-you and scheduled workflows first, then the rest, each by last activity', () => {
    const graphs = buildGraphCatalog(
      [lib('idle-old'), lib('idle-new'), lib('nightly', 'Nightly', '0 3 * * *'), lib('live'), lib('asks'), lib('never')],
      [
        run('r-old', 'idle-old', done(100)),
        run('r-new', 'idle-new', done(900)),
        run('r-live', 'live', { startedAt: 200 }),
        run('r-asks', 'asks', { startedAt: 150, events: [{ at: 400, kind: 'prompt', text: '' }], nodes: { n: { state: 'running', agentState: 'blocked' } as never } }),
      ],
      [])
    expect(graphs.map(g => g.name)).toEqual(['asks', 'live', 'Nightly', 'idle-new', 'idle-old', 'never'])
    expect(graphs.find(g => g.name === 'asks')!.runs[0]).toMatchObject({ needsYou: true, active: true })
  })

  it('an interrupted or finished run is not attention, even if a node was left awaiting', () => {
    const [g] = buildGraphCatalog([lib('a')], [run('r', 'a', { interrupted: true, nodes: { n: { state: 'running', agentState: 'awaiting' } as never } })], [])
    expect(g.runs[0]).toMatchObject({ active: false, needsYou: false })
    expect(runNeedsYou(run('r2', 'a', { ...done(5), nodes: { n: { state: 'running', agentState: 'awaiting' } as never } }))).toBe(false)
  })

  it('keeps runs outside the library and saved-terminal runs, each once, and ties break by name', () => {
    const tab = { id: 't', graphRun: { id: 'orphan', name: 'Old flow' } } as unknown as TerminalTab
    const graphs = buildGraphCatalog([lib('b', 'Bravo'), lib('a', 'Alpha')], [run('x', 'gone', { graphId: undefined, graph: 'Legacy', finished: { ok: true, at: 0 } }), run('x', 'gone', { graphId: undefined, graph: 'Legacy' })], [tab, { ...tab, id: 't2' } as TerminalTab])
    expect(graphs.map(g => g.name)).toEqual(['Alpha', 'Bravo', 'Legacy', 'Old flow'])
    expect(graphs.find(g => g.name === 'Legacy')!.runs).toHaveLength(1)
    expect(graphs.find(g => g.name === 'Old flow')!.runs).toEqual([expect.objectContaining({ id: 'orphan', status: 'Saved terminals' })])
  })

  it('last activity is the latest of start, finish and events', () => {
    expect(runLastActivity({ startedAt: 10, finished: { ok: true, at: 30 }, events: [{ at: 20, kind: 'k', text: '' }] })).toBe(30)
    expect(runLastActivity({ startedAt: 10, events: [{ at: 50, kind: 'k', text: '' }] })).toBe(50)
    expect(runLastActivity({})).toBe(0)
  })
})

it('summarises needs-you and running runs for the collapsed row', () => {
  const graphs = buildGraphCatalog([lib('a')], [
    run('1', 'a', { nodes: { n: { state: 'running', agentState: 'awaiting' } as never } }),
    run('2', 'a'), run('3', 'a'), run('4', 'a', done(3)),
  ], [])
  expect(graphCategorySummary(graphs)).toEqual({ needsYou: 1, running: 2 })
})

it('stored category choice: null until chosen, then per project', () => {
  localStorage.clear()
  expect(loadGraphsOpen('p')).toBeNull()
  saveGraphsOpen('p', true)
  saveGraphsOpen('q', false)
  expect([loadGraphsOpen('p'), loadGraphsOpen('q')]).toEqual([true, false])
})

it('heldOrder keeps shown rows in place, appends new graphs, drops removed ones, and releases to the sorted order', () => {
  const sorted = buildGraphCatalog([lib('a'), lib('b'), lib('c')], [run('rc', 'c', { startedAt: 9 })], [])
  expect(sorted.map(g => g.name)).toEqual(['c', 'a', 'b'])
  expect(heldOrder(['a', 'gone', 'b'].map(id => `/r/.hormesis/graphs/${id}.json`), sorted, true).map(g => g.name)).toEqual(['a', 'b', 'c'])
  expect(heldOrder(['/r/.hormesis/graphs/a.json'], sorted, false).map(g => g.name)).toEqual(['c', 'a', 'b'])
})
