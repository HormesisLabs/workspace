/** Port marks (founder, 21 Sep, `port-marks-stacked.png`: "what are these warning-like icons that we're not even
 *  displaying aligned properly? They're ugly and what's even their purpose?").
 *
 *  Before: one glyph per LINK, at that link's own attach point, with its disc CENTRED on the card's border — so a card
 *  with five open links grew a column of five near-identical hazard triangles, each overhanging the card by half its
 *  width, none of them on the grid the traces themselves use.
 *
 *  The rules this module owns, all pure so the tests read them rather than a screenshot:
 *  1. ONE mark per (card, edge). The card's badge already rolls up its waits; a per-link column repeats it.
 *  2. A mark stays on a LINE only when that line is the one being waited on — the hourglass. "No recorded reply" is a
 *     roll-up, not a per-line annotation.
 *  3. It sits on the same port grid the router uses (§7 lanes: `TRACE_PITCH_PX` off the edge midpoint, `PORT_INSET`
 *     from the corners), so a mark and a trace never disagree about where a port is.
 *  4. It is centred ON the card's border line (281), clamped along the edge so it never runs past a corner, and drawn only
 *     on hover or while connecting.
 *  5. Its size comes from the card's class — as a CEILING, not as the size. The class can only ever shrink a port
 *     mark, never grow one. `card-class.ts`'s `iconBudget()` (min(h·ICON_CAP, w/4)) is the budget for a badge drawn ON
 *     a card, and a badge may fill 40 % of a lead card's height; a PORT may not. A port sits on an edge it shares with
 *     the traces, at their pitch, and at 40 % of a 140 px card it would be a 56 px disc eating a third of that edge.
 *     The founder objected to the marks' NUMBER, ALIGNMENT, OVERHANG and SHAPE — never to their size, which was a
 *     screen-constant 12 px. So 12 px is the target, and the class is what takes it away: on a card too small to hold
 *     one the mark shrinks, then drops its count, then is not drawn at all and the card's own badge carries the
 *     roll-up. `portMarkPx` is the ONE place that decides this; when `card-class.ts` lands it becomes
 *     `min(PORT_MARK_TARGET_PX, iconBudget(cardClass(role, work, stop)).size)` and nothing else moves.
 *     See `tmp/handoff/sample-handoff.md`.
 */
import { PORT_INSET } from '../home-layout-graph'
import { TRACE_PITCH_PX } from './trace-routing'

export type PortSide = 'left' | 'right' | 'top' | 'bottom'
export interface PortBox { left: number; top: number; right: number; bottom: number }
export interface PortPoint { x: number; y: number }

/** Icons belong to the class: a mark is at most this fraction of the card's height (card-class.ts `ICON_CAP`). */
export const PORT_ICON_CAP = 0.4
/** card-class.ts's `COUNT_FLOOR`: below this a NUMBER on a glyph cannot be read. A port mark is 12 px at most, so it
 *  never carries one — the count belongs to the card's own badge, which is the brief's own argument for rolling the
 *  per-link marks up in the first place. Kept here so the relationship to the class rule stays visible. */
export const PORT_COUNT_FLOOR = 14
/** Below this even the glyph is a smudge: nothing is drawn and the card's own badge carries the roll-up (`GLYPH_FLOOR`). */
export const PORT_GLYPH_FLOOR = 8

/** The size a port mark takes when its card can hold one — the screen-constant 12 px the map has always drawn. */
export const PORT_MARK_TARGET_PX = 12
/** LinkStateIcon's radius-8 disc plus its 1.5-unit stroke, scaled from a 16-unit glyph. */
export const portMarkPaintPx = (size: number): number => size * 17.5 / 16
const fanStep = (size: number) => Math.ceil((portMarkPaintPx(size) + 1) / TRACE_PITCH_PX)
const fanCapacity = (slots: number, size: number) => slots ? 1 + Math.floor((slots - 1) / fanStep(size)) : 0

export interface PortMarkSize {
  /** Screen px, square. 0 when nothing is drawn. */
  size: number
  /** `glyph`: drawn. `none`: below the legibility floor — not drawn, and the card's badge carries the roll-up. */
  show: 'glyph' | 'none'
}
/**
 * The mark's size, in SCREEN px: the target, capped by what the card can hold. The seam named above — one call, one
 * rule, one place. `cardW`/`cardH` are the card's DRAWN size in screen px (world × zoom), so the cap follows the card
 * down through every LOD stop instead of a fixed 12 px hanging off a micro card.
 */
export function portMarkPx(cardW: number, cardH: number): PortMarkSize {
  const size = Math.floor(Math.min(PORT_MARK_TARGET_PX, cardH * PORT_ICON_CAP, cardW / 4))
  return size >= PORT_GLYPH_FLOOR ? { size, show: 'glyph' } : { size: 0, show: 'none' }
}

/** The span a port may occupy on an edge: the edge minus `PORT_INSET` at each corner (what `spreadLanes` enforces). */
export function portSpan(box: PortBox, side: PortSide): { lo: number; hi: number; mid: number } {
  const [lo, hi] = side === 'left' || side === 'right' ? [box.top, box.bottom] : [box.left, box.right]
  const inset = Math.min(PORT_INSET, Math.max(0, (hi - lo) / 2))
  return { lo: lo + inset, hi: hi - inset, mid: (lo + hi) / 2 }
}

/**
 * The port grid on an edge, in WORLD units: slots at the router's lane pitch either side of the edge midpoint, clamped
 * into the span. `zoom` because the pitch is screen-constant (`TRACE_PITCH_PX`), exactly as the lanes are.
 */
export function portGrid(box: PortBox, side: PortSide, zoom: number): number[] {
  const { lo, hi, mid } = portSpan(box, side)
  if (hi <= lo) return [mid]
  const pitch = TRACE_PITCH_PX / Math.max(zoom, 1e-3)
  const out: number[] = []
  const steps = Math.floor((hi - lo) / 2 / pitch)
  for (let k = -steps; k <= steps; k++) { const v = mid + k * pitch; if (v >= lo - 1e-9 && v <= hi + 1e-9) out.push(v) }
  return out.length ? out : [Math.min(Math.max(mid, lo), hi)]
}

/**
 * The grid slots a mark of `sizePx` may actually take: those that keep half a mark clear of BOTH corners along the
 * edge. `PORT_INSET` (6 px) is the router's clearance for a stroke, not for a 12–20 px disc, so the slots nearest a
 * corner are on the grid but unusable — a mark placed there overhangs along the edge instead of across it. When no
 * slot fits, the edge midpoint does: it is always a grid slot, and `portMarkPx` caps a mark well under the edge it
 * sits on, so the midpoint always keeps it inside.
 */
export function usablePortGrid(box: PortBox, side: PortSide, zoom: number, sizePx: number): number[] {
  const grid = portGrid(box, side, zoom)
  const half = sizePx / Math.max(zoom, 1e-3) / 2
  const [lo, hi] = side === 'left' || side === 'right' ? [box.top, box.bottom] : [box.left, box.right]
  const fits = grid.filter(v => v >= lo + half - 1e-9 && v <= hi - half + 1e-9)
  if (fits.length) return fits
  const mid = (lo + hi) / 2
  return [grid.reduce((best, v) => Math.abs(v - mid) < Math.abs(best - mid) ? v : best, grid[0])]
}

/** The nearest grid slot to `pos` on that edge — what makes a mark and its trace agree about where the port is. */
export function snapToPortGrid(box: PortBox, side: PortSide, zoom: number, pos: number, sizePx = 0): number {
  const grid = sizePx > 0 ? usablePortGrid(box, side, zoom, sizePx) : portGrid(box, side, zoom)
  return grid.reduce((best, v) => Math.abs(v - pos) < Math.abs(best - pos) ? v : best, grid[0])
}

/** Which edge of `box` a route's first point leaves from. Ties resolve to the nearer side, never off the box. */
export function sideOf(box: PortBox, p: PortPoint): PortSide {
  const d = { left: Math.abs(p.x - box.left), right: Math.abs(p.x - box.right), top: Math.abs(p.y - box.top), bottom: Math.abs(p.y - box.bottom) }
  return (Object.keys(d) as PortSide[]).reduce((best, k) => d[k] < d[best] ? k : best, 'left')
}

/** 213 D: a mark that annotates ONE line sits on that line — its centre level with the route's attach point, still
 *  inset across the edge and clamped along it, so it cannot overhang. The grid snap is for placing marks that stand for
 *  no single line (the hover fan). */
export function markOnLine(box: PortBox, side: PortSide, zoom: number, at: PortPoint, sizePx: number): PortPoint {
  return markCentre(box, side, zoom, side === 'left' || side === 'right' ? at.y : at.x, sizePx, { snap: false })
}

/**
 * Where the mark is DRAWN: on the port grid along the edge, and pushed half a mark INSIDE the card across it, so the
 * mark's box never crosses the border. This is fault 3 from the screenshot — today the disc's centre sits on
 * `box.left`, which puts half of every mark outside the card at every zoom.
 */
export function markCentre(box: PortBox, side: PortSide, zoom: number, pos: number, sizePx: number, opts: { snap?: boolean } = {}): PortPoint {
  const half = sizePx / Math.max(zoom, 1e-3) / 2
  // `snap: false` is slice B's row anchor: it must sit level with its row, which is not a grid slot. It is still
  // clamped below, so an unsnapped port can no more overhang the card than a snapped one.
  const [eLo, eHi] = side === 'left' || side === 'right' ? [box.top, box.bottom] : [box.left, box.right]
  const clamp = (v: number) => Math.min(Math.max(v, eLo + Math.min(half, (eHi - eLo) / 2)), eHi - Math.min(half, (eHi - eLo) / 2))
  const along = opts.snap === false ? clamp(pos) : snapToPortGrid(box, side, zoom, pos, sizePx)
  // 281 (ALIGN-BRIEF #1): ACROSS the edge the mark is centred ON the border line — one defined anchor, the same on every
  // card, where the wire ends (#6) — and it is drawn only on hover or while connecting (port-marks.css). Until 281 it was
  // inset by half itself, which on a card with a glow read as straddling the frame at an arbitrary offset and pushed the
  // content in. ALONG the edge it is still clamped, so it never runs past a corner.
  const inset = (lo: number, hi: number, from: 'lo' | 'hi') => from === 'lo' ? lo : hi
  switch (side) {
    case 'left': return { x: inset(box.left, box.right, 'lo'), y: along }
    case 'right': return { x: inset(box.left, box.right, 'hi'), y: along }
    case 'top': return { x: along, y: inset(box.top, box.bottom, 'lo') }
    default: return { x: along, y: inset(box.top, box.bottom, 'hi') }
  }
}

/** The mark's own box, for the "never outside the card" test and for hit testing. */
export function markBox(centre: PortPoint, zoom: number, sizePx: number): PortBox {
  const half = sizePx / Math.max(zoom, 1e-3) / 2
  return { left: centre.x - half, top: centre.y - half, right: centre.x + half, bottom: centre.y + half }
}

export interface PortLink {
  /** The link's key, so hover can fan out to the individual links and each keeps its own tooltip. */
  key: string
  /** The owner card this mark belongs to. */
  ownerId: string
  /** The card at the link's other end (281 verdict F2: selecting it shows this end's port too). */
  peerId?: string
  /** Where this link's route leaves the owner — the position the roll-up averages and each fanned-out mark snaps to. */
  at: PortPoint
  /** Requests with no recorded reply on this link. */
  unresolved: number
  /** This line is the one being waited on: it keeps its own mark ON the line (rule 2). */
  waiting: boolean
  title: string
}
export interface EdgeMark {
  id: string
  ownerId: string
  side: PortSide
  /** The links rolled up here, in edge order — what hover fans out to. */
  links: PortLink[]
  /** Total requests without a recorded reply across them. */
  unresolved: number
  /** The midpoint of its links along the edge — where the hover fan centres. */
  pos: number
  /**
   * 213 D (founder, 53.png: the ⋯ "isn't perfectly aligned with the circuit part"): where the COLLAPSED mark sits along
   * the edge — exactly the attach point of the link nearest `pos`, so its centre is on a real path. It was `pos` snapped
   * to the port grid, and a route's attach point is not always a grid slot (the usable grid drops the slots near the
   * corners), so the mark sat up to a lane pitch (6 screen px) off the line it annotates.
   */
  anchor: number
  /** The link `anchor` belongs to. */
  anchorKey: string
}

/**
 * Rule 1 and rule 2 together: the links that only lack a reply roll up to ONE mark per (owner, edge); the links that
 * are actively waited on are NOT rolled up — they keep their own mark on their own line and are excluded here.
 */
export function rollUpEdgeMarks(links: readonly PortLink[], boxOf: (ownerId: string) => PortBox | undefined): EdgeMark[] {
  const by = new Map<string, EdgeMark>()
  for (const l of links) {
    if (l.waiting || l.unresolved <= 0) continue
    const box = boxOf(l.ownerId); if (!box) continue
    const side = sideOf(box, l.at)
    const id = `${l.ownerId}|${side}`
    const mark = by.get(id) ?? { id, ownerId: l.ownerId, side, links: [], unresolved: 0, pos: 0, anchor: 0, anchorKey: '' }
    mark.links.push(l); mark.unresolved += l.unresolved
    by.set(id, mark)
  }
  for (const mark of by.values()) {
    const along = (p: PortPoint) => mark.side === 'left' || mark.side === 'right' ? p.y : p.x
    mark.links.sort((a, b) => along(a.at) - along(b.at))
    mark.pos = mark.links.reduce((sum, l) => sum + along(l.at), 0) / mark.links.length
    const nearest = mark.links.reduce((best, l) => Math.abs(along(l.at) - mark.pos) < Math.abs(along(best.at) - mark.pos) ? l : best, mark.links[0])
    mark.anchor = along(nearest.at); mark.anchorKey = nearest.key
  }
  return [...by.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/** Shrink a fan only as far as needed to seat its complete painted discs on the
 * unchanged trace grid. Every neighboring pair needs its diameter plus clearance;
 * counting raw slots alone admits distinct but overlapping controls. */
export function fanMarkPx(box: PortBox, side: PortSide, zoom: number, mark: EdgeMark, sizePx: number): number {
  let px = Math.min(sizePx, PORT_MARK_TARGET_PX)
  while (px > PORT_GLYPH_FLOOR && fanCapacity(usablePortGrid(box, side, zoom, px).length, px) < mark.links.length) px -= 1
  return Math.min(sizePx, Math.max(PORT_GLYPH_FLOOR, px))
}

/**
 * True when the edge cannot seat every link of this mark distinctly, even with the fan shrunk to the glyph floor.
 * `fanOut` then draws NOTHING rather than stacking: the caller keeps the collapsed mark and says so (`data-fan`).
 * OPEN, the agent's call (REVIEW-connections.md §fix part 2, and §3.6's "never a +N more"): the end state is the
 * connection list in the inspector, which is UI this lane does not own. What is NOT available is a silent stack.
 */
export function fanOverflows(box: PortBox, side: PortSide, zoom: number, mark: EdgeMark, sizePx: number): boolean {
  const px = fanMarkPx(box, side, zoom, mark, sizePx)
  return mark.links.length > fanCapacity(usablePortGrid(box, side, zoom, px).length, px)
}

/** A fan owns complete disc paint plus one screen pixel between neighbors.
 * Distinct grid centers alone are insufficient: six-pixel steps overlap twelve-pixel discs.
 * Shrink only to the existing glyph floor; otherwise use the explicit crowded state.
 * Routes/attachment points are unchanged. Only these overlay controls spread along their edge. */
export function fanOut(box: PortBox, side: PortSide, zoom: number, mark: EdgeMark, sizePx: number): Array<{ link: PortLink; centre: PortPoint }> {
  const n = mark.links.length
  // No distinct placement exists on this edge at this size. An empty fan, never a stack — see `fanOverflows`.
  if (fanOverflows(box, side, zoom, mark, sizePx)) return []
  // The fan draws at ITS size, not the collapsed mark's; `PortMarks` scales the fanned glyphs by the same call.
  sizePx = fanMarkPx(box, side, zoom, mark, sizePx)
  // Only the slots a mark actually fits in, so the expansion cannot push a link over the card's edge.
  const grid = usablePortGrid(box, side, zoom, sizePx)
  // Never reduce this step to fit: fanOverflows already checked the complete window.
  const step = fanStep(sizePx)
  const centreIndex = grid.reduce((best, v, i) => Math.abs(v - mark.pos) < Math.abs(grid[best] - mark.pos) ? i : best, 0)
  // Slide the WHOLE window into the grid. Clamping each index instead is what stacked the tail on the last slot.
  const first = Math.min(Math.max(centreIndex - Math.floor((n - 1) / 2) * step, 0), grid.length - 1 - (n - 1) * step)
  return mark.links.map((link, i) => {
    const slot = first + i * step
    return { link, centre: markCentre(box, side, zoom, grid[slot], sizePx) }
  })
}

// ─── Slice B: an anchor may be a ROW, not only a card ───────────────────────────────────────────────────────────────
//
// `tmp/next177/PLAN-mock-parity.md` slice B, from the 14 Sep mock (`tmp/next137/tasks-in-lead/`, SPEC §3.4):
// "the link leaves the card edge LEVEL WITH ITS ROW and has a port dot there; colour carries direction; no labels."
//
// The rules above are unchanged. What follows widens WHERE a port may sit, and nothing else: the grid, the inset, the
// size and the roll-up are the same functions. Slice A (the agent, `home-task-rows.ts`) owns the rows themselves and has
// not landed; this is written against the shapes he COMMITTED in INBOX 10:22, so binding is an import swap and not a
// redesign. With no rows passed, every anchor resolves exactly as a card anchor does — which is why it ships first.
//
// ONE RULE HAD TO BE SCOPED, and it is a design decision, not an implementation detail (raised in INBOX 08:44):
// a row's centre is at whatever y the row lands on; the trace port grid is at `TRACE_PITCH_PX` off the edge midpoint.
// They do not coincide. A task circuit that is one lane off its OWN ROW is worse than one off the grid — being level
// with the row is the entire point of the mock — so a ROW-anchored port sits at its row's centre and only a
// CARD-anchored port snaps to the grid. Both are still inset so they cannot overhang. the agent supports this at
// the agent's ruling (INBOX 10:22); if she rules the other way, it is the one `snap` argument below.
//
// THE SECOND RULE IS RAVI'S, AND IT IS WHY A ROW ANCHOR CANNOT JUST FAIL. How many rows are DRAWN is decided by the
// card's row budget, not by how many rows exist: a small or zoomed-out card draws the header alone, or nothing, while
// the rows still exist in the model. So a circuit can point at a row that is not on screen, and `taskRowPorts` will
// hand back no port for it. SPEC §2.5's own rule, which he restated for this resolver, is a LADDER:
//
//     the row's port → the `+N more` row's port → the Tasks header (`tasks:head`) → the card anchor
//
// Each rung is a port that is actually drawn, and the last one always exists, so a circuit is never dropped and never
// drawn to empty space. `ResolvedPort.rung` says which one answered, because a caller that wanted a row and got the
// card is drawing ONE port for the card, not one per row.

/** SPEC §3.4: the port dot drawn on the card edge at a row's centre, screen px. */
export const PORT_DOT_PX = 3.6

/**
 * One drawn row's port, in WORLD units on the card's vertical axis — slice A's `taskRowPorts()` return shape
 * (the agent, INBOX 10:22). Structural on purpose: when `home-task-rows.ts` lands this becomes an import of his type
 * and nothing else here moves. `centre`, not top — a port sits level with the row's MIDDLE (SPEC §3.4).
 */
export interface TaskRowPort { rowId: string; centre: number; height: number }

/** The Tasks header's own port. Slice A emits it whenever the section is drawn in ANY form, so it is the last rung. */
export const TASKS_HEAD_ROW_ID = 'tasks:head'

/**
 * The `+N more` row's port — the rung between a row that is not drawn and the header.
 *
 * ASSUMED SPELLING. the agent named the five content-derived id forms and `tasks:head`, but not this one; asked in
 * INBOX. It is one constant and `rowPortRungs()` is the only reader, so his answer is a one-line change. Until then a
 * card with no `+N more` row simply skips this rung, which is also what a card that draws every row does.
 */
export const TASKS_MORE_ROW_ID = 'tasks:more'

export type PortAnchor =
  | { kind: 'card'; cardId: string }
  /** `rowId` is slice A's content-derived id (`run:` / `lane:` / `obligation:` / `delivery:` / `needs-you:`), which
   *  survives every re-order. Deliberately NOT an index: the rows are ordered "by who must act", so an index changes
   *  under the user while a circuit is drawn to it. */
  | { kind: 'row'; cardId: string; rowId: string }

export interface AnchorGeometry {
  /** The card's drawn box, in world units. */
  box: PortBox
  /**
   * Every row DRAWN on this card at this size, in slice A's order — `taskRowPorts()` verbatim. A row that the card's
   * budget dropped is ABSENT rather than present-and-hidden, which is exactly what triggers the ladder. Omitted
   * entirely (or empty) means the section is not drawn at all, and every row anchor resolves as a card anchor.
   */
  rows?: readonly TaskRowPort[]
}

/** Which rung of the ladder answered. `'row'` is the one the caller asked for; the rest are fallbacks. */
export type PortRung = 'row' | 'more' | 'head' | 'card'

/** What a resolved anchor gives a caller: where to draw, and how close it got to the row it asked for. */
export interface ResolvedPort {
  centre: PortPoint
  side: PortSide
  rung: PortRung
  /** False only on `'card'` — the caller then draws one port for the card, not one per row. */
  onRow: boolean
}

/**
 * The ladder, as data: the rungs this card can actually offer for `rowId`, best first.
 *
 * Exported because slice A's caller needs the same answer without drawing — "is this circuit still pointing at its own
 * row?" is a question about the card's budget, and this is the only place that knows.
 */
export function rowPortRungs(rows: readonly TaskRowPort[] | undefined, rowId: string): Array<{ rung: PortRung; row: TaskRowPort }> {
  if (!rows || rows.length === 0) return []
  const at = (id: string) => rows.find(r => r.rowId === id)
  const out: Array<{ rung: PortRung; row: TaskRowPort }> = []
  const own = at(rowId)
  if (own) out.push({ rung: 'row', row: own })
  const more = at(TASKS_MORE_ROW_ID)
  if (more && more !== own) out.push({ rung: 'more', row: more })
  const head = at(TASKS_HEAD_ROW_ID)
  if (head && head !== own && head !== more) out.push({ rung: 'head', row: head })
  return out
}

/**
 * Where a link or a mark attaches, for either kind of anchor.
 *
 * A card anchor is today's behaviour exactly: grid-snapped, inset, clamped. A row anchor walks the ladder above and is
 * placed level with whichever row answered, NOT grid-snapped (see the note); it is still inset across the edge and
 * clamped along it by `markCentre`'s own rules, so a row port can no more overhang a card than a card port can.
 */
export function resolvePort(anchor: PortAnchor, geom: AnchorGeometry, side: PortSide, zoom: number, sizePx: number, pos?: number): ResolvedPort {
  const hit = anchor.kind === 'row' ? rowPortRungs(geom.rows, anchor.rowId)[0] : undefined
  const along = hit ? hit.row.centre : pos ?? portSpan(geom.box, side).mid
  const rung: PortRung = hit ? hit.rung : 'card'
  return { centre: markCentre(geom.box, side, zoom, along, sizePx, { snap: !hit }), side, rung, onRow: !!hit }
}

/**
 * Two ports on one edge may not be drawn on top of each other. Rows are ordered and their centres are given, so this
 * only reports the collisions — it never moves a port off its row, which would defeat the point. A caller that gets
 * collisions should be drawing fewer rows at that size, which is `cardClass`'s decision (the agent), not this module's.
 */
export function portCollisions(ports: readonly ResolvedPort[], zoom: number, sizePx: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const gap = sizePx / Math.max(zoom, 1e-3)
  for (let i = 0; i < ports.length; i++) for (let j = i + 1; j < ports.length; j++) {
    if (ports[i].side !== ports[j].side) continue
    const a = ports[i].centre, b = ports[j].centre
    const d = ports[i].side === 'left' || ports[i].side === 'right' ? Math.abs(a.y - b.y) : Math.abs(a.x - b.x)
    if (d < gap - 1e-9) out.push([i, j])
  }
  return out
}

/** SPEC §3.4: the edge of the host card that FACES the target — which is where a row's link leaves from. */
export function facingSide(host: PortBox, target: PortBox): PortSide {
  const hx = (host.left + host.right) / 2, hy = (host.top + host.bottom) / 2
  const tx = (target.left + target.right) / 2, ty = (target.top + target.bottom) / 2
  return Math.abs(tx - hx) >= Math.abs(ty - hy) ? (tx >= hx ? 'right' : 'left') : (ty >= hy ? 'bottom' : 'top')
}
