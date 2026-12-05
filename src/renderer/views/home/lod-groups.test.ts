import { describe, expect, it } from 'vitest'
import { HOME_LOD, headerBottomWorld, packSlots as packGroup, repSizePx, type LodGroup, type LodPlace, type LodRep, type LodStop } from '../../lib/home-lod'
import { captured140 } from '../home-captured-140.data'
import { homeContainers } from '../home-containers'
import { readLayout } from '../home-layout'
import { mount, NOW, scene } from '../home-layout-invariants.fixtures'
import { lodScene } from './lod-groups'

/** The founder's installed-140 Home (anonymised): 83 agents, 10 working, groups as saved. `all`: the 149
 *  decision (a) — every non-archived member on the map (all 83 have saved slots, so no group grows). */
function founder(all = false) {
  const agents = structuredClone(captured140.agents)
  const s = scene({ runs: [], agents, receipts: [], layout: readLayout(JSON.stringify(captured140.layout)), options: { collapsedGroups: [...captured140.collapsedGroups], expandedGroups: [...captured140.expandedGroups], ...(all ? { retainedPaneIds: agents.map((a) => a.paneId!) } : {}) } })
  const f = mount(s)
  return { f, containers: homeContainers(f.model, s.layout.sizes), layout: s.layout }
}

/** The in-group PACK (sizes and the slots it found room in; L2 draws them at each member's anchor instead — see
 *  HitOverlay for what is drawn). HARD RULE for the pack (founder, 15 Sep, C′ overlap screenshot): at every stop, zero overlapping rects. Nothing
 *  overlaps anything; the header band is never under a member. The only sanctioned overlaps are a
 *  sliver deck (§3.6) and the members folded into one count glyph (they share its place). Screen px at the
 *  stop's pack zoom; badges sit inside their card's corner, so a card's rect covers its badge. */
export function overlapViolations(groups: LodGroup[], winners: Map<string, Set<string>>, stop: LodStop, style: 'neutral' | 'mock'): string[] {
  const zr = HOME_LOD.packZoom[stop], issues: string[] = []
  type Box = { id: string; rep: LodRep; l: number; r: number; t: number; b: number }
  const all: Box[] = []
  for (const g of groups) {
    const placed = packGroup(g, stop, winners.get(g.projectKey), style)
    const boxes: Box[] = [...placed.entries()].map(([id, p]: [string, LodPlace]) => {
      const s = repSizePx(p, stop, zr), w = s.w / zr, h = s.h / zr
      return { id, rep: p.rep, l: p.x - w / 2, r: p.x + w / 2, t: p.y - h / 2, b: p.y + h / 2 }
    })
    // The header band (the strip HomeActivityMap draws at g.y − 4, 34 world tall, plus the Mid/Far header px).
    const headerBottom = headerBottomWorld(g, stop, style)
    for (const bx of boxes) if (stop !== 0 && bx.t < headerBottom - 0.01) issues.push(`${stop}:${g.key}:${bx.id}:${bx.rep} under header`)
    for (const bx of boxes) if (bx.l < g.x - 0.5 || bx.r > g.x + g.w + 0.5 || bx.t < g.y - 0.5 || bx.b > g.y + g.h + 0.5) issues.push(`${stop}:${g.key}:${bx.id}:${bx.rep} outside group`)
    all.push(...boxes)
  }
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j]
    if (!(a.l < b.r - 0.01 && b.l < a.r - 0.01 && a.t < b.b - 0.01 && b.t < a.b - 0.01)) continue
    if (a.rep === 'mass' && b.rep === 'mass') continue // massed members share one glyph on purpose
    if (a.rep === 'sliver' && b.rep === 'sliver') continue // a deck overlaps by design (§3.6)
    issues.push(`${stop}:${a.id}:${a.rep} × ${b.id}:${b.rep}`)
  }
  return issues
}

describe("LOD on the founder's layout", () => {
  it.each([['as shipped in 147', false, 'neutral'], ['every member on the map (decision a)', true, 'neutral'], ['as shipped in 147', false, 'mock'], ['every member on the map (decision a)', true, 'mock']])('no-overlap-any-stop — %s, %s far style', (_label, all, style) => {
    const { f, containers } = founder(all as boolean)
    const lod = lodScene(f.model, containers, NOW)
    for (const stop of [0, 1, 2, 3] as LodStop[]) expect(overlapViolations(lod.groups, lod.winners, stop, style as 'neutral' | 'mock')).toEqual([])
  })

  it('every drawn agent belongs to exactly one LOD group, in saved reading order', () => {
    const { f, containers } = founder()
    const lod = lodScene(f.model, containers, NOW)
    const ids = lod.groups.flatMap((g) => g.members.map((m) => m.id))
    const inExpanded = f.model.nodes.filter((n) => n.kind === 'agent').length
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(inExpanded)
    for (const g of lod.groups) {
      const order = g.members.map((m) => m.y * 1e6 + m.x)
      expect(order).toEqual([...order].sort((a, b) => a - b))
    }
  })

  it.each([['as shipped in 147', false, 'mock'], ['every member on the map (decision a)', true, 'mock'], ['decision a, neutral Far style', true, 'neutral']])('%s: at every stop every member is placed inside its saved group rect (labels excepted), and saved layout is untouched', async (label, all, style) => {
    const { f, containers, layout } = founder(all as boolean)
    const saved = JSON.stringify(layout)
    const lod = lodScene(f.model, containers, NOW)
    const reps: Record<string, Partial<Record<LodRep, number>>> = {}
    for (const stop of [0, 1, 2, 3] as LodStop[]) {
      const count: Partial<Record<LodRep, number>> = {}
      for (const g of lod.groups) {
        const placed = packGroup(g, stop, lod.winners.get(g.projectKey), style as 'neutral' | 'mock')
        expect(placed.size, g.key).toBe(g.members.length)
        const zr = HOME_LOD.packZoom[stop]
        for (const [id, p] of placed) {
          count[p.rep] = (count[p.rep] ?? 0) + 1
          if (p.rep === 'label' || stop === 0) continue
          const s = repSizePx(p, stop, zr), hw = s.w / zr / 2, hh = s.h / zr / 2
          expect(p.x - hw >= g.x - 0.5 && p.x + hw <= g.x + g.w + 0.5 && p.y - hh >= g.y - 0.5 && p.y + hh <= g.y + g.h + 0.5, `${stop} ${g.key} ${id}`).toBe(true)
        }
      }
      reps[HOME_LOD.stops[stop].name] = count
    }
    expect(JSON.stringify(layout)).toBe(saved)
    // The founder fixture's representation mix per stop (reported in hr-lod REPORT.md).
    if (process.env.HR_LOD_REPORT) (await import('fs')).appendFileSync(process.env.HR_LOD_REPORT, `${label}: ${JSON.stringify(reps)}\n`)
    expect(reps.Near).toEqual({ card: lod.groups.reduce((n, g) => n + g.members.length, 0) })
    // Under the no-overlap rule a 30 px label row does not fit inside the fixture's one- and two-row groups
    // at 20 % zoom, so even the mock style shows no labels here (a fact for C′); no card at Far either way.
    expect(reps.Far.card ?? 0).toBe(0)
    if (style === 'neutral') expect(reps.Far.label ?? 0).toBe(0)
  })

  it('at most three labels per project, with activity-independent display priority', () => {
    const { f, containers } = founder()
    const lod = lodScene(f.model, containers, NOW)
    for (const w of lod.winners.values()) expect(w.size).toBeLessThanOrEqual(HOME_LOD.labelsPerProject)
    const working = f.model.nodes.filter((n) => n.kind === 'agent' && n.state === 'working').map((n) => lod.relevance.get(n.id)!)
    const idle = f.model.nodes.filter((n) => n.kind === 'agent' && n.state === 'idle' && !n.leadership).map((n) => lod.relevance.get(n.id)!)
    expect(new Set([...working, ...idle])).toEqual(new Set([1]))
  })
})
