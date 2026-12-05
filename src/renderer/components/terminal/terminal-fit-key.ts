/** One small key per mounted pane, never a transcript or terminal cache.
 * Include current terminal dimensions so an external resize invalidates it.
 * Font and DPR changes must remeasure even when CSS bounds are unchanged.
 */
export function terminalFitKey(width: number, height: number, term: {
  cols: number
  rows: number
  options?: { fontFamily?: string; fontSize?: number; lineHeight?: number; letterSpacing?: number; fontWeight?: string | number; fontWeightBold?: string | number }
}, dpr: number): string {
  const o = term.options
  return JSON.stringify([width, height, dpr, term.cols, term.rows,
    o?.fontFamily, o?.fontSize, o?.lineHeight, o?.letterSpacing, o?.fontWeight, o?.fontWeightBold])
}
