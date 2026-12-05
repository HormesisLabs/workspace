/**
 * A3 (358): the terminal grid's size and cell, as the renderer last measured them (TerminalGrid reports it on
 * IPC.TERMINAL_GRID_AREA whenever its size or the terminal font changes). Tile fleet reads it to decide how many panes
 * a tab can hold readably (`fleetPages`, src/shared/fleet-tiling.ts), whichever caller asks: the pane menu, the
 * chief's chip, the HTTP API or `workspace.layout.tileFleet`. Nothing reported yet: one tab, as before.
 */
import { validGridArea, type GridArea } from '../../shared/fleet-tiling'

let last: GridArea | null = null

/** Keep a report; anything that is not a believable measurement is ignored (returns false). */
export function noteGridArea(area: unknown): boolean {
  if (!validGridArea(area)) return false
  last = { widthPx: area.widthPx, heightPx: area.heightPx, cellWidthPx: area.cellWidthPx, cellHeightPx: area.cellHeightPx }
  return true
}

export function lastGridArea(): GridArea | null {
  return last
}

/** Tests only. */
export function __resetGridArea(): void {
  last = null
}
