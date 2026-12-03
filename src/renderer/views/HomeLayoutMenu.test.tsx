/** Rendered A5 behaviour: header-toolbar Auto-arrange with one-step Undo, the Layout menu's fit modes,
 *  live resize that compresses cards in place (founder.141: no "+N more", no reflow), and an alternating-click probe. Same surface
 *  simulation as HomeActivityMap.invariants.test.tsx. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY } from './home-layout'
import { agent, birdBite, NOW, saveLooseMap, type Scene } from './home-layout-invariants.fixtures'
import { withoutReactOwnerStacksInThisFile } from '../lib/react-owner-stacks.testutil'
import { kbd } from '../lib/platform'
// The map's DEV-only owner stacks were most of these tests' time (src/renderer/lib/react-owner-stacks.testutil.ts).
withoutReactOwnerStacksInThisFile()

let surfaceWidth = 1440
const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  surfaceWidth = 1440; observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: surfaceWidth, height: 900, right: surfaceWidth, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const resize = (width: number) => { surfaceWidth = width; act(() => { for (const cb of observers) cb([{ contentRect: { width, height: 900 } }]) }) }

// A2 (358): a fresh map now opens arranged (slotted groups); these interactions are on a map saved before slots (`saveLooseMap`).
function mountScene(s: Scene, extra: Record<string, unknown> = {}) {
  if (!localStorage.getItem(HOME_LAYOUT_KEY)) saveLooseMap(s)
  localStorage.setItem('home-collapsed-groups', JSON.stringify(s.options.collapsedGroups ?? []))
  const props = { runs: s.runs, agents: s.agents, receipts: s.receipts, recent: s.options.recent ?? {}, now: NOW, query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn(), ...extra }
  const view = render(<HomeActivityMap {...props} />)
  return { props, unmount: view.unmount, rerender: (patch: Record<string, unknown>) => view.rerender(<HomeActivityMap {...props} {...patch} />) }
}
const svg = () => screen.getByLabelText('Workspace activity map')
// 223: Arrange, Undo and Reset are items of the one "Layout ▾" menu (no Auto-arrange / Reset layout buttons in the row).
const menuItem = (action: 'arrange' | 'reset') => { const layout = screen.getByRole('button', { name: 'Layout' }); if (layout.getAttribute('aria-expanded') !== 'true') fireEvent.click(layout); return document.querySelector(`[role="menu"] [data-layout-action="${action}"]`) as HTMLElement }
const layoutAction = (action: 'arrange' | 'reset') => fireEvent.click(menuItem(action))
const closeMenu = () => fireEvent.keyDown(screen.getByRole('menu', { name: 'Layout' }), { key: 'Escape' })
type Box = [number, number, number, number]
function geometry(): Map<string, Box> {
  const box = (e: Element): Box => ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))) as Box
  const out = new Map<string, Box>()
  for (const e of svg().querySelectorAll('.home-container-boundary[data-container-key]')) out.set(`${e.getAttribute('data-container-kind')}:${e.getAttribute('data-container-key')}`, box(e))
  for (const e of svg().querySelectorAll('g.home-agent-tile[data-layout-key] > rect.home-map-halo')) out.set(`agent:${e.parentElement!.getAttribute('data-layout-key')}`, box(e))
  for (const e of svg().querySelectorAll('foreignObject[data-home-agent][data-layout-key]')) out.set(`run-card:${e.getAttribute('data-layout-key')}`, box(e))
  for (const e of svg().querySelectorAll('foreignObject[data-layout-group]')) if (e.querySelector('.home-collapsed-group')) out.set(`collapsed:${e.getAttribute('data-layout-key')}`, box(e))
  return out
}
const same = (a: Map<string, Box>, b: Map<string, Box>) => [...new Set([...a.keys(), ...b.keys()])].filter(k => String(a.get(k)) !== String(b.get(k)))
const layoutWrites = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([key]) => key === HOME_LAYOUT_KEY).length
const marketingColumns = () => new Set([...svg().querySelectorAll('g.home-agent-tile[data-layout-key*="bb-mkt"]')].map(e => e.getAttribute('data-world-x'))).size
const zoom = () => surfaceWidth / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const bounds = (g: Map<string, Box>) => { const projects = [...g].filter(([k]) => k.startsWith('project:')).map(([, b]) => b); return { width: Math.max(...projects.map(b => b[0] + b[2])) - Math.min(...projects.map(b => b[0])), height: Math.max(...projects.map(b => b[1] + b[3])) - Math.min(...projects.map(b => b[1])) } }

describe('Auto-arrange in the Home header toolbar', () => {
  it('is the first item of the one Layout menu with Reset, arranges in one write, and Undo restores every rendered rect in one write', () => {
    mountScene(birdBite())
    const toolbar = document.querySelector('.home-map-toolbar')!
    const order = within(toolbar as HTMLElement).getAllByRole('button').map(b => b.textContent)
    expect(order).not.toContain('Auto-arrange'); expect(order).not.toContain('Reset layout'); expect(order).toContain('Layout▾')
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    const items = within(screen.getByRole('menu', { name: 'Layout' })).getAllByRole('menuitem').map(b => b.textContent)
    expect(items[0]).toBe('Arrange map'); expect(items).toContain('Reset layout')
    closeMenu()
    const before = geometry(), writes = vi.spyOn(localStorage, 'setItem')
    // L7: a fresh layout opens as the tree (in memory, no write); Marketing's cards already sit in more than one column.
    expect(marketingColumns()).toBeGreaterThanOrEqual(2); expect(layoutWrites(writes)).toBe(0)
    layoutAction('arrange')
    expect(layoutWrites(writes)).toBe(1)
    // 331: Arrange gives every group its slot (one write, undoable). A2 (358): sized by the room, no 2-column cap; Marketing's
    // 32 cards all show in one slot, laid out in more than one row.
    expect(marketingColumns()).toBeGreaterThanOrEqual(2); expect(marketingColumns()).toBeLessThan(6)
    // (Codex r1: a paged group's control is `data-slot-page`, not only `data-slot-more`; and every card is drawn.)
    expect(document.querySelector('[data-slot-more="birdbite::Marketing"], [data-slot-page="birdbite::Marketing"]')).toBeNull()
    expect(svg().querySelectorAll('g.home-agent-tile[data-layout-key*="bb-mkt"]'), 'all 32 Marketing cards are drawn').toHaveLength(birdBite().agents.filter(x => x.group === 'Marketing').length)
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Arranged')
    fireEvent.click(within(document.querySelector('.home-layout-status') as HTMLElement).getByRole('button', { name: 'Undo' }))
    expect(layoutWrites(writes)).toBe(2)
    expect(same(before, geometry())).toEqual([])
    expect(document.querySelector('.home-layout-status')).toBeNull()
  })

  it('uses the visible map area: with the dock open the arrangement is narrower', () => {
    // 331 r2 (changed expectation): with a card selected Arrange is the scoped one, which gives no slots, while the map Arrange
    // gives every group a slot and a project its reserved cell (kept room, 176 px under BirdBite). Comparing the two compared
    // a slotted map with an unslotted one; both arranges are the scoped one here, only the visible width differs.
    const home = mountScene(birdBite()); home.rerender({ selectedPaneId: 'bb-mkt-3' })
    layoutAction('arrange')
    const full = bounds(geometry())
    // The map already is the tree at full width, so this Arrange may change nothing (no write, no Undo). 430: it then says
    // so in the status line ("Nothing to tidy: …"), and a notice has no Undo; only a real write is undone here.
    const status = document.querySelector('.home-layout-status') as HTMLElement | null
    const undo = status && within(status).queryByRole('button', { name: 'Undo' })
    if (undo) fireEvent.click(undo)
    resize(749)
    layoutAction('arrange')
    const docked = bounds(geometry())
    // L7: the tree holds a landscape project (1.2–1.8); a narrower map area never widens it and may not narrow it further.
    expect(docked.width / docked.height).toBeLessThanOrEqual(full.width / full.height + 1e-9)
  })

  it('every layout write is one undo entry: a later edit stacks on the arrange, and Undo walks back through both', () => {
    mountScene(birdBite())
    const before = geometry()
    layoutAction('arrange')
    const arranged = geometry()
    layoutAction('reset')
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Reset layout')
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    const undo = screen.getByRole('menuitem', { name: /^Undo reset layout/ })
    expect(undo).toBeEnabled()
    fireEvent.click(undo)
    expect(same(arranged, geometry())).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Undo arranged/ }))
    expect(same(before, geometry())).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    expect(screen.getByRole('menuitem', { name: /^Undo/ })).toBeDisabled()
  })
})

describe('Alternating-click probe', () => {
  it('arrange/undo, collapse/expand and agent A/B selection alternate between exactly two stable geometries', () => {
    mountScene(birdBite())
    const original = geometry(), status = () => within(document.querySelector('.home-layout-status') as HTMLElement)
    let arranged: Map<string, Box> | undefined
    const writes = vi.spyOn(localStorage, 'setItem')
    for (let i = 0; i < 4; i++) {
      layoutAction('arrange')
      const now = geometry(); arranged ??= now
      expect(same(arranged, now)).toEqual([])
      // 266 B r2 (Leo, 235): an Arrange of what is already arranged changes nothing: no write, nothing moves. 331: the first
      // Arrange of a document without slots gives every group its slot (a real write, undoable), so the fixed point is the
      // slotted arrangement: arranging it again is no write.
      const n = layoutWrites(writes)
      layoutAction('arrange')
      expect(layoutWrites(writes), `click ${i + 1}: an unchanged Arrange is no write`).toBe(n)
      expect(same(arranged, geometry())).toEqual([])
      // 430: the unchanged Arrange answers in the status line, in place of the first Arrange's toast. A notice is not an
      // action and has no Undo; the first Arrange is still the one undo entry, in the Layout menu.
      expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Nothing to arrange: the map is already arranged.')
      expect(status().queryByRole('button', { name: 'Undo' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /^Undo arranged/ }))
      expect(layoutWrites(writes), `click ${i + 1}: Undo is one write`).toBe(n + 1)
      expect(same(original, geometry())).toEqual([])
    }
    let folded: Map<string, Box> | undefined
    for (let i = 0; i < 4; i++) {
      fireEvent.click(screen.getByRole('button', { name: /^Content/, expanded: true }))
      const now = geometry(); folded ??= now
      expect(same(folded, now)).toEqual([])
      expect(same(original, now).filter(k => !/Content|bb-content|project:header:\["project","birdbite"\]/.test(k))).toEqual([])
      fireEvent.click(screen.getByRole('button', { name: 'Expand Content' }))
      expect(same(original, geometry())).toEqual([])
    }
    const tile = (id: string) => svg().querySelector(`g.home-agent-tile[data-layout-key='node:["pane","${id}"]']`)!
    for (let i = 0; i < 4; i++) {
      fireEvent.click(tile(i % 2 ? 'bb-mkt-2' : 'bb-content-0'))
      expect(same(original, geometry())).toEqual([])
    }
  })
})

describe('Layout menu fit modes, with no "+N more"', () => {
  it('sets the selected container\'s fit, persists it across reload, draws arrivals compressed inside the bounds, and Fit container to content restores full cards', () => {
    const s = birdBite(), home = mountScene(s)
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    // 275 r3: with no container selected the fit rows are absent (never a hint row above greyed radios).
    expect(screen.queryByRole('menuitemradio', { name: /Fit content to container/ })).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    expect(screen.getByRole('menuitemradio', { name: /Fit container to content/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fit content to container/ }))
    const key = 'header:["group","birdbite::Marketing"]'
    expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).fit).toEqual({ [key]: 'content-to-container' })
    home.unmount(); const again = mountScene(s)
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    expect(screen.getByRole('menuitemradio', { name: /Fit content to container/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))

    const marketing = () => geometry().get(`group:${key}`)!, fixed = marketing()
    const arrivals = [0, 1, 2].map(i => agent(`bb-new-${i}`, 'birdbite', 'Marketing'))
    again.rerender({ agents: [...s.agents, ...arrivals] })
    expect(svg().querySelector('.home-overflow-chip')).toBeNull()
    expect(svg().textContent).not.toMatch(/\+\d+ more/)
    expect(String(marketing())).toBe(String(fixed))
    expect(svg().querySelectorAll('g.home-agent-tile[data-layout-key*="bb-new"]')).toHaveLength(3)
    const squeezed = [...svg().querySelectorAll('g.home-agent-tile[data-layout-key*="bb-"][data-compress-scale]')].filter(e => /bb-(mkt|new)/.test(e.getAttribute('data-layout-key')!))
    // R-FLOOR (196): the arrivals are working, so they stay full cards; the room comes from idle Marketing members.
    expect(squeezed.length).toBeGreaterThan(0)
    expect(squeezed.every(e => /bb-mkt/.test(e.getAttribute('data-layout-key')!) && e.getAttribute('data-work') === 'idle')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fit container to content/ }))
    expect(svg().querySelectorAll('g.home-agent-tile[data-compress-scale]')).toHaveLength(0)
    // 216 (arrivals join their group in FREE space, a new row or a new column): fitting the container to its content
    // grows it to hold them, in width or in height.
    expect(marketing()[2] > fixed[2] || marketing()[3] > fixed[3]).toBe(true)
    expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).fit).toEqual({ [key]: 'fit-content' })
  })
})

describe('Resize grip compresses in place', () => {
  it('compresses live while dragging, writes once on release, rolls back on Escape; members, order and columns never change', () => {
    mountScene(birdBite())
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    const grip = () => screen.getByRole('button', { name: 'Resize group Marketing' })
    const tiles = () => [...svg().querySelectorAll('g.home-agent-tile[data-layout-key*="bb-mkt"]')]
    const order = () => tiles().map(e => e.getAttribute('data-layout-key')).join('|'), count = tiles().length, sequence = order(), columns = marketingColumns()
    const writes = vi.spyOn(localStorage, 'setItem'), z = zoom(), key = 'group:header:["group","birdbite::Marketing"]', full = geometry()
    // Pointer-down on the grip changes nothing.
    fireEvent.pointerDown(grip(), { pointerId: 1, button: 0, clientX: 100, clientY: 100 })
    expect(same(full, geometry())).toEqual([])
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 100, clientY: 100 - 200 * z })
    expect(tiles().every(e => Number(e.getAttribute('data-compress-scale')) < 1)).toBe(true)
    expect(layoutWrites(writes)).toBe(0)
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 100, clientY: 100 - 200 * z })
    expect(layoutWrites(writes)).toBe(1)
    const small = geometry()
    expect(small.get(key)![3]).toBeCloseTo(full.get(key)![3] - 200, 5)
    expect(tiles()).toHaveLength(count); expect(order()).toBe(sequence); expect(marketingColumns()).toBe(columns)
    fireEvent.pointerDown(grip(), { pointerId: 2, button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(svg(), { pointerId: 2, clientX: 100, clientY: 100 - 120 * z })
    expect(same(small, geometry()).length).toBeGreaterThan(0)
    fireEvent.keyDown(window, { key: 'Escape' }); fireEvent.pointerUp(svg(), { pointerId: 2 }); fireEvent.click(svg()) // the browser's click after a drag is swallowed
    expect(same(small, geometry())).toEqual([])
    expect(layoutWrites(writes)).toBe(1)
    // Growing past the content never reflows either: the same two columns, full-size cards.
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    fireEvent.pointerDown(grip(), { pointerId: 3, button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(svg(), { pointerId: 3, clientX: 100 + 900 * z, clientY: 100 + 400 * z })
    fireEvent.pointerUp(svg(), { pointerId: 3, clientX: 100 + 900 * z, clientY: 100 + 400 * z })
    expect(marketingColumns()).toBe(columns); expect(tiles().some(e => e.hasAttribute('data-compress-scale'))).toBe(false)
    expect(layoutWrites(writes)).toBe(2)
    expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).fit).toEqual({ 'header:["group","birdbite::Marketing"]': 'content-to-container' })
  })
})

describe('§16 scope and selection state', () => {
  const selectedish = () => [...document.querySelectorAll('[data-selected="true"], [data-visual-selected="true"], [data-related="true"], [data-multiselected="true"]')].filter(e => e.closest('svg[aria-label="Workspace activity map"]')).length
  it('the scope chip says "map" with nothing selected; Reset then leaves nothing selected, related, hovered or focused on the map', () => {
    mountScene(birdBite())
    // 223: ONE scope control (the Scope chip); the Layout menu no longer repeats it as a second chip, its items name it.
    expect(document.querySelector('.home-layout-scope')).toBeNull()
    expect(menuItem('arrange')).toHaveTextContent('Arrange map'); expect(menuItem('reset')).toHaveTextContent('Reset layout')
    expect(document.querySelector('[data-layout-action="reset"]')).toHaveAttribute('title', expect.stringMatching(/whole map/))
    closeMenu()
    layoutAction('reset')
    expect(selectedish()).toBe(0)
    expect(document.querySelectorAll('.home-selection-ring').length).toBe(0)
    expect(document.activeElement?.closest('svg[aria-label="Workspace activity map"]')).toBeNull()
  })
  it('with a project selected the chip names it, Arrange and Reset act on it, and the selection is exactly the same after', () => {
    mountScene(birdBite())
    const header = svg().querySelector('foreignObject[data-layout-key*=\'"project"\'] .home-map-project-header') as HTMLElement
    fireEvent.click(header)
    expect(document.querySelector('.home-scope-chip')!.textContent).toMatch(/Scope ·Birdbite/i)
    const selectedBefore = [...svg().querySelectorAll('[data-selected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    expect(selectedBefore.length).toBeGreaterThan(0)
    const arrangeItem = menuItem('arrange')
    // 275 r3: one selected, Arrange IS the selection's tidy, so it carries the tidy shortcut (the duplicate "Tidy up 1 selected" row is gone).
    expect(arrangeItem).toHaveAttribute('data-scope', 'one'); expect(arrangeItem.textContent?.toLowerCase()).toBe(`Arrange Birdbite${kbd('⌃⌥T')}`.toLowerCase())
    expect(arrangeItem).toHaveAttribute('title', expect.stringMatching(/Birdbite/i))
    expect(document.querySelector('[data-layout-action="reset"]')).toHaveAttribute('title', expect.stringMatching(/Reset Birdbite/i))
    expect(document.querySelector('[data-layout-action="reset"]')!.textContent).toMatch(/^Reset Birdbite layout$/i)
    closeMenu()
    layoutAction('reset')
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(/Reset Birdbite/i)
    const selectedAfter = [...svg().querySelectorAll('[data-selected="true"]')].map(e => e.getAttribute('data-layout-key') ?? e.getAttribute('data-container-key'))
    expect(selectedAfter).toEqual(selectedBefore)
    expect(document.querySelectorAll('.home-selection-ring').length).toBe(1)
  })
  it('the right-hand cluster is grouped layout | inspect with a divider; Fit lives in the map tool palette with its icon (200)', () => {
    mountScene(birdBite())
    const groups = [...document.querySelectorAll('.home-map-toolbar .home-toolbar-item[data-toolbar-group]')].map(e => e.getAttribute('data-toolbar-group'))
    expect(groups).toEqual(['layout', 'inspect'])
    expect(document.querySelector('[data-toolbar-item="fit"]')).toBeNull()
    expect(document.querySelector('.map-tool-palette button[aria-label="Fit"] svg.map-tool-glyph')).not.toBeNull()
  })
})
