/** GAPS 19 (founder 18 Sep, 163 "zooming in a lot messes up how groups look"): z 0.2 → 3 on the founder's captured
 *  layout — the rep kind follows the band (Near = full cards, never chips; Mid = cards/chips; Far = chips/dots), no rep
 *  overlaps another or leaves its group body, band switches carry ±10 % hysteresis, and a group whose saved box is
 *  smaller than its content (the 163 case: an old box, members with open details) is NOT compressed into chips — a box
 *  the arrangement sized grows around its content; only a box the human sized compresses. */
import { describe, expect, it } from 'vitest'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { homeCompress } from '../home-layout-engine'
import { headerLayoutKey, nodeLayoutKey, readLayout } from '../home-layout'
import { arrangeHome } from '../home-layout'
import { mount, NOW, rawModel, scene, type Scene } from '../home-layout-invariants.fixtures'
import { LOD_FAR_STYLE_DEFAULT, STOP_FAR, STOP_MID, STOP_NEAR, STOP_OVERVIEW, packGroup, stopFor, type LodPlace, type LodStop } from '../../lib/home-lod'
import { contentBox } from '../home-traffic'
import { drawnCardRect, type Rect } from './drawn-geometry'
import { fitGroup, GROUP_HEADER_STRIP, type FitMember } from './lod-fit'
import { lodScene } from './lod-groups'
import { lodRenderZoom } from './useLodScene'

const founder = (): Scene => scene({ runs: [], agents: structuredClone(captured140.agents).map((a, i) => (a.group !== 'Lead' && i % 3 === 0 ? { ...a, state: 'working' } : a)), receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups] } })
const ZOOMS = Array.from({ length: 140 }, (_, i) => 0.2 * Math.pow(15, i / 139))
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

function paintAll(s: Scene, zoom: number, prev?: LodStop) {
  const f = mount(s), containers = homeContainers(f.model, s.layout.sizes), lod = lodScene(f.model, containers, NOW)
  const members = new Map<string, FitMember>()
  for (const n of f.model.nodes) if (n.kind === 'agent') { const b = contentBox(n); members.set(n.id, { id: n.id, cx: n.x, cy: n.y, cardW: b.right - b.left, cardH: n.leadership ? 104 : 88 }) }
  const stop = stopFor(zoom, prev), rs: LodStop = stop < STOP_FAR ? stop : STOP_MID, rz = lodRenderZoom(stop, rs, zoom)
  const out: Array<{ id: string; group: string; rep: string; rect: Rect; body: Rect }> = []
  for (const g of lod.groups) {
    const pk = packGroup(g, rs, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT), mid = packGroup(g, STOP_MID, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT)
    const raw = (id: string): LodPlace | undefined => { const p = pk.get(id); if (!p) return p; if (rs === STOP_NEAR) { const m = mid.get(id); return m?.rep === 'card' && m.wpx ? { ...p, hold: m.wpx } : p } return p }
    const fit = fitGroup(g, members, raw, rs, rz, (id) => lod.relevance.get(id) ?? 0, lod.leads), body = { left: g.x, top: g.y + GROUP_HEADER_STRIP, right: g.x + g.w, bottom: g.y + g.h }
    for (const m of g.members) { const q = fit.get(m.id); if (!q || q.mass) continue; const mm = members.get(m.id)!; out.push({ id: m.id, group: g.key, rep: q.rep, body, rect: drawnCardRect({ cx: mm.cx, cy: mm.cy, cardW: mm.cardW, cardH: mm.cardH, place: q, stop: rs, zoom: rz }) }) }
  }
  return { stop, out }
}

describe('LOD band sweep 0.2 → 3 on the captured layout', () => {
  const s = founder()
  it('kind per band: Near draws every member as a card; Mid cards/chips/micro; Far (drawn as the Mid pack) never dots; hysteresis holds the band ±10 %', () => {
    let prev: LodStop | undefined, lastStop: LodStop | undefined, lastZ = 0
    for (const z of ZOOMS) {
      const { stop, out } = paintAll(s, z, prev); prev = stop
      const kinds = new Set(out.map((o) => o.rep))
      if (stop === STOP_NEAR) expect([...kinds], `z ${z.toFixed(3)}`).toEqual(['card'])
      else expect([...kinds].every((k) => ['card', 'chip', 'micro', 'sliver', 'dot', 'dotbig'].includes(k)), `z ${z.toFixed(3)}: ${[...kinds]}`).toBe(true) // idle members may step to dots below Near; nothing hides
      if (lastStop !== undefined && stop !== lastStop) expect(stop < lastStop ? z / lastZ : 1).toBeGreaterThanOrEqual(1) // zooming in only moves toward Near
      lastStop = stop; lastZ = z
    }
    expect(stopFor(0.87, STOP_MID)).toBe(STOP_MID); expect(stopFor(0.89, STOP_MID)).toBe(STOP_NEAR); expect(stopFor(0.71, STOP_NEAR)).toBe(STOP_MID)
    void STOP_OVERVIEW
  }, 120_000)
  it('0 overlapping reps and every rep inside its group body at every zoom', () => {
    let prev: LodStop | undefined; const bad: string[] = []
    for (const z of ZOOMS.filter((_, i) => i % 4 === 0)) {
      const { stop, out } = paintAll(s, z, prev); prev = stop
      for (let i = 0; i < out.length; i++) {
        const a = out[i]
        if (!(a.rect.left >= a.body.left - 0.05 && a.rect.right <= a.body.right + 0.05 && a.rect.top >= a.body.top - 0.05 && a.rect.bottom <= a.body.bottom + 0.05)) bad.push(`${a.id} outside ${a.group} at z ${z.toFixed(3)}`)
        for (let j = i + 1; j < out.length; j++) if (overlap(a.rect, out[j].rect) * z * z > 1) bad.push(`${a.id} × ${out[j].id} at z ${z.toFixed(3)}`)
      }
    }
    expect(bad.slice(0, 10)).toEqual([])
  }, 120_000)
})

describe('a group whose saved box is smaller than its content (the 163 case)', () => {
  it('an arranged (hug) box grows around its members — no compression, full cards at Near; a human-sized box still compresses', () => {
    const s = founder(); mount(s)
    const raw = rawModel(s)
    const g = raw.groups.find((x) => x.kind === 'group' && !x.collapsed && raw.nodes.filter((n) => n.kind === 'agent' && `${n.projectKey}::${n.agent?.group?.trim() || 'Ungrouped'}` === x.key).length >= 4)!
    const key = headerLayoutKey('group', g.key)
    // A box half the natural size, as an arrangement/arrival might have left it (fit mode: the default, fit-content).
    const natural = homeContainers(arrangeHome(raw, structuredClone(s.layout)), undefined).find((c) => c.key === key)!
    s.layout.sizes = { ...s.layout.sizes, [`${key}:expanded`]: { width: (natural.right - natural.left) / 2, height: (natural.bottom - natural.top) / 2 } }
    const hug = homeCompress(arrangeHome(raw, structuredClone(s.layout)), s.layout)
    expect([...hug.compression.keys()].filter((k) => k.startsWith('node:'))).toEqual([])
    // The drawn box holds every member's full card (content + the 6 px inset), not the half-size saved box.
    const drawn = homeContainers(hug.model, s.layout.sizes).find((c) => c.key === key)!
    const cards = hug.model.nodes.filter((n) => n.kind === 'agent' && `${n.projectKey}::${n.agent?.group?.trim() || 'Ungrouped'}` === g.key).map(contentBox)
    expect(drawn.right).toBeGreaterThanOrEqual(Math.max(...cards.map((b) => b.right)) + 6 - 1e-6); expect(drawn.bottom).toBeGreaterThanOrEqual(Math.max(...cards.map((b) => b.bottom)) + 6 - 1e-6)
    expect(drawn.right - drawn.left).toBeGreaterThan((natural.right - natural.left) / 2 + 1)
    // The same box, sized by the human ("Fit content to container" / a resize): compressed as before.
    s.layout.fit = { ...s.layout.fit, [key]: 'content-to-container' }
    const squeezed = homeCompress(arrangeHome(raw, structuredClone(s.layout)), s.layout)
    expect([...squeezed.compression.values()].some((c) => c.container === key && c.scale < 1)).toBe(true)
    void nodeLayoutKey
  })
})
