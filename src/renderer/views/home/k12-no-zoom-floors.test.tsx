/** 1d, K12 ("everything scales down"): no mark on the map holds a screen-px size against the camera. Founder, 25 Sep
 *  (next191/49.png): "wtf are those huge arrows that are not properly sized": the arrowheads beside the Leo B / Uma J
 *  chips painted as tall as the chips.
 *
 *  Measured in Chrome (fix-B/tools/marker-nss-probe.mjs): on a `vector-effect: non-scaling-stroke` path, a
 *  `markerUnits="strokeWidth"` marker is painted in SCREEN px (markerWidth × stroke), not scaled by the camera; a
 *  `userSpaceOnUse` marker is scaled by the camera like the path's geometry. The spawn trace is the one marked link
 *  with a non-scaling stroke (home-layout.css), so the 192 floor `max(5, 4 / zoom)` painted its head
 *  4 / .45 × 2 ≈ 18 px at z .45 (an active trace is 2 px), about the height of a chip, and larger still further out.
 *
 *  Rule: every head paints `design × stroke × zoom` screen px, i.e. a fixed size in the world, at every zoom. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { HomeActivityMap, StateGlyph } from '../HomeActivityMap'
import { STOP_MID, type LodPlace } from '../../lib/home-lod'
import { LodAgent } from './LodAgent'

// 580: the spawn trace here has no traffic; this file pins its arrowhead, so it runs with the switch that keeps creator lines.
vi.mock('./wire-decay', async importOriginal => { const real = await importOriginal<typeof import('./wire-decay')>(); return { ...real, wireStays: (l: Parameters<typeof real.wireStays>[0], now: number) => real.wireStays(l, now, false) } })

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const agents = [
  { paneId: 'pm', sessionId: 's-pm', title: 'PM', state: 'working', projectId: 'p', projectName: 'Project', group: 'Lead', agentIdentity: { name: 'PM', role: 'Lead', source: 'user' } },
  { paneId: 'w', sessionId: 's-w', title: 'Leo B Agent', state: 'working', projectId: 'p', projectName: 'Project', group: 'Backend', spawnedBy: 'pm' },
]
function mapAt(zoom: number) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.setItem('hw.home.layout.v1', JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } }))
  render(<HomeActivityMap agents={agents as never} runs={[] as never} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} receipts={[]} />)
}
const markerOf = (el: Element, attr = 'marker-end') => document.getElementById(el.getAttribute(attr)!.replace(/^url\(#|\)$/g, ''))!
/** What Chrome paints, in screen px per unit of stroke width, for a head on this path (the probe's measured rule). */
function paintedPerStroke(m: Element, zoom: number, nonScalingStroke: boolean) {
  const w = Number(m.getAttribute('markerWidth')), units = m.getAttribute('markerUnits') ?? 'strokeWidth'
  return units === 'strokeWidth' && nonScalingStroke ? w : w * zoom
}

// 273 (founder, 1 Oct 19:05: "circuits aren't getting rescaled properly"; A on judge 59c77dae) replaces 1d: every
// connector line holds its screen weight, so a head keeps its proportion to the painted line at every zoom (icon-floor.ts).
describe('273 · an arrowhead keeps its proportion to its painted line, at z .2 and z 1', () => {
  for (const zoom of [.2, 1]) {
    it(`the spawn trace's head (non-scaling stroke, strokeWidth marker) paints 5 × its painted stroke at z ${zoom}`, () => {
      mapAt(zoom)
      // Both spawn-trace paths (the relationship base and the structural link) carry the non-scaling stroke.
      const spawns = [...document.querySelectorAll('path.home-map-link[data-kind="spawned"][marker-end]')]
      expect(spawns.length).toBeGreaterThan(0)
      for (const spawn of spawns) expect(paintedPerStroke(markerOf(spawn), zoom, true)).toBeCloseTo(5, 9)
    })
    it(`a traffic head paints 6 screen px and a link head 5 × its stroke at z ${zoom} (nothing dropped)`, () => {
      mapAt(zoom)
      const traffic = [...document.querySelectorAll('marker')].filter(m => /-traffic(-incoming|-outgoing)?$/.test(m.id))
      expect(traffic.length).toBe(3)
      for (const m of traffic) { expect(m.getAttribute('markerUnits')).toBe('userSpaceOnUse'); expect(Number(m.getAttribute('markerWidth')) * zoom).toBeCloseTo(6, 9); expect(Number(m.getAttribute('markerHeight')) * zoom).toBeCloseTo(6, 9) }
      const link = [...document.querySelectorAll('marker')].find(m => !/-(traffic|traffic-incoming|traffic-outgoing|screen)$/.test(m.id))!
      expect(Number(link.getAttribute('markerWidth'))).toBe(5) // strokeWidth units: 5 × the painted stroke, scaled or not
    })
  }
})

describe('1d · a chip\'s icons keep their chip proportions at every zoom (no 10 px screen floor)', () => {
  const chip: LodPlace = { x: 100, y: 100, rep: 'chip', wPx: 102, hPx: 20 }
  const glyph = (x: number, y: number, r: number, f: number) => <StateGlyph work="working" x={x} y={y} r={r} factor={f} />
  const at = (screenZoom: number) => render(<svg><LodAgent id="a" cx={100} cy={100} cardW={224} cardH={88} place={chip} stop={STOP_MID} zoom={.45} screenZoom={screenZoom} relevance={.85} delayMs={0} title="Uma J Agent" working lead glyph={glyph}>{null}</LodAgent></svg>)
  const sizes = (c: HTMLElement) => ({ r: +c.querySelector('.home-lod-chip circle.home-glyph')!.getAttribute('r')!, crown: +c.querySelector('.home-lod-chip [data-icon="lead"]')!.getAttribute('width')! })
  it('the state glyph and the crown are the same size in the chip at z .2 as at z .45 (the Mid pack zoom)', () => {
    const far = sizes(at(.2).container); cleanup()
    const mid = sizes(at(.45).container)
    expect(far).toEqual(mid)
  })
  it('the glyph never outgrows its chip: its diameter stays under the chip height at z .2', () => {
    const { r } = sizes(at(.2).container)
    expect(2 * r).toBeLessThan(20)
  })
})

describe('1d · the glow behind a chip is the chip\'s own outline, not a 60-unit disc', () => {
  // 49.png / 50.png: a faint disc 3× the chip's height sat behind Nils I and Mila I (r = 30 around a 20-unit chip).
  for (const rep of ['chip', 'micro'] as const) it(`${rep}: the glow hugs the pill, 6 units outside each edge`, () => {
    const place: LodPlace = { x: 100, y: 100, rep, wPx: rep === 'chip' ? 102 : 72, hPx: 20 }
    const { container } = render(<svg><LodAgent id="a" cx={100} cy={100} cardW={224} cardH={88} place={place} stop={STOP_MID} zoom={.45} screenZoom={.2} relevance={.85} delayMs={0} title="Nils I" working glyph={() => null}>{null}</LodAgent></svg>)
    expect(container.querySelector('.home-lod-glow circle')).toBeNull()
    const r = container.querySelector('.home-lod-glow rect')!
    expect(+r.getAttribute('width')!).toBe(place.wPx! + 12)
    expect(+r.getAttribute('height')!).toBe(20 + 12)
    expect(+r.getAttribute('rx')!).toBe(16)
  })
})
