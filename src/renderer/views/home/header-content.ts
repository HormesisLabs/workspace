import { CARD_CHROME_INSET_PX } from './card-interior'
import type { Insets } from './chrome-insets'
import { CARD_ZOOM, headerTextScale } from './card-zoom'

/** 201c (founder on judge 9d896b35, 25 Sep: "Groups/ Projects text is too small compared to agents, and agents is too big";
 *  PM ruling, which retires the old "a container title is capped below the agent name" rule): containers label their
 *  items, so project title > group label > agent name (`CARD_TYPE_PX.name`), ≈ 1.5× from project to agent. World px,
 *  like every other size on the map (K12): the camera scales them, nothing counter-scales them to the screen. Both fit
 *  the smallest saved header bands (project 30, group 34 world px after insets) at a 1.25 line, so no position moves. */
export const CONTAINER_TITLE_PX = { project: 18, group: 15 } as const
/*  209 r3 (PM ruling on 209 r2, 25 Sep): the 208 screen floor (project 13 / group 11 px) is DROPPED. The founder's K12 ruling
 *  says everything scales with zoom and nothing holds a screen floor, so a title is the same WORLD size at every zoom its band
 *  allows (Cards D's K12 test); a Mid header reads ≈ 10.6 px. */

/** 392 (B1, release287): the narrowest group header that still shows its counts, in px at max(zoom, the 70 % switch). It
 *  was 260, and a one-column group's header is 257 world px, so after the compact Arrange (most groups one column) the
 *  counts were hidden at every zoom. A one-column header is 180 px at the switch: it shows its counts at every zoom.
 *  Narrower headers still drop the counts, never the badges (drawn beside the counts, not in them). */
export const GROUP_METADATA_MIN_W = 170
/** 392 r2 (the agent, REVIEW r1 P1): the header's text buttons ("N more", "Show idle on map") keep the old 260 px rule. On a
 *  one-column header there is no room for one beside the name and the counts: with the counts' rule it took the row, the
 *  counts (which shrink first) went to 0 px and the name was cut. So a narrow header shows name, counts and badges, and
 *  the buttons only where they showed before 392. */
export const GROUP_REVEAL_MIN_W = 260

/** Content decisions inside an existing header band; never changes container geometry.
 *  201 (founder on 200, `45.png`): ONE row for every header at every band height. The row is the band's top line
 *  (`titleLine` = the title's 1.25 line, or the band if smaller), so the title's baseline sits the same distance under the container's top whatever
 *  the gap to the first group; the icon is the title's own size (1 em, R-TYPE-ONE) and shows whenever the title does.
 *  `metadata` (tallies, pills, related) is width-only and sits on that same row; `reveal` is the same for a group's text
 *  buttons, at their own width. Returns WORLD px. */
/** N9: the largest a project header's meta size may be, as a share of its band (see headerPresentation). */
export const PROJECT_META_OF_BAND = .44

export function headerPresentation(width: number, height: number, zoom: number, project: boolean) {
  const z = Math.max(.001, zoom), band = Math.max(0, height)
  // 273 r3 (V3): whether the metadata row shows is decided at max(z, switch), so below the switch a header keeps the row it
  // had at 70 % and scales with the map (it came and went at .57 / .50 / .41).
  const zm = Math.max(z, CARD_ZOOM.freezeBelow), w = width * zm
  const metadata = project ? w >= 160 : band * zm >= 14 && w >= GROUP_METADATA_MIN_W
  const reveal = project ? metadata : band * zm >= 14 && w >= GROUP_REVEAL_MIN_W
  // 273 (founder, 1 Oct 19:05: "text ≥ ~11 px"): a title grows on the card name's ramp (card-zoom.ts), so project > group
  // > name holds while the name grows, frozen at its switch value below it (r3: in 1/8 steps, at most 4 / 3; 24 ≤ 30 / 1.25, 20 ≤ 34 / 1.25).
  const font = Math.min(CONTAINER_TITLE_PX[project ? 'project' : 'group'] * headerTextScale(z), band / 1.25)
  const titleLine = Math.min(band, font * 1.25)
  // 273 / 260b: the metadata row (tallies, pills, related) is sized from its own title: 10 / 18 of a project title and
  // 10 / 15 of a group title (357: it was 11 / 15, so a group's chips were a tenth larger than a project's and a card's), at least 10 px on screen down to the switch, always smaller than its title. It was a 10-px
  // screen constant, which outgrew the title below z ≈ .55. Below the switch it is frozen and scales with the map (F4).
  // N9 (founder, 5 Dec: "the project status bar gets cut on the bottom"): a project's metadata shares the title's ONE line,
  // and its chips are 1.6 to 1.8 meta tall (header-row.css), centred near the title's x-height middle, with icons that stand on
  // the shared baseline. In a short band the title shrinks to fit (font = band / 1.25) but the meta's screen floor did not, so
  // the chips outgrew the line, their baseline went deeper than the title's and pushed the whole row (title included) past
  // the band's bottom, where the header's foreignObject clips it (band 18 at 70 %: 3.8 world px). The band is the container's
  // geometry and does not grow, so the meta gives way: never more than PROJECT_META_OF_BAND of the band (the tallest frame, the
  // ⧗ pill, ends .45 meta under the title's baseline, which sits .8 of the line down; .44 leaves a margin). Inert where the band has room
  // (100 %: meta 10, the cap 11.4 in a 26 band); header-band-fit.n9.guard.test.ts holds every painted part inside.
  const fit = project ? band * PROJECT_META_OF_BAND : Infinity
  const meta = Math.min(font * .9, fit, Math.max(font * (project ? 10 / 18 : 10 / 15), 10 / Math.max(z, CARD_ZOOM.freezeBelow)))
  return { metadata, reveal, font, icon: font, titleLine, control: font, meta }
}

/** The ring check is 14px wide at a 4px outset: 3px reaches inside its owner.
 * Keep content another pixel beyond it on both horizontal edges. */
export function headerInsets(zoom: number): Insets {
  const horizontal = Math.max(8, CARD_CHROME_INSET_PX / Math.max(.001, zoom))
  return { left: horizontal, right: horizontal, top: 4, bottom: 4 }
}

/** 201: the group collapse control's hit square in SCREEN px, whatever the zoom (WCAG 2.5.8 target size). */
export const GROUP_CHEVRON_HIT_PX = 24
/** The header row's gap between its slots (slot 1 → glyph → title), world px. The row's CSS reads it (`--header-gap`), so
 *  the chevron's hit (below) and the drawn row agree on where the title text starts. */
export const HEADER_GAP = 4
/** Screen px kept clear between the chevron's hit and the title text. */
const CHEVRON_TEXT_CLEAR_PX = 2

/** A group's collapse control hit rect, world px (Cards D r2; founder, verifier C on 210: at his saved zoom .219 a group
 *  title draws 2.4 px and the 24 px square covered "Backend" whole, so clicking the name collapsed the group). Centred on
 *  slot 1, where the glyph draws: the GROUP_CHEVRON_HIT_PX screen square wherever that clears the title; where it would
 *  reach the title's text, it narrows (symmetrically, so the glyph stays centred) to end CHEVRON_TEXT_CLEAR_PX short of
 *  it, and never below the drawn glyph, so the control stays clickable at every zoom. The title wins: it selects. */
export function groupChevronHit(row: { left: number; top: number; right: number; bottom: number }, plan: { control: number; icon: number; font: number }, zoom: number) {
  // 209 r3 (composed with the type ramp): a group title is 15 world px, so zoomed in (z 2) its glyph is 30 screen px, larger
  // than the 24 px square; the hit is then the glyph, in both directions, so every part of the drawn chevron clicks.
  const z = Math.max(.001, zoom), half = Math.max(GROUP_CHEVRON_HIT_PX / z, plan.font) / 2, cx = row.left + plan.control / 2, cy = (row.top + row.bottom) / 2
  const textLeft = row.left + plan.control + HEADER_GAP + plan.icon + HEADER_GAP
  const halfX = Math.max(plan.font / 2, Math.min(half, textLeft - CHEVRON_TEXT_CLEAR_PX / z - cx))
  return { left: cx - halfX, top: cy - half, right: cx + halfX, bottom: cy + half }
}
