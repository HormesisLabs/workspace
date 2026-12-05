/**
 * GUIDELINES §11.3c, the founder's own test (21 Sep): "same (role, state) across two projects / wide vs narrow group /
 * 1 vs 6 members → identical drawn size at Near, Mid, Far. Ordering holds at every stop."
 *
 * This is `tmp/next177/card-size-factorial.probe.ts` turned into assertions. On 179 it failed: one lead drew 198, 175,
 * 152, 133 and 93 px at the same role, state and zoom, depending on its group's width, its group's height, how many
 * siblings it had, what those siblings were, and its own inline reserve — and at 93 px it was smaller than the 102 px
 * idle chip beside it.
 */
import { describe, expect, it } from 'vitest'
import { CARD_CLASSES, type ClassName } from '../../lib/card-class'
import { HOME_LOD, LOD_FAR_STYLE_DEFAULT, STOP_FAR, STOP_MID, STOP_NEAR, packGroup, type LodGroup, type LodMember, type LodStop } from '../../lib/home-lod'
import { drawnCardRect } from './drawn-geometry'
import { fitGroup, type FitMember } from './lod-fit'

type Kind = 'needs' | 'lead' | 'work' | 'idle'
type Spec = { project: string; leads: number; workers: number; idles: number; needs: number; w: number; h: number; detail: number }

/** One group, built the way `lod-groups` builds it: cards on a grid inside the box, saved slots 258 / 224 wide. */
function build({ project, leads, workers, idles, needs, w, h }: Spec) {
  const members: LodMember[] = [], fit = new Map<string, FitMember>()
  const x0 = 100, y0 = 100, pitch = 300, rowH = 160
  let i = 0
  const add = (kind: Kind) => {
    const col = i % 4, row = Math.floor(i / 4), lead = kind === 'lead'
    const cw = lead ? 258 : 224, ch = lead ? 104 : 88
    const cx = x0 + 40 + col * pitch + cw / 2, cy = y0 + 60 + row * rowH + ch / 2
    const id = `${project}-${kind}${i}`
    const r = kind === 'needs' ? HOME_LOD.relevance.needs : kind === 'lead' ? HOME_LOD.relevance.lead : kind === 'work' ? HOME_LOD.relevance.working : HOME_LOD.relevance.idle
    members.push({ id, x: cx, y: cy, r, lead, working: kind === 'work', w: cw, h: ch })
    fit.set(id, { id, cx, cy, cardW: cw, cardH: ch })
    i++
  }
  for (let k = 0; k < needs; k++) add('needs')
  for (let k = 0; k < leads; k++) add('lead')
  for (let k = 0; k < workers; k++) add('work')
  for (let k = 0; k < idles; k++) add('idle')
  return { g: { key: `${project}-g`, projectKey: project, x: x0, y: y0, w, h, members } as LodGroup, fit }
}

/** Screen-px width every member of `kind` is actually DRAWN at, through the whole pipeline the renderer uses. */
function drawnWidths(spec: Spec, stop: LodStop, zoom: number): Map<Kind, number[]> {
  const { g, fit } = build(spec)
  const pk = packGroup(g, stop, new Set(), LOD_FAR_STYLE_DEFAULT)
  const mid = packGroup(g, STOP_MID, new Set(), LOD_FAR_STYLE_DEFAULT)
  const raw = (id: string) => {
    const p = pk.get(id); if (!p) return p
    if (stop !== STOP_NEAR) return p
    const m = mid.get(id)
    return m?.rep === 'card' && m.wpx ? { ...p, hold: m.wpx } : p
  }
  const fitted = fitGroup(g, fit, raw, stop, zoom, (id) => g.members.find((m) => m.id === id)!.r, new Set(g.members.filter((m) => m.lead).map((m) => m.id)))
  const out = new Map<Kind, number[]>()
  for (const m of g.members) {
    const kind = (/-([a-z]+)\d+$/.exec(m.id)![1]) as Kind
    const f = fit.get(m.id)!, p = fitted.get(m.id)
    if (p?.mass) continue
    const r = drawnCardRect({ cx: f.cx, cy: f.cy, cardW: f.cardW, cardH: f.cardH, place: p, stop, zoom })
    out.set(kind, [...(out.get(kind) ?? []), +((r.right - r.left) * zoom).toFixed(2)])
  }
  return out
}

/** Every named drawn width: the nine classes, plus the two Far "big dot" forms §11.7 already names (18 and the 12 px
 *  one-row fallback). Nothing else may ever be drawn — those are the sizes the ladder can produce. */
const NAMED = new Set<number>([...Object.values(CARD_CLASSES).map((c) => c.w), HOME_LOD.px.farDotBig.d, 12])
/** Near draws the SAVED card box, which is already a pure function of the role (258 for a lead, 224 otherwise). */
const NEAR_NAMED = new Set<number>([258, 224, ...NAMED])
const STOPS: Array<[LodStop, number, string]> = [[STOP_NEAR, 1, 'Near'], [STOP_MID, 0.5, 'Mid'], [STOP_FAR, 0.25, 'Far']]

/** Two projects × wide / narrow / short boxes × 1 vs 6 members × an inline reserve or none. Same cast every time. */
const VARIANTS = (cast: Pick<Spec, 'leads' | 'workers' | 'idles' | 'needs'>): Spec[] =>
  ['alpha', 'beta'].flatMap((project) => [
    { w: 1400, h: 700, detail: 0 }, { w: 1400, h: 700, detail: 32 },
    { w: 1400, h: 260, detail: 0 }, { w: 620, h: 700, detail: 0 }, { w: 620, h: 700, detail: 32 },
  ].map((box) => ({ project, ...cast, ...box })))

describe('§11.3c: a card\'s drawn size is a named class, and the same class everywhere', () => {
  it('every drawn width is a NAMED class — never a size fitted to the box or to the neighbours', () => {
    const casts = [
      { leads: 1, workers: 0, idles: 0, needs: 0 }, { leads: 1, workers: 2, idles: 0, needs: 0 },
      { leads: 4, workers: 0, idles: 0, needs: 0 }, { leads: 1, workers: 0, idles: 6, needs: 0 },
      { leads: 0, workers: 1, idles: 0, needs: 0 }, { leads: 0, workers: 1, idles: 6, needs: 0 },
      { leads: 1, workers: 1, idles: 1, needs: 1 }, { leads: 2, workers: 2, idles: 2, needs: 2 },
    ]
    const seen: string[] = []
    for (const cast of casts) for (const spec of VARIANTS(cast)) for (const [stop, zoom, label] of STOPS) {
      const allowed = stop === STOP_NEAR ? NEAR_NAMED : NAMED
      for (const [kind, widths] of drawnWidths(spec, stop, zoom))
        for (const w of widths) {
          if (!allowed.has(w)) seen.push(`${label} ${kind} in ${spec.project} ${spec.w}×${spec.h} detail ${spec.detail} (${JSON.stringify(cast)}): ${w} px is not a named class`)
        }
    }
    expect(seen.slice(0, 12)).toEqual([])
  })

  it('same (role, state) → the SAME width across two projects, a wide and a narrow group, 1 and 6 members', () => {
    // Roomy boxes only: a box too small for a class compresses on the named ladder, which is Q2's decided behaviour and
    // is covered by the test above. What must never happen is a DIFFERENT size for the same inputs where both fit.
    // "Roomy" is per stop: a class is screen px, so the world room it needs grows as you zoom out. A 1400×1200 world
    // box holds every class at Mid; at Far the same classes need 1 / 0.2 of that, so the box is scaled with the stop.
    const roomy = (k: number): Spec[] => ['alpha', 'beta'].flatMap((project) => [
      { project, leads: 1, workers: 1, idles: 1, needs: 1, w: 1400 * k, h: 1200 * k, detail: 0 },
      { project, leads: 1, workers: 1, idles: 1, needs: 1, w: 1400 * k, h: 1200 * k, detail: 32 },
      { project, leads: 1, workers: 1, idles: 6, needs: 1, w: 1400 * k, h: 1400 * k, detail: 0 },
      { project, leads: 1, workers: 1, idles: 1, needs: 1, w: 1000 * k, h: 1400 * k, detail: 0 },
    ])
    for (const [stop, zoom, label] of STOPS.filter(([s]) => s !== STOP_NEAR)) {
      const roomyAt = roomy(0.45 / HOME_LOD.packZoom[stop])
      const byKind = new Map<Kind, Set<number>>()
      for (const spec of roomyAt) for (const [kind, widths] of drawnWidths(spec, stop, zoom))
        byKind.set(kind, new Set([...(byKind.get(kind) ?? []), ...widths]))
      for (const [kind, widths] of byKind) expect([...widths], `${label} ${kind}`).toHaveLength(1)
      expect([...byKind.get('needs')!][0], `${label} needs-you`).toBe(CARD_CLASSES['needs-you'].w)
      expect([...byKind.get('work')!][0], `${label} working`).toBe(CARD_CLASSES.working.w)
      expect([...byKind.get('lead')!][0], `${label} lead`).toBe(CARD_CLASSES.lead.w)
    }
  })

  it('the order never inverts at any stop: needs-you ≥ working ≥ lead(idle) ≥ worker ≥ idle chip', () => {
    for (const [stop, zoom, label] of STOPS.filter(([s]) => s !== STOP_NEAR)) {
      const k = 0.45 / HOME_LOD.packZoom[stop]
      const w = drawnWidths({ project: 'alpha', leads: 1, workers: 1, idles: 1, needs: 1, w: 1400 * k, h: 1200 * k, detail: 0 }, stop, zoom)
      const at = (k: Kind) => w.get(k)![0]
      expect(at('needs'), `${label}: needs-you ≥ working`).toBeGreaterThanOrEqual(at('work'))
      expect(at('work'), `${label}: working ≥ lead(idle)`).toBeGreaterThanOrEqual(at('lead'))
      expect(at('lead'), `${label}: lead ≥ idle chip`).toBeGreaterThanOrEqual(at('idle'))
      // The founder's screenshot, 20 Sep: a WORKING agent drawn smaller than an IDLE chip.
      expect(at('work'), `${label}: a working agent is never smaller than an idle chip`).toBeGreaterThan(CARD_CLASSES.chip.w)
    }
  })

  it('the inline reserve is not part of the size: a card draws the same width with and without it', () => {
    for (const [stop, zoom, label] of STOPS) {
      const k = 0.45 / HOME_LOD.packZoom[stop]
      const base: Spec = { project: 'alpha', leads: 1, workers: 1, idles: 1, needs: 1, w: 1400 * k, h: 1200 * k, detail: 0 }
      const a = drawnWidths(base, stop, zoom), b = drawnWidths({ ...base, detail: 32 }, stop, zoom)
      for (const kind of ['needs', 'lead', 'work'] as Kind[]) expect(b.get(kind), `${label} ${kind}`).toEqual(a.get(kind))
    }
  })

  it('a card at its class size draws the FULL class width — the name box is never clipped to the box it sits in', () => {
    const named: Record<string, ClassName> = { needs: 'needs-you', work: 'working', lead: 'lead' }
    const w = drawnWidths({ project: 'alpha', leads: 1, workers: 1, idles: 1, needs: 1, w: 1400, h: 1200, detail: 0 }, STOP_MID, 0.5)
    for (const [kind, cls] of Object.entries(named)) expect(w.get(kind as Kind)![0], kind).toBe(CARD_CLASSES[cls].w)
  })
})
