/** 319 (founder pick 4 Oct, option B): a project's off-map sleepers behind one moon chip on its header. The drawer is an
 *  overlay (a portal on <body>, fixed): opening it changes nothing on the map. It lists sleepers by group with a filter;
 *  a click wakes one (archived → resumed; the owner is told at once so it is a card on that frame). A group's "Show on
 *  map" is its own override. The Archived tier is listed apart, collapsed. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { drawerGroups, drawerPlacement, matchesFilter } from './AsleepDrawer'

const sleeper = (id: string, name: string, group: string, title: string, o: Partial<HomeAgent> = {}): HomeAgent =>
  ({ paneId: id, sessionId: `pty-${id}`, tabId: `tab-${id}`, title, displayName: name, state: 'asleep', asleep: true, projectId: 'bb', projectName: 'BirdBite', group, ...o })
const awake: HomeAgent = { paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'prod-queue-watch', displayName: 'Yara Q.', state: 'working', projectId: 'bb', projectName: 'BirdBite', group: 'Ops' }
const folded = [sleeper('s1', 'Lena B.', 'Ops', 'prod-queue-watch'), sleeper('s2', 'Jules E.', 'Ops', 'founder-hourly-brief'), sleeper('s3', 'Nils R.', 'Research', 'debug-capture-queue')]
const archived = [sleeper('a1', 'Old Ada', 'Ops', 'v40 release', { archivedTier: true })]

describe('319 · drawer model', () => {
  it('groups follow the map\'s saved group order, then name', () => {
    expect(drawerGroups(folded, ['bb::Research', 'bb::Ops']).map(g => [g.title, g.agents.length])).toEqual([['Research', 1], ['Ops', 2]])
    expect(drawerGroups(folded).map(g => g.title)).toEqual(['Ops', 'Research'])
  })
  it('placement (Codex pair): below the chip, above it near the bottom edge, always inside the viewport', () => {
    const view = { width: 1512, height: 945 }
    expect(drawerPlacement({ left: 200, top: 70, bottom: 92 }, view)).toEqual({ left: 200, top: 98, maxHeight: 945 - 92 - 6 - 8 })
    const low = drawerPlacement({ left: 1400, top: 900, bottom: 922 }, view)
    expect(low).toEqual({ left: 1512 - 320 - 8, bottom: 945 - 900 + 6, maxHeight: 900 - 6 - 8 })
    expect(low.top).toBeUndefined()
  })
  it('the filter matches name, task, group or role', () => {
    expect(matchesFilter(folded[0], 'lena')).toBe(true)
    expect(matchesFilter(folded[0], 'queue')).toBe(true)
    expect(matchesFilter(folded[0], 'ops')).toBe(true)
    expect(matchesFilter(folded[0], 'brief')).toBe(false)
  })
})

describe('319 · the project header moon chip and its drawer', () => {
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  const unarchivePane = vi.fn(async () => ({ ok: true }))
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), unarchivePane }, archive: { counts: async () => ({ total: 0 }) } }
    unarchivePane.mockClear()
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  const mount = (o: { onWoke?: (id: string) => void; onToggleAsleep?: (k: string[]) => void } = {}) =>
    render(<HomeActivityMap {...props} agents={[awake]} foldedAgents={folded} archivedTier={archived} asleepFolded={{ 'bb::Ops': 2, 'bb::Research': 1 }} asleepShown={() => false} onWoke={o.onWoke} onToggleAsleep={o.onToggleAsleep} />)
  const chip = () => screen.getByRole('button', { name: '3 asleep, 1 archived in BirdBite' })
  /** The camera and every container header and card as placed on the map (world coordinates). */
  const placement = () => {
    const surface = document.querySelector('.home-map-surface')!
    const camera = [...surface.querySelectorAll(':scope > g[transform], :scope > g > g[transform]')].slice(0, 2).map(g => g.getAttribute('transform'))
    const boxes = [...surface.querySelectorAll('foreignObject[data-layout-key], [data-home-agent][data-layout-key]')].map(el => `${el.getAttribute('data-layout-key')}@${el.getAttribute('x')},${el.getAttribute('y')},${el.getAttribute('transform') ?? ''}`)
    return { camera, boxes }
  }

  it('the header shows one moon chip with the project\'s off-map sleepers plus its Archived; no sleeper is a card', () => {
    mount()
    expect(chip().textContent).toBe('4')
    expect(chip().getAttribute('title')).toBe('3 asleep and 1 archived in BirdBite, off the map. Click to list them: a click previews one, a double-click opens it (waking it in its place).')
    expect(document.querySelectorAll('[data-home-agent]').length).toBe(1)
    // B: no per-group "+N asleep" on the strips while the group's sleepers are off the map.
    expect(document.querySelector('.home-group-asleep')).toBeNull()
  })

  it('opening the drawer is an overlay on <body>: the map\'s transforms and the card count do not change', () => {
    mount()
    const before = placement(), cards = document.querySelectorAll('[data-home-agent]').length
    expect(before.boxes.length).toBeGreaterThan(2)
    fireEvent.click(chip())
    const drawer = screen.getByRole('dialog', { name: 'BirdBite · 3 asleep · 1 archived' })
    expect(drawer.parentElement).toBe(document.body)
    expect(drawer.closest('svg')).toBeNull()
    expect(drawer.classList.contains('home-asleep-drawer')).toBe(true) // position: fixed (asleep-drawer.css)
    expect(placement()).toEqual(before)
    expect(document.querySelectorAll('[data-home-agent]').length).toBe(cards)
    expect(chip().getAttribute('aria-expanded')).toBe('true')
    // Opening it selects nothing either (the header is a layout group: the chip is a toggle, not a selection click).
    expect(document.querySelector('[data-visual-selected="true"]')).toBeNull()
  })

  it('lists sleepers by group; the filter narrows them; Escape closes', () => {
    mount()
    fireEvent.click(chip())
    const drawer = screen.getByRole('dialog')
    expect(within(drawer).getByText('Ops · 2')).toBeTruthy()
    expect(within(drawer).getByText('Research · 1')).toBeTruthy()
    fireEvent.change(within(drawer).getByRole('searchbox', { name: 'Find an asleep agent' }), { target: { value: 'capture' } })
    expect(within(drawer).queryByText('Lena B.')).toBeNull()
    expect(within(drawer).getByText('Nils R.')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('RULING-r2: a single click selects and previews in the dock; nothing wakes, nothing opens, the drawer stays, the map does not move', async () => {
    const onWoke = vi.fn()
    props.onInspect.mockClear(); props.onAgent.mockClear()
    const { rerender } = mount({ onWoke })
    fireEvent.click(chip())
    const before = placement()
    fireEvent.click(within(screen.getByRole('dialog')).getByText('Jules E.'))
    expect(props.onInspect).toHaveBeenCalledWith(expect.objectContaining({ paneId: 's2' }))
    expect(props.onAgent).not.toHaveBeenCalled()
    expect(onWoke).not.toHaveBeenCalled()
    await new Promise(r => setTimeout(r, 20))
    expect(unarchivePane).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(placement()).toEqual(before)
    // The owner's selection (the inspected pane) marks the row.
    rerender(<HomeActivityMap {...props} agents={[awake]} foldedAgents={folded} archivedTier={archived} asleepFolded={{ 'bb::Ops': 2, 'bb::Research': 1 }} asleepShown={() => false} onWoke={onWoke} selectedPaneId="s2" />)
    expect(screen.getByRole('dialog').querySelector('[data-pane="s2"]')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('RULING-r2: a double-click opens its terminal and wakes it; the owner is told at once (a card on that frame); no camera move', async () => {
    const onWoke = vi.fn()
    props.onInspect.mockClear(); props.onAgent.mockClear()
    mount({ onWoke })
    fireEvent.click(chip())
    const before = placement()
    fireEvent.doubleClick(within(screen.getByRole('dialog')).getByText('Jules E.'))
    expect(onWoke).toHaveBeenCalledWith('s2')
    expect(props.onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 's2' }))
    await vi.waitFor(() => expect(unarchivePane).toHaveBeenCalledWith('tab-s2', 's2'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(placement().camera).toEqual(before.camera)
  })

  it('"Show on map" is the group\'s own override', () => {
    const onToggleAsleep = vi.fn()
    mount({ onToggleAsleep })
    fireEvent.click(chip())
    const ops = screen.getByRole('dialog').querySelector('[data-group="bb::Ops"]') as HTMLElement
    fireEvent.click(within(ops).getByRole('button', { name: 'Show on map' }))
    expect(onToggleAsleep).toHaveBeenCalledWith(['bb::Ops'])
  })

  it('the Archived tier is listed apart, collapsed, and a filter that names one opens it; a double-click resumes it', async () => {
    mount()
    fireEvent.click(chip())
    const drawer = screen.getByRole('dialog')
    const heading = within(drawer).getByRole('button', { name: /Archived · 1/ })
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    expect(within(drawer).queryByText('Old Ada')).toBeNull()
    fireEvent.change(within(drawer).getByRole('searchbox'), { target: { value: 'ada' } })
    fireEvent.click(within(drawer).getByText('Old Ada'))
    expect(unarchivePane).not.toHaveBeenCalled() // a click previews
    fireEvent.doubleClick(within(drawer).getByText('Old Ada'))
    await vi.waitFor(() => expect(unarchivePane).toHaveBeenCalledWith('tab-a1', 'a1'))
  })

  it('a group whose sleepers are shown keeps "Hide N asleep" on its strip', () => {
    render(<HomeActivityMap {...props} agents={[awake, ...folded.slice(0, 2)]} foldedAgents={[folded[2]]} asleepFolded={{ 'bb::Ops': 2, 'bb::Research': 1 }} asleepShown={k => k === 'bb::Ops'} onToggleAsleep={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Hide 2 asleep/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '1 asleep in BirdBite' }).textContent).toBe('1')
  })
})
