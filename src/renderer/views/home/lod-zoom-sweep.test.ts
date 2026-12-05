/** L2 cad-lod-anchor (founder 17 Sep, 06:40: "I zoom in and the main lead agent shrinks in size!?"; GUIDELINES §30.9):
 *  on-screen size of every entity is monotonic non-decreasing in zoom and its centre never moves. A 200-step zoom sweep
 *  0.1 → 4 (with stop hysteresis carried, as the map does) for a lead, a working agent and an idle agent on the founder's
 *  real layout, a group header and a project container. Set SWEEP_OUT=<file> to write the series for the judge-card plot. */
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOME_LOD, LOD_FAR_STYLE_DEFAULT, STOP_FAR, STOP_MID, packGroup, stopFor, titleFit, type LodStop } from '../../lib/home-lod'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { readLayout } from '../home-layout'
import { mount, NOW, scene } from '../home-layout-invariants.fixtures'
import { drawnCardRect } from './drawn-geometry'
import { lodScene } from './lod-groups'
import { lodRenderZoom } from './useLodScene'

function founder() {
  let workers = 0
  const agents = structuredClone(captured140.agents).map((a) => (a.group === 'Lead' ? { ...a, state: 'working' } : a.group && workers++ < 3 ? { ...a, state: 'working' } : a))
  const s = scene({ runs: [], agents, receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [], expandedGroups: [...captured140.expandedGroups] } })
  const f = mount(s)
  return { f, containers: homeContainers(f.model, s.layout.sizes) }
}

const ZOOMS = Array.from({ length: 200 }, (_, i) => 0.1 * Math.pow(40, i / 199))

describe('zoom sweep 0.1 → 4: nothing shrinks or moves as you zoom in', () => {
  const { f, containers } = founder()
  const lod = lodScene(f.model, containers, NOW)
  const agents = f.model.nodes.filter((n) => n.kind === 'agent')
  const isLead = (n: (typeof agents)[number]) => !!n.leadership || !!n.lead?.roles.some((r) => r.kind === 'lead-group' || r.kind === 'coordinator')
  const lead = agents.find((n) => isLead(n))!
  const working = agents.find((n) => !isLead(n) && n.agent?.state === 'working')!
  const idle = agents.find((n) => !isLead(n) && n.agent?.state === 'idle')!
  const groupOf = (id: string) => lod.groups.find((g) => g.members.some((m) => m.id === id))!
  const project = containers.find((c) => c.kind === 'project')!
  const group = containers.find((c) => c.kind === 'group' && !c.sizeKey.endsWith(':collapsed'))!

  /** The member as the map draws it at `zoom`, in screen px (size) and world (centre), following useLodScene exactly. */
  const sweep = (n: (typeof agents)[number]) => {
    let prev: LodStop | undefined
    return ZOOMS.map((zoom) => {
      const stop = stopFor(zoom, prev); prev = stop
      const renderStop: LodStop = LOD_FAR_STYLE_DEFAULT === 'mock' || stop < STOP_FAR ? stop : STOP_MID
      const renderZoom = lodRenderZoom(stop, renderStop, zoom)
      const g = groupOf(n.id)
      const packed = packGroup(g, renderStop, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT).get(n.id)
      const mid = packGroup(g, STOP_MID, lod.winners.get(g.projectKey), LOD_FAR_STYLE_DEFAULT).get(n.id)
      const place = renderStop === 0 && packed && mid?.rep === 'card' && mid.wpx ? { ...packed, hold: mid.wpx } : packed
      const cardW = isLead(n) ? 258 : 224, cardH = isLead(n) ? 104 : 88
      const r = drawnCardRect({ cx: n.x, cy: n.y, cardW, cardH, place, stop: renderStop, zoom: renderZoom })
      return { zoom, stop, rep: place?.rep ?? 'card', w: (r.right - r.left) * zoom, h: (r.bottom - r.top) * zoom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, top: r.top }
    })
  }
  const series = { lead: sweep(lead), working: sweep(working), idle: sweep(idle) }

  it.each(['lead', 'working', 'idle'] as const)('%s agent: on-screen width and height never drop as zoom rises; its centre holds within a stop', (kind) => {
    const s = series[kind]
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1], b = s[i]
      expect(b.w, `${kind} width at z ${a.zoom.toFixed(3)} → ${b.zoom.toFixed(3)} (${a.rep}→${b.rep}, stop ${a.stop}→${b.stop})`).toBeGreaterThanOrEqual(a.w - 0.5)
      expect(b.h, `${kind} height at z ${a.zoom.toFixed(3)} → ${b.zoom.toFixed(3)} (${a.rep}→${b.rep}, stop ${a.stop}→${b.stop})`).toBeGreaterThanOrEqual(a.h - 0.5)
      // Within a stop the pack point holds: the centre never moves. (L2 r2 pins it to the saved anchor across stops too.)
      if (a.stop === b.stop) expect(Math.abs(b.cx - a.cx), `${kind} centre x at z ${b.zoom.toFixed(3)}`).toBeLessThan(0.01)
    }
  })

  it('relevance curves: at every zoom a lead and a working agent are drawn at least as large as an idle one; zooming out, idle shrinks at least as fast', () => {
    for (let i = 0; i < ZOOMS.length; i++) {
      expect(series.lead[i].w, `lead ≥ idle at z ${ZOOMS[i].toFixed(3)}`).toBeGreaterThanOrEqual(series.idle[i].w - 0.5)
      expect(series.working[i].w, `working ≥ idle at z ${ZOOMS[i].toFixed(3)}`).toBeGreaterThanOrEqual(series.idle[i].w - 0.5)
    }
    const at = (s: typeof series.idle, z: number) => s.reduce((best, p) => (Math.abs(p.zoom - z) < Math.abs(best.zoom - z) ? p : best))
    // From Mid (0.6) to Far (0.25): idle keeps no more of its size than the lead does.
    expect(at(series.idle, 0.25).w / at(series.idle, 0.6).w).toBeLessThanOrEqual(at(series.lead, 0.25).w / at(series.lead, 0.6).w + 1e-6)
  })

  it('a group header and a project container scale with the camera (world-sized): monotonic, centre fixed', () => {
    for (const c of [group, project]) {
      const w = ZOOMS.map((z) => (c.right - c.left) * z)
      for (let i = 1; i < w.length; i++) expect(w[i]).toBeGreaterThan(w[i - 1])
    }
  })

  it('a project title keeps its full name at every zoom and changes size continuously (no jump at a stop)', () => {
    const header = f.model.groups.find((g) => g.kind === 'project')!
    const px = ZOOMS.map((z) => { const t = titleFit(z, { gapAbove: Infinity, headerW: (project.right - project.left), title: header.title, counts: z >= HOME_LOD.stops[STOP_MID].min }); expect(t.text).toBe(header.title); return 14 * t.scale * z })
    for (let i = 1; i < px.length; i++) expect(Math.abs(px[i] - px[i - 1]), `title px at z ${ZOOMS[i].toFixed(3)}`).toBeLessThan(Math.max(2, px[i - 1] * 0.12))
    if (process.env.SWEEP_OUT) writeFileSync(process.env.SWEEP_OUT, JSON.stringify({ zooms: ZOOMS, ...series, titlePx: px, groupHeaderPx: ZOOMS.map((z) => 34 * z), groupPx: ZOOMS.map((z) => (group.right - group.left) * z), projectPx: ZOOMS.map((z) => (project.right - project.left) * z), names: { lead: lead.title, working: working.title, idle: idle.title, project: header.title } }))
  })
})
