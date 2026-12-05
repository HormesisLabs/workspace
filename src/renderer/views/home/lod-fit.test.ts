/** L2 r2 / GAPS 19 (§30.1): on the founder's captured layout, busy (every third non-lead agent working), every
 *  painted rep — as the map draws it, pack + free-space fit — overlaps no other rep, stays inside its group's body and
 *  off its header strip, at every zoom 0.1 → 3; activity never changes paint; on-screen size never drops as
 *  zoom rises; one fit pass over the whole map stays well inside a frame. */
import { describe, expect, it } from 'vitest'
import { perfIt } from '../perf-test'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { readLayout } from '../home-layout'
import { mount, NOW, scene } from '../home-layout-invariants.fixtures'
import { LOD_FAR_STYLE_DEFAULT, STOP_FAR, STOP_MID, STOP_NEAR, packGroup, stopFor, type LodPlace, type LodStop } from '../../lib/home-lod'
import { contentBox } from '../home-traffic'
import { drawnCardRect, type Rect } from './drawn-geometry'
import { fitGroup, GROUP_HEADER_STRIP, type FitMember } from './lod-fit'
import { lodScene } from './lod-groups'
import { lodRenderZoom } from './useLodScene'

function busy() {
  const agents = structuredClone(captured140.agents).map((a, i) => (a.group !== 'Lead' && i % 3 === 0 ? { ...a, state: 'working' } : a))
  const s = scene({ runs: [], agents, receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups] } })
  const f = mount(s), containers = homeContainers(f.model, s.layout.sizes), lod = lodScene(f.model, containers, NOW)
  const members = new Map<string, FitMember>()
  for (const n of f.model.nodes) if (n.kind === 'agent') { const b = contentBox(n); members.set(n.id, { id: n.id, cx: n.x, cy: n.y, cardW: b.right - b.left, cardH: n.leadership || n.lead?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator') ? 104 : 88 }) }
  return { f, lod, members, containers }
}
const ZOOMS = Array.from({ length: 120 }, (_, i) => 0.1 * Math.pow(30, i / 119))

/** Everything the map paints at `zoom`, following useLodScene: pack per render stop, Near hold, then the fit. */
function paint(sc: ReturnType<typeof busy>, zoom: number, prev?: LodStop) {
  const { lod, members } = sc
  const stop = stopFor(zoom, prev), rs: LodStop = stop < STOP_FAR ? stop : STOP_MID, rz = lodRenderZoom(stop, rs, zoom)
  const out: Array<{ id: string; group: string; rect: Rect; body: Rect; natural: number; emphasised: boolean; lead: boolean; working: boolean; held: boolean }> = []
  const places = new Map<string, LodPlace>(), bodies = new Map<string, Rect>()
  for (const g of lod.groups) {
    const pk = packGroup(g, rs, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT), mid = packGroup(g, STOP_MID, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT)
    const raw = (id: string): LodPlace | undefined => { const p = pk.get(id); if (!p) return p; if (rs === STOP_NEAR) { const m = mid.get(id); return m?.rep === 'card' && m.wpx ? { ...p, hold: m.wpx } : p } return p }
    for (const [id, q] of fitGroup(g, members, raw, rs, rz, (id) => lod.relevance.get(id) ?? 0, lod.leads)) { places.set(id, q); bodies.set(id, { left: g.x, top: g.y + GROUP_HEADER_STRIP, right: g.x + g.w, bottom: g.y + g.h }) }
  }
  for (const g of lod.groups) for (const m of g.members) {
    const q = places.get(m.id); if (!q || q.mass) continue
    const mm = members.get(m.id)!
    out.push({ id: m.id, group: g.key, body: bodies.get(m.id)!, rect: drawnCardRect({ cx: mm.cx, cy: mm.cy, cardW: mm.cardW, cardH: mm.cardH, place: q, stop: rs, zoom: rz }), natural: mm.cardW, emphasised: (lod.relevance.get(m.id) ?? 0) > 0.5, lead: lod.leads.has(m.id), working: !!m.working, held: q.hold !== undefined })
  }
  return { stop, out }
}
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

describe('free-space fit on the busy captured layout', () => {
  const sc = busy()
  it('zero overlapping reps, every rep inside its group body and below its header strip, at every zoom 0.1 → 3', () => {
    let prev: LodStop | undefined
    const bad: string[] = []
    for (const z of ZOOMS) {
      const { stop, out } = paint(sc, z, prev); prev = stop
      for (let i = 0; i < out.length; i++) {
        const a = out[i]
        if (!(a.rect.left >= a.body.left - 0.05 && a.rect.right <= a.body.right + 0.05 && a.rect.top >= a.body.top - 0.05 && a.rect.bottom <= a.body.bottom + 0.05)) bad.push(`${a.id} outside ${a.group} body at z ${z.toFixed(3)}`)
        for (let j = i + 1; j < out.length; j++) if (overlap(a.rect, out[j].rect) * z * z > 1) bad.push(`${a.id} × ${out[j].id} at z ${z.toFixed(3)}`)
      }
    }
    expect(bad.slice(0, 10)).toEqual([])
  }, 60_000)
  // Founder190's stable envelope removes the activity-specific Mid→Near carve-out.
  it('on-screen width of every member never drops as zoom rises, including stop crossings', () => {
    let prev: LodStop | undefined, last = new Map<string, number>()
    for (const z of ZOOMS) {
      const { stop, out } = paint(sc, z, prev)
      const crossed = prev !== undefined && stop !== prev
      prev = stop
      const now = new Map(out.map((o) => [o.id, (o.rect.right - o.rect.left) * z]))
      const held = new Map(out.map((o) => [o.id, o.held]))
      for (const [id, w] of now) {
        if (!last.has(id)) continue
        const drop = last.get(id)! - w
        if (drop <= 0.5) continue
        expect.fail(`${id} width at z ${z.toFixed(3)}: ${last.get(id)!.toFixed(2)} → ${w.toFixed(2)} (${drop.toFixed(2)} px drop, crossed=${crossed}, stop=${stop}, held=${held.get(id)})`)
      }
      last = now
    }
  }, 60_000)
  it('captured-layout paint is identical when every agent changes activity at a fixed camera', () => {
    for (const state of ['idle', 'working'] as const) {
      const model = { ...sc.f.model, nodes: sc.f.model.nodes.map(n => ({ ...n, state, work: state, agent: n.agent ? { ...n.agent, state, lastOutputAt: state === 'working' ? NOW : NOW - 86400000 } : undefined })) }
      const changed = { ...sc, lod: lodScene(model, sc.containers, NOW) }
      for (const z of [.2, .3, .45, .6, 1]) expect(paint(changed, z)).toEqual(paint(sc, z))
    }
  })
  // Wall-clock: excluded from the default run (see `../perf-test.ts`). `npm run test:perf` to measure it.
  perfIt('one fit pass over the whole map costs well under a frame', () => {
    paint(sc, 0.3)
    const t = performance.now(); for (let i = 0; i < 20; i++) paint(sc, 0.25 + i * 0.01); const per = (performance.now() - t) / 20
    expect(per, `fit + pack + paint of the whole map: ${per.toFixed(2)} ms`).toBeLessThan(8)
  })
})
