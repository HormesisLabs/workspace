/**
 * 559 guard: the renderer's DOM at the founder's fleet shape stays under budget.
 *
 * His Health snapshot (1 Nov 08:40, release327): 63k–76k DOM nodes, 1,703 compositor layers, Layerize 10.8 ms a frame at
 * ~43 frames/s, with 2,617 panes (246 live agents, 1,176 archive tier), 52 live terminals and 13 projects. The budget
 * (tmp/next191/559-renderer-budget/BRIEF.md): DOM ≤ 10,000 at rest. Measured on this rig before 559 (514's real
 * WorkspaceLayout, 1,443 tabs): 54k nodes, of which the grid's hidden stacked tabs 28,888 (every tab mounted) and the
 * sidebar 18k (every row drawn).
 *
 * REAL WorkspaceLayout, sidebar, Home (dock open), TerminalGrid, stores; the xterm pane is stubbed (happy-dom has no
 * canvas). A hidden pane's real xterm is 58 elements (hidden-terminal-draw.559.test.ts), the visible one draws on WebGL:
 * his 52 terminals ≈ 3,000 elements. So the DOM measured here must stay ≤ 7,000, leaving them their 3,000 of the 10,000.
 *
 * The fleet: 13 projects × (lead + 18 live + 180 asleep + shell) = 2,600 tabs, 247 live agents (13 working); the tier pass stamps the
 * asleep tabs to Archived, as main does at his start-up. All projects expanded. Two states a person has: every Archived
 * group collapsed (the default), and one project's Archived group open (1,180 rows).
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { tierBurstFixture, type TierBurstFixture } from './stores/__fixtures__/tier-burst-514'

vi.mock('./components/terminal/TerminalPane', () => ({ TerminalPane: ({ paneId }: { paneId: string }) => <div data-pane={paneId} /> }))
vi.mock('./components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

const { WorkspaceLayout } = await import('./layouts/WorkspaceLayout')
const { useHome } = await import('./lib/open-home')
const { useTerminalStore } = await import('./stores/terminalStore')
const { useDomainStore } = await import('./stores/domainStore')
const { useArchiveTierStore } = await import('./stores/archiveTierStore')

/** The budget for everything but the terminals' own xterm elements (see the file comment). */
export const DOM_BUDGET_WITHOUT_XTERM = 7_000
/** 13 working of 247 live, as his fleet runs (553 CAUSE.md); the idle ones fold in the sidebar as they do for him. */
const PROJECTS = 13, LIVE = 18, ASLEEP = 180, WORKING = 1
/** The sidebar's scroll window and the map's surface, as happy-dom cannot lay them out. */
const NAV_HEIGHT = 700, MAP = { width: 1400, height: 900 }

function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || (p === 'agentPanesPoll' && !data.agentPanesPoll) ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[path.join('.')]?.(...(args as never[])))
    },
  })
}
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
async function until(cond: () => boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs
  while (!cond() && Date.now() < end) await settle(50)
  expect(cond(), `condition within ${timeoutMs} ms`).toBe(true)
}
const readiness = () => document.querySelector('svg[data-readiness]')?.getAttribute('data-readiness')
const count = (sel: string) => [...document.querySelectorAll(sel)].reduce((a, el) => a + el.getElementsByTagName('*').length + 1, 0)
const census = () => ({
  all: document.getElementsByTagName('*').length,
  sidebarRows: document.querySelectorAll('[data-tab-row]').length,
  sidebar: count('aside.sidebar-type'),
  home: count('.home-map-shell'),
  homeTiles: document.querySelectorAll('[data-home-agent]').length,
  gridTabs: document.querySelectorAll('[data-grid-tab]').length,
  grid: count('[data-grid-tab]'),
})

let fx: TierBurstFixture
let rows: Record<string, unknown>

beforeEach(async () => {
  localStorage.clear()
  // The map's surface reports a size (its camera cull then applies, as in the app); other observers stay silent.
  vi.stubGlobal('ResizeObserver', class {
    private cb: (entries: unknown[]) => void
    constructor(cb: (entries: unknown[]) => void) { this.cb = cb }
    observe(el: Element) { if (el.classList?.contains('home-map-surface')) setTimeout(() => this.cb([{ target: el, contentRect: { ...MAP, top: 0, left: 0 } }]), 0) }
    disconnect() {} unobserve() {}
  })
  Element.prototype.scrollIntoView = () => {}
  fx = tierBurstFixture({ projects: PROJECTS, live: LIVE, asleep: ASLEEP, working: WORKING })
  rows = {}
  for (const d of fx.domains) localStorage.setItem(`hw.sidebar.expanded.${d.id}`, '1')
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    agentPanes: () => fx.liveAgents,
    agentInteractions: () => [],
    recentAgentTabs: () => [],
    'graph.status': () => ({ runs: [] }),
    'judge.list': () => ({ cards: [] }),
    'tabs.getMany': ((ids: string[]) => Object.fromEntries(ids.map((id) => [id, rows[id] ?? null]))) as never,
  })
  useDomainStore.setState({ domains: fx.domains })
  useTerminalStore.getState().hydrate({ tabs: fx.tabs, tabsByDomain: fx.tabsByDomain, activeTabByDomain: fx.activeTabByDomain })
  useHome.setState({ open: true, terminal: { ...fx.dock, title: 'Lead 0' } })
  const container = document.body.appendChild(document.createElement('div'))
  render(<WorkspaceLayout domains={fx.domains} activeDomain={fx.domains[0]} onSelectDomain={() => {}} />, { container })
  for (let i = 0; i < 5; i++) await settle()
  const nav = document.querySelector<HTMLElement>('nav.sidebar-projects')!
  Object.defineProperty(nav, 'clientHeight', { configurable: true, value: NAV_HEIGHT })
  nav.dispatchEvent(new Event('scroll'))
  await until(() => readiness() === 'live', 20_000)
  // Main's tier pass: the asleep tabs move to the Archived groups.
  const burst = fx.burst()
  rows = { ...burst.rows }
  await act(async () => { useArchiveTierStore.getState().apply(burst.tiers) })
  for (let i = 0; i < 5; i++) await settle(100)
}, 300_000)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('559: DOM budget at the founder\'s fleet shape (2,600 panes, 247 live, 13 projects expanded, Home dock)', { timeout: 300_000 }, () => {
  it(`every Archived group collapsed: ≤ ${DOM_BUDGET_WITHOUT_XTERM} nodes without the xterms`, () => {
    const c = census()
    if (process.env.VD_OUT) writeFileSync(process.env.VD_OUT, JSON.stringify({ collapsed: c }) + '\n', { flag: 'a' })
    expect(Object.keys(fx.tabs).length).toBe(PROJECTS * (LIVE + ASLEEP + 2))
    expect(c.gridTabs, 'the grid mounts the live tabs only').toBe(PROJECTS * (LIVE + 2))
    expect(c.all, JSON.stringify(c)).toBeLessThanOrEqual(DOM_BUDGET_WITHOUT_XTERM)
  })

  it(`one project's Archived group open (${ASLEEP} rows): still ≤ ${DOM_BUDGET_WITHOUT_XTERM}`, async () => {
    const header = [...document.querySelectorAll<HTMLButtonElement>('nav.sidebar-projects button[aria-expanded="false"]')].find((b) => b.textContent?.includes('Archived'))!
    expect(header).toBeDefined()
    await act(async () => { header.click() })
    for (let i = 0; i < 3; i++) await settle(100)
    const c = census()
    if (process.env.VD_OUT) writeFileSync(process.env.VD_OUT, JSON.stringify({ archivedOpen: c }) + '\n', { flag: 'a' })
    const window = document.querySelector<HTMLElement>('[data-window-rows]')
    expect(window?.dataset.windowRows, 'the open Archived list is windowed').toBe(String(ASLEEP))
    expect(c.all, JSON.stringify(c)).toBeLessThanOrEqual(DOM_BUDGET_WITHOUT_XTERM)
  })
})
