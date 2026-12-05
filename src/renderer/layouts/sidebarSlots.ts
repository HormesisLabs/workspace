// ── Sidebar row gutter ─────────────────────────────────────────────
// Every sidebar row is [accent slot][icon-or-dot slot][label]. Each leading
// decoration gets a FIXED-WIDTH slot that is always in flow — empty and
// transparent when it doesn't apply — so a label's x position never depends on
// the row's state. Conditionally rendering these (or sizing the icon slot to
// whatever icon happened to load) is what made the list read ragged: an
// image-icon project's name sat 2px right of a fallback-glyph project's, and a
// group's own tabs sat 3px LEFT of the group header naming them.
//
// The numbers are chosen so that, per depth level, one text origin holds:
//   tab row     : 3 (accent) + 6 (gap) + 8 (dot)  + 6 (gap) = 23
//   group header: 6 (pl) + 12 (chevron) + 4 + 14 (folder) + 4 = 40, which
//                 equals its tab rows' 17 (rail indent) + 23.
// Change one, re-measure the others.
export const ROW_GAP = 'gap-1.5'
/** Active-row accent rail slot. Present on every tab row — width only, so the
 *  gutter math above holds on every row; ACCENT_RAIL paints and stretches it
 *  on the one active row. */
export const ACCENT_SLOT = 'sb-rail flex-shrink-0 w-[3px]'
/** The painted Tier-1 rail: the slot stretched to the FULL row and filled with
 *  the selection colour (424: --selection, the same as the map's ring; it was
 *  the accent, which is the working colour). Full height, not a 16px tick — the rail is found by scanning
 *  one narrow column, and a column of stubs at varying y is a worse scan than
 *  an edge-to-edge bar. The negative margin must mirror SIDEBAR_ROW_PADDING's
 *  vertical padding; change one, change both. */
export const ACCENT_RAIL = 'self-stretch -my-[6px] bg-[rgb(var(--selection))]'
/** Status glyph slot (the 12 px circle-family state icon, GUIDELINES §18.2);
 *  colour dots for non-agent tabs are drawn 8 px inside it. Reserved either way. */
export const DOT_SLOT = 'flex-shrink-0 w-3 h-3 flex items-center justify-center'
/** Disclosure-caret slot — reserved even on rows with nothing to expand. */
export const CARET_SLOT = 'flex-shrink-0 w-3'
/** Project/group identity-icon slot. A fixed box so a 16px image icon and a
 *  14px stroke glyph put their row's label at the same x. */
export const ICON_SLOT = 'flex-shrink-0 w-4 h-4 flex items-center justify-center'

/** Small project-icon slot used by compact rows (the Recent list, the status
 *  bar's chips). Always present, empty when a project has no icon — a project
 *  without one must still occupy the column, or every row without an icon pulls
 *  its label left and the list reads ragged. Same rule as ICON_SLOT, one size
 *  down. */
export const CHIP_ICON_SLOT = 'flex-shrink-0 w-3 h-3 flex items-center justify-center'

// ── Sidebar ROW type scale ─────────────────────────────────────────
// A Recent row and a tab row in the project tree point at THE SAME OBJECT —
// one is a shortlist of tabs, the other is all of them arranged by project.
// They were drawn at different scales (14px/5px padding in the tree, 11px/3px
// in Recent), and different sizes read as different KINDS of thing: Recent
// looked like metadata about the tree rather than a second view of it.
//
// So the scale lives here, once, and both lists consume it. The section
// headers already share one component (SectionHeader) for the same reason.
//
// Measured, because the Recent list derives a fixed max-height from a row
// count and the drag handle snaps to whole rows — both need the real number:
//   text-xs line-height 16px + py-[6px] top and bottom = 28px, the approved
//   sheet's row (mock board 1, GUIDELINES §3.7: rows are 28 px and never change
//   height with state).
// Change the padding or the text size and SIDEBAR_ROW_HEIGHT_PX moves with it.
export const SIDEBAR_ROW_TEXT = 'text-xs'
export const SIDEBAR_ROW_PADDING = 'pl-0 pr-1 py-[6px]'
export const SIDEBAR_ROW_HEIGHT_PX = 28

/** The row shell both lists build on: gutter, padding, type scale, radius. */
export const SIDEBAR_ROW_BASE =
  `w-full flex items-center ${ROW_GAP} ${SIDEBAR_ROW_PADDING} rounded ${SIDEBAR_ROW_TEXT} transition-colors`

/** A row at rest, and its hover. Hover is not selection: --bg-panel IS the
 *  sidebar's background, so it used to give no feedback at all. */
export const SIDEBAR_ROW_IDLE =
  'text-[rgb(var(--fg))]/85 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'

/**
 * TIER 1 — THE SELECTION. The tab on screen right now.
 *
 * Exactly one TAB is selected, and it is marked WHEREVER IT APPEARS. If the
 * active pane is in both Recent and the project tree, both rows get this: that
 * is one thing shown twice, not two things competing. What must never happen is
 * two DIFFERENT tab ids both looking selected — which was the AJ bug, where
 * every project's last-active tab claimed Tier 1.
 *
 * Shared so the two lists are identical BY CONSTRUCTION. A weaker variant in
 * Recent would leave the human wondering whether the two marks mean different
 * things; they do not.
 *
 * The mark is all three together: the full-height accent RAIL (ACCENT_RAIL, in
 * the row's leading slot), the deeper --bg-selected FILL, and heavier text.
 *
 * The fill was briefly removed on the theory that a rail alone is the cleaner
 * cue — positionally consistent, one narrow column to scan, no background
 * comparison. In use that reads as no selection at all: the ROW never looks
 * picked, and a selected row looking picked is the oldest idiom in every list
 * control there is. So both, doing different jobs: the rail is what you find
 * peripherally, the fill is what confirms "this row" once you're looking.
 *
 * Tier 2 keeps its own paler fill, so the two are ordered rather than
 * competing — deeper fill + rail + weight beats paler fill and nothing else.
 */
export const SIDEBAR_ROW_SELECTED =
  'bg-[rgb(var(--bg-selected))] text-[rgb(var(--fg))] font-semibold'

/**
 * TIER 2 — a project's last-active tab: where you would land if you came back
 * to that project. A hint, not a state, so it is the paler fill and NOTHING
 * else — no accent edge, no weight, no icon emphasis.
 *
 * DELIBERATELY ABSENT FROM RECENT. "Where you'd return in this project" has no
 * meaning in a cross-project list, and several of them there would be exactly
 * the competing-selections problem Tier 2 exists to avoid.
 */
export const SIDEBAR_ROW_RETURN_HINT =
  'bg-[rgb(var(--bg-selected-weak))] text-[rgb(var(--fg))]/85 hover:text-[rgb(var(--fg))]'

/** Secondary text ON a row — the project name beside a Recent row's title, and
 *  anything else that qualifies rather than names the row. Same size as the
 *  label (they are one sentence); the colour is what makes it secondary. */
export const SIDEBAR_ROW_SECONDARY = 'text-[rgb(var(--fg-muted))]'

/** Punctuation between a row's parts — separators, and timestamps when they
 *  arrive. One step fainter than secondary: it is structure, not content. */
export const SIDEBAR_ROW_SEPARATOR = 'text-[rgb(var(--fg-faint))]'

/**
 * Sizing for an interactive control that sits INSIDE a window drag region.
 *
 * Any `button` / `[role=button]` inside `.draggable-region` is opted out of
 * dragging by index.css — correctly, so clicks reach it. The trap is that the
 * opt-out covers the element's whole BOX, not the glyph you can see: a 32px
 * button holding a 20px logo, centred in a 40px rail, silently ate the entire
 * strip and left ~4px of draggable window on each side. The window then feels
 * like it cannot be dragged by "empty space" that is not actually empty.
 *
 * So: controls in a drag region are sized to their hit area and no larger.
 * Everything around them stays window-draggable.
 */
export const DRAG_SAFE_CONTROL =
  'w-6 h-6 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors'
