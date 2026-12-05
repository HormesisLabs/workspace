/** 684 (founder 23 Nov, release344: "I don't understand why when re-arranging all we don't fill more of the surface of the view").
 *  Measured: Arrange packed for the map area at the click, and his Re-arrange all ran with his Home dock open (849 px of a ~1540 px
 *  map): his real layout re-arranged at 694 x 1518 is exactly his picture, one 1102-wide column (aspect 0.34); at 1543 x 1518 it fills.
 *  The dock opens and closes with a card selection while the arrangement stays, so Arrange packs for the Home view: the visible
 *  map plus the docked terminal (`homeArrangeArea`). A narrow window without a dock still gets its column (mobile-first). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, type HomeLayout } from './home-layout'
import { agent } from './home-layout-invariants.fixtures'
import { captured684 } from './home-captured-684.data'
import { forgetUnsettledArrangements } from './home-layout-engine'
import { __resetSessionPlacements } from './home/project-position'
import { publishHomeConstraints } from './home/constraints-store'
import { homeDockWidthNow, publishHomeDockWidth } from '../lib/home-dock-width'
import type { HomeAgent } from './home-map-model'

/** His dock (hw.home.terminalWidth on release344). */
const DOCK = 849
let surface = { width: 0, height: 0 }
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); forgetUnsettledArrangements(); __resetSessionPlacements(); publishHomeConstraints({ pinned: [], locked: [] }); publishHomeDockWidth(0)
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const real = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const { width: w, height: h } = surface
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON() {} } as DOMRect) : real.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); publishHomeDockWidth(0) })
/** A second mount in the same test: a new app session (nothing saved, nothing placed, no backstop mark). */
const fresh = () => { cleanup(); localStorage.clear(); forgetUnsettledArrangements(); __resetSessionPlacements(); publishHomeDockWidth(0) }

/** His 50 drawn agents, from the anonymised capture (leads by their saved leadership parent, as 266c's capture test reads them). */
const his = (): HomeAgent[] => captured684.membership.map(([key, project, group], i) => agent(JSON.parse(key.slice('node:'.length))[1], project,
  (captured684.layout.positions[key]?.parents ?? []).some(p => p.includes('::@leadership')) ? 'Lead' : group || null, i % 3 ? 'idle' : 'working',
  { title: `Agent ${i}`, projectName: captured684.projects[project] ?? project }))
/** Today's fleet shape (brief): one big project (30 agents in 8 groups) and 13 small ones. */
const fleet = (): HomeAgent[] => {
  const spec: Array<[string, Record<string, number>]> = [
    ['big', { Lead: 5, Backend: 8, Testing: 7, Consultants: 3, Frontend: 3, Ops: 1, Research: 2, Infra: 1 }],
    ['ws', { Lead: 3, Frontend: 2, Backend: 1 }], ['game', { Lead: 3, Other: 1 }], ['logs', { Lead: 1, Backend: 1, Testing: 1 }],
    ['robo', { Lead: 1, Frontend: 1, Testing: 1 }], ['audio', { Lead: 1 }], ['haven', { Lead: 1 }], ['mkt', { Lead: 1 }], ['core', { Lead: 1 }],
    ['labs', { Lead: 1 }], ['misc', { Ops: 1 }], ['orbit', { Lead: 1 }], ['pnp', { Research: 1 }], ['prime', { Research: 1 }],
  ]
  return spec.flatMap(([p, groups]) => Object.entries(groups).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => agent(`${p}-${g}-${i}`, p, g, i % 3 ? 'working' : 'awaiting'))))
}

/** Mounts the map on a `visible` surface with `dock` px of docked terminal beside it, runs a Layout action, and returns the drawn
 *  project frames the map then draws. */
function arrangeOnMap(agents: HomeAgent[], visible: { width: number; height: number }, dock: number, action: 'arrange' | 'rearrange-all', saved?: HomeLayout) {
  surface = visible
  if (saved) localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(saved))
  publishHomeDockWidth(dock)
  render(<HomeActivityMap runs={[]} receipts={[]} query="" agents={agents} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })) })
  act(() => { fireEvent.click(document.querySelector(`[data-layout-action="${action}"]`)!) })
  // The project frames the map draws after the Arrange (its settled render), in world units.
  const projects = [...document.querySelectorAll('rect.home-map-region')].map(r => { const n = (a: string) => Number(r.getAttribute(a)); return { left: n('x'), top: n('y'), right: n('x') + n('width'), bottom: n('y') + n('height') } })
  const left = Math.min(...projects.map(p => p.left)), top = Math.min(...projects.map(p => p.top))
  const width = Math.max(...projects.map(p => p.right)) - left, height = Math.max(...projects.map(p => p.bottom)) - top
  const viewBox = screen.getByLabelText('Workspace activity map').getAttribute('viewBox')!.split(' ').map(Number)
  return { projects, left, top, width, height, aspect: width / height, widest: Math.max(...projects.map(p => p.right - p.left)), viewBox }
}

describe('his real layout (release344 capture), Home view 1543 x 1518, his 849 px dock open at the click', () => {
  const visible = { width: 1543 - DOCK, height: 1518 }
  it.each(['rearrange-all', 'arrange'] as const)('Layout → %s fills the Home view instead of one column under the big project', action => {
    const out = arrangeOnMap(his(), visible, DOCK, action, captured684.layout)
    expect(out.projects.length).toBeGreaterThanOrEqual(12)
    // Was 1102 x 3220 (0.34): every project under the biggest, in its width. The Home view is 1543 x 1518 (1.02).
    expect(out.width, 'projects stand beside the big one').toBeGreaterThan(1.5 * out.widest)
    expect(out.aspect, `bounds ${Math.round(out.width)} x ${Math.round(out.height)}`).toBeGreaterThan(.9)
    expect(out.aspect).toBeLessThan(1.6)
  })
  it('is the arrangement the same Re-arrange all gives on the Home view with the dock closed', () => {
    const docked = arrangeOnMap(his(), visible, DOCK, 'rearrange-all', captured684.layout)
    fresh()
    const closed = arrangeOnMap(his(), { width: 1543, height: 1518 }, 0, 'rearrange-all', captured684.layout)
    expect(docked.projects).toEqual(closed.projects)
  })
  it('the camera frames the arranged map in the map he can see (the dock is still open): its top-left corner is on screen', () => {
    const out = arrangeOnMap(his(), visible, DOCK, 'rearrange-all', captured684.layout)
    const [x, y] = out.viewBox
    expect(x).toBeLessThanOrEqual(out.left); expect(y).toBeLessThanOrEqual(out.top)
  })
  it('a narrow window with no dock still packs one column (mobile-first: the map is all there is)', () => {
    const out = arrangeOnMap(his(), visible, 0, 'rearrange-all', captured684.layout)
    expect(out.aspect, `bounds ${Math.round(out.width)} x ${Math.round(out.height)}`).toBeLessThan(.6)
  })
})

describe('today\'s fleet shape (one big project and 13 small), dock open at the click', () => {
  it.each([['16:10', 1728, 1080], ['16:9', 1920, 1080]] as const)('%s Home view %i x %i: Arrange packs for the Home view, exactly as with the dock closed', (_name, width, height) => {
    const docked = arrangeOnMap(fleet(), { width: width - DOCK, height }, DOCK, 'arrange')
    // On the map the dock leaves (879 / 1071 x 1080, portrait) Arrange stacked every project under the big one.
    expect(docked.width, `projects stand beside the big one (bounds ${Math.round(docked.width)} x ${Math.round(docked.height)})`).toBeGreaterThan(1.3 * docked.widest)
    expect(docked.aspect, 'landscape, not a column').toBeGreaterThan(1)
    fresh()
    const closed = arrangeOnMap(fleet(), { width, height }, 0, 'arrange')
    expect(docked.projects, 'the same arrangement as an Arrange with the dock closed').toEqual(closed.projects)
  })
})

it('the dock publishes nothing it does not hold: no dock, no extra width (store contract)', () => {
  publishHomeDockWidth(Number.NaN); expect(homeDockWidthNow()).toBe(0)
  publishHomeDockWidth(-5); expect(homeDockWidthNow()).toBe(0)
  publishHomeDockWidth(DOCK); expect(homeDockWidthNow()).toBe(DOCK)
})
