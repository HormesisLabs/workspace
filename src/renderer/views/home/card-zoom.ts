import { CARD_PX, CARD_TYPE_PX } from './card-layout'

/**
 * 273 · how a card meets the zoom (founder, 1 Oct 19:05: "NO reflow across zoom … text ≥ ~11 px until the switch …
 * connectors rescale and stay attached"; A, "scaled card", picked on judge 59c77dae; r2 rulings, the agent, 2 Oct).
 *
 * A card is ONE picture. Its box, rows, icons, counters and port marks keep the same world geometry at every zoom; the
 * camera scales the whole picture (nothing in a card's layout is in screen px: `CARD_LAYOUT_ZOOM`).
 * - Above 70 %, only its TEXT grows: the name, subject and status spans read at least `minTextPx` on screen, each
 *   capped by its own row (281's `CARD_PX` rows). The counters, badges and "since" are anchored and never move (F2).
 * - ONE fixed point (`freezeBelow`, 70 %): below it the card's layout is frozen as it is there and the camera scales it as
 *   a unit (F4): no screen-constant text, no re-truncation, nothing added or removed.
 * - 316 r2 (founder, 4 Oct; "A · scaled card" picked on judge 316-compact-essentials): there is no compact variant any more.
 *   Below 70 % 273 swapped in a one-row card (glyph · name · since · pills), and an idle lead showed "only a dot and the
 *   name". A card now keeps ALL its elements at every zoom, as the 70 % picture made smaller.
 * - Container titles grow on the name's ramp (`headerTextScale`), frozen the same way below 70 %.
 */
export const CARD_ZOOM = {
  /** The smallest the NAME reads on screen (px) down to `freezeBelow`. F3 as amended by 332 (PM ruling, 5 Oct): state and subject
   *  take the name's multiplier, so they read 11/12 of it (≥ 10 px) and never larger; 316's 9-px floor still holds. */
  minTextPx: 11,
  /** Below this zoom nothing in a card grows or changes any more: its layout here is scaled as one picture. */
  freezeBelow: 0.7,
  /** The subject line's type (`.home-tile-subject`). */
  subjectPx: 11,
} as const
/** Each text row's height (281's row grid, card-layout.ts `CARD_PX`): the most its text may grow to. */
export const CARD_TEXT_ROWS = {
  name: { fontPx: CARD_TYPE_PX.name, rowPx: CARD_PX.name },
  subject: { fontPx: CARD_ZOOM.subjectPx, rowPx: CARD_PX.subject },
  state: { fontPx: CARD_TYPE_PX.status, rowPx: CARD_PX.statusRow },
} as const
/** The zoom a card's interior and its reserves are laid out at: its own units, at every camera zoom. */
export const CARD_LAYOUT_ZOOM = 1

const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v))
/** Below `freezeBelow` nothing grows any more: every ramp holds its value there, and the camera scales the card. */
const ramped = (zoom: number) => Math.max(CARD_ZOOM.freezeBelow, zoom)
/** r3 (V1): text grows in steps of 1/8, rounded UP (so it still reads ≥ `minTextPx`). Every change of a card's text size
 *  lays out every card's rows again: growing per zoom tick did that on every tick between 100 % and 70 % and gave r2's
 *  extra janky frames above 70 % on a 500-pane map; in steps it happens 3–4 times there (VERDICT-r2 V1; DELIVERY-r3). */
export const TEXT_SCALE_STEP = 1 / 8
/** How much larger a text designed at `fontPx` (world) is drawn at `zoom`: enough to read `minTextPx` on screen (in
 *  `TEXT_SCALE_STEP`s), never past its `rowPx` row. 1 wherever it already reads. */
export function textScale(fontPx: number, zoom: number, rowPx: number): number {
  return clamp(1, Math.ceil(CARD_ZOOM.minTextPx / (fontPx * ramped(zoom)) / TEXT_SCALE_STEP - 1e-9) * TEXT_SCALE_STEP, rowPx / fontPx)
}
/** 316 r2 (PM ruling, 4 Oct): the status word reads at least this on screen (px) down to `freezeBelow` when its row steps its
 *  text down to keep every element (HomeActivityMap `kState`). 316 r3: the one exception is a row that would otherwise drop
 *  an icon or a count; its text goes on down toward design size (the founder's rule beats this floor). */
export const STATUS_MIN_PX = 9
/** The smallest status text scale (in `TEXT_SCALE_STEP`s, never under 1) that reads `STATUS_MIN_PX` at `zoom`; held below 70 %. */
export const statusMinScale = (zoom: number) => Math.max(1, Math.ceil(STATUS_MIN_PX / (CARD_TEXT_ROWS.state.fontPx * ramped(zoom)) / TEXT_SCALE_STEP - 1e-9) * TEXT_SCALE_STEP)
/** 332 (founder, 5 Oct, founder-card-0510.png: "the state word Working or Idle reads BIGGER than the agent name"): ONE text
 *  multiplier for every text on a card. Before, each row had its own ramp up to its own row cap, so the smallest base grew
 *  the most: at 70 % the 10.4-px status went ×1.625 (16.9) past the 12-px name's ×1.375 (16.5), and at 85 % the subject passed
 *  the name. Now name, subject, state, detail, since, counts, provider letters and the LEAD tag all take the same k, so the
 *  type scale's order (name 12 > state 11 ≥ meta 10.5, `CARD_TYPE_PX`) holds at every zoom. k is the NAME's own ramp as it was
 *  (the name reads `minTextPx` in `TEXT_SCALE_STEP`s: 1 · 1.125 at 85 % · 1.375 at 70 %, `CARD_TEXT_K_MAX`, Codex AUDIT-CODEX), so a
 *  name never draws wider than the width R-NAME reserved for it (card-width.ts); frozen below `freezeBelow`. */
export const CARD_TEXT_K_MAX = 1.375
export const cardTextK = (zoom: number): number =>
  clamp(1, Math.ceil(CARD_ZOOM.minTextPx / (CARD_TYPE_PX.name * ramped(zoom)) / TEXT_SCALE_STEP - 1e-9) * TEXT_SCALE_STEP, CARD_TEXT_K_MAX)
export const cardTextScales = (zoom: number) => { const k = cardTextK(zoom); return { name: k, subject: k, state: k } }
/** Container titles share the name's (stepped) ramp: the same factor, so their ratios to the name never change — up to
 *  4 / 3, where an 18-px project title's 1.25 line fills the 30-px project band (the stepped name reaches 1.375 below 73 %;
 *  there project / name is 1.45). */
export const HEADER_TEXT_SCALE_MAX = 4 / 3
/** 332: headers keep the name row's own ramp they had (header and container geometry are lane 331's); cards moved to `cardTextK`. */
export const headerTextScale = (zoom: number) => Math.min(textScale(CARD_TEXT_ROWS.name.fontPx, zoom, CARD_TEXT_ROWS.name.rowPx), HEADER_TEXT_SCALE_MAX)
