/**
 * 316 (founder, 3 Oct, release265: "stuff disappears as you zoom out and causes others to overlap"; "55s19", "BirdBite Bi…").
 * What a card row draws at this zoom, decided from widths in the card's OWN units, so nothing in a row ever touches or
 * runs under a neighbour.
 *
 * Before 316 the status row's word and "since" grew with the zoom ramp (`--k-state`, card-zoom.ts) and never gave way. The
 * counters after them didn't give way either, and the tail (surfaces glyph, ⧗/✋ pills) is SVG at a fixed place that the
 * row only reserved as padding. So the row spilled under the tail: by 2.5 px at 100 % on a lead with tasks, by 9.6 px at
 * 85 %. In 273's compact row (gone since 316 r2), only the name gave way ("Horm…"), and "since" touched the tail.
 *
 * Rules:
 * - One gap token (`CARD_GAP`) between every two row elements, including the HTML row and the SVG tail.
 * - Priority, not position: an item either fits WHOLE or is not drawn. Never half-clipped, never under a neighbour.
 *   - Full status row: the word is never cut. The detail ellipsises, then drops whole when it would be under
 *     `DETAIL_MIN`. Then whole items drop by the caller's rank: 316 r2 ranks the age ("since") first, then the secondary chips
 *     in tray order (surfaces → workers → work). HomeActivityMap first steps the status text down so that nothing drops at all.
 *   - 316 r2 (founder, 4 Oct: "keep their elements when zoomed out"): the tasks count is an essential and never drops;
 *     its "task/tasks" word is drawn only when keeping it costs no other element (HomeActivityMap).
 *   - Asleep row: the name ellipsises, never under `NAME_MIN_CHARS` while anything droppable is left.
 *   - ⧗ (waits on agents) and ✋ (waits on you) never drop (281 DESIGN §3).
 * Widths are estimates on the safe side (`textPx`). The row's own CSS still ellipsises text rather than overflowing, so an
 * estimate that runs short ellipsises a text a little early; it never paints over a neighbour.
 */

/** The one gap between row elements, world px in the card's own units (it scales with the card). 281's tray gap. */
export const CARD_GAP = 4
/** 316 r2 (PM ruling, 4 Oct): the minimum gap token, for a full status row before its text gives way. 3 card units still
 *  reads ≥ 1.5 screen px at 50 % (the no-touch rule is ≥ 1 px), and is the chip skin's own gap (317's `--chip-gap`). */
export const CARD_GAP_MIN = 3
/** A detail narrower than this is a stub ("co…"): it drops whole (281 DESIGN §3). */
export const DETAIL_MIN = 40
/** The name keeps at least this many characters while anything droppable is left in its row. */
export const NAME_MIN_CHARS = 12

/** Per-character advance in em, on the wide side of the system UI fonts (SF Pro, Segoe, Inter), so a text this
 *  model says fits does fit. 600-weight text is about 6 % wider; `bold` is true for 600, or a CSS weight (332: the state
 *  word's 550), widened in proportion between 400 and 600. */
const NARROW = new Set([...'ijlI.,:;\'!|()[] ‘’`'])
const WIDE = new Set([...'mwMW@%—'])
function charEm(c: string): number {
  if (c === ' ') return .28
  if (NARROW.has(c)) return .3
  if (WIDE.has(c)) return .88
  if (c >= '0' && c <= '9') return .62
  if (c >= 'A' && c <= 'Z') return .7
  return .58
}
export function textPx(text: string, fontPx: number, bold: boolean | number = false): number {
  let em = 0
  for (const c of text) em += charEm(c)
  const w = bold === true ? 600 : bold === false ? 400 : bold
  return em * fontPx * (1 + .07 * Math.min(1, Math.max(0, (w - 400) / 200)))
}
/** The first `chars` characters plus an ellipsis: the narrowest the name may get while anything droppable is left. */
export const nameMinPx = (name: string, fontPx: number, bold = true) =>
  [...name].length <= NAME_MIN_CHARS ? textPx(name, fontPx, bold) : textPx(`${[...name].slice(0, NAME_MIN_CHARS).join('')}…`, fontPx, bold)

export type RowItem = {
  id: string
  /** Width when drawn whole (card units). */
  w: number
  /** Never dropped. */
  keep?: boolean
  /** Drop order: the LOWEST rank drops first. Ignored for `keep` items. */
  rank?: number
  /** A text that ellipsises before it drops: the narrowest it may get. With `keep`, it ellipsises down to `min` and
   *  then holds there (the row's CSS then ellipsises further rather than overflow). */
  min?: number
  /** Shrinks before any drop (a detail). Otherwise it only shrinks after every droppable item has gone (the name). */
  shrinkFirst?: boolean
}
export type RowFit = { shown: Set<string>; width: Record<string, number>; used: number }

/** Fits `items` (visual order, `gap` — `CARD_GAP` unless given — between every two drawn ones) into `room` card units. */
export function fitRow(room: number, items: RowItem[], gap = CARD_GAP): RowFit {
  const width: Record<string, number> = Object.fromEntries(items.map(i => [i.id, i.w]))
  const shown = new Set(items.map(i => i.id))
  const used = () => { const on = items.filter(i => shown.has(i.id)); return on.reduce((s, i) => s + width[i.id], 0) + gap * Math.max(0, on.length - 1) }
  // A text ellipsises down to its floor; a text already narrower than the floor is whole, never a stub, and doesn't shrink.
  const floor = (i: RowItem) => Math.min(i.w, i.min ?? i.w)
  const shrink = (i: RowItem) => { const over = used() - room; if (over > 0) width[i.id] = Math.max(floor(i), width[i.id] - over) }
  // 1. Texts that give way before anything drops (the detail): ellipsise to the floor; still too wide, it drops whole.
  for (const i of items) if (i.shrinkFirst && shown.has(i.id)) { shrink(i); if (used() > room && !i.keep) shown.delete(i.id) }
  // 2. Drop whole items, lowest rank first, until the row fits.
  const droppable = items.filter(i => !i.keep && !i.shrinkFirst).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
  for (const i of droppable) { if (used() <= room) break; shown.delete(i.id) }
  // 3. Still over: the kept texts ellipsise down to their floor (the name to its 12 characters).
  for (const i of items) if (i.keep && !i.shrinkFirst && shown.has(i.id)) shrink(i)
  return { shown, width, used: used() }
}

/** A counter on the status row (`IconCount`: a 12-px icon, 2 px, the number; the work badge is the same with no padding). */
/** 332: a bare counter (work, workers) is the card chip's content: a 12-px icon box, 3 px, the count in the meta tier at the
 *  row's text multiplier `k` (card-align.css `.home-work-badge`). */
export const iconCountPx = (n: number, k = 1) => 12 + 3 + textPx(String(n), 10.5 * k, true)
/** The lead's hosted-tasks chip ("▣ 12 tasks"; card-align.css: 5 px padding, 332's 12-px icon box, 3-px gaps, the meta tier
 *  10.5 × k at 600 for the whole chip, the word included). The fixed part is 28 px; the type grows with the row's `k`. */
export const tasksChipPx = (n: number, unit = true, k = 1) => 5 + 12 + 3 + textPx(String(n), 10.5 * k, true) + (unit ? 3 + textPx(n === 1 ? 'task' : 'tasks', 10.5 * k, true) : 0) + 5
/** 435 S6: the lane chip ("isolated · hw/…"; lane-marks.css: 4-px padding and a 1-px ring each side, 9.5 px at 600),
 *  drawn as a budgeted row (471): pad, ring icon, gap, text, pad and border. */
export const laneChipPx = (text: string) => 5 + 10 + 3 + textPx(text, 10, true) + 5 + 2
