/**
 * 514: the archive tier burst re-renders only the components that read the tier.
 *
 * Measured (508 FINDINGS §5, renderer-dock.cpuprofile on cand-a): the dock's worst key waits behind one 155 ms renderer
 * task: the tier pass's 1,161 rows land through `reconcileTabs`, every whole-tabs-map subscriber renders and commits
 * (WorkspaceLayout, TerminalGrid → PaneFrame, PreviewPanel, RecentAgents, …), then a 35 ms major GC. The stamps
 * (`archived.archivedTierAt`, `mainLead`) change what two places show: the sidebar's Archived section (ProjectTabTree)
 * and Home's sleepers (AgentInteractions). Nothing else reads them. Since 514 they come on main's tiers channel into
 * archiveTierStore, and rows carry none (shared/tab-tiers). RED before that: tmp/next191/514-renderer-commit-cost/RED-*.
 *
 * REAL WorkspaceLayout, sidebar, Home (AgentInteractions + HomeActivityMap), dock TerminalGrid, PreviewPanel and stores.
 * Stubbed: the xterm pane, the agents pill (it polls) and the panel library (no layout engine in happy-dom).
 */
import { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRenderCounter, type RenderedComponent } from '../test-support/render-counts'
import { tierBurstFixture, type TierBurstFixture } from './__fixtures__/tier-burst-514'
import type { TerminalTab } from './terminalStore'

vi.mock('../components/terminal/TerminalPane', () => ({ TerminalPane: ({ paneId }: { paneId: string }) => <div data-pane={paneId} /> }))
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})

const { WorkspaceLayout } = await import('../layouts/WorkspaceLayout')
const { useHome } = await import('../lib/open-home')
const { useTerminalStore } = await import('./terminalStore')
const { useDomainStore } = await import('./domainStore')
const { useArchiveTierStore } = await import('./archiveTierStore')
const counter = createRenderCounter()

/** The components whose output depends on the tier stamps. They (and what they render) may re-render on a tier burst. */
const TIER_READERS = ['ProjectTabTree', 'AgentInteractions']

/** window.workspace: every call resolves, `on*` subscriptions return an unsubscribe; `data` answers what this test needs. */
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
/** Wait in 50 ms act() steps: updates scheduled inside one long act() are flushed only when it exits. */
async function until(cond: () => boolean, timeoutMs: number) {
  const end = Date.now() + timeoutMs
  while (!cond() && Date.now() < end) await settle(50)
  expect(cond(), `condition within ${timeoutMs} ms`).toBe(true)
}
const isOutside = (r: RenderedComponent) => !TIER_READERS.includes(r.name) && !r.path.some((p) => TIER_READERS.includes(p))
const outsideTierReaders = (rendered: RenderedComponent[]) => [...new Set(rendered.filter(isOutside).map((r) => r.name))].sort()
const sidebarRow = (tabId: string) => document.querySelector<HTMLElement>(`nav [data-tab-row="${tabId}"]`)

let fx: TierBurstFixture
let rows: Record<string, unknown>

let polls = 0
const readiness = () => document.querySelector('svg[data-readiness]')?.getAttribute('data-readiness')

beforeEach(async () => {
  // Real timers and a real clock: Home's poll and its hydration budget run as in the app (a frozen Date kept the map
  // hydrating, polling every 250 ms, for the whole test).
  localStorage.clear()
  polls = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = () => {}
  fx = tierBurstFixture()
  rows = {}
  for (const d of fx.domains) localStorage.setItem(`hw.sidebar.expanded.${d.id}`, '1')
  ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({
    agentPanes: () => fx.liveAgents,
    agentInteractions: () => { polls++; return [] },
    recentAgentTabs: () => [],
    'graph.status': () => ({ runs: [] }),
    'judge.list': () => ({ cards: [] }),
    'tabs.getMany': ((ids: string[]) => Object.fromEntries(ids.map((id) => [id, rows[id] ?? null]))) as never,
  })
  useDomainStore.setState({ domains: fx.domains })
  useTerminalStore.getState().hydrate({ tabs: fx.tabs, tabsByDomain: fx.tabsByDomain, activeTabByDomain: fx.activeTabByDomain })
  useHome.setState({ open: true, terminal: { ...fx.dock, title: 'Lead 0' } })
  const container = document.body.appendChild(document.createElement('div'))
  counter.attach(container)
  render(<Profiler id="app" onRender={counter.onRender}><WorkspaceLayout domains={fx.domains} activeDomain={fx.domains[0]} onSelectDomain={() => {}} /></Profiler>, { container })
  for (let i = 0; i < 5; i++) await settle()
  expect(counter.commits, 'the counter sees the mount').toBeGreaterThan(0)
  await until(() => readiness() === 'live', 3000)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** The tier pass as main sends it since 514 and App.tsx applies it: the stamps on the tiers channel (no row refetch);
 *  `extra` rows are real row changes in the same batch, on tabs-changed (their tab's projection rides the tiers message). */
async function applyBurst(extra: Record<string, TerminalTab> = {}) {
  const burst = fx.burst()
  rows = { ...burst.rows, ...extra }
  counter.reset()
  await act(async () => {
    const changed = Object.keys(extra).map((id) => ({ id, kind: 'updated' as const }))
    const reconcile = changed.length ? useTerminalStore.getState().reconcileTabs(changed) : Promise.resolve()
    useArchiveTierStore.getState().apply(burst.tiers)
    await reconcile
  })
}

describe('514: a tier burst re-renders only the tier readers', () => {
  it('Home leaves hydrating within its budget, then polls at the live cadence', async () => {
    const before = polls
    await settle(1000)
    expect(polls - before, 'at most one poll a second once live (LIVE_POLL_MS)').toBeLessThanOrEqual(1)
  })

  it('nothing renders while nothing changes: a 350 ms window of real time (unchanged polls inside it render nothing)', async () => {
    counter.reset()
    await settle(350)
    expect(counter.rendered.map((r) => r.name)).toEqual([])
  })

  it('the next unchanged live poll steps only Home\'s clock (every LIVE_POLL_MS, as before 514); nothing else renders', async () => {
    const seen = polls
    counter.reset()
    // Unchanged polls inside the step (the 250 ms one after mount, if it has not run yet) render nothing; the step does.
    await until(() => (counter.counts().AgentInteractions ?? 0) > 0, 7000)
    await settle(100)
    expect(polls, 'the step came with a poll').toBeGreaterThan(seen)
    const outside = [...new Set(counter.rendered.filter((r) => r.name !== 'AgentInteractions' && !r.path.includes('AgentInteractions')).map((r) => r.name))]
    expect(outside, 'Recent, the sidebar, the dock: nothing outside Home').toEqual([])
    expect(counter.counts().AgentInteractions, 'the 5 s step re-renders Home once').toBe(1)
  }, 10_000)

  it('the burst moves the stamped tabs to Archived and re-renders nothing outside ProjectTabTree and AgentInteractions', async () => {
    const asleep = fx.asleepTabIds[0]
    expect(sidebarRow(asleep), 'an asleep tab is listed in its group before the pass').not.toBeNull()
    await applyBurst()
    if (process.env.HW_514_COUNTS) console.log(JSON.stringify({ commits: counter.commits, renders: counter.rendered.length, outside: counter.rendered.filter(isOutside).length, counts: counter.counts() }))
    // The tier readers did their job: the stamped tabs left the main list for the (collapsed) Archived section.
    expect(sidebarRow(asleep)).toBeNull()
    const counts = counter.counts()
    expect(counts.ProjectTabTree, 'the sidebar re-files the stamped tabs').toBeGreaterThan(0)
    expect(counts.AgentInteractions, 'Home re-reads its sleepers').toBeGreaterThan(0)
    expect(outsideTierReaders(counter.rendered)).toEqual([])
  })

  it('a real tab change in the same batch still reaches the components that show it', async () => {
    const id = 'd-0-live-0'
    const row = structuredClone(fx.tabs[id])
    await applyBurst({ [id]: { ...row, tree: { ...row.tree, userTitle: 'Renamed worker' } as TerminalTab['tree'] } })
    expect(sidebarRow(fx.asleepTabIds[0])).toBeNull()
    expect(sidebarRow(id)?.textContent).toContain('Renamed worker')
    expect(document.querySelector('[data-pane="d-0-live-0-p"]'), 'the dock grid still holds the pane').not.toBeNull()
  })
})
