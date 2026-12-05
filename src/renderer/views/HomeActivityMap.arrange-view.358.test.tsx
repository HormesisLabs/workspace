/** A2 (358, founder picked "Fix all 7, worst first" on card b251fca3, from A1's arrangement review).
 *  The real Home map mounted in jsdom on the Home area of a window (sidebar 328, top row 38, status bar 24 taken off, the
 *  toolbar row 38 above the surface), opened fresh, then Layout ▸ Arrange clicked. Synthetic fleets of A1's rig
 *  (A2's render rig). Each test failed on the base (A1's numbers in its title). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { arrangeFraming } from './home-camera'
import { chromeInsets, minimapRect, paletteRect } from './home/chrome-insets'
import { MINI_H, MINI_W } from './home/minimap-model'
import { HomeActivityMap } from './HomeActivityMap'
import { agent } from './home-layout-invariants.fixtures'
import { forgetUnsettledArrangements } from './home-layout-engine'
import { __resetSessionPlacements } from './home/project-position'
import { publishHomeConstraints } from './home/constraints-store'
import { publishHomeDockWidth } from '../lib/home-dock-width'
import { useDomainStore } from '../stores/domainStore'
import { notificationCenter } from '../stores/notificationCenter'
import type { HomeAgent } from './home-map-model'

const NOW = Date.now()
const WINDOWS = { w1280: [1280, 800], w1728: [1728, 1080], w900: [900, 800] } as const
type Win = keyof typeof WINDOWS
let surface = { width: 0, height: 0 }
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const real = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const { width: w, height: h } = surface
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON() {} } as DOMRect) : real.call(this)
  })
  cleanup(); localStorage.clear(); forgetUnsettledArrangements(); __resetSessionPlacements(); publishHomeConstraints({ pinned: [], locked: [] }); publishHomeDockWidth(0); notificationCenter.reset()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

// A1's fleets: mixed states, most actionable first in the cycle; a blocked card has an open question (it needs you).
const MIX = ['blocked', 'working', 'idle', 'working', 'awaiting', 'idle', 'working', 'asleep'] as const
type Fleet = { projects: string[]; agents: HomeAgent[]; asks: Array<[string, string]> }
function fleet(spec: Array<[string, Record<string, number>]>): Fleet {
  let i = 0; const agents: HomeAgent[] = [], asks: Array<[string, string]> = []
  for (const [p, groups] of spec) {
    let lead: string | undefined
    for (const [g, n] of Object.entries(groups)) for (let k = 0; k < n; k++) {
      const id = `${p}-${g.toLowerCase()}-${k}`, isLead = g === 'Lead', state = isLead ? (k === 0 ? 'working' : MIX[(i + 1) % 8]) : MIX[i % 8]
      if (state === 'blocked') asks.push([p, id])
      agents.push(agent(id, p, g, state, { title: `Agent ${i}`, projectName: p[0].toUpperCase() + p.slice(1), ...(state === 'asleep' ? { asleep: true, archivedAt: NOW - 3 * 3_600_000 } : {}), ...(isLead ? {} : { spawnedBy: lead ?? null }) }))
      if (isLead && !lead) lead = id
      i++
    }
  }
  return { projects: spec.map(([p]) => p), agents, asks }
}
const sixUneven = () => fleet([['cedar', { Lead: 2, Backend: 5, Frontend: 4, Testing: 3 }], ['dogwood', { Lead: 1 }], ['elm', { Lead: 1, Research: 2 }],
  ['fir', { Lead: 1, Backend: 2, Ops: 1 }], ['ginkgo', { Ops: 1 }], ['hazel', { Lead: 1, Frontend: 3, Backend: 2, Testing: 1 }]])
const NAMES = ['alder', 'birch', 'cedar', 'dogwood', 'elm', 'fir', 'ginkgo', 'hazel', 'ivy', 'juniper', 'kapok', 'larch', 'maple', 'nutmeg', 'oak', 'pine', 'quince', 'rowan', 'spruce', 'teak', 'upas', 'vine']
const twentyTwo = () => fleet(NAMES.map((n, k): [string, Record<string, number>] => [n, k % 5 === 0 ? { Lead: 1, Backend: 2, Testing: 1 } : k % 3 === 0 ? { Lead: 1, Frontend: 1 } : { Lead: 1 }]))

type Box = { left: number; top: number; right: number; bottom: number }
type Rect = Box & { key: string }
type Card = Rect & { work: string; group: string }
function shot() {
  const svg = screen.getByLabelText('Workspace activity map')
  const [vx, vy, vw, vh] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  const projects: Rect[] = [...document.querySelectorAll('rect.home-map-region')].map((r, k) => { const n = (a: string) => Number(r.getAttribute(a))
    return { key: r.closest('[data-layout-key]')?.getAttribute('data-layout-key') ?? `#${k}`, left: n('x'), top: n('y'), right: n('x') + n('width'), bottom: n('y') + n('height') } })
  const cards: Card[] = [...document.querySelectorAll('g.home-agent-tile')].map(e => { const n = (a: string) => Number(e.getAttribute(a)), w = n('data-world-w'), h = n('data-world-h')
    return { key: e.getAttribute('data-layout-key') ?? '', group: e.getAttribute('data-group-key') ?? '', work: e.getAttribute('data-work') ?? '', left: n('data-world-x') - w / 2, top: n('data-world-y') - h / 2, right: n('data-world-x') + w / 2, bottom: n('data-world-y') + h / 2 } })
  const more = [...(svg.textContent ?? '').matchAll(/\+(\d+) more/g)].length
  return { view: { left: vx, top: vy, right: vx + vw, bottom: vy + vh }, zoom: surface.width / vw, projects, cards, more }
}
type Shot = ReturnType<typeof shot>
async function settle(ms = 300) { await act(async () => { await new Promise(r => setTimeout(r, ms)) }) }
async function arrange() {
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })) })
  act(() => { fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!) })
  await settle(500)
}
async function open(f: Fleet, win: Win) {
  surface = { width: WINDOWS[win][0] - 328, height: WINDOWS[win][1] - 38 - 24 - 38 }
  useDomainStore.setState({ domains: f.projects.map(id => ({ id, name: id, projectPath: `/w/${id}`, isActive: true })) } as never)
  for (const [p, id] of f.asks) notificationCenter.record({ id: `ask-${id}`, pending: true, title: 'Claude needs you', detail: 'approve a command', attentionKey: `ask-${id}`, createdAt: NOW - 60_000, source: { domainId: p, tabId: `t-${id}`, paneId: id }, agentNotice: { kind: 'question', paneId: id, sessionId: `s-${id}` }, intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } } as never)
  const el = (agents: HomeAgent[]) => <HomeActivityMap runs={[]} receipts={[]} recent={{}} now={NOW} query="" agents={agents} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />
  const { rerender } = render(el(f.agents))
  await settle()
  return { rerender: async (agents: HomeAgent[]) => { rerender(el(agents)); await settle(500) } }
}
/** The person's wheel: one wheel event at the surface's centre that takes the camera to `zoom` (wheelZoomFactor: e^(−0.0015·deltaY)). */
async function wheelTo(zoom: number) {
  const z0 = shot().zoom, el = document.querySelector('.home-map-surface')!
  act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -Math.log(zoom / z0) / .0015, clientX: surface.width / 2, clientY: surface.height / 2, bubbles: true, cancelable: true })) })
  await settle(400)
}
/** The empty band on each side of the projects' union, in screen px at the shot's zoom, inside the safe rect (the minimap's
 *  and the palette's strips taken off, as the map frames). */
const bands = (s: Shot) => { const ins = chromeInsets(surface, [minimapRect(surface, { width: MINI_W, height: MINI_H }), paletteRect(surface)].filter((r): r is NonNullable<typeof r> => !!r)), u = { left: Math.min(...s.projects.map(p => p.left)), top: Math.min(...s.projects.map(p => p.top)), right: Math.max(...s.projects.map(p => p.right)), bottom: Math.max(...s.projects.map(p => p.bottom)) }
  return { left: (u.left - s.view.left) * s.zoom - ins.left, right: (s.view.right - u.right) * s.zoom - ins.right, top: (u.top - s.view.top) * s.zoom - ins.top, bottom: (s.view.bottom - u.bottom) * s.zoom - ins.bottom } }
/** The framing mode this build ships (the founder picks on the card); a test that sets another restores it. */
const framing = arrangeFraming.mode
const inside = (r: Box, v: Box) => r.left >= v.left - .5 && r.right <= v.right + .5 && r.top >= v.top - .5 && r.bottom <= v.bottom + .5
const moves = (a: Shot, b: Shot) => b.projects.map(p => { const q = a.projects.find(x => x.key === p.key); return q ? Math.hypot(p.left - q.left, p.top - q.top) : 0 })
const overlaps = (rs: Rect[]) => rs.some((a, i) => rs.some((b, j) => j > i && a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5))
/** Reading order: rows top to bottom (tops within a third of the shorter box), then left to right. */
const reading = <T extends Rect>(rs: T[]) => [...rs].sort((a, b) => { const band = Math.min(a.bottom - a.top, b.bottom - b.top) / 3
  return Math.abs(a.top - b.top) <= band ? a.left - b.left : a.top - b.top })

describe('A2: Arrange fills the view', { timeout: 120_000 }, () => {
  it('fix 1: a group gets the cells its cards need where the map has room (A1: lead-30 hid 24 of 31 behind "+24 more")', async () => {
    await open(fleet([['ivy', { Lead: 1, Agents: 30 }]]), 'w1728'); await arrange()
    const s = shot()
    expect(s.more).toBe(0)
    expect(s.cards).toHaveLength(31)
    expect(s.zoom).toBeGreaterThanOrEqual(.4)
  })
  // A2 r3 (Codex r2 FAIL 1): where the room does NOT hold every card, Arrange keeps the slot `fitSlotsToRoom` shrank (it was
  // computed and dropped: 6 × 15 cells, 25 of 91 cards outside or across the first frame, no paging control).
  it('fix 1: where the room does not hold every card, the slot gives up rows and pages the rest: one lead and 90 at 900 × 800, no card off the first frame', async () => {
    await open(fleet([['ivy', { Lead: 1, Agents: 90 }]]), 'w900'); await arrange()
    const s = shot()
    expect(s.zoom).toBeGreaterThanOrEqual(.4 - 1e-6)
    expect(s.cards.filter(c => !inside(c, s.view)).map(c => c.key), 'off the first frame').toEqual([])
    expect(s.cards.length, 'the rest page in place').toBeLessThan(91)
    expect(document.querySelectorAll('[data-slot-page], [data-slot-more]').length, 'a paging control').toBeGreaterThan(0)
  })
  it('fix 2: every card is on the first frame where the map reads at the floor (A1: six projects at 1280, 12 of 30 off screen)', async () => {
    await open(sixUneven(), 'w1280'); await arrange()
    const s = shot()
    expect(s.zoom).toBeGreaterThanOrEqual(.4 - 1e-6)
    expect(s.cards.filter(c => !inside(c, s.view)).map(c => c.key)).toEqual([])
    expect(overlaps(s.projects)).toBe(false)
  })
  // A2 r2 (Codex r1): and at 1280, where r1 still swapped Elm and Fir (1,176 px each) for Fir's new row; and at 900.
  it.each(['w1728', 'w1280', 'w900'] as const)('fix 2: one new card moves nothing, and the next Arrange moves projects one card row at most (A1: 594 to 1283 px), %s', async win => {
    const f = sixUneven(), map = await open(f, win); await arrange()
    const before = shot()
    await map.rerender([...f.agents, agent('fir-backend-new', 'fir', 'Backend', 'working', { title: 'New', projectName: 'Fir', spawnedBy: 'fir-lead-0' })])
    const arrived = shot()
    expect(moves(before, arrived).filter(d => d > 1)).toEqual([])
    await arrange()
    expect(Math.max(...moves(before, shot()))).toBeLessThanOrEqual(112 + 1)
  })
  it('fix 3: the first open is the arrangement Arrange gives (A1: Arrange moved every project of the first open)', async () => {
    await open(sixUneven(), 'w1728')
    const opened = shot()
    expect(document.body.textContent).not.toMatch(/Keep the map still/)
    await arrange()
    expect(moves(opened, shot()).filter(d => d > 1)).toEqual([])
  })
  it('fix 4: a narrow map (572 px) has projects across at a readable zoom (A1: twenty-two projects in one column, 0.07 wide)', async () => {
    await open(twentyTwo(), 'w900'); await arrange()
    const s = shot()
    const beside = s.projects.some((a, i) => s.projects.some((b, j) => j !== i && b.left >= a.right && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)))
    expect(beside).toBe(true)
    expect(s.zoom).toBeGreaterThanOrEqual(.4 - 1e-6)
  })
  it('fix 5: the project that needs you reads first (A1: 22nd of 22), Arrange stays idempotent', async () => {
    const f = twentyTwo()
    await open(f, 'w1728'); await arrange()
    const s = shot(), first = reading(s.projects)[0]
    expect(s.cards.some(c => c.work === 'needs-you' && inside(c, first))).toBe(true)
    await arrange()
    expect(moves(s, shot()).filter(d => d > 1)).toEqual([])
  })
  it('fix 5: inside a group the cards read Needs you, working, waiting, idle, asleep', async () => {
    await open(fleet([['birch', { Lead: 1, Frontend: 4, Backend: 4, Testing: 3 }]]), 'w1728'); await arrange()
    const rank: Record<string, number> = { 'needs-you': 0, working: 1, waiting: 2, idle: 3, asleep: 4 }
    const s = shot(), groups = new Set(s.cards.map(c => c.group).filter(g => g && !g.includes('@leadership')))
    expect(s.cards.some(c => c.work === 'needs-you')).toBe(true)
    for (const g of groups) {
      const order = reading(s.cards.filter(c => c.group === g)).map(c => rank[c.work] ?? 3)
      expect(order, g).toEqual([...order].sort((a, b) => a - b))
    }
  })
  it('r3 fix 3, keep: Arrange keeps the zoom the person had where the map fits at it, centred, and never zooms in (founder 5 Dec: "keep the same zoom as much as it can")', async () => {
    arrangeFraming.mode = 'keep'; onTestFinished(() => { arrangeFraming.mode = framing })
    await open(sixUneven(), 'w1728'); await arrange()
    const fit = shot().zoom
    await wheelTo(fit * .7)
    const kept = shot().zoom
    expect(kept, 'the wheel took it there').toBeCloseTo(fit * .7, 2)
    await arrange()
    const s = shot(), b = bands(s)
    expect(s.zoom, 'his zoom, not the fit (' + fit.toFixed(3) + ')').toBeCloseTo(kept, 3)
    expect(s.cards.filter(c => !inside(c, s.view)).map(c => c.key), 'every card on screen').toEqual([])
    expect(Math.abs(b.left - b.right), 'centred across').toBeLessThan(2)
    expect(Math.abs(b.top - b.bottom), 'centred down').toBeLessThan(2)
  })
  it('r3 fix 3, near (and fill): the zoom is kept where the map at it already spans 80 % of the window; farther out, Arrange fills the window (founder 5 Dec: "Leaving so much space?")', async () => {
    await open(sixUneven(), 'w1728'); await arrange()
    const fit = shot().zoom
    await wheelTo(fit * .9); const near = shot().zoom; await arrange()
    expect(shot().zoom, 'near: 90 % of the fit is kept').toBeCloseTo(near, 3)
    await wheelTo(fit * .6); await arrange()
    expect(shot().zoom, 'near: 60 % of the fit fills the window').toBeCloseTo(fit, 3)
    arrangeFraming.mode = 'fill'; onTestFinished(() => { arrangeFraming.mode = framing })
    await wheelTo(fit * .9); await arrange()
    expect(shot().zoom, 'fill: always the fit').toBeCloseTo(fit, 3)
  })
  it('r3 fix 3: where the map does not fit at that zoom, Arrange zooms out only as far as it needs, never below 0.4', async () => {
    await open(sixUneven(), 'w1728'); await arrange()
    const fit = shot().zoom
    await wheelTo(Math.min(1.6, fit * 2))
    await arrange()
    const s = shot()
    expect(s.zoom, 'as far as the map needs: the fit').toBeCloseTo(fit, 3)
    expect(s.cards.filter(c => !inside(c, s.view)).map(c => c.key)).toEqual([])
  })
  it('r3 fix 3: a map too big for the window at any readable zoom stops at the floor (0.4), from the top', async () => {
    await open(fleet([['ivy', { Lead: 1, Agents: 90 }]]), 'w900'); await arrange()
    await wheelTo(.9); await arrange()
    expect(shot().zoom).toBeGreaterThanOrEqual(.4 - 1e-6)
    expect(shot().zoom).toBeLessThan(.45)
  })
  it('fix 6: one project alone takes the view\'s shape (A1: 0.52 wide on a 1.43 view, a quarter of it filled)', async () => {
    await open(fleet([['birch', { Lead: 1, Frontend: 4, Backend: 4, Testing: 3 }]]), 'w1728'); await arrange()
    const s = shot(), p = s.projects[0], aspect = (p.right - p.left) / (p.bottom - p.top), view = surface.width / surface.height
    // Within the lone project's band (the view's, ×/÷ ALONE_BAND), the density bound (void ≤ 25 %, GAPS 23) ranking first.
    expect(aspect).toBeGreaterThan(view / 1.3)
    expect(aspect).toBeLessThan(view * 1.3)
    const v = s.view, shown = (Math.min(p.right, v.right) - Math.max(p.left, v.left)) * (Math.min(p.bottom, v.bottom) - Math.max(p.top, v.top))
    expect(shown / ((v.right - v.left) * (v.bottom - v.top)), 'share of the view it fills').toBeGreaterThan(.45)
  })
})
