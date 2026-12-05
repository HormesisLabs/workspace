/**
 * R-NAME (founder, 24 Sep: "name should basically never be cut"; K12 ruled 16:30, "everything scales down"): a card is
 * as wide as its full name at the card's own text size, in WORLD units, so the width is the same at every zoom and the
 * camera only scales it. The class width (258 lead / 224 worker) is the floor; a longer name widens the card.
 *
 * Deterministic on purpose: `contentBox` feeds the layout engine, so the width must not depend on a canvas or a loaded
 * font. `ADVANCE` is the 13 px bold advance of ASCII 32–126 in the map's UI face (-apple-system), measured with canvas
 * `measureText` in the harness page (tmp/card-system/fix-B/tools/font-widths.mjs; "BirdBite BigLead" = 107.05 both by
 * table and by `getBoundingClientRect`). Bold is used for every card: a worker's name (weight 550) is narrower, so the
 * table can only over-reserve. Any other character is charged a full 13 px em — wider than any glyph in the face at 13 px.
 * The sum is in the table's 13 px units and scaled ONCE to the item size (201c: the fallback em was `CARD_TYPE_PX.name`
 * and then scaled again, which under-reserved as soon as the item size left 13).
 * The width depends on the name alone, never on activity (A1): the worker's provider tag, which comes and goes with
 * activity, is reserved whether or not it is drawn. So is the run-step glyph (C3, fix-C 25 Sep): a worker loses it when
 * its run step ends, and while the slot followed the glyph, four run workers narrowed 282 → 266 mid-session with no
 * human act (RED-208 C3).
 */
import { splitCardTitle } from './CardName'
import { CARD_CONTENT_INSETS, CARD_TOP_PAD, ICON_ROW_WORLD } from './card-interior'
import { CARD_PX, CARD_TYPE_PX } from './card-layout'

const ADVANCE = [3.28, 4.56, 7.32, 8.65, 8.65, 13.39, 9.6, 4.44, 5.5, 5.5, 6.22, 8.65, 4.44, 6.22, 4.44, 4.27, 8.82, 6.58, 8.28, 8.62, 8.85, 8.55, 8.81, 7.78, 8.94, 8.81, 4.44, 4.44, 8.65, 8.65, 8.65, 7.17, 11.98, 9.45, 8.94, 9.56, 9.64, 8.01, 7.69, 9.81, 10.11, 4.06, 7.74, 9.15, 7.66, 11.71, 9.91, 10.15, 8.68, 10.15, 8.95, 8.7, 8.51, 9.81, 9.3, 13.04, 9.41, 9.13, 8.71, 5.5, 4.27, 5.5, 8.65, 8.08, 6.42, 7.59, 8.39, 7.56, 8.39, 7.74, 5.23, 8.32, 8.14, 3.66, 3.66, 7.74, 3.76, 12.04, 8.08, 7.98, 8.33, 8.34, 5.58, 7.29, 5.29, 8.08, 7.5, 10.94, 7.47, 7.69, 7.29, 5.5, 3.81, 5.5, 8.65]

/** The class widths: the narrowest a card is ever drawn. */
export const CARD_BASE_W = { lead: 258, worker: 224 } as const
/** The class heights, world px: what a card is PAINTED at, at every zoom (K13: one role, one height; a lead is taller).
 *  The inline-summary reserve below a card (`detailHeight`) is layout spacing in `contentBox`, never part of the card. */
export const CARD_BASE_H = { lead: 104, worker: 88 } as const
/**
 * 281 (founder-approved card system, judge 7449c723): a card is PAINTED at its variant's height, chosen by state alone, never
 * by which rows happen to have content. Active (working · needs you · waiting on agents · failed · in review · compacting) 88,
 * Quiet (idle · done · starting · waiting to start) 64, Asleep (no process) 36, Lead 104. The design's lead is 112 (236 with its
 * tasks sheet); that is a layout-slot change (K13, DESIGN §7.1) and waits for its ruling. The layout slot stays the class box
 * (`CARD_BASE_H`): a variant is never taller than its slot, so painting it moves no saved card and overlaps nothing.
 * The paint is anchored at the slot's TOP, so a grid row of cards shares one top edge.
 */
export const CARD_VARIANT_H = { active: 88, quiet: 64, asleep: 36, lead: CARD_BASE_H.lead } as const
/** 471: lane chips own a row, including its seam and the bottom inset. */
export function cardVariantH(variant: CardVariant, laneChip = false, subject = false): number {
  if (variant === 'lead') return CARD_TOP_PAD + ICON_ROW_WORLD.lead + CARD_PX.name + CARD_PX.statusRow + 2 * CARD_PX.gap + CARD_CONTENT_INSETS.bottom
    + (subject ? CARD_PX.subject + CARD_PX.gap : 0) + (laneChip ? CARD_PX.laneChip + CARD_PX.gap : 0)
  if (!laneChip || variant === 'asleep') return CARD_VARIANT_H[variant]
  return variant === 'active' || subject ? 96 : 76
}
export type CardVariant = keyof typeof CARD_VARIANT_H
/** A card goes Active at once and returns to Quiet only after this long settled, so the pause between two tool calls
 *  never resizes it (DESIGN §2 hysteresis). */
export const CARD_ACTIVE_SETTLE_MS = 60_000
const ACTIVE_WORK = new Set(['working', 'monitoring', 'needs-you', 'waiting', 'failed', 'review'])
/** The variant a card paints at. `lastActiveAt` is when it was last seen Active (undefined: never). */
export function cardVariant({ lead, asleep, work, compacting = false, lastActiveAt, now }: { lead: boolean; asleep: boolean; work: string; compacting?: boolean; lastActiveAt?: number; now: number }): CardVariant {
  if (lead) return 'lead'
  if (asleep) return 'asleep'
  if (ACTIVE_WORK.has(work) || compacting) return 'active'
  return lastActiveAt !== undefined && now - lastActiveAt < CARD_ACTIVE_SETTLE_MS ? 'active' : 'quiet'
}
/** Left + right content insets (`CARD_CONTENT_INSETS`, 10 + 10) plus 4 of slack for kerning and sub-pixel rounding. */
export const NAME_ROW_CHROME = 24
/** A worker's provider tag rides the name row's trailing end (`ProviderTile`, ~34 px + its gap). */
export const PROVIDER_SLOT = 40
/** A run glyph before the name (`RunGlyph`), reserved on every card whether or not a run step is live. */
export const RUN_GLYPH_SLOT = 16

/** World px the name paints at the one item size (`CARD_TYPE_PX.name`), or at `px`. */
export function nameWidthPx(name: string, px: number = CARD_TYPE_PX.name): number {
  let w = 0
  for (const ch of name) { const c = ch.codePointAt(0)!; w += c >= 32 && c < 127 ? ADVANCE[c - 32] : 13 } // table units: 13 px
  return w * (px / 13)
}

/** The card's world width: its class width, or wider so the whole name (and the run glyph's slot) fits. `_runGlyph` is
 *  accepted for callers that still pass it; it no longer changes the width, because the slot is always reserved (C3). */
export function cardWidth(name: string, lead: boolean, _runGlyph?: boolean): number {
  const need = nameWidthPx(splitCardTitle(name).name) + NAME_ROW_CHROME + (lead ? 0 : PROVIDER_SLOT) + RUN_GLYPH_SLOT
  return Math.max(lead ? CARD_BASE_W.lead : CARD_BASE_W.worker, Math.ceil(need))
}

/** The width founder ≤ 219 drew a card at: every saved card anchor without a width (`w`) is the centre of a card this wide.
 *  FROZEN on purpose: it is a fact about layouts already on disk, so it must not follow later changes to `cardWidth` (the
 *  type ramp, a reserved run-glyph slot, new chrome). 13 px bold names, 24 px row chrome, 40 px provider slot, 16 px glyph. */
export function legacyCardWidth(name: string, lead: boolean, runGlyph = false): number {
  const need = nameWidthPx(name, 13) + 24 + (lead ? 0 : 40) + (runGlyph ? 16 : 0)
  return Math.max(lead ? 258 : 224, Math.ceil(need))
}
