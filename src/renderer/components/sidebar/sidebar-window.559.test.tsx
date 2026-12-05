import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useHome } from '../../lib/open-home'
import type { LeafNode } from '../../../shared/splitTree'
import type { Domain } from '../../../shared/types'
import { SidebarScrollerProvider, scrollSidebarRowIntoWindow, SIDEBAR_ROW_PX, WINDOW_OVERSCAN } from './sidebar-window'

/**
 * 559: a long sidebar list draws only the rows in the Projects scroller's window. The founder's Archived group holds
 * 1,176 rows (12–15 elements each: 18k of his DOM nodes whenever it is open); with the window, ~25 rows are in the DOM
 * at any scroll position, the scroll height is unchanged (padding stands in for the rest), and the rows a person is
 * acting on (active, focused, dragged, revealed) are always drawn.
 */
const { ProjectTabTree } = await import('../../layouts/WorkspaceLayout')

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over } as LeafNode
}
/** 674: asleep under a day: a day or more would file every row in the project's collapsed Asleep row (lib/asleep-age.ts). */
const archived = { at: Date.now() - 60_000, reason: 'idle' as const }
function tab(id: string, over: Partial<TerminalTab> = {}): TerminalTab {
  return { id, domainId: 'd1', cwd: '/w', title: id, tree: leaf(`p-${id}`, { archived }), activePaneId: `p-${id}`, ...over }
}
const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain
const N = 1200
/** The fixture's asleep tabs carry no archive-tier stamp (main's 514 tiers channel), so they stay in place: one ungrouped
 *  list of N asleep rows plus the live tab at its end. */
const LIST = N + 1
const VIEW = 400
const ROW = SIDEBAR_ROW_PX

let nav: HTMLElement
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-tab-row]')].map((e) => e.dataset.tabRow!)
const win = () => document.querySelector<HTMLElement>('[data-window-rows]')!
/** Scroll the nav and let the provider's rAF-batched scroll listener run. */
const scrollTo = async (top: number) => { nav.scrollTop = top; await act(async () => { nav.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 5)) }) }


beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  useHome.setState({ open: false, terminal: undefined })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []),
    archive: { counts: vi.fn(async () => null) },
    tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
  const tabs = Array.from({ length: N }, (_, i) => tab(`t${i}`))
  // One live tab so the project is "live"; the Archived group is open (the human's persisted choice).
  tabs.push(tab('live', { tree: leaf('p-live'), activePaneId: 'p-live' }))
  localStorage.setItem('hw.sidebar.archivedOpen.d1', '1')
  useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), tabsByDomain: { d1: tabs.map((t) => t.id) }, activeTabByDomain: { d1: 'live' } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
/** happy-dom lays nothing out: the nav's rect is the origin and the window's wrapper moves up with the scroll, as in a browser. */
const rect = (top: number) => ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

/** Content above the list, in px (a section that can collapse); the window's wrapper rect reads it, as a browser would. */
let above = 0
/** Mount the tree inside a nav that measures VIEW px tall (happy-dom lays nothing out), under `spacer` px of content. */
async function mount(spacer = 0) {
  above = spacer
  const { useState } = await import('react')
  function Host() {
    const [el, setEl] = useState<HTMLElement | null>(null)
    // happy-dom lays nothing out: give the nav a height, and a scrollTop that is not clamped to a 0 scroll height.
    return <nav ref={(n) => { if (n && n !== el) { Object.defineProperty(n, 'clientHeight', { configurable: true, value: VIEW }); Object.defineProperty(n, 'scrollTop', { configurable: true, writable: true, value: 0 }); nav = n; setEl(n) } }} className="sidebar-projects">
      <div data-spacer style={{ height: spacer }} />
      <SidebarScrollerProvider el={el}><ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} /></SidebarScrollerProvider>
    </nav>
  }
  render(<Host />)
  await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
  nav.getBoundingClientRect = () => rect(0)
  win().getBoundingClientRect = () => rect(above - nav.scrollTop)
  // The first measure ran before these rects existed: one layout tick settles the list's offset under the spacer.
  if (spacer) await collapseAbove(spacer)
}
/** The section above collapses to `px`: a DOM change in the nav, as the real sidebar makes (the observer's rAF is a timeout here). */
const collapseAbove = async (px: number) => { above = px; await act(async () => { nav.querySelector('[data-spacer]')!.setAttribute('style', `height: ${px}px`); await new Promise((r) => setTimeout(r, 5)) }) }

describe('559: windowed sidebar rows', { timeout: 60_000 }, () => {
  it('draws only the window (plus overscan) of a 1,200-row list; the scroll height is the full list', async () => {
    await mount()
    const drawn = rows().filter((id) => id !== 'live')
    const pageRows = Math.ceil(VIEW / ROW) + WINDOW_OVERSCAN
    expect(drawn.length, 'one page plus overscan').toBe(pageRows)
    expect(drawn[0]).toBe('t0')
    expect(win().dataset.windowRows).toBe(String(LIST))
    expect(win().style.paddingTop).toBe('0px')
    expect(win().style.paddingBottom).toBe(`${(LIST - pageRows) * ROW}px`)
    // The active tab (last in the list) is drawn at its slot.
    expect(document.querySelector<HTMLElement>('[data-window-pinned] [data-tab-row="live"]')).not.toBeNull()
  })

  it('scrolling moves the window: the rows at the scroll position are drawn, the rest is padding', async () => {
    await mount()
    await scrollTo(600 * ROW)
    const drawn = rows().filter((id) => id !== 'live')
    const start = 600 - WINDOW_OVERSCAN, end = 600 + Math.ceil(VIEW / ROW) + WINDOW_OVERSCAN
    expect(drawn[0]).toBe(`t${start}`)
    expect(drawn[drawn.length - 1]).toBe(`t${end - 1}`)
    expect(win().style.paddingTop).toBe(`${start * ROW}px`)
    expect(win().style.paddingBottom).toBe(`${(LIST - end) * ROW}px`)
  })

  it('the active tab is drawn at its own slot even when the window is elsewhere', async () => {
    useTerminalStore.setState((s) => ({ activeTabByDomain: { ...s.activeTabByDomain, d1: 't1100' } }))
    await mount()
    const pinned = document.querySelector<HTMLElement>('[data-window-pinned]')!
    expect(pinned.querySelector('[data-tab-row="t1100"]')).not.toBeNull()
    expect(pinned.style.top).toBe(`${1100 * ROW}px`)
    expect(rows()).toContain('t0')
  })

  it('a focused row stays drawn when the window scrolls past it; it is released on blur', async () => {
    await mount()
    const row5 = document.querySelector<HTMLButtonElement>('[data-tab-row="t5"]')!
    // React listens for focusin; happy-dom's focus() does not bubble one.
    await act(async () => { row5.focus(); row5.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    await scrollTo(800 * ROW)
    expect(rows(), 'held by focus').toContain('t5')
    expect(document.querySelector('[data-window-pinned] [data-tab-row="t5"]'), 'drawn at its slot, outside the window').not.toBeNull()
    await act(async () => { row5.blur(); row5.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(rows()).not.toContain('t5')
  })

  it('a reveal of an undrawn row scrolls its slot into the window, then the row exists for scrollIntoView', async () => {
    await mount()
    expect(rows()).not.toContain('t900')
    let owned = false
    await act(async () => { owned = scrollSidebarRowIntoWindow('t900') })
    expect(owned).toBe(true)
    expect(nav.scrollTop, 'nearest edge: the row\'s bottom meets the view\'s bottom').toBe(901 * ROW - VIEW)
    expect(rows()).toContain('t900')
    expect(scrollSidebarRowIntoWindow('no-such-row')).toBe(false)
  })

  it('r2: a section above the list collapses (scrollTop, viewport and rows unchanged): the rows now in view are drawn', async () => {
    await mount(1000)
    expect(rows().filter((id) => id !== 'live'), 'the list starts below the view: nothing drawn').toEqual([])
    expect(win().style.paddingTop).toBe('0px')
    await collapseAbove(0)
    const drawn = rows().filter((id) => id !== 'live')
    expect(drawn[0], 'the first rows are in view now').toBe('t0')
    expect(drawn.length).toBe(Math.ceil(VIEW / ROW) + WINDOW_OVERSCAN)
    // And the other way: content grows above the list, the drawn rows move out of view.
    await collapseAbove(1000)
    expect(rows().filter((id) => id !== 'live')).toEqual([])
  })

  it('r2: a reveal right after the section above moved uses the measured offset, not the cached one', async () => {
    await mount(1000)
    // The collapse has happened in the DOM, the observer has not run yet (no timers advanced).
    above = 200
    nav.querySelector('[data-spacer]')!.setAttribute('style', 'height: 200px')
    let owned = false
    await act(async () => { owned = scrollSidebarRowIntoWindow('t50') })
    expect(owned).toBe(true)
    expect(nav.scrollTop, 'the row\'s slot measured under 200 px of content').toBe(200 + 51 * ROW - VIEW)
    expect(rows()).toContain('t50')
  })

  it('without a scroller (the tree mounted bare) and for short lists, every row is drawn', async () => {
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    expect(container.querySelectorAll('[data-tab-row]').length).toBe(LIST)
    expect(container.querySelector('[data-window-rows]')).toBeNull()
  })
})
