/**
 * Window-drag surface contract.
 *
 * Dragging is opt-in via `.draggable-region` (index.css). Two rules keep the
 * opted-in surface actually grabbable, and #105 broke both:
 *
 *  1. A control inside a drag region is sized to its hit area, never larger —
 *     see DRAG_SAFE_CONTROL in layouts/sidebarSlots.ts.
 *  2. Every drag region keeps at least one run of GRAB_MIN contiguous pixels
 *     that no control, handle, or overlay can take. Rule 1 is about a single
 *     element behaving; this one is about what SURVIVES after all of them have
 *     taken their share. The tab strip passed rule 1 — every chip and button in
 *     it is sized to its glyph — and still ended up with 36px of drag left,
 *     split into eighteen 2px slivers between chips.
 *
 * Layout geometry is checked by tests/e2e/drag-region.spec.ts; its region
 * calculation is an approximation, not Chromium's native hit-test result.
 * tests/e2e/window-drag-policy.spec.ts checks the CSS in an isolated Electron
 * window. Neither DOM checks nor synthetic renderer mouse events prove that
 * the operating system moved the window.
 *
 * Only intentional title/header chrome opts in. Never mark an entire pane,
 * canvas, terminal, or scrolling workspace as draggable. Use `.no-drag` or
 * `[data-no-drag]` on custom gesture surfaces and overlapping overlays. Those
 * opt-outs work outside a drag region too (for example a portalled popover).
 * Keep resize handles below header chrome where possible; an overlapping
 * no-drag handle deliberately wins over the underlying title surface.
 */

/**
 * The smallest run of contiguous draggable pixels that a person can hit
 * without aiming.
 *
 * 44px is the platform's own answer — it is the macOS/iOS minimum comfortable
 * target, and it is also roughly the height of a title bar, which is the
 * gesture being replaced here. Anything under ~10px is worse than it sounds on
 * macOS: the window's outer few pixels are the OS resize hot zone, so a thin
 * rail at the top edge yields a resize cursor rather than a drag.
 */
export const GRAB_MIN = 44

/**
 * A reserved, always-present grab handle inside a horizontal drag region.
 *
 * The tab strip is draggable everywhere a tab is not — which is plenty until
 * the tabs fill it, and then it is nothing. Height cannot fix that: the strip
 * is 36px and the chips are 29px, so the band above them is 3.5px, and growing
 * the strip enough to matter costs a row in an app whose whole point is that
 * rows are scarce. Width is the cheap axis — tabs already scroll, so the strip
 * can give up GRAB_MIN pixels of it and lose nothing but half a tab of
 * visibility.
 *
 * `flex-shrink-0` and an explicit width are the load-bearing part: this must
 * sit OUTSIDE the scrolling tab list so no number of tabs can consume it.
 */
export const DRAG_GUTTER = 'flex-shrink-0 w-11 self-stretch'
