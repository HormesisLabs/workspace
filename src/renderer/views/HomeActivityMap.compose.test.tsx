/** founder.137 C3: B2/B3 mounted in HomeActivityMap. The overview replaces the empty canvas with the
 *  real registry and existing actions; map group headings use HomeGroupCounts; dock details use
 *  HomeDetailControl. Map-level D13: reveal never moves manual positions or the camera and never writes layout. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { HOME_ADD_PROJECT_EVENT } from '../lib/open-home'
import { AGENT_SPAWN_EVENT } from '../lib/spawn-request'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string, createdAt: string) => ({ id, name, createdAt, parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const working: HomeAgent[] = [{ paneId: 'stable-pane', sessionId: 'pty-before', tabId: 't-stable', title: 'Worker', state: 'working', projectId: 'project', group: 'Team' }, { paneId: 'second', sessionId: 'pty2', tabId: 't-second', title: 'Peer', state: 'working', projectId: 'project', group: 'Team' }]
const idle = Array.from({ length: 32 }, (_, i): HomeAgent => ({ paneId: `idle-${i}`, sessionId: `old-${i}`, tabId: `t-idle-${i}`, title: `Quiet ${i}`, state: 'idle', projectId: 'project', group: 'Team' }))
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const tile = (name = 'Worker · Working') => screen.getByRole('button', { name })
const xy = (n = tile()) => ['data-world-x', 'data-world-y'].map(k => Number(n.getAttribute(k)))
const tiles = () => document.querySelectorAll('g.home-agent-tile[data-home-agent]').length
const drag = (target: Element, dx: number, dy: number) => {
  fireEvent.pointerDown(target, { pointerId: 1, clientX: 100, clientY: 100, button: 0 })
  for (let i = 1; i <= 4; i++) fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 1, clientX: 100 + dx * i / 4, clientY: 100 + dy * i / 4 })
  // A browser sends the click right after the pointer-up. Here the pointer-up re-renders the map first, which under a
  // loaded test run can outlast the map's 400 ms click-after-gesture window (useHomeLayout, performance.now): the clock
  // is held across the pair so the click lands where a browser puts it (a test that runs its own clock keeps it).
  const clock = vi.isMockFunction(performance.now) ? undefined : vi.spyOn(performance, 'now').mockReturnValue(performance.now())
  try {
    fireEvent.pointerUp(svg(), { pointerId: 1 })
    fireEvent.click(target) // the browser's click after a drag, which the map swallows
  } finally { clock?.mockRestore() }
}
const layoutWrites = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([key]) => key === HOME_LAYOUT_KEY).length

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.clearAllMocks(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'BirdBite', '2026-05-01'), domain('hw', 'HormesisWorkspace', '2026-06-01')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('§14 clicks after a gesture', () => {
  it('the click a drag release produces is swallowed; a middle-button pan (no click of its own) never eats the next click', () => {
    render(<HomeActivityMap {...props} agents={working} />)
    const t0 = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(t0)
    drag(tile(), 40, 0)
    expect(tile()).toHaveAttribute('data-selected', 'false')
    fireEvent.pointerDown(svg(), { pointerId: 2, clientX: 300, clientY: 300, button: 1 })
    for (let i = 1; i <= 4; i++) fireEvent.pointerMove(svg(), { pointerId: 2, clientX: 300 - 10 * i, clientY: 300 })
    fireEvent.pointerUp(svg(), { pointerId: 2 })
    clock.mockReturnValue(t0 + 2000)
    fireEvent.click(tile('Peer · Working'))
    expect(tile('Peer · Working')).toHaveAttribute('data-selected', 'true')
  })
})

describe('C3 overview mount', () => {
  it('zero projects: no canvas, only Add a project and Start an agent, routed to the existing Add project menu', () => {
    useDomainStore.setState({ domains: [] })
    const add = vi.fn(), spawn = vi.fn()
    window.addEventListener(HOME_ADD_PROJECT_EVENT, add); window.addEventListener(AGENT_SPAWN_EVENT, spawn)
    render(<HomeActivityMap {...props} agents={[]} />)
    const overview = screen.getByRole('region', { name: 'Home overview' })
    expect(screen.queryByLabelText('Workspace activity map')).toBeNull()
    expect(screen.queryByText('No active work')).toBeNull()
    expect(within(overview).getAllByRole('button').map(b => b.querySelector('span')?.textContent)).toEqual(['Add a project', 'Start an agent'])
    fireEvent.click(within(overview).getByRole('button', { name: /Add a project/ }))
    fireEvent.click(within(overview).getByRole('button', { name: /Start an agent/ }))
    expect(add).toHaveBeenCalledTimes(2); expect(spawn).not.toHaveBeenCalled()
    window.removeEventListener(HOME_ADD_PROJECT_EVENT, add); window.removeEventListener(AGENT_SPAWN_EVENT, spawn)
  })

  it('projects without work: every registry project, with Start an agent spawning in that project', () => {
    const spawn = vi.fn(), navigate = vi.fn()
    window.addEventListener(AGENT_SPAWN_EVENT, spawn); window.addEventListener('workspace-navigate', navigate)
    render(<HomeActivityMap {...props} agents={[]} />)
    expect(screen.getByText(/Nothing open\./)).toBeVisible(); expect(screen.getByRole('img', { name: '2 projects' })).toHaveTextContent('2')
    const cards = within(screen.getByRole('list', { name: 'Projects' })).getAllByRole('listitem')
    expect(cards.map(c => c.querySelector('.project-identity-name')?.textContent)).toEqual(['BirdBite', 'HormesisWorkspace'])
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Start an agent' }))
    expect((spawn.mock.calls[0][0] as CustomEvent).detail).toEqual({ domainId: 'hw', paneKind: 'claude' })
    expect((navigate.mock.calls[0][0] as CustomEvent).detail).toEqual({ domainId: 'hw' })
    window.removeEventListener(AGENT_SPAWN_EVENT, spawn); window.removeEventListener('workspace-navigate', navigate)
  })

  // Hidden idle was removed (orchestrator, hr-runs): idle panes are map members, so an idle-only fleet is a map, not the overview.
  it('an idle-only fleet is on the map as members; selecting one and polls keep geometry and write no layout', () => {
    const writes = vi.spyOn(localStorage, 'setItem')
    const r = render(<HomeActivityMap {...props} agents={idle} />)
    expect(screen.queryByRole('region', { name: 'Home overview' })).toBeNull()
    expect(tiles()).toBe(32)
    const before = xy(tile('Quiet 3 · Idle')), camera = svg().getAttribute('viewBox')
    fireEvent.click(tile('Quiet 3 · Idle'))
    expect(props.onInspect).toHaveBeenCalledWith(idle[3])
    r.rerender(<HomeActivityMap {...props} agents={idle} selectedPaneId="idle-3" />)
    expect(tile('Quiet 3 · Idle')).toHaveAttribute('aria-pressed', 'true')
    r.rerender(<HomeActivityMap {...props} agents={idle.map((a, i) => i === 5 ? { ...a, state: 'unknown' } : a)} now={NOW + 5000} selectedPaneId="idle-3" />)
    expect(xy(tile('Quiet 3 · Idle'))).toEqual(before)
    expect(svg().getAttribute('viewBox')).toBe(camera)
    expect(layoutWrites(writes)).toBe(0)
  })

  it('a map stays a map with identical geometry when its work goes idle (activeWork 0) or a pane is selected', () => {
    const r = render(<HomeActivityMap {...props} agents={working} />)
    const before = xy(), camera = svg().getAttribute('viewBox')
    r.rerender(<HomeActivityMap {...props} agents={working.map(a => ({ ...a, state: 'idle' }))} now={NOW + 5000} />)
    expect(xy(tile('Worker · Idle'))).toEqual(before)
    r.rerender(<HomeActivityMap {...props} agents={working.map(a => ({ ...a, state: 'idle' }))} now={NOW + 10000} selectedPaneId="second" />)
    expect(xy(tile('Worker · Idle'))).toEqual(before)
    expect(svg().getAttribute('viewBox')).toBe(camera)
    expect(screen.queryByRole('region', { name: 'Home overview' })).toBeNull()
  })
})

describe('C3 group counts and details on the map', () => {
  it('group headings carry honest counts, and the heading still moves its group', () => {
    render(<HomeActivityMap {...props} agents={[...working, ...idle]} />)
    const heading = screen.getByRole('button', { name: 'Select and move group Team' })
    expect(heading.closest('[data-layout-key]')).toHaveAttribute('data-layout-key', 'header:["group","project::Team"]')
    // Every member is on the map: no reveal control for hidden idle members.
    expect(screen.queryByRole('button', { name: /^Show \d+ idle agents/ })).toBeNull()
    expect(heading).toHaveTextContent('Team')
    // Counts are icons with numbers; the sentence is the accessible name, never visible prose (§18.4). hr-live-2 §6: each count is a control.
    expect(within(heading).getByRole('group', { name: 'Team: 2 working, 32 idle' })).toHaveTextContent('232')
    expect(heading).not.toHaveTextContent(/active|idle/)
    const before = xy(), zoom = 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
    drag(heading, 90, 60)
    expect(xy()[0]).toBeCloseTo(before[0] + 90 / zoom); expect(xy()[1]).toBeCloseTo(before[1] + 60 / zoom)
  })

  it('collapsing a group shows its activity counts on the collapsed card; with working members it is surfaced but stays collapsed (hr-live-2 §6, L2c)', () => {
    render(<HomeActivityMap {...props} agents={[...working, ...idle]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Team · Collapse group', expanded: true }))
    // Two members are working: the header is surfaced (accent), the group keeps its collapsed box, counts intact (L2c).
    expect(screen.getByRole('button', { name: 'Collapsed Team: 2 working, 32 idle' })).toBeInTheDocument()
    expect(document.querySelector('.home-map-group-header[data-surfaced]')).not.toBeNull()
    expect(tiles()).toBe(0)
    expect(screen.getByRole('group', { name: 'Team: 2 working, 32 idle' })).toBeInTheDocument()
    // Nobody working (and no linger recorded for a fresh mount): the plain collapsed card.
    cleanup()
    render(<HomeActivityMap {...props} agents={[...working.map(a => ({ ...a, state: 'idle' })), ...idle]} />)
    const collapsed = screen.getByRole('button', { name: 'Collapsed Team: 34 idle' })
    expect(document.querySelector('.home-map-group-header[data-surfaced]')).toBeNull()
    expect(within(collapsed).getByRole('group', { name: 'Team: 34 idle' })).toBeInTheDocument()
  })

  // D13 without a reveal step: hidden idle was removed, so all 34 members are placed from the start.
  it('D13: with every member on the map, manual positions and camera survive polls and reload, and nothing writes layout', () => {
    const inventory = [...working, ...idle]
    let r = render(<HomeActivityMap {...props} agents={inventory} />)
    expect(tiles()).toBe(34)
    drag(tile(), 160, 145)
    drag(svg(), -80, -40) // background pan
    const placed = xy(), peer = xy(tile('Peer · Working')), camera = svg().getAttribute('viewBox')
    const savedBefore = localStorage.getItem(HOME_LAYOUT_KEY)
    expect(readLayout(savedBefore).positions['node:["pane","stable-pane"]'].manual).toBe(true)
    const writes = vi.spyOn(localStorage, 'setItem')
    r.rerender(<HomeActivityMap {...props} agents={inventory} now={NOW + 5000} />)
    expect(xy()).toEqual(placed); expect(xy(tile('Peer · Working'))).toEqual(peer)
    expect(svg().getAttribute('viewBox')).toBe(camera)
    expect(layoutWrites(writes)).toBe(0)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(savedBefore)
    expect(props.onInspect).not.toHaveBeenCalled()
    r.unmount()
    r = render(<HomeActivityMap {...props} agents={inventory.map(a => ({ ...a, sessionId: `resumed-${a.paneId}` }))} />)
    expect(tiles()).toBe(34)
    expect(xy()).toEqual(placed); expect(xy(tile('Peer · Working'))).toEqual(peer)
    expect(svg().getAttribute('viewBox')).toBe(camera)
  })

  it('dock details use the labelled HomeDetailControl bound to the disclosed body', () => {
    const detail = document.createElement('div'); document.body.append(detail)
    {
      useHomeDetailSlot.setState({ element: detail })
      render(<HomeActivityMap {...props} agents={working} runs={[{ runId: 'r', graph: 'Ship', root: '/p', domainId: 'project', activityCheckedAt: NOW, nodes: { build: { state: 'running', attempts: 0 } }, edges: {}, verifies: {} } as never]} />)
      fireEvent.click(screen.getByRole('button', { name: /^Runs · / }))
      const control = within(detail).getByRole('button', { name: 'Expand details' })
      expect(control).toHaveClass('home-detail-control'); expect(control).toHaveTextContent('Details')
      expect(document.getElementById(control.getAttribute('aria-controls')!)).not.toBeVisible()
      fireEvent.click(control)
      expect(within(detail).getByRole('button', { name: 'Collapse details' })).toHaveAttribute('aria-expanded', 'true')
      expect(document.getElementById(control.getAttribute('aria-controls')!)).toBeVisible()
      useHomeDetailSlot.setState({ element: null }); detail.remove()
    }
  })
})
