import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

it('offers keyboard-accessible resize handles for Projects and Work in the real sidebar', async () => {
  await mount()
  expect(screen.getByRole('separator', { name: 'Resize Projects section' })).toHaveAttribute('tabindex', '0')
  expect(screen.getByRole('separator', { name: 'Resize Work section' })).toHaveAttribute('aria-orientation', 'horizontal')
})

it('hosts one recorded Work list inside the sidebar, leaving unassigned activity only on the map',async()=>{
 const r=await mount();const rail=await screen.findByLabelText('Work rail');
 expect(rail.closest('.home-work-sidebar-slot')).not.toBeNull();expect(document.querySelector('.home-map-shell .home-work-rail')).toBeNull();expect(document.querySelectorAll('[data-work-row]')).toHaveLength(1);expect(screen.queryByText('Current task not recorded')).toBeNull();
 const svg=document.querySelector('svg[aria-label="Workspace activity map"]')!,before=svg.getAttribute('viewBox');const row=document.querySelector<HTMLButtonElement>('[data-work-row]')!;fireEvent.click(row);expect(useHome.getState().terminal?.paneId).toBe('graph-w-p');expect(svg.getAttribute('viewBox')).toBe(before);
 fireEvent.click(screen.getByRole('button',{name:'Collapse Work rail'}));r.rerender(<WorkspaceLayout domains={DOMAINS} activeDomain={HOME_PROJECT} onSelectDomain={onSelectDomain}/>);expect(screen.getByRole('button',{name:'Open Work rail'})).toHaveAttribute('aria-expanded','false');expect(document.querySelectorAll('[data-work-row]')).toHaveLength(0)
})
it('reopens collapsed sidebar Work only from an explicit request and preserves the primary pane',async()=>{
 localStorage.setItem('hw.sidebar.collapsed','1');await mount();expect(screen.getByRole('button',{name:'Open Work in sidebar'})).toBeVisible();const before=useHome.getState().terminal;
 fireEvent.click(screen.getByRole('button',{name:'Open Work in sidebar'}));await waitFor(()=>expect(document.querySelector('.home-work-sidebar-slot [data-work-row]')).not.toBeNull());expect(localStorage.getItem('hw.sidebar.collapsed')).toBe('0');expect(useHome.getState().terminal).toBe(before)
})

it('after a restart lists a persisted open delegation first, selects its recipient, opens its pane and closes it on DELIVERED',async()=>{
 const sent=Date.now()-120_000,calls:Array<[string,...unknown[]]>=[]
 let report:Record<string,unknown>={found:true,text:'Still going',timestamp:null,turnEnded:false},recipientState='idle'
 // Persisted interaction log: endpoints carry the PTY sessions from before the restart.
 const interactions=[{id:'h1',kind:'delegation',status:'delivered',at:sent,updatedAt:sent,truncated:false,text:'You are Robo.\nShip the storage migration\nDetails…',
  source:{sessionId:'home-1-before',paneId:'home-1-p',title:'home lead'},target:{sessionId:'robo-w-before',paneId:'robo-w-p',title:'Robo worker'}}]
 const snapshotTabs=Object.fromEntries(useTerminalStore.getState().tabs?Object.entries(useTerminalStore.getState().tabs):[])
 ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
  agentPanes: () => agents.map(a=>a.paneId==='robo-w-p'?{...a,state:recipientState}:a), agentInteractions: () => interactions, recentAgentTabs: () => [],
  'graph.status': () => ({ runs }), 'graph.list': () => ({ graphs: [] }), 'settings.get': () => ({ ui: {} }),
  agentLastMessage: ((sessionId:string)=>{calls.push(['lastMessage',sessionId]);return report}) as never,
  'tabs.snapshot': () => ({ tabs: snapshotTabs }), 'tabs.setActivePane': ((tabId:string,paneId:string)=>{calls.push(['setActivePane',tabId,paneId])}) as never,
 })
 await mount()
 const row=await waitFor(()=>{const r=document.querySelector<HTMLButtonElement>('.home-work-sidebar-slot [data-work-row="delivery:h1"]');expect(r).not.toBeNull();return r!})
 expect(row.textContent).toContain('Ship the storage migration');expect(row.textContent).toContain('home lead→Robo worker');expect(row.textContent).toContain('Sent');expect(screen.queryByText('Current task not recorded')).toBeNull()
 expect(document.querySelectorAll('.home-work-sidebar-slot [data-work-row]')).toHaveLength(2)
 await waitFor(()=>expect(calls).toContainEqual(['lastMessage','robo-w-s']))
 fireEvent.click(row);expect(useHome.getState().terminal?.paneId).toBe('robo-w-p')
 // 221 B: from Home, Open (double-click) keeps the map and opens the pane in Home's dock, never the tab view.
 const asked=useHome.getState().inspectionRequest;fireEvent.doubleClick(row);await waitFor(()=>expect(useHome.getState().inspectionRequest).toBeGreaterThan(asked))
 expect(useHome.getState()).toMatchObject({open:true,terminal:{paneId:'robo-w-p',tabId:'robo-w'}});expect(calls.some(c=>c[0]==='setActivePane')).toBe(false)
 useHome.setState({ open: true })
 report={found:true,text:'Migrated.\nDELIVERED: storage migration shipped',timestamp:Date.now(),turnEnded:true,turnStartedAt:sent+1000}
 await act(async()=>{await new Promise(r=>setTimeout(r,5200))})
 await waitFor(()=>expect(document.querySelector('.home-work-sidebar-slot [data-work-row="delivery:h1"]')).toBeNull())
 expect(within(document.querySelector('.home-work-sidebar-slot')! as HTMLElement).getByRole('button',{name:/Done today/})).toHaveTextContent('1')
 // Restart: the app remounts, the recipient is working on its next turn, no DELIVERED in its last message.
 cleanup();useHome.setState({ open: true, terminal: undefined })
 report={found:true,text:'Starting the next task',timestamp:Date.now(),turnEnded:false,turnStartedAt:Date.now()}
 recipientState='working'
 await mount();await act(async()=>{await new Promise(r=>setTimeout(r,50))})
 const slot=document.querySelector('.home-work-sidebar-slot')! as HTMLElement
 await waitFor(()=>expect(within(slot).getByRole('button',{name:/Done today/})).toHaveTextContent('1'))
 expect(slot.querySelector('section[aria-label="Working"] [data-work-row="delivery:h1"]')).toBeNull();expect(within(slot).getByLabelText('1 open')).toHaveTextContent('1')
},15_000)
