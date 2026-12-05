import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AgentGraphView } from './AgentGraph'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'

function setupViewer() {
  const tab: TerminalTab = { id: 'viewer', domainId: null, cwd: '/repo', title: 'Graphs', tree: { kind: 'leaf', id: 'view', sessionId: '' }, activePaneId: 'view' }
  useTerminalStore.setState({ tabs: { viewer: tab } })
  useDomainStore.setState({ domains: [] })
  return tab
}

it('waits for slow reads before polling again so their results can be displayed', async () => {
  vi.useFakeTimers()
  try {
    setupViewer()
    let resolve!: (value: { graphs: [] }) => void
    const list = vi.fn(() => new Promise<{ graphs: [] }>(r => { resolve = r }))
    Object.assign(window.workspace, { graph: { list, status: vi.fn(async () => ({ runs: [] })) } })
    const view = render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(list).toHaveBeenCalledTimes(1)
    await act(async () => { resolve({ graphs: [] }) })
    expect(screen.queryByText('Loading…')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(list).toHaveBeenCalledTimes(2)
    view.unmount()
  } finally { vi.useRealTimers() }
})

const entry = {
  id: 'work', errors: [], edges: {}, verifies: {}, schedule: {},
  graph: { name: 'Old project workflow', nodes: {}, params: { task: { default: 'Old incident' } } },
}

it('shows one requested run canvas and separates it from workflow definitions', async () => {
  setupViewer()
  const run = (runId: string) => ({ runId, root: '/repo', graph: runId, graphId: '/repo/.hormesis/graphs/work.json', nodes: {}, edges: {}, verifies: {} })
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [entry] })), status: vi.fn(async () => ({ runs: [run('one'), run('two')] })) } })
  const props = { tabId: 'viewer', paneId: 'view', visible: true }
  const { rerender } = render(<AgentGraphView {...props} state={{ runId: 'one', navigationAt: 1 }} />)
  await screen.findByRole('region', { name: 'one canvas' })
  expect(screen.queryByRole('region', { name: 'two canvas' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Old project workflow canvas' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Workflow' }))
  expect(screen.getByRole('region', { name: 'Old project workflow canvas' })).toBeInTheDocument()
  rerender(<AgentGraphView {...props} state={{ runId: 'one', navigationAt: 2 }} />)
  expect(screen.getByRole('region', { name: 'one canvas' })).toBeInTheDocument()
})

it('clears old project graphs and parameter drafts immediately when the project changes', async () => {
  const tab = setupViewer()
  let resolve!: (value: { graphs: typeof entry[] }) => void
  const list = vi.fn().mockResolvedValueOnce({ graphs: [entry] }).mockImplementationOnce(() => new Promise(r => { resolve = r }))
  Object.assign(window.workspace, { graph: { list, status: vi.fn(async () => ({ runs: [] })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
  fireEvent.click(await screen.findByRole('button', { name: /Old project workflow/ }))
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Private old project draft' } })
  act(() => { useTerminalStore.setState({ tabs: { viewer: { ...tab, cwd: '/new' } } }) })
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
  expect(screen.getByText('Loading…')).toBeInTheDocument()
  await act(async () => { resolve({ graphs: [entry] }) })
  fireEvent.click(screen.getByRole('button', { name: /Old project workflow/ }))
  expect(screen.getByRole('textbox')).toHaveValue('Old incident')
  expect(list).toHaveBeenLastCalledWith({ root: '/new' })
})

it('passes an explicitly cleared parameter instead of silently rerunning its default', async () => {
  setupViewer()
  const run = vi.fn(async () => ({ errors: ['task is required'] }))
  Object.assign(window.workspace, { graph: { run, list: vi.fn(async () => ({ graphs: [entry] })), status: vi.fn(async () => ({ runs: [] })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
  fireEvent.click(await screen.findByRole('button', { name: /Old project workflow/ }))
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  await waitFor(() => expect(run).toHaveBeenCalledWith({ root: '/repo', graph: 'work', domainId: null, params: { task: '' } }))
  expect(await screen.findByText('work: task is required')).toBeInTheDocument()
})

it('shows loading errors instead of claiming the project has no graphs, and can retry', async () => {
  const tab: TerminalTab = { id: 'viewer', domainId: null, cwd: '/repo', title: 'Graphs', tree: { kind: 'leaf', id: 'view', sessionId: '' }, activePaneId: 'view' }
  useTerminalStore.setState({ tabs: { viewer: tab } })
  useDomainStore.setState({ domains: [] })
  const list = vi.fn().mockRejectedValueOnce(new Error('read failed')).mockResolvedValue({ graphs: [] })
  Object.assign(window.workspace, { graph: { list, status: vi.fn(async () => ({ runs: [] })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('read failed')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

it('shows only this project’s runs and opens the selected node’s actual tab and pane', async () => {
  const tab: TerminalTab = { id: 'viewer', domainId: null, cwd: '/repo', title: 'Graphs', tree: { kind: 'leaf', id: 'view', sessionId: '' }, activePaneId: 'view' }
  const target: TerminalTab = { ...tab, id: 'agent', title: 'Agent', tree: { kind: 'leaf', id: 'node-pane', sessionId: 'pty' }, activePaneId: 'node-pane' }
  const stop = vi.fn(async () => ({ stopped: true }))
  const activate = vi.fn(async () => {})
  const pane = vi.fn(async () => {})
  useTerminalStore.setState({ tabs: { viewer: tab }, setActiveTab: activate })
  useDomainStore.setState({ domains: [] })
  const run = (root: string, graph: string) => ({ root, graph, runId: graph, nodes: { impl: { state: 'running', attempts: 0, paneId: 'node-pane' } }, edges: {}, verifies: {} })
  Object.assign(window.workspace, {
    graph: { stop, list: vi.fn(async () => ({ graphs: [] })), status: vi.fn(async () => ({ runs: [run('/repo', 'local-run'), run('/other', 'other-run')] })) },
    tabs: { snapshot: vi.fn(async () => ({ tabs: { agent: target } })), setActivePane: pane },
  })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
  fireEvent.click(await screen.findByRole('button', { name: /local-run/ }))
  await screen.findByRole('region', { name: 'local-run canvas' })
  expect(screen.queryByText(/other-run/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^impl/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Open agent terminal' }))
  await waitFor(() => expect(activate).toHaveBeenCalledWith(null, 'agent'))
  expect(pane).toHaveBeenCalledWith('agent', 'node-pane')
  vi.mocked(window.workspace.tabs.snapshot).mockResolvedValueOnce({ tabs: {} } as Awaited<ReturnType<typeof window.workspace.tabs.snapshot>>)
  fireEvent.click(screen.getByRole('button', { name: 'Open agent terminal' }))
  expect(await screen.findByText('This agent terminal has been closed.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Stop scheduling' }))
  await waitFor(() => expect(stop).toHaveBeenCalledWith({ runId: 'local-run' }))
})

it('keeps same-name workflows separate and scopes history by source identity', async () => {
  setupViewer()
  const runs = [
    { runId: 'older', graph: 'Same name', graphId: '/repo/.hormesis/graphs/a.json', root: '/repo', startedAt: 1, nodes: {}, edges: {}, verifies: {}, finished: { ok: true, at: 2 } },
    { runId: 'current', graph: 'Same name', graphId: '/repo/.hormesis/graphs/a.json', root: '/repo', startedAt: 3, nodes: {}, edges: {}, verifies: {} },
    { runId: 'different', graph: 'Same name', graphId: '/repo/.hormesis/graphs/b.json', root: '/repo', startedAt: 4, nodes: {}, edges: {}, verifies: {} },
  ]
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [] })), status: vi.fn(async () => ({ runs })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{ runId: 'older' }} />)
  const select = await screen.findByRole('combobox', { name: 'Selected run' })
  expect(select).toHaveAttribute('data-value', 'older')
  fireEvent.click(select)
  expect(screen.getAllByRole('option')).toHaveLength(2)
  expect(screen.queryByRole('option', { name: /different/ })).toBeNull()
})

it('publishes graph, run and overview selection from in-page navigation', async () => {
  const { useGraphSelection } = await import('../stores/graphSelection')
  setupViewer()
  const graphId = '/repo/.hormesis/graphs/work.json'
  const run = { root: '/repo', graphId, graph: 'Work', runId: 'run-one', nodes: {}, edges: {}, verifies: {} }
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [{ ...entry, path: graphId }] })), status: vi.fn(async () => ({ runs: [run] })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{}} />)
  fireEvent.click(await screen.findByRole('button', { name: /Old project workflow/ }))
  await waitFor(() => expect(useGraphSelection.getState().panes['viewer:view']).toEqual({ graphId, runId: null }))
  fireEvent.click(screen.getByRole('combobox', { name: 'Selected run' }))
  fireEvent.click(screen.getByRole('option'))
  expect(useGraphSelection.getState().panes['viewer:view']).toEqual({ graphId, runId: 'run-one' })
  fireEvent.click(screen.getByRole('button', { name: 'Workflow' }))
  expect(useGraphSelection.getState().panes['viewer:view']).toEqual({ graphId, runId: null })
  fireEvent.click(screen.getByRole('button', { name: 'All graphs' }))
  expect(useGraphSelection.getState().panes['viewer:view']).toEqual({ graphId: null, runId: null })
})

it('uses readable run labels instead of fragments of internal IDs', async () => {
  setupViewer()
  const runs = ['demo-parallel', 'demo-parallel-history'].map((runId, index) => ({ runId, root: '/repo', graph: 'Queue investigation', graphId: '/repo/queue.json', startedAt: 2000 - index * 1000, nodes: {}, edges: {}, verifies: {} }))
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [] })), status: vi.fn(async () => ({ runs })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{ runId: 'demo-parallel' }} />)
  const selector = await screen.findByRole('combobox', { name: 'Selected run' })
  expect(selector).toHaveAttribute('title', 'demo-parallel')
  fireEvent.click(selector)
  const options = screen.getAllByRole('option')
  expect(options.map(o => o.textContent)).toEqual([expect.stringMatching(/Run 2 ·/), expect.stringMatching(/Run 1 ·/)])
})

it('opens a historical run from history without leaving a duplicate canvas in the list', async () => {
  setupViewer()
  const runs = ['latest', 'prior'].map((runId, index) => ({ runId, root: '/repo', graph: 'Queue', graphId: '/repo/queue.json', startedAt: 2000 - index * 1000, nodes: {}, edges: {}, verifies: {} }))
  Object.assign(window.workspace, { graph: { list: vi.fn(async () => ({ graphs: [] })), status: vi.fn(async () => ({ runs })) } })
  render(<AgentGraphView tabId="viewer" paneId="view" visible state={{ runId: 'latest' }} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Runs · 2' }))
  expect(screen.queryByRole('region', { name: 'Queue canvas' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Run 1 ·/ }))
  expect(screen.getByRole('combobox', { name: 'Selected run' })).toHaveAttribute('data-value', 'prior')
  expect(screen.getByRole('region', { name: 'Queue canvas' })).toBeInTheDocument()
})
