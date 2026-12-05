/** founder.150 live finding (hr-live-selection): the selection ring must be computed from the SAME rect the card is
 *  drawn at, at every LOD stop. hr-lod moves and scales a Mid lead card (and shrinks Far reps); the ring, the related
 *  outline and the badges all read `drawnCardRect`. Founder fixture: select a lead at Near / Mid / Far → ring == card ± 1 px. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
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
const parseTranslate = (s: string | null) => { const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(s ?? ''); return m ? { dx: +m[1], dy: +m[2] } : { dx: 0, dy: 0 } }

function mountFounder(zoom: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  return render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}

/** The card as DRAWN: saved halo → LodAgent move (translate) + card scale about the centre; or the shown small rep. */
function drawn(tile: SVGGElement) {
  const halo = tile.querySelector('rect.home-map-halo')!
  const x = num(halo, 'x'), y = num(halo, 'y'), w = num(halo, 'width'), h = num(halo, 'height')
  const { dx, dy } = parseTranslate(tile.querySelector<HTMLElement>('.home-lod-move')?.getAttribute('style') ?? null)
  const cardShown = tile.querySelector('.home-lod-card[data-shown="true"]')
  const inner = cardShown?.querySelector(':scope > g')?.getAttribute('transform') ?? 'scale(1)'
  const s = Number(/scale\((-?[\d.]+)\)/.exec(inner)?.[1] ?? 1)
  const lift = Number(/translate\(0 (-?[\d.]+)\)/.exec(inner)?.[1] ?? 0) // L2: an emphasised card grows down from its slot top
  const cx = x + w / 2 + dx, cyTop = y + dy  // the card scales about (cx, y + baseH/2); the halo height includes any detail
  const base = num(tile, 'data-base-height') || (w === 258 ? 104 : 88), detail = h - base
  const cy = y + base / 2 + dy + (cardShown ? lift : 0)
  if (cardShown) return { left: cx - (w / 2) * s, top: cy - (base / 2) * s, right: cx + (w / 2) * s, bottom: cy + (base / 2 + detail) * s, rep: 'card', s }
  const rep = tile.querySelector('.home-lod-agent')!.getAttribute('data-lod-rep')!
  // A pill (chip / micro) is drawn at its placed screen size under scale(1 / render zoom) — L2 cad-lod-anchor sizes it to its cell.
  const pill = tile.querySelector(`.home-lod-${rep}[data-shown="true"] > rect`)
  if (pill && (rep === 'chip' || rep === 'micro')) {
    const inv = Number(/scale\((-?[\d.]+)\)/.exec(pill.parentElement!.parentElement!.getAttribute('transform') ?? '')?.[1] ?? 1)
    const pw = num(pill, 'width') * inv, ph = num(pill, 'height') * inv
    return { left: cx - pw / 2, top: cy - ph / 2, right: cx + pw / 2, bottom: cy + ph / 2, rep, s: 1 }
  }
  const zoom = zoomOf(), d = (rep === 'sliver' ? 16 : rep === 'dotbig' ? 18 : 8) / zoom
  void cyTop
  return { left: cx - d / 2, top: cy - d / 2, right: cx + d / 2, bottom: cy + d / 2, rep, s: 1 }
}

describe.each([[1, 'Near'], [0.6, 'Mid'], [0.3, 'Far']])('ring == drawn card at zoom %s (%s)', (zoom, stop) => {
  it('selecting a lead draws the ring exactly around the card as rendered (± 1 px)', () => {
    mountFounder(zoom)
    // A lead, preferring one drawn with the Mid emphasis (tiles are drawn in relevance order since L2, so pick by content).
    const leads = [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].filter(t => t.getAttribute('data-role') === 'lead' || t.getAttribute('data-role') === 'coordinator')
    const scaled = leads.find(t => !/scale\(1\)/.test(t.querySelector('.home-lod-card[data-shown="true"] > g')?.getAttribute('transform') ?? 'scale(1)'))
    const tile = scaled ?? leads[0] ?? svg().querySelector<SVGGElement>('g.home-agent-tile')!
    fireEvent.click(tile)
    const key = tile.getAttribute('data-layout-key')!
    const ring = svg().querySelector(`[data-selection-key='${key}'] .home-selection-ring`)!
    expect(ring, `no ring for ${key} at ${stop}`).not.toBeNull()
    const z = zoomOf(), pad = RING_OUTSET_PX / z  // hr-live-2 §4: the ring is 6 screen px outside the painted rect
    const rx = num(ring, 'x') + pad, ry = num(ring, 'y') + pad, rw = num(ring, 'width') - 2 * pad, rh = num(ring, 'height') - 2 * pad
    const d = drawn(tile), tol = 1 / z
    expect(Math.abs(rx - d.left), `left (${d.rep}) ${rx} vs ${d.left}`).toBeLessThanOrEqual(tol)
    expect(Math.abs(ry - d.top), `top (${d.rep})`).toBeLessThanOrEqual(tol)
    expect(Math.abs(rw - (d.right - d.left)), `width (${d.rep})`).toBeLessThanOrEqual(tol)
    expect(Math.abs(rh - (d.bottom - d.top)), `height (${d.rep})`).toBeLessThanOrEqual(tol)
    // §11.3c (21 Sep) replaced the assertion that used to stand here (`expect(d.s).not.toBe(1)` — "a Mid lead is drawn
    // SCALED, which the ring must follow"). There is no scaled Mid card any more: a card is drawn at a NAMED class and
    // never as a fraction of one, which is the whole point of the class table. What that line was really guarding is
    // that Mid had actually changed the form — so that ring == card above is not passing trivially on the saved box —
    // and that is what is asserted now. On this fixture the founder's tight Leads group has no room for lead cards, so
    // Q2 compresses them to the next NAMED form: the lead is drawn as a 102 px chip (170 world at z 0.6), still named,
    // and the ring is around the chip.
    // K12 (founder, 24 Sep, "everything scales down") supersedes the class check that stood here: at Mid the card IS its
    // saved Near box, scaled by the camera — no named Mid class, no chip. The ring above must match exactly that.
    if (stop === 'Mid') {
      const dw = (d.right - d.left) * z
      // 316 r2 (founder picked "A · scaled card", judge 316-compact-essentials): the card itself at every zoom, no compact variant.
      expect(d.rep, 'Mid draws the card itself').toBe('card')
      expect(Math.abs(dw - num(tile.querySelector('rect.home-map-halo')!, 'width') * z), `Mid draws the saved box × zoom, got ${dw.toFixed(2)} px`).toBeLessThanOrEqual(1)
    }
  })
})
