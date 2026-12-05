import { CARD_CLASSES } from './card-class'
import { describe, expect, it } from 'vitest'
import {
  HOME_LOD, STOP_FAR, STOP_MID, STOP_NEAR, STOP_OVERVIEW, badgeSlots, capProjectBelowLeads, collisionPass, compressStep, declutter, easeOut, ellipsize, farName, groupTitlePx, packSlots, haloSlots, labelPx, packGroup, relevance,
  repSizePx, revealFan, staggerMs, stateIcon, stopFor, tickCount, titleFit, titlePx, titleScale, titleScaleFor, tweenPoint, winners,
  type LodBox, type LodGroup, type LodMember, type LodPlace, type LodStop,
} from './home-lod'

const NOW = Date.UTC(2026, 8, 15, 19, 0)
const H = 3_600_000

describe('relevance (§11.1)', () => {
  it('orders needs-you > working lead > working > lead > touched > recent > idle > archived', () => {
    const s = (a: Parameters<typeof relevance>[0]) => relevance(a, NOW)
    const order = [
      s({ work: 'needs-you' }), s({ work: 'working', lead: true }), s({ work: 'working' }), s({ work: 'idle', lead: true }),
      s({ work: 'idle', touchedAt: NOW - 60_000 }), s({ work: 'idle', activeAt: NOW - 60_000 }), s({ work: 'idle' }), s({ work: 'archived' }),
    ]
    expect(order).toEqual([...order].sort((a, b) => b - a))
    expect(new Set(order).size).toBe(order.length)
    expect(s({ work: 'failed' })).toBe(1)
  })

  it('touched and recent decay with their half-lives; keep visible floors at 0.7', () => {
    const R = HOME_LOD.relevance
    expect(relevance({ work: 'idle', touchedAt: NOW - 24 * H }, NOW)).toBeCloseTo(R.touchedMax / 2, 5)
    expect(relevance({ work: 'idle', activeAt: NOW - 6 * H }, NOW)).toBeCloseTo(Math.max(R.idle, R.recentMax / 2), 5)
    expect(relevance({ work: 'idle', activeAt: NOW - 60 * H }, NOW)).toBe(R.idle)
    expect(relevance({ work: 'idle', keepVisible: true }, NOW)).toBe(R.keepVisibleFloor)
    expect(relevance({ work: 'starting' }, NOW)).toBe(R.recentMax)
  })
})

describe('stops and hysteresis (§11.2)', () => {
  it('plain thresholds without a previous stop', () => {
    expect([1.2, 0.8, 0.79, 0.45, 0.44, 0.2, 0.19, 0.05].map((z) => stopFor(z))).toEqual([0, 0, 1, 1, 2, 2, 3, 3])
  })

  it('leaves a stop only 10% past the boundary, both directions (GAPS 19/20)', () => {
    expect(stopFor(0.73, STOP_NEAR)).toBe(STOP_NEAR) // above 0.72
    expect(stopFor(0.71, STOP_NEAR)).toBe(STOP_MID)
    expect(stopFor(0.87, STOP_MID)).toBe(STOP_MID) // below 0.88
    expect(stopFor(0.89, STOP_MID)).toBe(STOP_NEAR)
    expect(stopFor(0.181, STOP_FAR)).toBe(STOP_FAR) // above 0.18
    expect(stopFor(0.179, STOP_FAR)).toBe(STOP_OVERVIEW)
    expect(stopFor(0.219, STOP_OVERVIEW)).toBe(STOP_OVERVIEW) // below 0.22
    expect(stopFor(0.221, STOP_OVERVIEW)).toBe(STOP_FAR)
  })

  it('a slow zoom wobbling across a boundary never flickers', () => {
    let stop: LodStop = STOP_NEAR, changes = 0
    for (let i = 0; i < 400; i++) {
      const z = 0.8 + 0.04 * Math.sin(i / 7) // ±5%, inside the ±6% band
      const next = stopFor(z, stop)
      if (next !== stop) changes++
      stop = next
    }
    expect(changes).toBe(0)
  })

  it('a fast zoom can jump several stops in one step', () => {
    expect(stopFor(0.05, STOP_NEAR)).toBe(STOP_OVERVIEW)
    expect(stopFor(1.2, STOP_OVERVIEW)).toBe(STOP_NEAR)
  })
})

describe('screen-size laws (§11.3)', () => {
  // GAPS 18 (founder 18 Sep): the §11.3 "bigger as you zoom out" law is replaced by one title system — a project
  // title is 1.5× its group titles on screen at every zoom; group titles hold 11 px down to z ≈ 0.38 (their strip's
  // cap) and shrink with the camera below; a project name shrinks to 1.0 before it is cut (title-scale-sweep.test.ts).
  it('the header scale makes a world-unit 14 px title READ titlePx(z) on screen; titlePx = 1.5 × the group title', () => {
    for (const z of [1, 0.6, 0.5, 0.35, 0.3, 0.2, 0.1]) { expect(14 * titleScale(z) * z).toBeCloseTo(titlePx(z), 6); expect(titlePx(z) / groupTitlePx(z)).toBeCloseTo(1.5, 6) }
    expect(groupTitlePx(0.6)).toBeCloseTo(11, 9); expect(titlePx(0.6)).toBeCloseTo(16.5, 9); expect(titlePx(1)).toBeCloseTo(16.5, 9); expect(titlePx(2)).toBeCloseTo(33, 9)
    expect(groupTitlePx(0.3)).toBeLessThan(11); expect(groupTitlePx(0.3)).toBeGreaterThan(8)
  })

  it('a header can take the law only where it overlaps nothing: capped by the gap above and the width cap, never below 1', () => {
    expect(titleScaleFor(0.3, { gapAbove: Infinity, projectW: 2000, titleChars: 8 })).toBeCloseTo(titleScale(0.3), 6)
    expect(titleScaleFor(0.3, { gapAbove: 0, projectW: 2000, titleChars: 8 })).toBeCloseTo(Math.min(titleScale(0.3), 22 / 22), 6)
    expect(titleScaleFor(0.3, { gapAbove: -50, projectW: 20, titleChars: 40 })).toBe(1)
    expect(titleScaleFor(0.3, { gapAbove: Infinity, projectW: 300, titleChars: 30 })).toBeLessThan(titleScale(0.3))
    expect(titleScaleFor(1, { gapAbove: Infinity, projectW: 2000, titleChars: 8 })).toBeCloseTo(titleScale(1), 6)
  })

  it('a title is never dropped and never abbreviated: the full name at the largest scale that holds it, cut only past 1.0 and never below 12 characters', () => {
    const wide = titleFit(0.5, { gapAbove: Infinity, headerW: 900, title: 'HormesisWorkspace', counts: true })
    expect(wide.text).toBe('HormesisWorkspace'); expect(wide.scale).toBeCloseTo(titleScale(0.5), 6)
    const narrow = titleFit(0.5, { gapAbove: Infinity, headerW: 440, title: 'HormesisWorkspace', counts: true })
    expect(narrow.text).toBe('HormesisWorkspace'); expect(narrow.scale).toBeGreaterThan(1); expect(narrow.scale).toBeLessThan(wide.scale)
    for (const t of ['HormesisWorkspace', 'Hormesis Workspace Launch', 'A B C D E F']) for (const w of [240, 480]) for (const z of [0.1, 0.3, 0.6, 1]) {
      expect(titleFit(z, { gapAbove: 0, headerW: w, title: t }).text, `${t} ${w} ${z}`).toBe(t)
    }
    const cramped = titleFit(0.5, { gapAbove: 0, headerW: 240, title: 'Supercalifragilistic Expialidocious Project', counts: true })
    expect(cramped.scale).toBe(1); expect(cramped.text).toBe('Supercalifragili…') // (240 − 98) / 8.68 = 16 characters, then …
  })

  it('ellipsize ends a long container name with an ellipsis — never initials', () => {
    expect(ellipsize('Frontend', 22)).toBe('Frontend')
    expect(ellipsize('Supercalifragilistic Orchestrator', 12)).toBe('Supercalifr…')
    expect(ellipsize('Hormesis Workspace Launch', 10)).toBe('Hormesis…')
  })

  it('main-agent labels: ~21 px at 30% for needs-you, a little less for a lead, never below 14 or above 24', () => {
    expect(Math.round(labelPx(0.3, 1))).toBe(21)
    // §11.3 lists "19 for a lead"; the law itself gives 19.9 — the law is the contract.
    expect(labelPx(0.3, 0.7)).toBeCloseTo(19.9, 1)
    expect(labelPx(0.3, 0.7)).toBeLessThan(labelPx(0.3, 1))
    expect(labelPx(1, 1)).toBe(14)
    expect(labelPx(0.01, 1)).toBe(24)
  })
})

/** A group like the founder's: `n` members in a grid of 224×88 slots, `working` of them working. */
function grid(n: number, { working = 0, lead = 0, cols = Math.min(6, Math.ceil(Math.sqrt(n * 1.8))), x = 0, y = 0 } = {}): LodGroup {
  const rows = Math.ceil(n / cols)
  const w = cols * 224 + (cols - 1) * 16 + 32, h = 40 + rows * 88 + (rows - 1) * 16 + 16
  const members: LodMember[] = Array.from({ length: n }, (_, i) => ({
    id: `a${i}`, x: x + 16 + (i % cols) * 240 + 112, y: y + 40 + Math.floor(i / cols) * 104 + 44,
    r: i < lead ? HOME_LOD.relevance.lead : i < lead + working ? HOME_LOD.relevance.working : HOME_LOD.relevance.idle, lead: i < lead,
  }))
  return { key: 'p::g', projectKey: 'p', x, y, w, h, members }
}

const inside = (g: LodGroup, p: LodPlace, stop: LodStop) => {
  const s = repSizePx(p, stop, HOME_LOD.packZoom[stop]), zr = HOME_LOD.packZoom[stop]
  const hw = s.w / zr / 2, hh = s.h / zr / 2
  return p.x - hw >= g.x - 0.5 && p.x + hw <= g.x + g.w + 0.5 && p.y - hh >= g.y - 0.5 && p.y + hh <= g.y + g.h + 0.5
}

describe('packGroup (§11.3b, §3.6)', () => {
  const stops: LodStop[] = [STOP_NEAR, STOP_MID, STOP_FAR, STOP_OVERVIEW]

  it('Near is the saved slots exactly, so a zoom round trip is identity', () => {
    const g = grid(12, { working: 2 })
    const near = packGroup(g, STOP_NEAR)
    for (const m of g.members) expect(near.get(m.id)).toEqual({ x: m.x, y: m.y, rep: 'card' })
    const again = [STOP_MID, STOP_FAR, STOP_OVERVIEW, STOP_NEAR].map((s) => packGroup(g, s)).at(-1)
    expect(again).toEqual(near)
  })

  it('every member gets a place at every stop — nothing hidden, nothing "+N more"', () => {
    for (const n of [1, 2, 5, 12, 30, 80]) for (const stop of stops) {
      const g = grid(n, { working: Math.min(2, n), lead: n > 3 ? 1 : 0 })
      const placed = packGroup(g, stop, winners(g.members))
      expect([...placed.keys()].sort()).toEqual(g.members.map((m) => m.id).sort())
    }
  })

  it('the group bounds hold every non-label place (the saved rect never changes)', () => {
    for (const n of [2, 12, 30, 80]) for (const stop of [STOP_MID, STOP_FAR, STOP_OVERVIEW]) {
      const g = grid(n, { working: 2, lead: 1 })
      for (const [id, p] of packSlots(g, stop, winners(g.members))) if (p.rep !== 'label') expect(inside(g, p, stop), `${n} ${stop} ${id}`).toBe(true)
    }
  })

  it.skip('L2 r2 (paint = hit): Mid: each member keeps the packed representation and size (the hierarchy) but is drawn AT its own anchor', () => {
    const g: LodGroup = { ...grid(12, { working: 2, lead: 1, cols: 6 }), h: 560 }
    for (const stop of [STOP_MID, STOP_FAR, STOP_OVERVIEW]) {
      const placed = packGroup(g, stop, winners(g.members), 'neutral')
      // At its anchor: same x; y is the anchor, or lower when a rep taller than the slot hangs from the slot's top edge.
      for (const m of g.members) { const p = placed.get(m.id)!; if (p.mass) continue; expect(p.x, `${stop} ${m.id}`).toBe(m.x); expect(p.y, `${stop} ${m.id}`).toBeGreaterThanOrEqual(m.y) }
    }
    const mid = packGroup(g, STOP_MID)
    expect(mid.get('a0')).toMatchObject({ rep: 'card', wpx: HOME_LOD.px.midLeadCard.w })
    for (const m of g.members.slice(3)) expect(mid.get(m.id)!.rep).toBe('chip')
  })

  it('Mid: working and leads stay cards ≥160 px on screen; idle become chips when the group has room', () => {
    const g: LodGroup = { ...grid(12, { working: 2, lead: 1, cols: 6 }), h: 560 } // a group with room for all three bands
    const mid = packGroup(g, STOP_MID)
    expect(mid.get('a0')).toMatchObject({ rep: 'card', wpx: HOME_LOD.px.midLeadCard.w })
    for (const m of g.members.slice(1, 3)) expect(mid.get(m.id)).toMatchObject({ rep: 'card', wpx: HOME_LOD.px.midCard.w })
    for (const m of g.members.slice(3)) expect(mid.get(m.id)!.rep).toBe('chip')
  })

  it('Mid: a lead takes the top slot at the larger lead card; workers follow at the worker card', () => {
    const g: LodGroup = { ...grid(12, { working: 3, lead: 1, cols: 6 }), h: 520 }
    const mid = packSlots(g, STOP_MID)
    const lead = mid.get('a0')!, worker = mid.get('a1')!
    expect(lead).toMatchObject({ rep: 'card', wpx: HOME_LOD.px.midLeadCard.w })
    expect(worker).toMatchObject({ rep: 'card', wpx: HOME_LOD.px.midCard.w })
    expect(lead.y).toBeLessThan(worker.y)
    // A lead saved below a worker still comes first at Mid (top slot).
    const g2: LodGroup = { ...g, members: g.members.map((m, i) => ({ ...m, lead: i === 2, r: i === 2 ? HOME_LOD.relevance.lead : i < 3 ? HOME_LOD.relevance.working : m.r })) }
    const mid2 = packSlots(g2, STOP_MID)
    expect(mid2.get('a2')!.y).toBeLessThanOrEqual(Math.min(mid2.get('a0')!.y, mid2.get('a1')!.y))
  })

  it('a band that does not fit steps down, and leads/working members stay NAMED (card or chip), never rings', () => {
    // A leadership group two card rows tall holding 4 working leads: lead cards don't all fit, so they step down
    // to named chips together rather than one card plus anonymous dots (founder, 16 Sep).
    const g: LodGroup = { ...grid(4, { working: 0, lead: 4, cols: 2 }), h: 250 }
    g.members[1].r = HOME_LOD.relevance.workingLead
    g.members[3].r = HOME_LOD.relevance.needs
    const mid = packGroup(g, STOP_MID)
    for (const m of g.members) expect(['card', 'chip', 'micro']).toContain(mid.get(m.id)!.rep)
    for (const [, p] of mid) expect(inside(g, p, STOP_MID)).toBe(true)
    // With room for three lead cards, the needs-you lead takes one and the rest stay named.
    const roomy: LodGroup = { ...g, h: 700 }
    const mid2 = packGroup(roomy, STOP_MID)
    expect(mid2.get('a3')!.rep).toBe('card')
    for (const m of roomy.members) expect(['card', 'chip', 'micro']).toContain(mid2.get(m.id)!.rep)
  })

  it('Far (mock style): winners become labels, other prominent agents big dots, idle small dots; Overview dims the dots', () => {
    const g: LodGroup = { ...grid(12, { working: 4, lead: 1 }), h: 900 } // room for 30 px label rows at zoom 0.2
    const win = winners(g.members)
    expect(win.size).toBe(HOME_LOD.labelsPerProject)
    const far = packGroup(g, STOP_FAR, win, 'mock'), overview = packGroup(g, STOP_OVERVIEW, win, 'mock')
    // Labels are large (30 px rows) and never overlap or leave the rect: winners that don't fit step down to big dots.
    expect([...win].filter((id) => far.get(id)!.rep === 'label').length).toBeGreaterThan(0)
    for (const m of g.members) {
      const rep = far.get(m.id)!.rep
      expect(win.has(m.id) ? ['label', 'dotbig'] : [m.r >= HOME_LOD.prominentMin ? 'dotbig' : 'dot']).toContain(rep)
      if (!win.has(m.id)) expect(overview.get(m.id)!.opacity).toBe(HOME_LOD.compress.overviewDotOpacity)
    }
  })

  it("neutral Far style (until the founder's pick): the Mid ladder at every stop — no labels, all in bounds, nothing hidden", () => {
    for (const stop of [STOP_FAR, STOP_OVERVIEW]) for (const n of [3, 12, 40]) {
      const g = grid(n, { working: 2, lead: 1 })
      const placed = packSlots(g, stop, winners(g.members), 'neutral')
      expect(placed.size).toBe(n)
      for (const [id, p] of placed) {
        expect(p.rep, id).not.toBe('label')
        expect(p.opacity, id).toBeUndefined()
        expect(inside(g, p, stop), `${stop} ${n} ${id}`).toBe(true)
      }
    }
  })

  it('no two places overlap at the stop’s pack zoom (the founder hard rule; sliver decks and a shared mass glyph excepted)', () => {
    for (const stop of [STOP_MID, STOP_FAR, STOP_OVERVIEW]) {
      const g = grid(30, { working: 3, lead: 1 }), zr = HOME_LOD.packZoom[stop]
      // Sliver decks overlap on purpose (§3.6) and massed members share one glyph.
      const boxes = [...packSlots(g, stop, winners(g.members)).entries()].filter(([, p]) => p.rep !== 'sliver' && p.rep !== 'mass').map(([id, p]) => {
        const s = repSizePx(p, stop, zr)
        return { id, l: p.x * zr - s.w / 2, r: p.x * zr + s.w / 2, t: p.y * zr - s.h / 2, b: p.y * zr + s.h / 2 }
      })
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j]
        expect(a.l < b.r - 0.01 && b.l < a.r - 0.01 && a.t < b.b - 0.01 && b.t < a.b - 0.01, `${stop} ${a.id}/${b.id}`).toBe(false)
      }
    }
  })

  it('within a band members keep saved reading order', () => {
    const g = grid(20, { working: 0 })
    const mid = packGroup(g, STOP_MID)
    const flat = g.members.map((m) => mid.get(m.id)!).map((p) => p.y * 10_000 + p.x)
    expect(flat).toEqual([...flat].sort((a, b) => a - b))
  })

  it('a tiny group compresses down the ladder instead of spilling out', () => {
    const g: LodGroup = { ...grid(40), h: 120 } // squeezed by a resize
    const mid = packSlots(g, STOP_MID)
    expect(mid.size).toBe(40)
    // Whatever the steps, nothing is a card and everything stays inside the saved rect.
    expect([...mid.values()].some((p) => p.rep === 'card')).toBe(false)
    for (const p of mid.values()) expect(inside(g, p, STOP_MID)).toBe(true)
  })

  it('is deterministic', () => {
    const g = grid(30, { working: 3, lead: 1 })
    expect(packGroup(g, STOP_FAR, winners(g.members))).toEqual(packGroup(structuredClone(g), STOP_FAR, winners(structuredClone(g).members)))
  })
})

describe('winners and declutter', () => {
  it('needs-you always takes a slot; ties go to the lead, then saved order', () => {
    const m = (id: string, r: number, lead = false): LodMember => ({ id, x: 0, y: 0, r, lead })
    expect([...winners([m('w1', 0.85), m('w2', 0.85), m('l', 0.7, true), m('w3', 0.85), m('n', 1)])]).toEqual(['n', 'w1', 'w2'])
    expect([...winners([m('a', 0.7), m('b', 0.7, true)])]).toEqual(['b', 'a'])
    expect(winners([m('idle', 0.15)]).size).toBe(0)
  })

  it('keeps boxes in priority order and demotes (never moves) a colliding one', () => {
    const kept = declutter([
      { id: 'title', x: 0, y: 0, w: 200, h: 40 },
      { id: 'label-overlapping', x: 150, y: 10, w: 120, h: 30 },
      { id: 'label-clear', x: 0, y: 60, w: 120, h: 30 },
    ])
    expect([...kept]).toEqual(['title', 'label-clear'])
  })
})

describe('resize compression step (§3.2b)', () => {
  it('steps down card → compact → micro-chip → sliver → dot as k shrinks; relevance keeps a step larger', () => {
    const steps = [1, 0.6, 0.35, 0.2, 0.03].map((k) => compressStep(224, 88, k, 1, 0.15))
    expect(steps).toEqual(['card', 'compact', 'microChip', 'sliver', 'dot'])
    expect(compressStep(224, 88, 0.62, 1, 1)).toBe('card')
    expect(compressStep(224, 88, 0.62, 1, 0.15)).toBe('compact')
  })
})

describe('motion helpers (§11.4, §11.5, §3.6)', () => {
  it('stagger: most relevant first, 30 ms per decile, capped, zero with reduced motion', () => {
    expect(staggerMs(0, 190)).toBe(0)
    expect(staggerMs(95, 190)).toBe(150)
    expect(staggerMs(189, 190)).toBeLessThanOrEqual(HOME_LOD.morph.staggerCapMs)
    expect(staggerMs(189, 190, true)).toBe(0)
  })

  it('ease-out is monotone from 0 to 1; a reversed tween continues from the current point', () => {
    const samples = Array.from({ length: 21 }, (_, i) => easeOut(i / 20))
    expect(samples[0]).toBeCloseTo(0, 5)
    expect(samples[20]).toBeCloseTo(1, 5)
    for (let i = 1; i < samples.length; i++) expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1] - 1e-9)
    const mid = tweenPoint({ x: 0, y: 0 }, { x: 100, y: 0 }, 0, 130)
    const back = tweenPoint({ x: mid.x, y: mid.y }, { x: 0, y: 0 }, 130, 130)
    expect(back.x).toBeCloseTo(mid.x, 6) // retargets from where it is, never restarts
  })

  it('counts tick to the new value; reduced motion jumps', () => {
    expect(tickCount(0, 12, 0)).toBe(0)
    expect(tickCount(0, 12, 150)).toBeGreaterThan(6)
    expect(tickCount(0, 12, 400)).toBe(12)
    expect(tickCount(0, 12, 0, true)).toBe(12)
  })

  it('fan-out peaks under the pointer and is flat outside the radius', () => {
    expect(revealFan(0)).toEqual({ dx: 0, dy: -4, scale: HOME_LOD.reveal.fanMaxScale })
    expect(revealFan(HOME_LOD.reveal.fanRadiusPx)).toEqual({ dx: 0, dy: 0, scale: 1 })
    expect(revealFan(20).dx).toBeGreaterThan(0)
    expect(revealFan(-20).dx).toBeLessThan(0)
  })
})

describe("founder far-state feedback (15 Sep, far-state-founder-1920.png) — constraints for any Far variant", () => {
  const overlap = (a: LodBox, b: LodBox) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

  it('collision pass: no badge, label or halo overlaps another; badges stay inside their container; halos shrink before they collide', () => {
    const container: LodBox = { x: 0, y: 0, w: 300, h: 120 }
    const label: LodBox = { x: 10, y: 10, w: 180, h: 24 } // "Hormesis Workspace PM"
    const neighbour: LodBox = { x: 40, y: 60, w: 18, h: 18 }
    const placed = collisionPass([
      { id: 'title', kind: 'title', priority: 10, slots: [{ x: 0, y: -40, w: 260, h: 36 }] },
      { id: 'label', kind: 'label', priority: 8, slots: [label] },
      { id: 'dot', kind: 'label', priority: 7, slots: [neighbour] },
      // the badge's first slot sits on the label (the hourglass over "Hormesis Work…")
      { id: 'badge', kind: 'badge', priority: 6, within: container, slots: [{ x: 150, y: 12, w: 22, h: 18 }, ...badgeSlots(label, { w: 22, h: 18 })] },
      // a badge whose only slot is outside its container is demoted, not drawn outside the edge
      { id: 'badge-out', kind: 'badge', priority: 5, within: container, slots: [{ x: -30, y: 70, w: 22, h: 18 }] },
      { id: 'halo', kind: 'halo', priority: 1, slots: haloSlots(49, 69 + 30, 40) },
    ])
    const boxes = [...placed.entries()].filter(([, b]) => b) as Array<[string, LodBox]>
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i][1], boxes[j][1]), `${boxes[i][0]}/${boxes[j][0]}`).toBe(false)
    const badge = placed.get('badge')!
    expect(badge).not.toBeNull()
    expect(badge.x >= container.x && badge.x + badge.w <= container.x + container.w && badge.y >= container.y).toBe(true)
    expect(placed.get('badge-out')).toBeNull()
    const halo = placed.get('halo')
    if (halo) expect(halo.w).toBeLessThan(80) // shrank from the 40 px radius instead of covering the dot
  })

  it('idle mass above N collapses to one count glyph, not a dot field — every member still placed, inside the group', () => {
    for (const style of ['mock', 'neutral'] as const) for (const stop of [STOP_FAR, STOP_OVERVIEW]) {
      const g = grid(116, { working: 3, lead: 1 }) // BirdBite's 116 idle agents
      const placed = packGroup(g, stop, winners(g.members), style)
      expect(placed.size).toBe(116)
      const reps = [...placed.values()]
      expect(reps.filter((p) => p.rep === 'dot').length).toBe(0)
      const massed = reps.filter((p) => p.rep === 'mass')
      expect(massed.length).toBe(116 - 4)
      expect(new Set(massed.map((p) => `${p.x},${p.y}`)).size).toBe(1)
      expect(massed[0].mass!.count).toBe(112)
      expect(inside(g, massed[0], stop)).toBe(true)
    }
    // At or below N, idle members stay individual.
    const small = grid(HOME_LOD.farPolish.massAbove, { working: 0 })
    expect([...packGroup(small, STOP_FAR, new Set()).values()].some((p) => p.rep === 'mass')).toBe(false)
    // Mid never masses.
    expect([...packGroup(grid(116), STOP_MID).values()].some((p) => p.rep === 'mass')).toBe(false)
  })

  it('dots, slivers and count glyphs sit on the container grid (half-pitch lines from the content origin)', () => {
    for (const stop of [STOP_MID, STOP_FAR, STOP_OVERVIEW]) for (const n of [12, 30]) {
      const g = grid(n, { working: 2, lead: 1 }), zr = HOME_LOD.packZoom[stop], pitch = HOME_LOD.farPolish.gridPx / zr
      const L = g.x + HOME_LOD.group.pad
      for (const [id, p] of packSlots(g, stop, winners(g.members))) {
        if (!['dot', 'dotbig', 'sliver', 'mass'].includes(p.rep) || p.offGrid) continue
        const kx = (2 * (p.x - L)) / pitch, ky = (2 * (p.y - g.y)) / pitch
        expect(Math.abs(kx - Math.round(kx)), `${stop} ${n} ${id} x`).toBeLessThan(1e-6)
        expect(Math.abs(ky - Math.round(ky)), `${stop} ${n} ${id} y`).toBeLessThan(1e-6)
      }
    }
  })

  it('names shorten at word boundaries (or to a short name / initials), never with a mid-word ellipsis', () => {
    expect(farName('Launch: licensing review', 10)).toBe('Launch')
    expect(farName('Hormesis Workspace PM', 14)).toBe('Hormesis PM')
    expect(farName('Hormesis Workspace PM', 14, 'HW PM')).toBe('HW PM')
    expect(farName('BIG LEAD', 20)).toBe('BIG LEAD')
    expect(farName('Supercalifragilistic Orchestrator', 8)).toBe('SO')
    for (const t of ['Hormesis Workspace PM', 'Launch: licensing review and pricing', 'Maya A. — release integrator', 'Agent 12 · research']) for (const max of [6, 9, 12, 16]) {
      const out = farName(t, max)
      expect(out).not.toContain('…')
      expect(out.length).toBeLessThanOrEqual(max)
      const words = t.replace(/[:;,.·—-]+/g, ' ').split(/\s+/).filter(Boolean)
      for (const w of out.split(' ')) expect(words.includes(w) || /^[A-Z]+$/.test(w), `${t} → ${out}`).toBe(true)
    }
  })

  it('state is an icon id, never prose', () => {
    expect(stateIcon('working')).toBe('working')
    expect(stateIcon('needs-you')).toBe('needs-you')
    expect(stateIcon('unknown')).toBe('idle')
  })
})

describe('GAPS 12 (founder 17 Sep): a lead is a size class above a working card', () => {
  it('the lead card is ≥ 1.6× the area of a working card and ≥ 2.5× an idle chip', () => {
    const { midLeadCard: L, midCard: W, midChip: C } = HOME_LOD.px
    expect((L.w * L.h) / (W.w * W.h)).toBeGreaterThanOrEqual(1.6)
    expect((L.w * L.h) / (C.w * C.h)).toBeGreaterThanOrEqual(2.5)
  })
  // §11.3c supersedes the 17 Sep reading of this rule. The order the founder decided on 21 Sep is
  // needs-you ≥ working ≥ lead(idle) ≥ worker ≥ chip, so a WORKING agent — lead or not — takes the working class, and an
  // IDLE lead takes the lead class. A busy thing is never drawn smaller than a quiet one.
  it('at Mid a working member takes the working class; an idle lead takes the lead class; both beat the idle chip', () => {
    const g: LodGroup = { key: 'g', projectKey: 'p', x: 0, y: 0, w: 1400, h: 700, members: [
      { id: 'lead', x: 130, y: 100, r: 0.9, lead: true, working: true }, { id: 'work', x: 400, y: 100, r: 0.85, working: true },
      { id: 'quiet', x: 670, y: 100, r: HOME_LOD.relevance.lead, lead: true }, { id: 'idle', x: 940, y: 100, r: 0.15 }] }
    const out = packSlots(g, STOP_MID)
    expect(out.get('lead')!.wpx).toBe(CARD_CLASSES.working.w)
    expect(out.get('work')!.wpx).toBe(CARD_CLASSES.working.w)
    expect(out.get('quiet')!.wpx).toBe(CARD_CLASSES.lead.w)
    expect(out.get('idle')!.rep).toBe('chip')
    expect(CARD_CLASSES.working.w).toBeGreaterThan(CARD_CLASSES.lead.w)
    expect(CARD_CLASSES.lead.w).toBeGreaterThan(HOME_LOD.px.midChip.w)
  })
})

describe('GAPS 12: leads in a tight Leads group (the founder\'s saved 2×2) stay cards, and nothing in the project outgrows them', () => {
  // The captured layout's BirdBite Leads group: 4 leads at a 274×124 pitch inside a ~590×260 content box.
  const leads: LodGroup = { key: 'leads', projectKey: 'p', x: 0, y: 0, w: 622, h: 300, members: [0, 1, 2, 3].map((i) => ({ id: `l${i}`, x: 143 + (i % 2) * 274, y: 90 + Math.floor(i / 2) * 124, r: HOME_LOD.relevance.lead, lead: true })) }
  const backend: LodGroup = { key: 'backend', projectKey: 'p', x: 700, y: 0, w: 1200, h: 600, members: [{ id: 'w', x: 850, y: 90, r: HOME_LOD.relevance.working, working: true }, { id: 'i', x: 1150, y: 90, r: HOME_LOD.relevance.idle }] }
  // §11.3c, 21 Sep — this is the rule that replaced `fittedCard`, and the replacement CHANGES this case on purpose.
  // Four lead cards at Mid need 2 × 463 world of width; this saved box has 590, so they cannot all be lead cards in it.
  // `fittedCard` used to answer that by scaling them to 133 px each, which is the founder's own complaint ("why is the
  // HormesisWorkspace lead agent card so much smaller than the BirdBite one?", and its name truncated to "Hormesi…").
  // Q2 decided the answer instead: a group too small for its members COMPRESSES them on the named ladder. A chip is a
  // named form and still carries the lead's name, so GAPS 12's "leads must never be anonymous rings" still holds.
  // NOT asserted here any more: that the ARRANGED slot is wide enough for the lead class. `LEAD_SLOT` is 356 world —
  // the WORKER card's Mid slot — and reserving the lead's 463 inside the SAVED (Near) layout buys a Mid card with Near
  // emptiness (measured: the fleet 1408 → 2598 world tall, BirdBite's void 22 % → 31 %, over the founder's 25 % limit).
  // The founder's 21 Sep answer is not to widen the constant but to delete it: one ORDERING, one arrangement per stop,
  // so Mid packs at Mid sizes and never reserves room inside Near. That is p2's; this case is about the named ladder.
  it('a saved box too small for four lead cards steps them to the next NAMED class, never to a scaled-down card', () => {
    const places = new Map<string, LodPlace>()
    for (const g of [leads, backend]) for (const [id, p] of packGroup(g, STOP_MID)) places.set(id, p)
    const named = new Set(Object.values(CARD_CLASSES).map((c) => c.w))
    for (const i of [0, 1, 2, 3]) {
      const p = places.get(`l${i}`)!
      expect(p.rep, `lead ${i} is a named form`).not.toBe('dot')
      expect(named.has(p.wpx ?? p.wPx!), `lead ${i} draws a named class width, got ${p.wpx ?? p.wPx}`).toBe(true)
    }
    // The point of the change: every lead draws the SAME named class, whatever the box's shape — that is the founder's
    // "why is the HormesisWorkspace lead so much smaller than the BirdBite one?". `fittedCard` gave these four three
    // different widths; the ladder gives them one, and it is never below the idle chip they sit beside.
    const widths = new Set([0, 1, 2, 3].map((i) => places.get(`l${i}`)!.wpx ?? places.get(`l${i}`)!.wPx!))
    expect([...widths], 'four leads, one size').toHaveLength(1)
    expect([...widths][0]).toBeGreaterThanOrEqual(CARD_CLASSES.chip.w)
  })
  it('the project cap keeps a working card ≤ the lead area ÷ 1.6 and leaves the idle chip untouched', () => {
    const roomy: LodGroup = { ...leads, w: 1600, h: 900 }
    const places = new Map<string, LodPlace>()
    for (const g of [roomy, backend]) for (const [id, p] of packGroup(g, STOP_MID)) places.set(id, p)
    for (const i of [0, 1, 2, 3]) expect(places.get(`l${i}`)!.wpx, `lead ${i}`).toBe(CARD_CLASSES.lead.w)
    const leadArea = Math.min(...[0, 1, 2, 3].map((i) => places.get(`l${i}`)!.wpx! * places.get(`l${i}`)!.hPx!))
    capProjectBelowLeads(places, [roomy, backend])
    const w = places.get('w')!, i = places.get('i')!
    expect(w.rep).toBe('card'); expect(w.wpx! * w.hPx!).toBeLessThanOrEqual(leadArea / 1.6 + 1e-6)
    expect(i).toEqual(packGroup(backend, STOP_MID).get('i'))
  })
})
