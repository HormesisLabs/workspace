/** 223 (founder-61 / founder-65): the map gets its top and its bottom back. One ≤ 36 px toolbar row that is also the window's
 *  title bar (drag region with a ≥ TOOLBAR_GRAB_MIN clear stretch), the counters inside it, one Scope control, one Layout menu,
 *  open requests / past runs as chips + a drawer, and no blank band above Home. Browser geometry (map height before/after,
 *  drag runs at 1280/1512 with the inspector and dock) is in tmp/next191/223-map-top-chrome/harness/probe.mjs. */
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeMapToolbar, TOOLBAR_GRAB_MIN, type HomeToolbarItem } from '../HomeMapToolbar'
import { HomeActivityMap } from '../HomeActivityMap'
import { birdBite, NOW } from '../home-layout-invariants.fixtures'
import type { HomeDrawerSpec } from './HomeDrawer'
import { kbd } from '../../lib/platform'

const RENDERER = join(__dirname, '../..')

describe('no blank band above Home (founder-61 #1)', () => {
  it('WorkspaceLayout renders no window-header band; the column says when the traffic lights sit over it', () => {
    const src = readFileSync(join(RENDERER, 'layouts/WorkspaceLayout.tsx'), 'utf8')
    expect(src).not.toMatch(/HomeWindowHeader|data-home-window-header/)
    expect(existsSync(join(RENDERER, 'layouts/HomeWindowHeader.tsx'))).toBe(false)
    expect(src).toMatch(/<main [^>]*data-traffic-lights=\{isMac && sidebarCollapsed \? '' : undefined\}/)
    // …and the map row insets its first control past them (the corner stays empty and draggable).
    expect(readFileSync(join(RENDERER, 'views/home-map-toolbar.css'), 'utf8')).toMatch(/\[data-traffic-lights\] \.home-map-shell > \.home-map-toolbar \{ padding-left: 44px; \}/)
  })
})

describe('the toolbar row is the title bar (founder addendum: "enough space to move")', () => {
  let barWidth = 1000
  const observers: Array<() => void> = []
  const widthOf: Record<string, number> = { a: 200, b: 200, c: 200 }
  beforeEach(() => {
    barWidth = 1000; observers.length = 0
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('home-map-toolbar') ? barWidth : this.classList.contains('home-toolbar-more-button') ? 30 : widthOf[this.dataset.toolbarItem ?? ''] ?? 0
      return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
    })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const resize = (w: number) => { barWidth = w; act(() => { for (const cb of observers) cb() }) }
  const inline = () => [...document.querySelectorAll<HTMLElement>('.home-map-toolbar > [data-toolbar-item]')].map(e => e.dataset.toolbarItem)
  const items: HomeToolbarItem[] = ['a', 'b', 'c'].map(id => ({ id, label: id, node: <button>{id}</button> }))

  it('is one drag region with a grab stretch that also holds the selection slot', () => {
    render(<HomeMapToolbar items={items} selection={<span>← In · Out →</span>} />)
    const bar = document.querySelector('.home-map-toolbar')!
    expect(bar).toHaveClass('draggable-region', 'select-none')
    const grab = bar.querySelector(':scope > [data-drag-gutter]')!
    expect(grab).toHaveClass('home-toolbar-grab')
    expect(grab.querySelector('[data-toolbar-slot]')).toHaveTextContent('← In · Out →')
    expect(TOOLBAR_GRAB_MIN).toBeGreaterThanOrEqual(120)
  })
  it('folds a control into "⋯" before the clear stretch drops under TOOLBAR_GRAB_MIN', () => {
    render(<HomeMapToolbar items={items} selection={null} />)
    // 3 × 200 + gaps fit in 700 px; with the 120 px stretch reserved they do not, so the lowest-priority one folds.
    resize(700)
    expect(inline()).toEqual(['a', 'b'])
    expect(screen.getByRole('button', { name: 'More map controls' })).toBeInTheDocument()
    resize(600 + TOOLBAR_GRAB_MIN + 40)
    expect(inline()).toEqual(['a', 'b', 'c'])
  })
})

describe('HomeActivityMap: one row', () => {
  beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
  const drawers = (onRow = vi.fn()): HomeDrawerSpec[] => [
    { id: 'requests', title: 'Open requests', unit: 'open', icon: 'sends-to', count: 3, hint: 'open requests', empty: 'No open requests.', groups: [
      { key: 'bb', head: 'BirdBite', rows: [{ id: 'r1', text: 'Lead Marketing handing over', node: <button onClick={() => onRow('r1')}>Lead → Marketing</button> }, { id: 'r2', text: 'Lead Content review', node: <button>Lead → Content</button> }] },
      { key: 'hw', head: 'HormesisWorkspace', rows: [{ id: 'r3', text: 'PM Verifier review', node: <button>PM → Verifier</button> }] }] },
    { id: 'runs', title: 'Past runs', unit: 'past runs', icon: 'schedule', count: 0, hint: 'finished runs', empty: 'No past runs.', groups: [] },
  ]
  const mount = (extra: Record<string, unknown> = {}) => { const s = birdBite(); return render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} {...extra} />) }
  const bar = () => document.querySelector('.home-map-toolbar') as HTMLElement

  it('the counters are in the row after Scope, with the same meaning and click (select + frame)', () => {
    mount()
    const strips = [...document.querySelectorAll('.rts-strip')]
    expect(strips).toHaveLength(1)
    expect(strips[0].closest('[data-toolbar-item="counts"]')).not.toBeNull()
    const ids = [...bar().querySelectorAll<HTMLElement>(':scope > [data-toolbar-item]')].map(e => e.dataset.toolbarItem)
    expect(ids.indexOf('counts')).toBe(ids.indexOf('scope') + 1)
    const working = within(bar()).getByRole('button', { name: /working — click to frame them/ })
    fireEvent.click(working)
    expect(working).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('.home-scope')).toHaveAttribute('data-scope', 'selection')
  })
  it('says the scope once; Arrange / Reset live in one Layout menu; Inspector is an icon with its name', () => {
    mount()
    expect(document.querySelectorAll('.home-scope-chip')).toHaveLength(1)
    expect(document.querySelector('.home-layout-scope')).toBeNull()
    expect(within(bar()).queryByRole('button', { name: 'Auto-arrange' })).toBeNull()
    expect(within(bar()).queryByRole('button', { name: 'Reset layout' })).toBeNull()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Layout' }))
    const menu = screen.getByRole('menu', { name: 'Layout' })
    expect(menu).toHaveAttribute('data-no-drag')
    expect(within(menu).getAllByRole('menuitem')[0]).toHaveTextContent(/^Arrange map$/)
    const inspector = within(bar()).getByRole('button', { name: 'Inspector' })
    expect(inspector.textContent).toBe(''); expect(inspector).toHaveAttribute('title', `Inspector · ${kbd('⌥⌘I')}`)
  })
  it('the scope chip keeps a truncated name in its tooltip', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    expect(document.querySelector('.home-scope-chip')).toHaveAttribute('title', expect.stringMatching(/^Scope: Marketing \(selected\)/))
  })
  it('open requests / past runs: count chips in the row open a drawer in the inspector slot; search, groups, Esc', () => {
    const onRow = vi.fn()
    localStorage.setItem('home-inspector', 'true')
    localStorage.setItem('hw.home.drawer.seen.runs', '1') // 557: a list that has had rows keeps its chip, at 0 too
    mount({ drawers: drawers(onRow) })
    expect(screen.getByLabelText(/^Inspector/, { selector: 'aside' })).toBeInTheDocument()
    const chip = within(bar()).getByRole('button', { name: '3 open' })
    expect(chip.closest('[data-toolbar-item="drawer-requests"]')).not.toBeNull()
    expect(within(bar()).getByRole('button', { name: '0 past runs' })).toBeInTheDocument()
    fireEvent.click(chip)
    const drawer = screen.getByRole('dialog', { name: 'Open requests' })
    // It takes the inspector's slot while open.
    expect(screen.queryByLabelText(/^Inspector/, { selector: 'aside' })).toBeNull()
    expect([...drawer.querySelectorAll('.home-drawer-group')].map(g => g.textContent)).toEqual(['BirdBite2', 'HormesisWorkspace1'])
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Search Open requests' }), { target: { value: 'review' } })
    expect([...drawer.querySelectorAll('.home-drawer-row')].map(r => r.textContent)).toEqual(['Lead → Content', 'PM → Verifier'])
    fireEvent.click(within(drawer).getByRole('button', { name: 'PM → Verifier' }))
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Search Open requests' }), { target: { value: '' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Lead → Marketing' }))
    expect(onRow).toHaveBeenCalledWith('r1')
    fireEvent.keyDown(within(drawer).getByRole('textbox', { name: 'Search Open requests' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Open requests' })).toBeNull()
    expect(screen.getByLabelText(/^Inspector/, { selector: 'aside' })).toBeInTheDocument()
    fireEvent.click(within(bar()).getByRole('button', { name: '0 past runs' }))
    expect(screen.getByRole('dialog', { name: 'Past runs' })).toHaveTextContent('No past runs.')
    fireEvent.click(screen.getByRole('button', { name: 'Close Past runs' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('557: a new workspace\'s top row has no row of zeros', () => {
  afterEach(cleanup)
  it('a drawer whose list has never had a row shows no chip; one with rows does', async () => {
    const { resetDrawerSeenForTests } = await import('./drawer-seen')
    resetDrawerSeenForTests(); localStorage.removeItem('hw.home.drawer.seen.runs'); localStorage.removeItem('hw.home.drawer.seen.requests')
    const s = birdBite()
    const spec = (id: string, unit: string, count: number): HomeDrawerSpec => ({ id, title: unit, unit, icon: 'schedule', count, hint: unit, empty: 'None.', groups: count ? [{ key: 'p', head: 'p', rows: [{ id: 'x', text: 'x', node: <span /> }] }] : [] })
    render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} drawers={[spec('requests', 'open', 1), spec('runs', 'past runs', 0)]} />)
    const row = document.querySelector('.home-map-toolbar') as HTMLElement
    expect(within(row).getByRole('button', { name: '1 open' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: '0 past runs' })).toBeNull()
  })
})

describe('the dock header: title + controls on one row (founder-61 #4)', () => {
  afterEach(cleanup)
  it('is one drag row (the shared top row) with the name, a grab stretch, the Follow-ups toggle and close; nothing stacks under it', async () => {
    const { HomeDockHeader } = await import('../../layouts/HomeDockHeader')
    render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: 'Oscar F. — Agent' }} />)
    const header = document.querySelector('header')!
    // 275: the window's top-row height (--hw-top-row-h, measured in top-row.275.test.tsx), not its own 36 px; 223-r2 still
    // holds: the row grows only if an agent name must wrap rather than be cut ([data-name-wrap] { height: auto }).
    expect(header).toHaveClass('draggable-region', 'select-none', 'home-dock-header')
    expect(readFileSync(join(RENDERER, 'views/home-layout.css'), 'utf8')).toMatch(/\.home-dock-header \{[^}]*height: var\(--hw-top-row-h\); min-height: var\(--hw-top-row-h\)/)
    expect(header).not.toHaveClass('py-2')
    expect(within(header).getByTitle('Rename agent')).not.toHaveClass('flex-1')
    expect(header.querySelector('[data-drag-gutter]')).not.toBeNull()
    // Labelled, or folded into ⋯ when the row is narrow (jsdom measures 0 px, so here it is folded): the same control.
    expect(within(header).getByRole('button', { name: /Follow-up/ })).toHaveAttribute('aria-expanded', 'false')
    expect(within(header).getByRole('button', { name: 'Close terminal preview' })).toBeInTheDocument()
    expect(document.querySelector('summary')).toBeNull()
  })
})

describe('223-r2 (Verifier C)', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })
  it('R1: drawer rows keep the provider mark at its text size (no child display override; the mark is pinned to 1 em)', () => {
    const css = readFileSync(join(RENDERER, 'views/home/drawer.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // A universal child rule that sets display turned .provider-mark (inline-block, 1 em) into an inline box whose SVG
    // then filled the row: 234 × 234 px marks, 333 px rows, in the real app.
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }))
    expect(rules.filter(r => /\*\s*$/.test(r.sel) && /display\s*:/.test(r.body))).toEqual([])
    const pin = rules.find(r => /\.home-drawer-row[^,]*\.provider-mark$/.test(r.sel))
    expect(pin?.body).toMatch(/display:\s*inline-block/); expect(pin?.body).toMatch(/width:\s*1em/); expect(pin?.body).toMatch(/height:\s*1em/)
  })
  const LONG = 'Hermetic tests progress integration lead for the release train'
  const mountDock = async (headerWidth: number) => {
    const { HomeDockHeader } = await import('../../layouts/HomeDockHeader')
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.tagName === 'HEADER' ? headerWidth : 0 })
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-dock-name-text') ? 387 : 0 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.matches('[aria-label="Close terminal preview"]') ? 20 : this.classList.contains('dock-title-glyph') ? 16 : 0
      return { x: 0, y: 0, left: 0, top: 0, width, height: 20, right: width, bottom: 20, toJSON() {} } as DOMRect
    })
    render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: LONG }} />)
    return document.querySelector('header')!
  }
  it('R2: a wide dock shows the whole name, the labelled Follow-ups toggle and a ≥ 120 px grab stretch budget', async () => {
    const header = await mountDock(24 + 16 + 387 + 30 + 120 + 84 + 20 + 32 + 10)
    const name = within(header).getByTitle('Rename agent')
    expect(name.textContent).toContain(LONG)
    expect(name.querySelector('.truncate')).toBeNull()
    expect(within(header).getByRole('button', { name: /^Follow-ups/ })).toBeInTheDocument()
    expect(header).not.toHaveAttribute('data-followups-folded')
  })
  it('R2: a narrower dock folds Follow-ups into ⋯ before the name gives way; the name is never an ellipsis', async () => {
    const header = await mountDock(600)
    expect(header).toHaveAttribute('data-followups-folded')
    expect(within(header).queryByRole('button', { name: /^Follow-ups/ })).toBeNull()
    const more = within(header).getByRole('button', { name: 'More: Follow-up tracking' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more); expect(more).toHaveAttribute('aria-expanded', 'true')
    const text = header.querySelector('.home-dock-name-text')!
    expect(text.textContent).toBe(LONG); expect(text.className).not.toMatch(/truncate|ellipsis|line-clamp/)
    expect(header.querySelector('[data-drag-gutter]')).not.toBeNull()
    const { useDockFollowUps } = await import('../../layouts/HomeDockDetails'); useDockFollowUps.setState({ open: false, loaded: false })
  })
})
