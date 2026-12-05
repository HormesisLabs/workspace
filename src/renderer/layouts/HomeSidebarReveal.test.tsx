import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'

/**
 * Home → sidebar selection, end to end through the REAL WorkspaceLayout sidebar,
 * the REAL Home view (AgentInteractions + HomeActivityMap) and the REAL stores.
 * Only the terminal grid, the preview panel, the agents pill and the panel
 * library (no layout engine in happy-dom) are stubbed.
 *
 * User report: "selecting an agent in Home must also select SAME agent in left
 * pane lists."
 */

// release130 is built with agentGraphs ON (scripts/founder-build.mjs flips it);
// source defaults it OFF. Both sidebar shapes are exercised.
const flags = vi.hoisted(() => ({ agentGraphs: true }))
vi.mock('../../shared/feature-flags', async (original) => {
  const real = (await original()) as { FEATURES: Record<string, unknown> }
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, p) => (p === 'agentGraphs' ? flags.agentGraphs : t[p as string]) }) }
})
vi.mock('../components/terminal/TerminalGrid', () => ({ TerminalGrid: () => <div data-testid="grid" /> }))
vi.mock('../components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

/** window.workspace: every call resolves, `on*` subscriptions return an unsubscribe;
 *  `data` supplies the answers this test cares about. */
function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || (p === 'agentPanesPoll' && !data.agentPanesPoll) ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { useHome } = await import('../lib/open-home')
const { useTerminalStore } = await import('../stores/terminalStore')
type TerminalTab = import('../stores/terminalStore').TerminalTab

const RAIL = 'bg-[rgb(var(--selection))]' // 424: the rail is the map ring's colour
const leaf = (id: string, sessionId = `${id}-s`) => ({ kind: 'leaf', id, sessionId, paneKind: 'claude' }) as SplitNode
const tab = (id: string, domainId: string, title: string, extra: Partial<TerminalTab> = {}): TerminalTab =>
  ({ id, domainId, cwd: '/w', title, tree: leaf(`${id}-p`), activePaneId: `${id}-p`, ...extra })

const HOME_PROJECT = { id: 'd-home', name: 'HomeProj', isActive: true } as Domain
const ROBO = { id: 'd-robo', name: 'Roboshop', isActive: true, projectPath: '/robo' } as Domain
const FOLDER = { id: 'd-folder', name: 'Clients', isActive: true } as Domain
const BILLY = { id: 'd-billy', name: 'BirdBite', isActive: true, parentId: 'd-folder', projectPath: '/billy' } as Domain
const DOMAINS = [HOME_PROJECT, ROBO, FOLDER, BILLY]

let agents: Array<Record<string, unknown>>
let runs: Array<Record<string, unknown>>
const tier1 = () => [...document.querySelectorAll<HTMLElement>('button[data-tab-row], button[data-recent-row]')]
  .filter(b => [...b.querySelectorAll('span')].some(s => s.className.includes('w-[3px]') && s.className.includes(RAIL)))
  .map(b => b.getAttribute('data-tab-row') ?? b.getAttribute('data-recent-row'))
const treeRow = (tabId: string) => document.querySelector<HTMLElement>(`nav [data-tab-row="${tabId}"]`)

function seed(tabs: TerminalTab[]) {
  const tabsByDomain: Record<string, string[]> = {}
  for (const t of tabs) (tabsByDomain[t.domainId!] ??= []).push(t.id)
  useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])), tabsByDomain, activeTabByDomain: { 'd-home': 'home-1', 'd-robo': 'robo-1', 'd-billy': 'billy-1' } })
}
const agentFor = (t: TerminalTab, projectId: string, group?: string) =>
  ({ sessionId: `${t.id}-s`, paneId: `${t.id}-p`, tabId: t.id, title: t.title, projectId, projectName: projectId, group, state: 'working', kind: 'claude' })

let scrolled: Element[]
const onSelectDomain = vi.fn<(domain: Domain) => void>()
let navigations: unknown[]
const onNavigate = (e: Event) => navigations.push((e as CustomEvent).detail)

beforeEach(() => {
  flags.agentGraphs = true
  localStorage.clear()
  scrolled = []
  navigations = []
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  const home1 = tab('home-1', 'd-home', 'home lead')
  const robo1 = tab('robo-1', 'd-robo', 'robo idle')
  const roboWorker = tab('robo-w', 'd-robo', 'Robo worker', { group: 'Backend' })
  const graphWorker = tab('graph-w', 'd-robo', 'Graph worker', { graphRun: { id: 'run-1', name: 'Feature', nodeId: 'implement', graphId: '/robo/.hormesis/graphs/feature.json' } as TerminalTab['graphRun'] })
  const billy1 = tab('billy-1', 'd-billy', 'Billy worker')
  seed([home1, robo1, roboWorker, graphWorker, billy1])
  agents = [agentFor(home1, 'd-home'), agentFor(roboWorker, 'd-robo', 'Backend'), agentFor(graphWorker, 'd-robo'), agentFor(billy1, 'd-billy')]
  runs = [{ runId: 'run-1', graph: 'Feature', graphId: '/robo/.hormesis/graphs/feature.json', root: '/robo', domainId: 'd-robo', startedAt: 1, params: {},
    nodes: { implement: { state: 'running', attempts: 0, paneId: 'graph-w-p', sessionId: 'graph-w-s' } }, edges: { implement: [] }, verifies: {} }]
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    agentPanes: () => agents,
    agentInteractions: () => [],
    recentAgentTabs: () => [],
    'graph.status': () => ({ runs }),
    'graph.list': (({ root }: { root: string }) => ({ graphs: root === '/robo' ? [{ id: 'feature', path: '/robo/.hormesis/graphs/feature.json', graph: { name: 'Feature' } }] : [] })) as never,
    'settings.get': () => ({ ui: { revealActiveInProjects: true } }),
  })
  onSelectDomain.mockClear()
  window.addEventListener('workspace-navigate', onNavigate)
  useHome.setState({ open: true, terminal: undefined })
  // The map shows a run's workers once its card is expanded (a map preference).
  localStorage.setItem('home-expanded-runs', JSON.stringify(['run-1']))
})
afterEach(() => { window.removeEventListener('workspace-navigate', onNavigate); cleanup(); vi.unstubAllGlobals() })

async function mount() {
  const view = render(<WorkspaceLayout domains={DOMAINS} activeDomain={HOME_PROJECT} onSelectDomain={onSelectDomain} />)
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  return view
}
async function clickMapAgent(name: RegExp, index = 0) {
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  // Map cards only: sidebar rows now carry badge controls whose labels start with the agent's name.
  const node = (await screen.findAllByRole('button', { name })).filter(b => !b.closest('[data-sidebar-status]'))[index]
  const camera = document.querySelector('svg[aria-label="Workspace activity map"]')?.getAttribute('viewBox')
  fireEvent.click(node)
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  return camera
}

describe('map click selects the same pane in the sidebar', () => {
  it('collapsed project + collapsed group: expands only the ancestors, marks the exact row, scrolls it in', async () => {
    localStorage.setItem('hw.sidebar.groups.d-robo', JSON.stringify(['Backend']))
    await mount()
    expect(treeRow('robo-w')).toBeNull() // project collapsed by default
    const camera = await clickMapAgent(/^Robo worker/)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { paneId: 'robo-w-p', tabId: 'robo-w' } })
    await waitFor(() => expect(treeRow('robo-w')).not.toBeNull())
    expect(tier1()).toEqual(['robo-w'])
    expect(scrolled).toContain(treeRow('robo-w'))
    // Home kept, no navigation, project unchanged, camera untouched.
    expect(onSelectDomain).not.toHaveBeenCalled()
    expect(navigations).toEqual([])
    expect(document.querySelector('svg[aria-label="Workspace activity map"]')?.getAttribute('viewBox')).toBe(camera)
  })

  it('graph run worker: expands the workflow and run, marks the worker once', async () => {
    await mount()
    await clickMapAgent(/^Graph worker · /)
    expect(useHome.getState().terminal?.paneId).toBe('graph-w-p')
    await waitFor(() => expect(treeRow('graph-w')).not.toBeNull())
    expect(document.querySelectorAll('nav [data-tab-row="graph-w"]')).toHaveLength(1)
    expect(tier1()).toEqual(['graph-w'])
    expect(scrolled).toContain(treeRow('graph-w'))
  })

  it('project inside a collapsed folder: opens the folder and the project', async () => {
    localStorage.setItem('hw.sidebar.children.d-folder', '0')
    await mount()
    expect(treeRow('billy-1')).toBeNull()
    await clickMapAgent(/^Billy worker/)
    expect(useHome.getState().terminal?.paneId).toBe('billy-1-p')
    await waitFor(() => expect(treeRow('billy-1')).not.toBeNull())
    expect(tier1()).toEqual(['billy-1'])
  })
})

describe('reveal respects the human and survives churn', () => {
  it('a workflow and run the human collapsed are re-opened by a NEW map selection only — polls never re-open them', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    useHome.setState({ open: true, terminal: { tabId: 'home-1', paneId: 'home-1-p', title: 'home lead' } })
    await mount()
    // Explicitly collapsed by the human (expand, then collapse), not merely default-closed.
    // §9 addendum: the header's label opens the hub; the chevron expands the workflows.
    fireEvent.click(await screen.findByRole('button', { name: 'Expand graphs' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Expand workflow Feature' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse workflow Feature' }))
    expect(treeRow('graph-w')).toBeNull()
    await clickMapAgent(/^Graph worker · /)
    await waitFor(() => expect(treeRow('graph-w')).not.toBeNull())
    // The human closes the run again; status/agent polls and store churn follow.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse agents for Feature' }))
    expect(treeRow('graph-w')).toBeNull()
    await act(async () => {
      runs = [...runs]
      agents = agents.map(a => ({ ...a }))
      useTerminalStore.getState().hydrate({ ...useTerminalStore.getState() })
      await new Promise(r => setTimeout(r, 5200)) // Home + graph tree poll interval
    })
    expect(treeRow('graph-w')).toBeNull()
    expect(useHome.getState().terminal?.paneId).toBe('graph-w-p')
  }, 10_000)

  it('sidebar order is agent groups → Graphs → Archived: archived tabs stay last', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    // 319: the Archived section holds the Archived tier (stamped by main's tier pass), not every asleep tab.
    const old = tab('robo-old', 'd-robo', 'Old worker', { tree: { ...leaf('robo-old-p'), archived: { at: Date.now() - 3600_000, reason: 'idle', archivedTierAt: Date.now() } } as SplitNode })
    seed([...Object.values(useTerminalStore.getState().tabs), old])
    await mount()
    const graphs = await screen.findByRole('button', { name: /^Graphs \(1\)/ })
    const archived = document.querySelector('nav button[title^="Archived:"]')!
    const backend = document.querySelector('nav button[title="Backend"]')!
    expect(archived).toHaveTextContent(/Archived\s*1/)
    expect(backend.compareDocumentPosition(graphs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(graphs.compareDocumentPosition(archived) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a Graphs category the human collapsed is re-opened by a NEW map selection only, and sits after the agent groups', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    localStorage.setItem('hw.sidebar.graphs.d-robo', '0')
    useHome.setState({ open: true, terminal: { tabId: 'home-1', paneId: 'home-1-p', title: 'home lead' } })
    await mount()
    const category = await screen.findByRole('button', { name: /^Graphs \(1\)/ })
    expect(category).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /workflow Feature/ })).toBeNull()
    // Agents first: the Backend group and the loose tabs precede the category.
    const backend = document.querySelector('nav button[title="Backend"]')!
    expect(backend.compareDocumentPosition(category) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(treeRow('robo-1')!.compareDocumentPosition(category) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await clickMapAgent(/^Graph worker · /)
    await waitFor(() => expect(treeRow('graph-w')).not.toBeNull())
    expect(category).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(within(category).getByRole('button', { name: 'Collapse graphs' }))
    expect(treeRow('graph-w')).toBeNull()
    expect(localStorage.getItem('hw.sidebar.graphs.d-robo')).toBe('0')
    await act(async () => {
      runs = [...runs]
      useTerminalStore.getState().hydrate({ ...useTerminalStore.getState() })
      await new Promise(r => setTimeout(r, 5200))
    })
    expect(treeRow('graph-w')).toBeNull()
    expect(category).toHaveAttribute('aria-expanded', 'false')
  }, 10_000)

  it('run reported twice by status (restored + current) lists one run and one worker row', async () => {
    runs = [runs[0], { ...runs[0] }]
    await mount()
    // The map currently draws the duplicated run twice too (reported to the map owner).
    await clickMapAgent(/^Graph worker · /)
    await waitFor(() => expect(treeRow('graph-w')).not.toBeNull())
    expect(screen.getAllByTitle('Graph run run-1')).toHaveLength(1)
    expect(document.querySelectorAll('nav [data-tab-row="graph-w"]')).toHaveLength(1)
  })

  it('sidebar click is reciprocal: dock and map follow, Home stays, a later poll keeps it', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    await mount()
    await clickMapAgent(/^Robo worker/)
    fireEvent.click(treeRow('robo-1')!)
    expect(useHome.getState()).toMatchObject({ open: true, terminal: { paneId: 'robo-1-p' } })
    await act(async () => { await new Promise(r => setTimeout(r, 5200)) })
    expect(useHome.getState().terminal?.paneId).toBe('robo-1-p')
    expect(tier1()).toEqual(['robo-1'])
    expect(onSelectDomain).not.toHaveBeenCalled()
    expect(navigations).toEqual([])
  }, 10_000)

  it('restart (new PTY session, same pane) keeps the selection and does not re-open what the human collapsed', async () => {
    await mount()
    await clickMapAgent(/^Robo worker/)
    await waitFor(() => expect(treeRow('robo-w')).not.toBeNull())
    const scrolls = scrolled.length
    // Human collapses the project after the reveal.
    fireEvent.click(screen.getByTitle('Collapse tabs'))
    expect(treeRow('robo-w')).toBeNull()
    act(() => {
      const s = useTerminalStore.getState()
      useTerminalStore.setState({ tabs: { ...s.tabs, 'robo-w': { ...s.tabs['robo-w'], tree: leaf('robo-w-p', 'fresh-session') } } })
      agents = agents.map(a => a.paneId === 'robo-w-p' ? { ...a, sessionId: 'fresh-session' } : a)
    })
    await act(async () => { await new Promise(r => setTimeout(r, 100)) })
    expect(useHome.getState().terminal?.paneId).toBe('robo-w-p')
    expect(treeRow('robo-w')).toBeNull()
    expect(scrolled.length).toBe(scrolls)
    fireEvent.click(screen.getAllByTitle('Show 3 tabs')[0])
    expect(tier1()).toEqual(['robo-w'])
  })

  it('reparent: the pane moved into another tab keeps the selection on its new row', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    await mount()
    await clickMapAgent(/^Robo worker/)
    act(() => {
      const s = useTerminalStore.getState()
      useTerminalStore.setState({ tabs: { ...s.tabs,
        'robo-w': { ...s.tabs['robo-w'], tree: leaf('other-pane') },
        'robo-1': { ...s.tabs['robo-1'], tree: { kind: 'branch', id: 'b', direction: 'right', a: s.tabs['robo-1'].tree, b: leaf('robo-w-p') } as SplitNode } } })
    })
    await waitFor(() => expect(useHome.getState().terminal?.tabId).toBe('robo-1'))
    expect(tier1()).toEqual(['robo-1'])
  })

  it('closed pane: the dock lets go and nothing in the sidebar stays selected', async () => {
    localStorage.setItem('hw.sidebar.expanded.d-robo', '1')
    await mount()
    await clickMapAgent(/^Robo worker/)
    await act(async () => { await useTerminalStore.getState().reconcileTab('robo-w', 'removed'); await new Promise(r => setTimeout(r, 900)) })
    expect(useHome.getState()).toMatchObject({ open: true, terminal: undefined })
    expect(tier1()).toEqual([])
  })

  it('hidden tab (no sidebar row): scrolls its project row instead, expands nothing else', async () => {
    const s = useTerminalStore.getState()
    useTerminalStore.setState({ tabs: { ...s.tabs, 'robo-w': { ...s.tabs['robo-w'], region: 'right' } } })
    await mount()
    act(() => useHome.getState().inspect({ tabId: 'robo-w', paneId: 'robo-w-p', title: 'Robo worker' }, true))
    await act(async () => { await new Promise(r => setTimeout(r, 800)) })
    expect(scrolled).toContain(document.querySelector('[data-project-row="d-robo"]'))
    expect(tier1()).toEqual([])
  })

  it('never takes focus (drafts stay where the human typed)', async () => {
    await mount()
    const node = await screen.findByRole('button', { name: /^Robo worker/ })
    node.focus()
    fireEvent.click(node)
    await waitFor(() => expect(treeRow('robo-w')).not.toBeNull())
    expect(document.activeElement).toBe(node)
  })

  it('agentGraphs OFF (source default): a collapsed legacy run group opens for the selection', async () => {
    flags.agentGraphs = false
    localStorage.setItem('hw.sidebar.groups.d-robo', JSON.stringify(['graph:run-1']))
    await mount()
    await clickMapAgent(/^Graph worker · /)
    await waitFor(() => expect(treeRow('graph-w')).not.toBeNull())
    expect(tier1()).toEqual(['graph-w'])
    expect(document.querySelectorAll('nav [data-tab-row="graph-w"]')).toHaveLength(1)
  })
})
