/**
 * GUIDELINES §11.3c — the single owner of how big a card is drawn.
 *
 * Founder, 20–21 Sep (`lead-size-across-projects.png`, and a WORKING agent drawn smaller than an idle chip): size must
 * be a **pure function of (role, work state, zoom stop)** and nothing else — not the group's width, not its height, not
 * how many siblings a card has, not which project it is in, not its saved layout. Two leads in two projects at the same
 * zoom draw the same size.
 *
 * Measured before this module existed (`tmp/next177/card-size-factorial.txt`): a lead drew 198 / 175 / 152 / 133 / 93 px
 * at the same role, state and zoom depending on its group's shape and its neighbours — at 93 px it was smaller than the
 * 102 px idle chip beside it. Four places decided size and none of them knew about the others. This is now the only one:
 * the arranger reserves `worldSlot()`, the packer takes its band steps from `ladder()`, the renderer draws the class.
 *
 * Sizes are SCREEN px, so a class reads the same at every packed stop; the world size is the screen size divided by the
 * stop's pack zoom. Zoom is semantic: a card never scales down, it steps to the next NAMED class in its ladder.
 *
 * SCOPE (21 Sep, the agent): this table owns the stops where the PACKER decides size — Mid, Far, Overview. At Near the
 * card is its saved box (258×104 for a lead, 224×88 otherwise — `contentBox`, already a pure function of the role), so
 * Near is consistent across projects today but does not yet distinguish work state. Making Near state-sized means
 * resizing saved layout boxes, which moves rects; that is an open question for Lena/the founder, not a silent change.
 */
import type { LodStop } from './home-lod'

/** §11.7 pack zooms, by stop (Near / Mid / Far / Overview). Owned here because this module is the LEAF of the sizing
 *  graph: `home-lod` reads its table from here, never the other way round, so there is no import cycle and no second
 *  copy of a card's size anywhere in the tree. */
export const PACK_ZOOM = [1, 0.45, 0.2, 0.1] as const
/** The Mid stop, without importing `home-lod` at runtime (that would close the cycle). */
const MID: LodStop = 1

/** What the card is, structurally. Leadership row / recorded lead evidence → `lead`; a coordinator of a run → `coordinator`. */
export type CardRole = 'lead' | 'coordinator' | 'worker'
/** What the card is doing. The map's own work state (`homeWorkOf`), narrowed to what changes size. */
export type CardWork = 'needs-you' | 'working' | 'idle'

/** The ladder, largest first. The order NEVER inverts: a busy agent is never drawn smaller than an idle one, and a lead
 *  is never drawn smaller than a worker (founder, 21 Sep, DESIGN-card-sizing §2). */
export const CLASS_ORDER = ['needs-you', 'working', 'lead', 'coordinator', 'worker', 'chip', 'micro', 'sliver', 'dot'] as const
export type ClassName = (typeof CLASS_ORDER)[number]

/** A drawn form: screen px, plus whether it is a named CARD (carries rows and a full name) or a small rep. */
export interface CardClass {
  name: ClassName
  /** Screen px at any packed stop. */
  w: number
  h: number
  /** Gap this form keeps from its neighbours, screen px. */
  gap: number
  /** A card carries rows and an untruncated name; the small forms carry an icon row (`farName` shortening applies). */
  card: boolean
}

/**
 * The card classes' heights are their WIDTH at the saved card's own aspect, and deliberately at the TALLEST saved card
 * (the lead's 258×104). The renderer fits the saved card box inside the class box by `min(w-ratio, h-ratio)`; with a
 * flatter class box the HEIGHT ratio bound instead, and the card came out narrower than its class — that is the
 * measured 198 px lead at the 208 px lead class, and, with an inline reserve inside the box, the 152 px and 93 px ones.
 * At this aspect the WIDTH always binds, so a class draws at exactly its class width.
 */
const ASPECT = 104 / 258
// CEIL, not round: a height rounded DOWN makes the height ratio the smaller of the two and the card draws narrower
// than its class again (measured: `working` at 224×90 drew 223.3 px on a 258×104 card). The module's own guard catches it.
const card = (name: ClassName, w: number, gap: number): CardClass => ({ name, w, h: Math.ceil(w * ASPECT), gap, card: true })
const small = (name: ClassName, w: number, h: number, gap: number): CardClass => ({ name, w, h, gap, card: false })

/** `needs-you` and `working` are new: the old table had only the lead card (208) and the worker card (160), so a working
 *  agent shared the worker's size and could be drawn smaller than an idle lead — and, once the packer had shrunk it,
 *  smaller than an idle chip. Nothing here is smaller than the form it replaces: the ladder grew upwards. */
export const CARD_CLASSES: Record<ClassName, CardClass> = {
  'needs-you': card('needs-you', 240, 10),
  working: card('working', 224, 10),
  lead: card('lead', 208, 10), // §11.7's `midLeadCard` width, unchanged; its height now follows ASPECT (80 → 84)
  coordinator: card('coordinator', 180, 9),
  worker: card('worker', 160, 8), // §11.7's `midCard` width, unchanged; its height now follows ASPECT (63 → 65)
  chip: small('chip', 102, 20, 6),
  micro: small('micro', 72, 20, 4),
  sliver: small('sliver', 16, 16, 4),
  dot: small('dot', 8, 8, 4),
}

/** The class a card is drawn at when there is room for it: role and work state only. `stop` is in the signature the
 *  design names (`cardClass(role, work, stop)`) and is accepted so callers read the same at every site; the table is the
 *  same at every PACKED stop by construction — a class is screen px, and that is what "it reads the same at every zoom"
 *  means. What `stop` changes is how much world room a class needs (`worldSlot`), never which class you are. */
export function cardClass(role: CardRole, work: CardWork, _stop: LodStop = MID): CardClass {
  if (work === 'needs-you') return CARD_CLASSES['needs-you']
  if (work === 'working') return CARD_CLASSES.working
  return CARD_CLASSES[role === 'lead' ? 'lead' : role === 'coordinator' ? 'coordinator' : 'worker']
}

/**
 * Q1 (founder, 21 Sep): relevance decides who steps down first. A card that is busy, or a lead, keeps a NAMED form
 * (card → chip → micro) all the way down; only an ordinary idle worker falls to the anonymous sliver and dot. So
 * zooming out turns the quiet half of the map into slivers and dots while the busy half is still readable.
 *
 * `prominent` is the ONE input beyond (role, work) the founder asked for by name — relevance. An ordinary idle worker
 * (below `HOME_LOD.prominentMin`) starts at the chip, as it does today; a prominent one starts at its worker card.
 * It is a property of the AGENT (its own work, how recently you touched it), never of its neighbours or its box.
 */
export function ladder(role: CardRole, work: CardWork, prominent = true, stop: LodStop = MID): CardClass[] {
  const top = cardClass(role, work, stop)
  const named = [CARD_CLASSES.chip, CARD_CLASSES.micro]
  const dedupe = (a: CardClass[]) => a.filter((c, i) => a.findIndex((x) => x.name === c.name) === i)
  if (work !== 'idle') return dedupe([top, CARD_CLASSES.worker, ...named])
  if (role !== 'worker') return dedupe([top, CARD_CLASSES.worker, ...named])
  // An ordinary idle worker: the chip IS its class at a packed stop, and below it the anonymous forms.
  if (!prominent) return [...named, CARD_CLASSES.sliver, CARD_CLASSES.dot]
  return dedupe([top, ...named, CARD_CLASSES.sliver, CARD_CLASSES.dot])
}

/** The class scaled by the card's manual factor (Q3: the override is RELATIVE, so the emphasis rides along when the
 *  agent's state changes class). `1` gives the class default back, identically. Patch 2 stores and edits the factor. */
export const FACTOR_MIN = 0.75
export const FACTOR_MAX = 2.5
export const clampFactor = (f: number | undefined): number =>
  f === undefined || !Number.isFinite(f) ? 1 : Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, f))
export function sized(cls: CardClass, factor: number | undefined = 1): CardClass {
  const f = clampFactor(factor)
  return f === 1 ? cls : { ...cls, w: cls.w * f, h: cls.h * f }
}

/** World units a form needs at `stop`: its screen size over the stop's pack zoom. This is what the tree arranger
 *  reserves per card and what the containers hug — the container adapts to the card, never the reverse. */
export const worldSlot = (cls: CardClass, stop: LodStop = MID, factor = 1) => {
  const zr = PACK_ZOOM[stop], s = sized(cls, factor)
  return { width: Math.ceil(s.w / zr), height: Math.ceil(s.h / zr), gap: Math.ceil(cls.gap / zr) }
}

/**
 * Badges and icons belong to the class too (founder, 21 Sep, `badge-too-big.png`: "this icon is too big for the card").
 * The hourglass badge was clamped to a fixed SCREEN size while the card under it was a small class, so the smaller the
 * card the more the badge dominated — on a chip it was nearly as tall as the chip and overhung its top edge. Same table,
 * same rule: every glyph, badge and icon is sized BY THE CLASS. Covers the state glyph, the human/waits badges, the run
 * glyph, the provider tile and the project icon.
 */
/** A badge never exceeds this fraction of its card's height. */
export const ICON_CAP = 0.4
/** Legibility floors, screen px: below `COUNT_FLOOR` a count cannot be read, so the badge drops to the bare glyph;
 *  below `GLYPH_FLOOR` even the glyph is a smudge and nothing is drawn — the group header still carries the roll-up. */
export const COUNT_FLOOR = 14
export const GLYPH_FLOOR = 8
export interface IconBudget {
  /** Screen px, square. 0 when nothing is drawn. */
  size: number
  /** `count`: the glyph with its number. `glyph`: the bare glyph. `none`: not drawn at this class. */
  show: 'count' | 'glyph' | 'none'
  /**
   * The box the icon occupies, sized to FIT inside the card. It is a size, not a position: `iconViolations()` asserts
   * the box is smaller than the class, and says nothing about where a caller puts it. An icon centred ON a card edge
   * still overhangs by half of it, whatever the budget says — inset the anchor by `size / 2` (Kip G., 21 Sep, the port
   * marks on a card edge: the earlier wording here said "can never overhang", which sent him the wrong way).
   */
  reserve: { w: number; h: number }
}
export function iconBudget(cls: CardClass): IconBudget {
  // Capped by the card's height AND by a quarter of its width, so a wide flat class cannot grow a badge across its name.
  const size = Math.floor(Math.min(cls.h * ICON_CAP, cls.w / 4))
  const show = size >= COUNT_FLOOR ? 'count' : size >= GLYPH_FLOOR ? 'glyph' : 'none'
  return show === 'none' ? { size: 0, show, reserve: { w: 0, h: 0 } } : { size, show, reserve: { w: size, h: size } }
}

/** The icon rule over the whole table: inside the card, under the cap, and never larger on a smaller class. */
export function iconViolations(): string[] {
  const out: string[] = []
  let previous = Infinity
  for (const name of CLASS_ORDER) {
    const c = CARD_CLASSES[name], b = iconBudget(c)
    if (b.reserve.h > c.h * ICON_CAP + 1e-9) out.push(`${name}: the badge is ${b.reserve.h} px on a ${c.h} px class, over the ${ICON_CAP} cap`)
    if (b.reserve.h >= c.h || b.reserve.w >= c.w) out.push(`${name}: the badge (${b.reserve.w}×${b.reserve.h}) is not inside the ${c.w}×${c.h} class`)
    if (b.size > previous + 1e-9) out.push(`${name}: a smaller class carries a LARGER badge (${b.size} px vs ${previous} px)`)
    previous = b.size
  }
  return out
}

/** The rank of a class in the ladder (0 = largest). A smaller rank must never draw smaller than a larger one. */
export const classRank = (name: ClassName) => CLASS_ORDER.indexOf(name)
export const classByName = (name: ClassName) => CARD_CLASSES[name]

/** The order rule, checked over the WHOLE (role × work × prominence) product rather than asserted in prose: every class
 *  a card can be drawn at is at least as large as every class below it, by width AND by area. Exported so the module's
 *  own test and any suite can run it, and called once at load so an inversion cannot reach a build unnoticed. */
export function orderViolations(): string[] {
  const out: string[] = []
  for (let i = 0; i + 1 < CLASS_ORDER.length; i++) {
    const a = CARD_CLASSES[CLASS_ORDER[i]], b = CARD_CLASSES[CLASS_ORDER[i + 1]]
    if (a.w < b.w - 1e-9) out.push(`${a.name} (${a.w} px) is narrower than ${b.name} (${b.w} px)`)
    if (a.w * a.h < b.w * b.h - 1e-9) out.push(`${a.name} (${a.w}×${a.h}) has less area than ${b.name} (${b.w}×${b.h})`)
  }
  const roles: CardRole[] = ['lead', 'coordinator', 'worker']
  const works: CardWork[] = ['needs-you', 'working', 'idle']
  for (const role of roles) {
    // Busy is never smaller than quiet, for the same role.
    const [n, w, i] = works.map((k) => cardClass(role, k))
    if (n.w < w.w || w.w < i.w) out.push(`${role}: needs-you ${n.w} / working ${w.w} / idle ${i.w} is not descending`)
    // A card's ladder only ever steps DOWN, at either prominence.
    for (const prominent of [true, false]) for (const work of works) {
      const steps = ladder(role, work, prominent)
      for (let k = 0; k + 1 < steps.length; k++)
        if (classRank(steps[k].name) >= classRank(steps[k + 1].name))
          out.push(`${role}/${work}${prominent ? '' : ' (ordinary)'} ladder does not step down: ${steps[k].name} → ${steps[k + 1].name}`)
    }
  }
  // A lead is never smaller than a worker in the same state.
  for (const work of works) if (cardClass('lead', work).w < cardClass('worker', work).w) out.push(`lead is narrower than worker at ${work}`)
  // Every card class draws at its class WIDTH: the saved card box must fit by width, not by height (see ASPECT).
  for (const saved of [{ w: 258, h: 104 }, { w: 224, h: 88 }])
    for (const name of CLASS_ORDER) {
      const c = CARD_CLASSES[name]
      if (!c.card) continue
      if (c.h / saved.h < c.w / saved.w - 1e-9) out.push(`${name} (${c.w}×${c.h}) is height-bound on a ${saved.w}×${saved.h} card: it would draw narrower than its class`)
    }
  return out
}

const violations = [...orderViolations(), ...iconViolations()]
if (violations.length) throw new Error(`card-class: the size rules are broken — ${violations.join('; ')}`)
