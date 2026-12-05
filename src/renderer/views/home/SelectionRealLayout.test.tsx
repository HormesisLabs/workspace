/** hr-live-2 §4 (founder.151 live finding): on the founder's REAL saved layout the selection ring and the wires must
 *  read the PAINTED rect — the same rect `hitRects()` lists — at z = 0.5 / 1 / 2, after a pan, with a group resized
 *  smaller (the 141 squeeze; that is what 151 got wrong below Near) and for LOD-enlarged leads. Ring = hit rect outset
 *  RING_OUTSET_PX screen px on every side (± 1 px); every wire of the selected card ends on the painted rect's edge. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout, type HomeLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { HIT_DEBUG_KEY } from './hit-model'
import { RING_OUTSET_PX } from './SelectionLayer'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')
const zoomOf = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const num = (e: Element, a: string) => Number(e.getAttribute(a))
const rectOf = (e: Element) => ({ left: num(e, 'x'), top: num(e, 'y'), right: num(e, 'x') + num(e, 'width'), bottom: num(e, 'y') + num(e, 'height') })
type R = ReturnType<typeof rectOf>

function mountFounder(zoom: number, edit?: (layout: HomeLayout) => void, receipts: unknown[] = []) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  edit?.(layout)
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  localStorage.setItem(HIT_DEBUG_KEY, '1') // the ?hit overlay: one <rect data-hit-rect> per hittable thing, from hitRects()
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  return { agents, view: render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />) }
}
const leadTile = () => [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].find(t => t.getAttribute('data-role') === 'lead') ?? svg().querySelector<SVGGElement>('g.home-agent-tile')!
/** A founder resize: the lead's group saved at 60 % of its natural size (content-to-container → cards squeeze at Near). */
const shrinkLeadGroup = (layout: HomeLayout) => {
  const lead = captured140.agents.find(a => a.group === 'Lead')!, key = `node:["pane","${lead.paneId}"]`, group = layout.positions[key].parents[1]
  const members = Object.entries(layout.positions).filter(([, p]) => p.parents[1] === group).map(([, p]) => p)
  const w = Math.max(...members.map(p => p.x)) - Math.min(...members.map(p => p.x)) + 320, h = Math.max(...members.map(p => p.y)) - Math.min(...members.map(p => p.y)) + 220
  layout.sizes = { [`${group}:expanded`]: { width: Math.round(w * .6), height: Math.round(h * .6) } }
  layout.fit = { [group]: 'content-to-container' }
}
function ringVsHit(key: string) {
  const ring = svg().querySelector(`[data-selection-key='${key}'] .home-selection-ring`), hit = svg().querySelector(`[data-hit-rect][data-hit-key='${key}']`)
  expect(ring, `ring for ${key}`).not.toBeNull(); expect(hit, `hit rect for ${key}`).not.toBeNull()
  const z = zoomOf(), o = RING_OUTSET_PX / z, r = rectOf(ring!), h = rectOf(hit!)
  const dev = Math.max(Math.abs(r.left + o - h.left), Math.abs(r.top + o - h.top), Math.abs(r.right - o - h.right), Math.abs(r.bottom - o - h.bottom)) * z
  return { dev, hit: h }
}
const pan = (dx: number, dy: number) => { fireEvent.pointerDown(svg(), { pointerId: 1, clientX: 60, clientY: 500, button: 1 }); fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 60 + dx / 2, clientY: 500 + dy / 2 }); fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 60 + dx, clientY: 500 + dy }); fireEvent.pointerUp(svg(), { pointerId: 1 }) }
/** Every wire whose nearer end lies within `reach` of the rect: the distance of that end to the rect's edge (0 = on it). */
function wireEnds(painted: R, reach: number) {
  const dist = (p: { x: number; y: number }, r: R) => Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom))
  const onEdge = (p: { x: number; y: number }, r: R) => Math.min(Math.abs(p.x - r.left), Math.abs(p.x - r.right), Math.abs(p.y - r.top), Math.abs(p.y - r.bottom))
  return [...svg().querySelectorAll('path.home-map-link')].flatMap(p => {
    const nums = (p.getAttribute('d') ?? '').match(/-?[\d.]+/g)?.map(Number) ?? []
    if (nums.length < 4) return []
    const ends = [{ x: nums[0], y: nums[1] }, { x: nums[nums.length - 2], y: nums[nums.length - 1] }]
    const end = ends.sort((a, b) => dist(a, painted) - dist(b, painted))[0]
    return dist(end, painted) <= reach ? [{ end, offRect: dist(end, painted), offEdge: onEdge(end, painted) }] : []
  })
}

describe.each([[0.5], [1], [2]])('founder layout at zoom %s', zoom => {
  it('ring == hit rect + outset (± 1 px) for a lead, plain and with its group resized smaller, before and after a pan', () => {
    for (const edit of [undefined, shrinkLeadGroup]) {
      mountFounder(zoom, edit)
      const tile = leadTile(); fireEvent.click(tile)
      const key = tile.getAttribute('data-layout-key')!
      // R-FLOOR (196): a lead is never compressed, even in a group resized smaller.
      if (edit) expect(tile.getAttribute('data-compress-scale'), 'a lead in the resized group stays a full card').toBeNull()
      const before = ringVsHit(key)
      expect(before.dev, `deviation ${before.dev.toFixed(2)} px (${edit ? 'resized' : 'plain'})`).toBeLessThanOrEqual(1)
      pan(-160, 90)
      const after = ringVsHit(key)
      expect(after.dev, `deviation after pan ${after.dev.toFixed(2)} px`).toBeLessThanOrEqual(1)
      // The pan moved the camera, not the geometry: ring and hit rect stay put in world units.
      expect(after.hit).toEqual(before.hit)
      cleanup(); localStorage.clear()
    }
  })
  it('a plain worker and a collapsed group ring their painted rect too', () => {
    mountFounder(zoom)
    const worker = [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].find(t => t.getAttribute('data-role') === 'worker' && t.getAttribute('data-hittable') !== 'false')!
    fireEvent.click(worker)
    expect(ringVsHit(worker.getAttribute('data-layout-key')!).dev).toBeLessThanOrEqual(1)
    const collapsed = svg().querySelector('.home-container-boundary[data-collapsed="true"]')
    if (collapsed) {
      const key = collapsed.getAttribute('data-container-key')!
      fireEvent.click(svg().querySelector(`[data-layout-key='${key}'] .home-container-grab`)!)
      const ring = svg().querySelector(`[data-selection-key='${key}'] .home-selection-ring`)!, o = RING_OUTSET_PX / zoomOf(), r = rectOf(ring), b = rectOf(collapsed)
      expect(Math.max(Math.abs(r.left + o - b.left), Math.abs(r.right - o - b.right)) * zoomOf()).toBeLessThanOrEqual(1)
    }
  })
  it('wires of the selected lead end on its painted rect (± 1 px), with the group resized smaller and after a pan', () => {
    const lead = captured140.agents.find(a => a.group === 'Lead')!, members = captured140.agents.filter(a => a.projectId === lead.projectId && a.group !== 'Lead').slice(0, 2)
    const receipts = members.flatMap((m, i) => [
      { id: `w${i}`, at: NOW - 60_000 - i, updatedAt: NOW, source: lead, target: m, kind: 'message', status: 'delivered', text: 'Recorded wire', truncated: false },
      { id: `wb${i}`, at: NOW - 30_000 - i, updatedAt: NOW, source: m, target: lead, kind: 'message', status: 'delivered', text: 'Recorded reply', truncated: false },
    ])
    mountFounder(zoom, shrinkLeadGroup, receipts)
    const tile = leadTile(); fireEvent.click(tile)
    const key = tile.getAttribute('data-layout-key')!
    const check = (when: string) => {
      const painted = rectOf(svg().querySelector(`[data-hit-rect][data-hit-key='${key}']`)!)
      const ends = wireEnds(painted, 400 / zoomOf())
      expect(ends.length, `wires reaching the lead ${when}`).toBeGreaterThan(0)
      for (const e of ends) { expect(e.offRect * zoomOf(), `wire end off the painted rect ${when}`).toBeLessThanOrEqual(1); expect(e.offEdge * zoomOf(), `wire end not on an edge ${when}`).toBeLessThanOrEqual(1) }
    }
    check('before the pan'); pan(120, -70); check('after the pan')
  })
})
