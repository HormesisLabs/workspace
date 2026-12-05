import { act, cleanup as cleanupAll, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ProjectGraphTree } from './ProjectGraphTree'

beforeEach(() => localStorage.clear())

it('keeps saved workflows visible without terminals and opens their exact runs', async () => {
  const path = '/repo/.hormesis/graphs/work.json'
  Object.assign(window.workspace, { graph: {
    list: vi.fn(async () => ({ graphs: [{ id: 'work', path, graph: { name: 'Queue repair' } }] })),
    status: vi.fn(async () => ({ runs: [{ root: '/repo', runId: 'run-one', graphId: path, graph: 'Queue repair', nodes: {} }] })),
  } })
  const open = vi.fn()
  render(<ProjectGraphTree domainId="d" root="/repo" tabs={[]} open={open} activeTabId={null} renderTab={() => null} />)
  fireEvent.click(await screen.findByRole('button', { name: /^Graphs \(1\)/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Expand workflow Queue repair/ }))
  fireEvent.click(screen.getByTitle('Graph run run-one'))
  expect(open).toHaveBeenCalledWith('run-one', path)
  fireEvent.click(screen.getByTitle(path))
  expect(open).toHaveBeenCalledWith(undefined, path)
})

it('reveals and selects historical runs, allows collapsing, and clears selection for terminals', async () => {
  const path = '/repo/.hormesis/graphs/work.json'
  Object.assign(window.workspace, { graph: {
    list: vi.fn(async () => ({ graphs: [{ id: 'work', path, graph: { name: 'Queue repair' } }] })),
    status: vi.fn(async () => ({ runs: [{ root: '/repo', runId: 'old-run', graphId: path, graph: 'Queue repair', nodes: {}, finished: { ok: true, at: 10 } }] })),
  } })
  const props = { domainId: 'd', root: '/repo', tabs: [], open: vi.fn(), activeTabId: null, renderTab: () => null }
  const { rerender } = render(<ProjectGraphTree {...props} selection={{ graphId: path, runId: 'old-run' }} />)
  expect(await screen.findByTitle('Graph run old-run')).toHaveAttribute('aria-current', 'page')
  expect(screen.getByTitle(path)).not.toHaveAttribute('aria-current')
  fireEvent.click(screen.getByRole('button', { name: 'Collapse workflow Queue repair' }))
  expect(screen.queryByTitle('Graph run old-run')).toBeNull()
  rerender(<ProjectGraphTree {...props} selection={{ graphId: path, runId: null }} />)
  expect(screen.getByTitle(path)).toHaveAttribute('aria-current', 'page')
  rerender(<ProjectGraphTree {...props} />)
  expect(screen.getByTitle(path)).not.toHaveAttribute('aria-current')
})

const graphApi = (graphs: Array<Record<string, unknown>>, runs: Array<Record<string, unknown>>) =>
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs })), status: vi.fn(async () => ({ runs })) } })

it('collapses every workflow under one Graphs category, closed by default, and persists the choice per project', async () => {
  graphApi([
    { id: 'a', path: '/repo/.hormesis/graphs/a.json', graph: { name: 'Alpha' } },
    { id: 'b', path: '/repo/.hormesis/graphs/b.json', graph: { name: 'Beta' } },
  ], [])
  const props = { root: '/repo', tabs: [], open: vi.fn(), activeTabId: null, renderTab: () => null }
  const { unmount } = render(<ProjectGraphTree {...props} domainId="d1" />)
  const header = await screen.findByRole('button', { name: 'Graphs (2)' })
  expect(header).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTitle('/repo/.hormesis/graphs/a.json')).toBeNull()
  fireEvent.click(header)
  expect(header).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTitle('/repo/.hormesis/graphs/a.json')).toBeInTheDocument()
  expect(localStorage.getItem('hw.sidebar.graphs.d1')).toBe('1')
  unmount()
  render(<ProjectGraphTree {...props} domainId="d1" />)
  expect(await screen.findByRole('button', { name: 'Graphs (2)' })).toHaveAttribute('aria-expanded', 'true')
  cleanupAll()
  render(<ProjectGraphTree {...props} domainId="d2" />)
  expect(await screen.findByRole('button', { name: 'Graphs (2)' })).toHaveAttribute('aria-expanded', 'false')
})

it('says on the collapsed category row when a run needs you or is running; a project without graphs keeps the header (the way to the hub) with no chevron', async () => {
  const path = '/repo/.hormesis/graphs/work.json'
  graphApi([{ id: 'work', path, graph: { name: 'Queue repair' } }],
    [{ root: '/repo', runId: 'r1', graphId: path, graph: 'Queue repair', nodes: { n: { state: 'running', attempts: 0, agentState: 'awaiting' } } },
      { root: '/repo', runId: 'r2', graphId: path, graph: 'Queue repair', nodes: { n: { state: 'running', attempts: 0 } } }])
  const props = { domainId: 'd', root: '/repo', tabs: [], open: vi.fn(), activeTabId: null, renderTab: () => null }
  const { unmount } = render(<ProjectGraphTree {...props} />)
  const header = await screen.findByRole('button', { name: 'Graphs (1), 1 needs you' })
  expect(header).toHaveAttribute('aria-expanded', 'false')
  // Icon counts, not prose (§18.4): one running run and the hand badge for the hold.
  // §9 addendum: named "Graphs", the workflow count in the count column.
  expect(within(header).getByText('Graphs')).toBeInTheDocument(); expect(header).toHaveTextContent(/1$/)
  expect(within(header).getByRole('img', { name: /1 running/ })).toBeInTheDocument()
  expect(within(header).getByRole('img', { name: '1 run needs you' })).toBeInTheDocument()
  expect(header.textContent).not.toMatch(/needs you/)
  unmount()
  graphApi([], [])
  const openHub = vi.fn()
  render(<ProjectGraphTree {...props} openHub={openHub} />)
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  const empty = screen.getByRole('button', { name: 'Graphs' })
  expect(empty).not.toHaveAttribute('aria-expanded'); expect(within(empty).queryByRole('button', { name: /graphs$/ })).toBeNull()
  fireEvent.click(empty); expect(openHub).toHaveBeenCalledTimes(1)
})

it('opens the category for a selected run without overwriting the stored choice', async () => {
  const path = '/repo/.hormesis/graphs/work.json'
  localStorage.setItem('hw.sidebar.graphs.d', '0')
  graphApi([{ id: 'work', path, graph: { name: 'Queue repair' } }], [{ root: '/repo', runId: 'r1', graphId: path, graph: 'Queue repair', nodes: {}, finished: { ok: true, at: 5 } }])
  render(<ProjectGraphTree domainId="d" root="/repo" tabs={[]} open={vi.fn()} activeTabId={null} renderTab={() => null} selection={{ graphId: path, runId: 'r1' }} />)
  expect(await screen.findByTitle('Graph run r1')).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('button', { name: 'Graphs (1)' })).toHaveAttribute('aria-expanded', 'true')
  expect(localStorage.getItem('hw.sidebar.graphs.d')).toBe('0')
})

it('holds the row order under the pointer and a menu; polls with new events, tier changes and new graphs apply on leave or gesture end', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const g = (id: string) => ({ id, path: `/repo/.hormesis/graphs/${id}.json`, graph: { name: id } })
    const r = (runId: string, id: string, extra: Record<string, unknown>) => ({ root: '/repo', runId, graphId: `/repo/.hormesis/graphs/${id}.json`, graph: id, nodes: {}, ...extra })
    let graphs = [g('alpha'), g('bravo'), g('charlie')]
    let runs = [r('a1', 'alpha', { startedAt: 100 }), r('b1', 'bravo', { startedAt: 50 }), r('c1', 'charlie', { startedAt: 5, finished: { ok: true, at: 10 } })]
    Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs })), status: vi.fn(async () => ({ runs })) } })
    const order = () => screen.getAllByRole('button', { name: /^(Expand|Collapse) workflow / }).map(b => b.getAttribute('aria-label')!.replace(/^(Expand|Collapse) workflow /, ''))
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(5100) })
    render(<ProjectGraphTree domainId="d" root="/repo" tabs={[]} open={vi.fn()} activeTabId={null} renderTab={() => null} />)
    const header = await screen.findByRole('button', { name: /^Graphs \(3\)/ })
    fireEvent.click(header)
    expect(order()).toEqual(['alpha', 'bravo', 'charlie'])
    const category = header.parentElement!
    // Pointer inside: bravo gets a newer event, charlie starts running (tier change), delta is new.
    fireEvent.pointerEnter(category)
    graphs = [...graphs, g('delta')]
    runs = [runs[0], r('b1', 'bravo', { startedAt: 50, events: [{ at: 500, kind: 'k', text: '' }] }), r('c2', 'charlie', { startedAt: 600 }), runs[2]]
    await poll()
    expect(screen.getByRole('button', { name: /^Graphs \(4\)/ })).toBeInTheDocument()
    expect(order()).toEqual(['alpha', 'bravo', 'charlie', 'delta'])
    await poll()
    expect(order()).toEqual(['alpha', 'bravo', 'charlie', 'delta'])
    fireEvent.pointerLeave(category)
    expect(order()).toEqual(['charlie', 'bravo', 'alpha', 'delta'])
    // A right-click menu inside holds too, for at most 10 s after the gesture.
    fireEvent.contextMenu(screen.getByTitle('/repo/.hormesis/graphs/alpha.json'))
    runs = [r('a1', 'alpha', { startedAt: 100, events: [{ at: 900, kind: 'k', text: '' }] }), ...runs.slice(1)]
    await poll()
    expect(order()).toEqual(['charlie', 'bravo', 'alpha', 'delta'])
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(order()).toEqual(['alpha', 'charlie', 'bravo', 'delta'])
  } finally {
    vi.useRealTimers()
  }
})

it('§9 addendum: the header label opens the hub (the chevron toggles) and is the Tier 1 row while the hub is on screen', async () => {
  const path = '/repo/.hormesis/graphs/work.json'
  graphApi([{ id: 'work', path, graph: { name: 'Queue repair' } }], [])
  const openHub = vi.fn()
  render(<ProjectGraphTree domainId="d-hub" root="/repo" tabs={[]} open={vi.fn()} activeTabId={null} renderTab={() => null} openHub={openHub} hubSelected />)
  const header = await screen.findByRole('button', { name: 'Graphs (1)' })
  expect(header).toHaveAttribute('aria-current', 'page')
  fireEvent.click(header)
  expect(openHub).toHaveBeenCalledTimes(1); expect(header).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(within(header).getByRole('button', { name: 'Expand graphs' }))
  expect(openHub).toHaveBeenCalledTimes(1); expect(header).toHaveAttribute('aria-expanded', 'true')
})
