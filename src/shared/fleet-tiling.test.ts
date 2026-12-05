/** A3 (358): Tile fleet's rows and tabs (src/shared/fleet-tiling.ts). Areas are A1's pane areas (window less the 328 px
 *  sidebar, top row, status bar and tab strip: tmp/next191/358/a1-render/tile-fleet.a1.test.tsx) with a 13 px terminal
 *  cell (7.8 × 18 px). */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { evenRows, fleetPages, paneCells, validGridArea, PANE_CHROME_PX, READABLE_PANE_CELLS, SUBAGENTS_PANEL_SHARE, type GridArea } from './fleet-tiling'

const cell = { cellWidthPx: 7.8, cellHeightPx: 18 }
const W1280: GridArea = { widthPx: 1280 - 328, heightPx: 800 - 38 - 24 - 32, ...cell }
const W1728: GridArea = { widthPx: 1728 - 328, heightPx: 1080 - 38 - 24 - 32, ...cell }

describe('A3 evenRows: rows differ by at most one pane', () => {
  it.each([
    [2, [1, 1]], [3, [2, 1]], [4, [2, 2]], [5, [2, 2, 1]], [7, [3, 2, 2]], [12, [3, 3, 3, 3]], [13, [4, 3, 3, 3]],
    [31, [6, 5, 5, 5, 5, 5]],
  ])('%i panes → %j', (n, rows) => {
    expect(evenRows(n)).toEqual(rows)
  })

  it('never a row of one beside rows of many, for every count up to 200', () => {
    for (let n = 1; n <= 200; n++) {
      const rows = evenRows(n)
      expect(rows.reduce((a, b) => a + b, 0)).toBe(n)
      expect(Math.max(...rows) - Math.min(...rows), `${n}: ${rows}`).toBeLessThanOrEqual(1)
      expect(rows.length).toBe(Math.ceil(Math.sqrt(n)))
    }
  })
})

describe('A3 fleetPages: a tab holds only readable panes', () => {
  it.each([
    ['1280', W1280, 5, [5]], ['1280', W1280, 7, [4, 3]], ['1280', W1280, 12, [6, 6]], ['1280', W1280, 13, [5, 4, 4]],
    ['1280', W1280, 31, [6, 5, 5, 5, 5, 5]],
    ['1728', W1728, 5, [5]], ['1728', W1728, 7, [7]], ['1728', W1728, 12, [12]], ['1728', W1728, 13, [13]], ['1728', W1728, 31, [16, 15]],
  ])('%s wide, %i panes → %j', (_w, area, n, pages) => {
    const got = fleetPages(n, area)
    expect(got).toEqual(pages)
    // Every tab's panes are readable, and one more pane in the fullest tab would not be (the floor, not a count, decides).
    for (const k of got) {
      const c = paneCells(k, area.widthPx, area)
      expect(c.cols).toBeGreaterThanOrEqual(READABLE_PANE_CELLS.cols)
      expect(c.rows).toBeGreaterThanOrEqual(READABLE_PANE_CELLS.rows)
    }
    // And no fewer tabs would do: spread over one tab less, the fullest tab would hold a pane count that is unreadable.
    if (got.length > 1) {
      const fullest = Math.ceil(n / (got.length - 1))
      const unreadable = Array.from({ length: fullest }, (_, i) => paneCells(i + 1, area.widthPx, area))
        .some(c => c.cols < READABLE_PANE_CELLS.cols || c.rows < READABLE_PANE_CELLS.rows)
      expect(unreadable, `${n} panes in ${got.length - 1} tabs`).toBe(true)
    }
  })

  it('a bigger font gets fewer panes per tab, never smaller panes', () => {
    const big = { ...W1728, cellWidthPx: 10.2, cellHeightPx: 24 }
    expect(fleetPages(13, big).length).toBeGreaterThan(1)
    for (const k of fleetPages(13, big)) expect(paneCells(k, big.widthPx, big).cols).toBeGreaterThanOrEqual(READABLE_PANE_CELLS.cols)
  })

  it('the chief\'s subagents panel narrows only the first tab', () => {
    const share = 1 - SUBAGENTS_PANEL_SHARE
    const pages = fleetPages(31, W1728, share)
    expect(pages.reduce((a, b) => a + b, 0)).toBe(31)
    const firstWidth = (W1728.widthPx - PANE_CHROME_PX.gutter) * share
    expect(paneCells(pages[0], firstWidth, W1728).cols).toBeGreaterThanOrEqual(READABLE_PANE_CELLS.cols)
    for (const k of pages.slice(1)) expect(paneCells(k, W1728.widthPx, W1728).cols).toBeGreaterThanOrEqual(READABLE_PANE_CELLS.cols)
    expect(pages[0]).toBeLessThan(fleetPages(31, W1728)[0])
  })

  it('one tab when nothing was measured, the measurement is garbage, or not even one pane would be readable', () => {
    expect(fleetPages(31, null)).toEqual([31])
    expect(fleetPages(31, { widthPx: Number.NaN, heightPx: 700, cellWidthPx: 7.8, cellHeightPx: 18 } as GridArea)).toEqual([31])
    expect(fleetPages(31, { widthPx: 200, heightPx: 120, ...cell })).toEqual([31])
    expect(validGridArea({ widthPx: '952', heightPx: 706, ...cell })).toBe(false)
    expect(validGridArea(W1280)).toBe(true)
  })
})

describe('A3 the pane chrome in px is the renderer\'s', () => {
  // If a class here changes, PANE_CHROME_PX must follow: it is what a "readable pane" is measured against.
  it('frame p-0.5 + border, header h-7 + border-b, terminal p-1.5, 6 px resize handle', () => {
    const tree = readFileSync(join(__dirname, '../renderer/components/terminal/TerminalSplitTree.tsx'), 'utf8')
    const pane = readFileSync(join(__dirname, '../renderer/components/terminal/TerminalPane.tsx'), 'utf8')
    expect(tree).toContain('className={`group/pane flex flex-col h-full w-full p-0.5 relative`}')
    expect(tree).toContain('`flex flex-col h-full rounded-md overflow-hidden border transition-colors')
    expect(tree).toMatch(/pane-strip flex items-center gap-1\.5 h-7 border-b /)
    expect(tree).toContain("? 'w-1.5 bg-transparent")
    expect(tree).toContain(": 'h-1.5 bg-transparent")
    expect(pane).toContain('<div className="absolute inset-0 p-1.5">')
    expect(PANE_CHROME_PX).toEqual({ x: 4 + 2 + 12, y: 4 + 2 + 28 + 1 + 12, gutter: 6 })
  })
})
