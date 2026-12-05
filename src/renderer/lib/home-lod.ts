/**
 * Home semantic zoom: level of detail by zoom and relevance (GUIDELINES §3.2b,
 * §3.6, §11; BRIEF Addenda 4, 5, 8). Pure and deterministic — no DOM, no React,
 * never writes the saved layout. The renderer asks three questions of it:
 *
 *   - which stop are we at?            stopFor(z, prev) with hysteresis
 *   - how big is text on screen?        titlePx / labelPx / cardTextPx
 *   - where and as what is each member? packGroup(group, stop) — a VIEW-ONLY
 *     in-group arrangement; the group's saved rect never changes
 *
 * Map-label model: capitals stay big, villages disappear. Relevant agents keep
 * (or grow to) a readable screen size as the world shrinks; the rest step down
 * card → chip → sliver → dot → folded into a count glyph, but every member stays drawn and
 * hover-revealable (no "+N more", ever).
 */

import { CARD_CLASSES as CC, PACK_ZOOM, ladder as classLadder, type CardClass, type ClassName } from './card-class'

/** GUIDELINES §11.7 — the source of truth. Change the guidelines first.
 *  The card, chip, micro, sliver and dot SIZES are not literals here any more: §11.3c's class table (`card-class.ts`)
 *  owns them, and this object reads them, so there is exactly one place that decides how big a card is drawn. */
export const HOME_LOD = {
  stops: [
    { name: 'Near', min: 0.8 },
    { name: 'Mid', min: 0.45 },
    { name: 'Far', min: 0.2 },
    { name: 'Overview', min: 0 },
  ],
  /** GAPS 19/20: ±10 % zoom hysteresis on every band switch. */
  hysteresis: 0.1,
  packZoom: PACK_ZOOM,
  relevance: {
    needs: 1, workingLead: 0.9, working: 0.85, lead: 0.7,
    touchedMax: 0.55, touchedHalfLifeMin: 1440,
    recentMax: 0.4, recentHalfLifeMin: 360,
    idle: 0.15, archived: 0, keepVisibleFloor: 0.7,
  },
  prominentMin: 0.7,
  labelsPerProject: 3,
  px: {
    midCard: { w: CC.worker.w, h: CC.worker.h, gap: CC.worker.gap },
    /** Founder (C refinement, 15 Sep; 17 Sep "PMs still need to look much bigger", GAPS 12): a lead's card is a size
     *  class of its own — ≥ 1.6× the area of a working card (208×80 / 160×63 = 1.65) and ≥ 2.5× an idle chip. */
    midLeadCard: { w: CC.lead.w, h: CC.lead.h, gap: CC.lead.gap },
    midChip: { w: CC.chip.w, h: CC.chip.h, gap: CC.chip.gap },
    farLabel: { h: 30, gap: 4 },
    farDotBig: { d: 18, gap: 10 },
    farDot: { d: 8, gap: 7 },
    headerMid: 22,
    headerFar: 34,
  },
  title: { base: 14, group: 11, groupScaleMax: 2.6, max: 40, hideBelow: 13, countsMin: 16 },
  label: { base: 13, expA: -0.4, min: 14, max: 24 },
  cardText: { title: [11, 13, 16], secondary: [10, 11, 13] },
  morph: { ms: 260, ease: [0.2, 0.8, 0.2, 1], staggerMs: 30, staggerCapMs: 300 },
  ambient: { breatheMs: 3000, flowMs: 1600, maxFlowEdges: 20, rippleMs: 700, needsRippleEveryMs: 8000, needsRippleTimes: 3, countTickMs: 300 },
  compress: {
    microChip: { w: CC.micro.w, h: CC.micro.h, gap: CC.micro.gap },
    sliver: { d: CC.sliver.w, step: 8, maxRow: 12 },
    dot: { d: CC.dot.w, gap: CC.dot.gap, minGap: 1 },
    heap: { offset: 2 },
    overviewDotOpacity: 0.35,
  },
  resizeCompress: { stepPx: { card: [160, 44], compact: [120, 30], microChip: [72, 20], sliver: 16 }, relevanceThresholdScale: 0.3 },
  reveal: { delayMs: 80, springMs: 180, settleMs: 150, fanRadiusPx: 48, fanSpreadPx: 14, fanMaxScale: 1.8 },
  /** In-group geometry of a saved group (world units), as the layout engine draws it. */
  group: { headerBand: 40, pad: 16, bottomInset: 4 },
  /** Founder far-state feedback (15 Sep, far-state-founder-1920.png): constraints any Far variant must meet. */
  farPolish: {
    /** More idle members than this in one group at Far/Overview collapse to one count glyph, not a dot field. */
    massAbove: 12,
    /** Dots, slivers and count glyphs sit on this screen-px grid, measured from the group's content origin. */
    gridPx: 8,
    /** The count glyph (screen px). */
    mass: { w: 32, h: 20 },
    /** Collision padding between overlay items (screen px). */
    pad: 3,
  },
} as const

/** Far/Overview visual style. The founder is choosing between Far variants (15 Sep, the agent), so the
 *  approved-mock look ('mock': labels, group chips, region tint) is opt-in; 'neutral' keeps every stop on
 *  the Mid ladder (cards → chips → slivers → dots) packed at the stop's own zoom. Thresholds and
 *  hysteresis are the same either way. */
export type LodFarStyle = 'neutral' | 'mock'
export const LOD_FAR_STYLE_DEFAULT: LodFarStyle = 'neutral'

export type LodStop = 0 | 1 | 2 | 3
export const STOP_NEAR: LodStop = 0
export const STOP_MID: LodStop = 1
export const STOP_FAR: LodStop = 2
export const STOP_OVERVIEW: LodStop = 3

const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v))

// ── relevance (§11.1) ─────────────────────────────────────────────────────────

export type LodWork = 'needs-you' | 'failed' | 'working' | 'starting' | 'idle' | 'archived' | 'unknown'

export interface LodAgentSignals {
  work: LodWork
  /** Lead group member or run coordinator. */
  lead?: boolean
  /** Wall-clock ms the founder last touched the agent (input, selection, messages). */
  touchedAt?: number
  /** Wall-clock ms the agent last did something. */
  activeAt?: number
  keepVisible?: boolean
}

const decay = (max: number, ageMs: number, halfLifeMin: number) =>
  ageMs < 0 ? max : max * Math.pow(0.5, ageMs / (halfLifeMin * 60_000))

/** One score for tiers, sidebar order and Far labels: the max of the signals that apply. */
export function relevance(a: LodAgentSignals, now: number): number {
  const R = HOME_LOD.relevance
  if (a.work === 'archived') return R.archived
  let r: number = R.idle
  if (a.work === 'needs-you' || a.work === 'failed') r = R.needs
  else if (a.work === 'working') r = a.lead ? R.workingLead : R.working
  if (a.lead) r = Math.max(r, R.lead)
  if (a.touchedAt != null) r = Math.max(r, decay(R.touchedMax, now - a.touchedAt, R.touchedHalfLifeMin))
  if (a.work === 'starting') r = Math.max(r, R.recentMax)
  else if (a.activeAt != null) r = Math.max(r, decay(R.recentMax, now - a.activeAt, R.recentHalfLifeMin))
  if (a.keepVisible) r = Math.max(r, R.keepVisibleFloor)
  return r
}

// ── stops (§11.2) ─────────────────────────────────────────────────────────────

/** The stop for zoom `z`. With `prev` (the current stop), a boundary is only
 *  crossed ±hysteresis past it, so a slow zoom never flickers. Without `prev`
 *  the plain thresholds decide. */
export function stopFor(z: number, prev?: LodStop): LodStop {
  const S = HOME_LOD.stops, H = HOME_LOD.hysteresis
  if (prev === undefined) return (S.findIndex((s) => z >= s.min) as LodStop)
  let i: number = prev
  while (i > 0 && z > S[i - 1].min * (1 + H)) i--
  while (i < 3 && z < S[i].min * (1 - H)) i++
  return i as LodStop
}

// ── screen-size laws (§11.3), screen px ──────────────────────────────────────

/** GAPS 18 (founder 18 Sep, 163: "text size for project is too large in this mode and group titles too small"): one
 *  title system. A group title is 11 px on screen at any zoom ≤ 1 (screen-constant floor) and grows with the camera
 *  above 1; a project title is exactly `TITLE_RATIO` × the group title at every zoom (1.5 → 16.5 px at Far/Mid/Near).
 *  The old law (14·z^-0.75, 34 px at Far while groups were 3 px) is gone. */
export const TITLE_RATIO = 1.5
/** A group header's world scale: screen-constant (1/z) below zoom 1, capped so the title still fits its 34-world strip
 *  (`groupScaleMax`, from z ≈ 0.38 down the title shrinks with the camera), 1 above. */
export const groupTitleScale = (z: number) => Math.min(HOME_LOD.title.groupScaleMax, Math.max(1, 1 / z))
export const groupTitlePx = (z: number) => HOME_LOD.title.group * groupTitleScale(z) * z
export const titlePx = (z: number) => Math.min(HOME_LOD.title.max, TITLE_RATIO * groupTitlePx(z))
/** A group header row scales with `groupTitleScale`, but never past the scale at which the whole row — chevron, glyph,
 *  the WHOLE name and its count items — still fits its strip (GAPS 18 r2: a short name is never cut, in a collapsed
 *  chip or a narrow hugged group). `innerW` world. */
export function collapsedTitleScale(z: number, title: string, innerW: number, countItems: number): number {
  // Measured on the founder layout (title-sweep probe, world per unit of scale): chevron + glyph + grip + gaps ≈ 60, a
  // character ≈ 6.2, a count item ≈ 14.4 → "Backend" with two items ≈ 132. The model reads 145 for it (10 % over), so
  // a fitted row never overflows.
  const need = 64 + Math.max(1, title.replace(/\s+/g, ' ').trim().length) * 7 + countItems * 16
  return Math.max(1, Math.min(groupTitleScale(z), innerW / need))
}
export const labelPx = (z: number, r: number) => {
  const L = HOME_LOD.label
  return clamp(L.min, L.base * Math.pow(z, L.expA * (0.6 + 0.4 * r)), L.max)
}
export const cardTextPx = (z: number) => {
  const [tMin, tBase, tMax] = HOME_LOD.cardText.title, [sMin, sBase, sMax] = HOME_LOD.cardText.secondary
  return { title: clamp(tMin, tBase * z, tMax), secondary: clamp(sMin, sBase * z, sMax) }
}
/** Scale for a project header drawn in WORLD units at zoom z so that it reads titlePx(z) on screen
 *  (§11.3, Addendum 5: "project text bigger and bigger" as you zoom out). */
export const titleScale = (z: number) => titlePx(z) / (14 * z)
/** World height of a project header box at `scale`: 32 at rest, then a tight line (§11.3 title grows up
 *  into the gap above the region, keeping its bottom edge 10 world below the region top). */
export const TITLE_BOX_REST = 32
export const TITLE_LINE = 22
export const titleBoxWorld = (scale: number) => Math.max(TITLE_BOX_REST, TITLE_LINE * scale)
/** The header scale a project can actually take without overlapping anything (hard rule): the §11.3
 *  law, capped by the free gap above the region (the box hangs 22 world above the region top at rest
 *  and may grow up by `gapAbove` more) and by the §11.7 width cap `(project.w + 180) · z` for its
 *  title text (~0.62 em per character at 14 px). Never below 1 — a project stacked right under another
 *  cannot take the law without overlapping it, and the rule wins (see REPORT). */
export function titleScaleFor(z: number, opts: { gapAbove: number; projectW: number; titleChars: number; counts?: boolean }): number {
  const law = titleScale(z)
  const byGap = (22 + Math.max(0, opts.gapAbove)) / TITLE_LINE
  // Title text at 14 px is ~0.62 em per character, plus the icon slot and (when shown) the counts; the
  // whole line must fit the header box's width, so the name is never cut mid-word (founder far feedback).
  const textWorld = Math.max(1, opts.titleChars) * 14 * 0.62 + 28 + (opts.counts ? 70 : 0)
  const byWidth = opts.projectW / textWorld
  return Math.max(1, Math.min(law, byGap, byWidth))
}
/** Mid chip scale of a 120×24 chip. */
export const chipScale = (z: number) => clamp(0.72, 1.25 * z, 1)

// ── in-group pack (§11.3b, §3.6) ─────────────────────────────────────────────

export type LodRep = 'card' | 'chip' | 'micro' | 'sliver' | 'dotbig' | 'dot' | 'label' | 'mass'

export interface LodMember {
  id: string
  /** Saved slot centre (world). */
  x: number
  y: number
  r: number
  lead?: boolean
  /** hr-live-2 §6: a working member is drawn one LOD up (the lead card size at Mid/Far), so working is bigger than idle. */
  working?: boolean
  /** L2 cad-lod-anchor: the member's saved card box (world), centred on x/y (squeezed when its group is). */
  w?: number
  h?: number
}
export interface LodGroup {
  key: string
  projectKey: string
  /** Saved group rect (world). */
  x: number
  y: number
  w: number
  h: number
  /** In saved reading order. */
  members: LodMember[]
}
export interface LodPlace {
  x: number
  y: number
  rep: LodRep
  /** Screen px width of a Mid card (the card is drawn at this width). */
  wpx?: number
  /** Label text runs from the place's left edge (x − wPx/2) rather than being centred. */
  left?: boolean
  /** Rendered opacity when not 1 (Overview dots). */
  opacity?: number
  /** Folded into its group's idle count glyph: every massed member shares the anchor member's place. */
  mass?: { anchor: string; count: number }
  /** Placed off the container grid: the group had no room for a grid-aligned row (fallbacks only). */
  offGrid?: boolean
  /** Near only (L2): the screen width this card had at Mid. A card is held at that width until its natural size catches up,
   *  so zooming in never makes an emphasised card smaller (founder, 17 Sep: "the main lead agent shrinks"). */
  hold?: number
  /** Screen px size of a chip, sliver or dot as packed (a ladder step can be smaller than the rep's default). */
  wPx?: number
  hPx?: number
  /** §11.3c: the NAMED class this place is drawn at (`card-class.ts`). Every drawn size is one of these. */
  cls?: ClassName
  /** The classes this member may step down to, in order, starting with the one it is at. `lod-fit` steps along it
   *  instead of scaling a card to fit its neighbours — a card is never a fraction of a class. */
  steps?: ClassName[]
}

/** Up to `labelsPerProject` main agents per project: relevance ≥ prominentMin, highest first,
 *  ties to the lead, then saved order. Needs-you scores 1, so it always takes a slot. */
export function winners(members: LodMember[]): Set<string> {
  return new Set(members
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.r >= HOME_LOD.prominentMin)
    .sort((a, b) => b.m.r - a.m.r || Number(!!b.m.lead) - Number(!!a.m.lead) || a.i - b.i)
    .slice(0, HOME_LOD.labelsPerProject)
    .map(({ m }) => m.id))
}

type Step = [rep: LodRep, w: number, h: number, gap: number, cls?: ClassName]

/** A view-only arrangement of a group's members for a stop. The saved rect is the
 *  hard bound (labels at Far/Overview excepted: they may overhang the faded box).
 *  Every member gets a place. Near returns the saved slots, so a round trip is exact. */
/** World y below which a group's members may sit at a stop: the header strip HomeActivityMap draws
 *  (40 world), or the Mid header px; with the mock Far chip, the chip's height capped at 30 % of the
 *  group (the mock's own rule — a chip taller than a one-row group is a C′ question, see REPORT). */
export function headerBottomWorld(g: Pick<LodGroup, 'y' | 'h'>, stop: LodStop, farStyle: LodFarStyle = LOD_FAR_STYLE_DEFAULT): number {
  const zr = HOME_LOD.packZoom[stop], G = HOME_LOD.group, px = HOME_LOD.px
  if (stop === STOP_NEAR || (stop >= STOP_FAR && farStyle === 'neutral')) return g.y + G.headerBand
  if (stop === STOP_MID) return g.y + Math.max(G.headerBand, px.headerMid / zr)
  return g.y + Math.max(G.headerBand, Math.min(px.headerFar / zr, g.h * 0.3))
}

/** The drawn placement: the pack's representation and size for every member, drawn at the member's own anchor on the Mid
 *  ladder (L2 cad-lod-anchor); the mock Far/Overview style keeps its packed positions. */
export function packGroup(g: LodGroup, stop: LodStop, projectWinners: Set<string> = new Set(), farStyle: LodFarStyle = LOD_FAR_STYLE_DEFAULT): Map<string, LodPlace> {
  // L2-names (17 Sep): the pack places and sizes every member (no overlaps by construction). Drawing each member at its
  // own anchor (paint = hit = marquee) ships with L2 r2 together with the free-space fit that keeps it overlap-free.
  return packSlots(g, stop, projectWinners, farStyle)
}

/** §11.3c replaced `fittedCard`. It used to look for the largest lead-SHAPED card that fitted N of them in the group's
 *  box, which made a lead's size a function of its group's width, its height and how many siblings it had — the founder's
 *  "why is the HormesisWorkspace lead so much smaller than the BirdBite one?" (21 Sep). It was not even monotonic in the
 *  member count (in a 900×200 box three leads got 128 px each and four got the full card). A band now steps to the next
 *  NAMED class instead; the container is what adapts.
 */

/** GAPS 12, across a project's groups: no non-lead rep is drawn larger than the project's smallest lead card ÷ ratio (by
 *  area, about its own pack point). Applied to a stop's places after every group is packed; projects without a lead card
 *  are untouched. Pure on the places (screen px sizes). */
export function capProjectBelowLeads(places: Map<string, LodPlace>, groups: readonly LodGroup[], ratio = 1.6): void {
  const leadArea = new Map<string, number>()
  for (const g of groups) for (const m of g.members) if (m.lead) { const p = places.get(m.id); if (p?.rep === 'card' && p.wpx && p.hPx) leadArea.set(g.projectKey, Math.min(leadArea.get(g.projectKey) ?? Infinity, p.wpx * p.hPx)) }
  for (const g of groups) {
    const cap = leadArea.get(g.projectKey); if (!cap) continue
    for (const m of g.members) {
      if (m.lead) continue
      const p = places.get(m.id); if (!p || p.mass) continue
      const w = p.rep === 'card' ? p.wpx : p.wPx, h = p.hPx
      if (!w || !h || w * h * ratio <= cap + 1e-6) continue
      const k = Math.sqrt(cap / ratio / (w * h))
      places.set(m.id, { ...p, ...(p.rep === 'card' ? { wpx: w * k } : {}), wPx: (p.wPx ?? w) * k, hPx: h * k })
    }
  }
}

/** The in-group pack as sized slots (the representation, size and the slot the pack found room in). */
export function packSlots(g: LodGroup, stop: LodStop, projectWinners: Set<string> = new Set(), farStyle: LodFarStyle = LOD_FAR_STYLE_DEFAULT): Map<string, LodPlace> {
  const out = new Map<string, LodPlace>()
  if (stop === STOP_NEAR) {
    for (const m of g.members) out.set(m.id, { x: m.x, y: m.y, rep: 'card' })
    return out
  }
  const zr = HOME_LOD.packZoom[stop], px = HOME_LOD.px, C = HOME_LOD.compress, G = HOME_LOD.group
  const L = g.x + G.pad, R = g.x + g.w - G.pad, B = g.y + g.h - G.bottomInset
  const midLadder = stop === STOP_MID || farStyle === 'neutral'
  const labels = !midLadder ? g.members.filter((m) => projectWinners.has(m.id)) : []
  // HARD RULE (founder, 15 Sep, C′ overlap screenshot): zero overlapping rects at every stop. Every
  // member sits below the header band and inside the saved rect; nothing is exempt. The header band
  // is the strip HomeActivityMap draws (40 world) or, with the mock Far chip, that chip's screen height.
  const headerWorld = headerBottomWorld(g, stop, farStyle)
  const pitch = HOME_LOD.farPolish.gridPx / zr
  const snapUp = (v: number) => Math.ceil(v / pitch - 1e-9) * pitch
  let y = headerWorld

  const tryFlow = (list: LodMember[], [rep, w, h, gap]: Step, partial = false, loose = false) => {
    // Small shapes flow on the container grid (founder: "dots are scattered"): steps are whole
    // multiples of the grid pitch, rows start on a grid line, centres fall on half-pitch lines.
    // `loose` (the one-row and fold fallbacks) drops the grid: a group one row tall at Overview
    // holds a dot row only at its natural pitch (the no-overlap rule beats grid alignment there).
    const grid = !loose && (rep === 'dot' || rep === 'dotbig' || rep === 'sliver' || rep === 'mass')
    const stepX = grid ? snapUp(w + gap) : w + gap, stepY = grid ? snapUp(h + gap) : 0
    // A sliver deck steps narrower than its discs: inset the row so the end discs stay inside.
    const rawInset = rep === 'sliver' ? Math.max(0, (C.sliver.d / zr - Math.min(stepX, w + gap)) / 2) : 0
    const inset = grid ? snapUp(rawInset) : rawInset
    const left = L + inset, right = R - inset
    const slotW = grid ? stepX : w
    if (slotW > right - left + 0.5) return null // wider than the group: this step cannot be drawn inside it
    let x = left, yy = grid ? g.y + snapUp(y - g.y) : y, rowH = 0, inRow = 0
    const pos: Array<[LodMember, number, number]> = []
    const maxRow = rep === 'sliver' ? C.sliver.maxRow : Infinity
    for (const m of list) {
      if ((x + slotW > right + 0.5 && x > left) || inRow >= maxRow) { x = left; yy += grid ? stepY : rowH + gap; rowH = 0; inRow = 0 }
      const cy = grid ? yy + stepY / 2 : yy + h / 2
      if (cy + h / 2 > B + 0.5) { if (partial) break; return null }
      pos.push([m, x + slotW / 2, cy])
      x += stepX; rowH = Math.max(rowH, h); inRow++
    }
    return { pos, next: list.length ? yy + (grid ? stepY : rowH + gap) : yy, rep }
  }
  // A sliver's flow step is narrower than its disc (the deck overlaps); report the disc.
  const sizeOf = ([rep, w, h]: Step): Partial<LodPlace> => ({ wPx: rep === 'sliver' ? C.sliver.d : w * zr, hPx: h * zr })
  const commit = (r: NonNullable<ReturnType<typeof tryFlow>>, step: Step, extra: Partial<LodPlace>) => {
    for (const [m, cx, cy] of r.pos) out.set(m.id, { x: cx, y: cy, rep: r.rep, ...sizeOf(step), ...extra, ...(step[4] ? { cls: step[4] } : {}) })
    y = r.next
  }
  // One band down its ladder, lowest relevance first (§11.3b.6): at each step the members that fit — the
  // highest-relevance ones, kept in saved order — take it; the rest step down. False if even the last
  // step doesn't fit below the bands already placed.
  const band = (list: LodMember[], steps: Step[], extra: Partial<LodPlace>, uniform = false): boolean => {
    if (!list.length) return true
    const last = steps[steps.length - 1]
    for (const step of steps) {
      const whole = tryFlow(list, step)
      if (whole) { commit(whole, step, extra); return true }
      if (step === last) return false
      // A uniform band (the leads, GAPS 12) takes one step for all of its members: two big leads and two chips is not
      // "PMs are big"; four fitted cards is.
      if (uniform) continue
      const fits = tryFlow(list, step, true)?.pos.length ?? 0
      if (!fits) continue
      const keep = new Set([...list].sort((a, b) => b.r - a.r).slice(0, fits).map((m) => m.id))
      const placed = tryFlow(list.filter((m) => keep.has(m.id)), step)
      if (!placed) continue
      commit(placed, step, extra)
      list = list.filter((m) => !keep.has(m.id))
    }
    return false
  }
  // The whole group is planned jointly, lowest-relevance band first: when the plan doesn't fit, the
  // last band gives up its top step; once it is at its smallest, the band before it steps down, and so
  // on (idle members shrink before workers, workers before leads). If even all-dots doesn't fit,
  // the tail folds into one count glyph — never a heap, never under the header, never outside the rect.
  type Band = { list: LodMember[]; steps: Step[]; extra?: Partial<LodPlace>; uniform?: boolean }
  const plan = (bands: Band[]) => {
    const demote = bands.map(() => 0)
    const run = () => { out.clear(); y = headerWorld; return bands.every((b, i) => band(b.list, b.steps.slice(Math.min(demote[i], b.steps.length - 1)), b.extra ?? {}, b.uniform)) }
    for (let k = bands.length - 1; k >= 0; ) {
      if (run()) return
      if (demote[k] < bands[k].steps.length - 1) demote[k]++
      else k--
    }
    // Bands each start a row; a group one row tall holds one band. Before folding, try everyone in ONE
    // dot row (12 px slots, 1 px gaps): prominent members as big dots, the rest as small dots.
    out.clear(); y = headerWorld
    const everyone = bands.flatMap((b) => b.list)
    for (const d of [12, C.dot.d]) {
      const oneRow = tryFlow(everyone, ['dotbig', d / zr, d / zr, C.dot.minGap / zr], false, true)
      if (!oneRow) continue
      for (const [m, cx, cy] of oneRow.pos) out.set(m.id, m.r >= HOME_LOD.prominentMin ? { x: cx, y: cy, rep: 'dotbig', wPx: d, hPx: d, offGrid: true } : { x: cx, y: cy, rep: 'dot', wPx: C.dot.d, hPx: C.dot.d, offGrid: true })
      return
    }
    // Fold: the highest-relevance members that fit at their smallest step stay drawn; the tail folds
    // into ONE count glyph (rep 'mass', hover fans it out). Never a heap, never under the header.
    out.clear(); y = headerWorld
    const M = HOME_LOD.farPolish.mass, glyph: Step = ['mass', M.w / zr, M.h / zr, 0]
    const glyphRow = snapUp(M.h / zr)
    const tail: LodMember[] = []
    for (const b of bands) {
      if (!b.list.length) continue
      const last = b.steps[b.steps.length - 1]
      const room = B - y - glyphRow // keep a row for the glyph
      const flowed = room > last[2] ? tryFlow(b.list, last, true, true) : null
      const fits = flowed ? flowed.pos.filter(([, , cy]) => cy + last[2] / 2 <= B - glyphRow + 0.5).length : 0
      const keep = new Set([...b.list].sort((a, c) => c.r - a.r).slice(0, fits).map((m) => m.id))
      const placed = fits ? tryFlow(b.list.filter((m) => keep.has(m.id)), last, false, true) : null
      if (placed) commit(placed, last, { ...(b.extra ?? {}), offGrid: true })
      tail.push(...b.list.filter((m) => !keep.has(m.id)))
    }
    const at = tryFlow([tail[0]], glyph, false, true)
    if (at) commit(at, glyph, { offGrid: true })
    else out.set(tail[0].id, { x: L + M.w / zr / 2, y: Math.min(B - M.h / zr / 2, headerWorld + M.h / zr / 2), rep: 'mass', wPx: M.w, hPx: M.h }) // group shorter than header + glyph: as low as it goes
    const anchor = out.get(tail[0].id)!
    for (const m of tail) out.set(m.id, { ...anchor, rep: 'mass', mass: { anchor: tail[0].id, count: tail.length } })
  }
  const dots = (rep: LodRep, d: number, firstGap: number): Step[] =>
    [firstGap, C.dot.gap, C.dot.minGap].map((gap) => [rep, d / zr, d / zr, gap / zr, rep === 'dot' ? 'dot' : undefined] as Step)

  // Idle mass (founder far feedback): past `massAbove` idle members, a Far/Overview group shows one
  // count glyph for them instead of a dot field. Every massed member still has a place (the glyph's)
  // and is reachable through its hover fan-out.
  const idleMass = stop >= STOP_FAR ? g.members.filter((m) => m.r < HOME_LOD.relevance.recentMax && !projectWinners.has(m.id)) : []
  const massed = idleMass.length > HOME_LOD.farPolish.massAbove ? new Set(idleMass.map((m) => m.id)) : new Set<string>()
  const massBand: Band[] = massed.size ? [{ list: [idleMass[0]], steps: [['mass', HOME_LOD.farPolish.mass.w / zr, HOME_LOD.farPolish.mass.h / zr, 0]] }] : []
  const finishMass = () => {
    if (!massed.size) return
    const at = out.get(idleMass[0].id)!
    for (const m of idleMass) out.set(m.id, { ...at, rep: 'mass', mass: { anchor: idleMass[0].id, count: idleMass.length } })
  }

  if (midLadder) {
    // §11.3c (founder, 21 Sep — "proper rules for this stuff"): every step a band can take is a NAMED class from
    // `card-class.ts`, and the band's ladder is `ladder(role, work, prominent)`. The packer no longer invents a size:
    // it either draws the class or steps to the next named one, so a card's drawn size never depends on its group's
    // width or height, on how many siblings it has, or on which project it is in.
    const repOf = (c: CardClass): LodRep => (c.card ? 'card' : (c.name as LodRep))
    const stepOf = (c: CardClass): Step => [repOf(c), c.w / zr, c.h / zr, c.gap / zr, c.name]
    const names = (l: CardClass[]) => l.map((c) => c.name)
    // Bands, most important first. Drawing order is importance order, and `plan` demotes the LAST band first, so the
    // quiet half of the group steps down before the busy half (Q1: relevance decides who steps down first).
    const needsYou = g.members.filter((m) => m.r >= HOME_LOD.relevance.needs)
    const busy = g.members.filter((m) => m.r >= HOME_LOD.prominentMin && m.r < HOME_LOD.relevance.needs && (m.lead || m.working))
    const working = busy.filter((m) => m.working)
    const leadIdle = busy.filter((m) => !m.working)
    const prominent = g.members.filter((m) => m.r >= HOME_LOD.prominentMin && m.r < HOME_LOD.relevance.needs && !m.lead && !m.working)
    const rest = g.members.filter((m) => m.r < HOME_LOD.prominentMin && !massed.has(m.id))
    // A needs-you or working card and a lead are NAMED all the way down (founder, 16 Sep: "leads must never be
    // anonymous rings"); only an ordinary idle worker falls to the sliver and the dot.
    const needsL = classLadder('worker', 'needs-you'), workL = classLadder('worker', 'working')
    const leadL = classLadder('lead', 'idle')
    // A prominent member is prominent by RELEVANCE (recently touched, recently active); it is not a coordinator, and the
    // map carries no coordinator signal of its own yet, so it takes the worker card exactly as it does today. The
    // `coordinator` class is in the table because the founder's order names it; the packer will use it when the role
    // lands, and until then nothing silently grows.
    const promL = classLadder('worker', 'idle')
    const restL = classLadder('worker', 'idle', false)
    plan([
      { list: needsYou, steps: needsL.map(stepOf), extra: { steps: names(needsL) }, uniform: true },
      { list: working, steps: workL.map(stepOf), extra: { steps: names(workL) }, uniform: true },
      { list: leadIdle, steps: leadL.map(stepOf), extra: { steps: names(leadL) }, uniform: true },
      { list: prominent, steps: promL.map(stepOf), extra: { steps: names(promL) } },
      // The dot step keeps its three gap fallbacks (7 / 4 / 1 px): the same named class, packed tighter, is how a
      // full group still draws every member rather than folding one away.
      { list: rest, steps: [...restL.slice(0, -1).map(stepOf), ...dots('dot', C.dot.d, px.farDot.gap)], extra: { steps: names(restL) } },
      ...massBand,
    ])
    for (const m of [...needsYou, ...busy, ...prominent]) { const p = out.get(m.id)!; if (p.rep === 'card') p.wpx = p.wPx }
    finishMass()
    return out
  }

  // Far / Overview (mock style): the project's label winners first, then dots.
  const labelW = Math.min((px.farLabel.h * 9) / zr, R - L) // ~9 em of label text
  const opacity = stop === STOP_OVERVIEW ? { opacity: C.overviewDotOpacity } : {}
  const others = g.members.filter((m) => !projectWinners.has(m.id))
  const small = others.filter((m) => m.r < HOME_LOD.prominentMin && !massed.has(m.id))
  plan([
    { list: labels, steps: [['label', labelW, px.farLabel.h / zr, px.farLabel.gap / zr], ['dotbig', px.farDotBig.d / zr, px.farDotBig.d / zr, px.farDotBig.gap / zr], ...dots('dotbig', 12, px.farDotBig.gap)] },
    { list: others.filter((m) => m.r >= HOME_LOD.prominentMin), steps: [['dotbig', px.farDotBig.d / zr, px.farDotBig.d / zr, px.farDotBig.gap / zr], ...dots('dotbig', 12, px.farDotBig.gap)], extra: opacity },
    // Recently active before idle within the small dots, saved order otherwise.
    { list: [...small.filter((m) => m.r >= HOME_LOD.relevance.recentMax), ...small.filter((m) => m.r < HOME_LOD.relevance.recentMax)], steps: dots('dot', C.dot.d, px.farDot.gap), extra: opacity },
    ...massBand,
  ])
  for (const m of labels) { const p = out.get(m.id)!; if (p.rep === 'label') p.left = true }
  finishMass()
  return out
}

/** Screen-px size of a place's shape at zoom `z` (for hit areas, glows, declutter). */
export function repSizePx(p: LodPlace, stop: LodStop, z: number): { w: number; h: number } {
  const px = HOME_LOD.px, C = HOME_LOD.compress
  if (p.wPx !== undefined && p.hPx !== undefined) return { w: p.wPx, h: p.hPx }
  switch (p.rep) {
    case 'card': return stop === STOP_NEAR ? { w: 224 * z, h: 88 * z } : { w: p.wpx ?? px.midCard.w, h: px.midCard.h }
    case 'chip': return { w: px.midChip.w, h: px.midChip.h }
    case 'micro': return { w: C.microChip.w, h: C.microChip.h }
    case 'sliver': return { w: C.sliver.d, h: C.sliver.d }
    case 'dotbig': return { w: px.farDotBig.d, h: px.farDotBig.d }
    case 'dot': return { w: C.dot.d, h: C.dot.d }
    case 'label': return { w: p.wPx ?? px.farLabel.h * 9, h: px.farLabel.h }
    case 'mass': return { w: HOME_LOD.farPolish.mass.w, h: HOME_LOD.farPolish.mass.h }
  }
}

// ── declutter (§11.3) ────────────────────────────────────────────────────────

export interface LodLabelBox { id: string; x: number; y: number; w: number; h: number }

/** Greedy placement in the given priority order (project titles, then main-agent labels,
 *  then group chips). A box that would overlap one already kept is demoted — never moved. */
export function declutter(boxes: LodLabelBox[], pad = 4): Set<string> {
  const kept: LodLabelBox[] = []
  const out = new Set<string>()
  for (const b of boxes) {
    if (kept.some((o) => b.x < o.x + o.w + pad && b.x + b.w + pad > o.x && b.y < o.y + o.h + pad && b.y + b.h + pad > o.y)) continue
    kept.push(b)
    out.add(b.id)
  }
  return out
}

/** A project title that is never dropped (founder, 16 Sep live 150: "workspace one is missing title") and never
 *  abbreviated (founder, 17 Sep: "I don't like shrinking project names to initials"): always the FULL name, at the
 *  largest scale the strip allows for it — so it keeps growing as you zoom out (§11.3 "alive") until the header's
 *  width or the gap above stops it, never below 1. If even scale 1 can't hold it, the header truncates the END with
 *  an ellipsis (CSS) and the full name is on hover (GUIDELINES §18 names). Returns the scale and the text to draw. */
export function titleFit(z: number, opts: { gapAbove: number; headerW: number; title: string; shortName?: string | null; counts?: boolean }): { scale: number; text: string } {
  const room = Math.max(1, Math.min(titleScale(z), (22 + Math.max(0, opts.gapAbove)) / TITLE_LINE))
  const fixed = 28 + (opts.counts ? 70 : 0)
  const full = opts.title.replace(/\s+/g, ' ').trim()
  const perChar = 14 * 0.62
  const whole = opts.headerW / (Math.max(1, full.length) * perChar + fixed)
  // GAPS 18: fit before truncate. The title takes the law's size only while the whole name fits; a long name shrinks
  // all the way down to 1.0 before its end is cut, and a cut never leaves fewer than `TITLE_MIN_CHARS` characters.
  if (whole >= 1) return { scale: Math.min(room, whole), text: full }
  const fit = Math.max(TITLE_MIN_CHARS, Math.floor((opts.headerW - fixed) / perChar))
  return { scale: 1, text: ellipsize(full, fit + 1) } // `fit` name characters, then the ellipsis
}
/** The fewest characters of a project name a header may show (GAPS 18: never "Ho…"). */
export const TITLE_MIN_CHARS = 12

/** A container name that doesn't fit `maxChars`: the full name cut at the END with an ellipsis — never initials, never
 *  a word-skipping short form (GUIDELINES §18 names). Callers put the full name on hover. */
export function ellipsize(title: string, maxChars: number): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

// ── far-state polish (founder far feedback, 15 Sep) ──────────────────────────

export interface LodBox { x: number; y: number; w: number; h: number }
export interface LodOverlayItem {
  id: string
  kind: 'title' | 'label' | 'badge' | 'halo' | 'chip' | 'mass'
  /** Higher places first. */
  priority: number
  /** Candidate boxes in preference order (screen px): fixed badge slots, or a halo at shrinking radii. */
  slots: LodBox[]
  /** The container the item must stay inside (badges never sit outside their container's edge). */
  within?: LodBox
}

const overlaps = (a: LodBox, b: LodBox, pad: number) =>
  a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y
const contains = (outer: LodBox, inner: LodBox) =>
  inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 && inner.x + inner.w <= outer.x + outer.w + 0.01 && inner.y + inner.h <= outer.y + outer.h + 0.01

/** One collision pass over everything drawn on top at Far: titles, labels, badges, halos, chips. Items
 *  are placed by priority into their first slot that is inside `within` and clear of every placed box;
 *  an item with no such slot is demoted (null) — never moved to an unlisted position. */
export function collisionPass(items: LodOverlayItem[], pad: number = HOME_LOD.farPolish.pad): Map<string, LodBox | null> {
  const placed: LodBox[] = []
  const out = new Map<string, LodBox | null>()
  for (const item of [...items].sort((a, b) => b.priority - a.priority)) {
    const slot = item.slots.find((s) => (!item.within || contains(item.within, s)) && !placed.some((p) => overlaps(p, s, pad)))
    out.set(item.id, slot ?? null)
    if (slot) placed.push(slot)
  }
  return out
}

/** Fixed badge slots for an owner box (screen px), in order: beside the owner's end (after a label's
 *  text), above its top-right corner, below its bottom-right corner, before its start. None of them
 *  sits on the owner itself — the founder's "hourglass over Hormesis Work…" — and the collision pass
 *  takes the first that is clear and inside the container. */
export function badgeSlots(owner: LodBox, badge: { w: number; h: number }, gap = HOME_LOD.farPolish.pad + 1): LodBox[] {
  const { x, y, w, h } = owner
  return [
    { x: x + w + gap, y: y + (h - badge.h) / 2, ...badge },
    { x: x + w - badge.w, y: y - badge.h - gap, ...badge },
    { x: x + w - badge.w, y: y + h + gap, ...badge },
    { x: x - badge.w - gap, y: y + (h - badge.h) / 2, ...badge },
  ]
}

/** A halo's candidate boxes around a centre, largest first, down to none — the pass keeps the largest clear one. */
export function haloSlots(cx: number, cy: number, radius: number, steps = 4): LodBox[] {
  return Array.from({ length: steps }, (_, i) => radius * (1 - i / steps)).map((r) => ({ x: cx - r, y: cy - r, w: 2 * r, h: 2 * r }))
}

/** A name that fits `maxChars` without a mid-word cut (founder: "Launch: lice…", "Hormesis Work…").
 *  Prefers the whole name, then a given short name or role, then whole leading words (+ a short
 *  trailing role word like "PM"), then initials. Never an ellipsis. */
export function farName(title: string, maxChars: number, short?: string | null): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  const alt = short?.replace(/\s+/g, ' ').trim()
  if (alt && alt.length <= maxChars) return alt
  const words = clean.split(' ').map((w) => w.replace(/[:;,.·—-]+$/, '')).filter(Boolean)
  const last = words[words.length - 1]
  const role = words.length > 1 && last.length <= 4 && /^[A-Z0-9]+$/.test(last) ? last : ''
  const body = role ? words.slice(0, -1) : words
  let fit = ''
  for (const w of body) {
    const next = fit ? `${fit} ${w}` : w
    if (next.length + (role ? role.length + 1 : 0) > maxChars) break
    fit = next
  }
  if (fit) return role ? `${fit} ${role}` : fit
  const initials = body.map((w) => w[0]?.toUpperCase() ?? '').join('')
  const withRole = role ? `${initials} ${role}` : initials
  return withRole.length <= maxChars ? withRole : initials.slice(0, maxChars)
}

/** State as an icon, never a word, at Mid and below (founder: "working", "needs approval" still words). */
export type LodStateIcon = 'working' | 'needs-you' | 'failed' | 'starting' | 'idle'
export function stateIcon(work: LodWork): LodStateIcon {
  return work === 'needs-you' || work === 'failed' || work === 'working' || work === 'starting' ? work : 'idle'
}

// ── resize compression step (§3.2b) ──────────────────────────────────────────

export type CompressStep = 'card' | 'compact' | 'microChip' | 'sliver' | 'dot'

/** The step for a member whose saved slot is `slotW`×`slotH` world units, compressed by `k`
 *  and seen at `z`. Relevance keeps important members a step larger at the same k. */
export function compressStep(slotW: number, slotH: number, k: number, z: number, r: number): CompressStep {
  const S = HOME_LOD.resizeCompress.stepPx, f = 1 - HOME_LOD.resizeCompress.relevanceThresholdScale * r
  const w = slotW * k * z, h = slotH * k * z
  if (w >= S.card[0] * f && h >= S.card[1] * f) return 'card'
  if (w >= S.compact[0] * f && h >= S.compact[1] * f) return 'compact'
  if (w >= S.microChip[0] * f && h >= S.microChip[1] * f) return 'microChip'
  if (Math.min(w, h) >= S.sliver * f) return 'sliver'
  return 'dot'
}

// ── motion (§11.4, §3.6, §11.5) ──────────────────────────────────────────────

/** Morph delay for the element ranked `rank` (0 = most relevant) of `n`: 30 ms per relevance decile, capped. */
export function staggerMs(rank: number, n: number, reducedMotion = false): number {
  if (reducedMotion || n <= 0) return 0
  const M = HOME_LOD.morph
  return Math.min(M.staggerCapMs, Math.floor((rank / n) * 10) * M.staggerMs)
}

/** Cubic-bezier ease (§11.4 `cubic-bezier(.2,.8,.2,1)`) for JS-driven tweens and count ticks. */
export function easeOut(k: number): number {
  const [x1, y1, x2, y2] = HOME_LOD.morph.ease
  const t0 = clamp(0, k, 1)
  let t = t0
  for (let i = 0; i < 6; i++) {
    const x = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 - t0
    const dx = 3 * (1 - t) ** 2 * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2)
    if (Math.abs(dx) < 1e-6) break
    t = clamp(0, t - x / dx, 1)
  }
  return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3
}

/** Interruptible tween: the value at `now` of a move that started from `from` at `startedAt`. */
export function tweenPoint(from: { x: number; y: number }, to: { x: number; y: number }, startedAt: number, now: number, ms: number = HOME_LOD.morph.ms) {
  const e = easeOut((now - startedAt) / ms)
  return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, done: now - startedAt >= ms }
}

/** A count ticking to its new value (§11.5), ease-out cubic over countTickMs. */
export function tickCount(from: number, to: number, elapsedMs: number, reducedMotion = false): number {
  if (reducedMotion) return to
  const k = clamp(0, elapsedMs / HOME_LOD.ambient.countTickMs, 1)
  return Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)))
}

/** Dock-style fan-out of a hovered cluster (§3.6): offset and scale for a member `dx` screen px
 *  from the pointer, cosine falloff inside the radius. */
export function revealFan(dx: number): { dx: number; dy: number; scale: number } {
  const V = HOME_LOD.reveal
  if (Math.abs(dx) >= V.fanRadiusPx) return { dx: 0, dy: 0, scale: 1 }
  const k = (1 + Math.cos((Math.PI * dx) / V.fanRadiusPx)) / 2
  return { dx: Math.sign(dx) * k * V.fanSpreadPx, dy: -4 * k, scale: 1 + (V.fanMaxScale - 1) * k }
}

/**
 * §11.3d (founder, 21 Sep — "per-stop layout, no cross-stop reservation"): the world box a group needs AT THIS STOP so
 * that every member draws at its class.
 *
 * Until p2 the box handed to `packSlots` was the SAVED (Near) rect at every stop, and a Mid lead card is 462 world
 * (208 screen ÷ the 0.45 pack zoom) against a 258-world Near card box. One of the two had to give: either the card
 * stepped down inside a box built for a smaller form — the founder's "the busiest thing on the map is the smallest" —
 * or the Near box was padded to hold the Mid card (`LEAD_SLOT`, `place.hold`) and the padding was visible emptiness at
 * Near (BirdBite's project void 22 % → 31 %, past his own 25 % rule). The box is now a function of the stop, so
 * neither stop reserves room for a form it is not drawing.
 *
 * It is measured by running THE PACK ITSELF with no bottom bound, not by a second formula that would then have to be
 * kept in agreement with it: whatever `packSlots` lays out at this stop, hugged. That is what makes "the container
 * adapts to its cards" (rule 3) true by construction rather than by a matching pair of constants.
 *
 * `cols` comes from the ordering and decides only where the trial rows WRAP. The pack's own band flow then decides how
 * many of each form actually fit in a row, so a group the founder arranged 2 wide at Near can read 4 wide at Mid where
 * its idle members are chips. That is deliberate — it is `packSlots` unchanged, and it is what keeps p1's single
 * authority on size — but it means the ordering governs membership and reading order, NOT the row shape of a packed
 * stop. Whether a stop must instead preserve the CELL grid is the one open ruling on p2 (INBOX 11:16, the agent).
 */
/** The narrowest a group box may be drawn: its header strip's own content (`home-traffic` GROUP_HUG_MIN_RIGHT − 16). */
export const GROUP_BOX_MIN_W = 240

export function packBounds(g: LodGroup, stop: LodStop, cols: number, farStyle: LodFarStyle = LOD_FAR_STYLE_DEFAULT): { w: number; h: number } {
  const G = HOME_LOD.group, zr = HOME_LOD.packZoom[stop]
  if (stop === STOP_NEAR) return { w: g.w, h: g.h } // Near IS the reference: the saved rect, hugged by the caller.
  // The widest form any member can be drawn at, so a row of `cols` of them fits and the top ladder step is reachable.
  const classOf = (m: LodMember) => classLadder(m.lead ? 'lead' : 'worker', m.r >= HOME_LOD.relevance.needs ? 'needs-you' : m.working ? 'working' : 'idle')[0]
  const widest = g.members.reduce((c, m) => { const k = classOf(m); return k.w > c.w ? k : c }, CC.dot)
  const n = Math.max(1, cols)
  const w = 2 * G.pad + (n * (widest.w + widest.gap) - widest.gap) / zr
  // No bottom bound: every band takes its FIRST step, so the pack is the classes themselves and the height is what
  // they need. `1e7` rather than Infinity — the flow does arithmetic on it.
  const trial: LodGroup = { ...g, x: 0, y: 0, w, h: 1e7 }
  const places = packSlots(trial, stop, new Set(), farStyle)
  // Hug what was actually laid out, in BOTH axes. The trial width only decides where rows wrap; taking it as the box
  // would re-create the reservation one level up — a group whose widest member is a lead but whose other members are
  // chips would carry `cols × lead` of width that nothing is ever drawn in, which is the void again.
  // Hugging to the widest ROW is a fixed point: every row's content already fits inside it, so packing again in the
  // hugged box wraps identically. (Asserted in `stop-layout.test.ts`.)
  let bottom = headerBottomWorld(trial, stop, farStyle), right = 0
  for (const p of places.values()) {
    bottom = Math.max(bottom, p.y + (p.hPx ?? 0) / zr / 2)
    right = Math.max(right, p.x + ((p.rep === 'card' ? p.wpx : p.wPx) ?? 0) / zr / 2)
  }
  // The floor is the header's own content (`GROUP_HUG_MIN_RIGHT` − 16 in `home-containers`): a box narrower than its
  // header is not a tighter box, it is a clipped title.
  return { w: Math.max(GROUP_BOX_MIN_W, Math.min(w, right + G.pad)), h: bottom + G.bottomInset }
}
