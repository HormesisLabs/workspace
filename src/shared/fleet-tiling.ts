/**
 * A3 (358, founder card b251fca3 "Fix all 7"): the geometry of Tile fleet. Pure, shared by main (TabStore.tileFleet)
 * and the renderer (which reports the grid's size).
 *
 * Before: rows of ceil(n / rows) and the remainder as a last row, sized by equal AREA, so the 31st pane was a 21 px
 * full-width strip (tmp/next191/358/A1-FINDINGS.md §9). Now:
 *   - every row has the same height, and rows differ by at most one pane (31 → one row of 6, five rows of 5);
 *   - each row's panes split its width evenly;
 *   - a tab never holds more panes than can each show a readable terminal, measured in character cells: past that the
 *     fleet goes on in another tab instead of shrinking further.
 */

/** The terminal grid's drawing area and the terminal's cell, as the renderer last measured them. */
export interface GridArea { widthPx: number; heightPx: number; cellWidthPx: number; cellHeightPx: number }

/** The smallest pane that still shows a readable terminal: half a standard 80-column line, and enough lines for an
 *  agent's prompt box plus a few lines of its output. Measured in cells, so a larger font or a smaller window gets
 *  fewer panes per tab, never smaller ones. */
export const READABLE_PANE_CELLS = { cols: 40, rows: 8 } as const

/** What a pane in the grid spends on chrome, in px, from the renderer's classes (pinned by fleet-tiling.test.ts):
 *  the frame's `p-0.5` and 1 px border (TerminalSplitTree.tsx PaneFrame), the header's `h-7` + `border-b`, the
 *  terminal's `p-1.5` (TerminalPane.tsx), and the 6 px resize handle between panes (`w-1.5` / `h-1.5`). */
export const PANE_CHROME_PX = { x: 2 * 2 + 2 * 1 + 2 * 6, y: 2 * 2 + 2 * 1 + 28 + 1 + 2 * 6, gutter: 6 } as const

/** Tile fleet docks the chief's in-process subagents panel at this share of the width (TabStore.tileFleet). */
export const SUBAGENTS_PANEL_SHARE = 0.28

/** Rows for `n` panes: ceil(sqrt(n)) rows (as before), the panes spread so rows differ by at most one, fuller rows
 *  first. 31 → [6, 5, 5, 5, 5, 5]; 13 → [4, 3, 3, 3]; 5 → [2, 2, 1]. */
export function evenRows(n: number): number[] {
  if (!Number.isFinite(n) || n < 1) return []
  const rows = Math.ceil(Math.sqrt(n)), base = Math.floor(n / rows), extra = n % rows
  return Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0))
}

/** The cells one pane of a `k`-pane grid gets on an area `widthPx` × `heightPx`. */
export function paneCells(k: number, widthPx: number, area: GridArea): { cols: number; rows: number } {
  const rows = evenRows(k), R = rows.length, C = Math.max(...rows)
  const w = (widthPx - (C - 1) * PANE_CHROME_PX.gutter) / C, h = (area.heightPx - (R - 1) * PANE_CHROME_PX.gutter) / R
  return { cols: Math.floor((w - PANE_CHROME_PX.x) / area.cellWidthPx), rows: Math.floor((h - PANE_CHROME_PX.y) / area.cellHeightPx) }
}

const readable = (c: { cols: number; rows: number }) => c.cols >= READABLE_PANE_CELLS.cols && c.rows >= READABLE_PANE_CELLS.rows

/** The most panes a tab of this width holds with every one readable (and every smaller count readable too); 0 when not
 *  even one pane is. */
function capacity(widthPx: number, area: GridArea, upTo: number): number {
  let k = 0
  while (k < upTo && readable(paneCells(k + 1, widthPx, area))) k++
  return k
}

/** A believable measurement: anything else (none yet, a hidden grid, garbage over IPC) tiles in one tab as before. */
export function validGridArea(a: unknown): a is GridArea {
  const v = a as Partial<GridArea> | null | undefined
  const ok = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  return !!v && ok(v.widthPx, 50, 20_000) && ok(v.heightPx, 50, 20_000) && ok(v.cellWidthPx, 2, 100) && ok(v.cellHeightPx, 4, 200)
}

/**
 * How many panes go in each tab, first tab first. One tab when the area is unknown, or when every pane fits readably,
 * or when not even a lone pane would be readable (more tabs could not help). Otherwise the fewest tabs that keep every
 * pane readable, the panes spread evenly over them (31 at 1280 × 800 → 6, 5, 5, 5, 5, 5, not 8, 8, 8, 7 or 9, 9, 9, 4).
 * `firstWidthShare`: the first tab's grid gets only this share of the width (the chief's subagents panel beside it).
 */
export function fleetPages(n: number, area: GridArea | null | undefined, firstWidthShare = 1): number[] {
  if (n < 1) return []
  if (!validGridArea(area)) return [n]
  const firstWidth = firstWidthShare >= 1 ? area.widthPx : (area.widthPx - PANE_CHROME_PX.gutter) * firstWidthShare
  const rest = capacity(area.widthPx, area, n)
  if (rest === 0) return [n]
  const first = Math.max(1, capacity(firstWidth, area, n))
  if (n <= first) return [n]
  const tabs = 1 + Math.ceil((n - first) / rest)
  const even = spread(n, tabs)
  if (even[0] <= first) return even
  return [first, ...spread(n - first, tabs - 1)]
}

/** `n` over `parts`, differing by at most one, larger first. */
function spread(n: number, parts: number): number[] {
  const base = Math.floor(n / parts), extra = n % parts
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0))
}
