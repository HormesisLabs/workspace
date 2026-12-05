/**
 * Resizable pop-outs (152 §7 addendum): a corner grip and draggable edges on every CardPopover / PopOut (surfaces,
 * judge deck, board), min 320 × 240, max the window minus 32 px margins, the size remembered per KIND (r3),
 * double-click on the grip resets to the fitted size. Pure: the geometry and the store; no React.
 */
export const POPOVER_MIN = { width: 320, height: 240 }
export const POPOVER_MARGIN = 32
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const RESIZE_EDGES: ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
export interface Box { left: number; top: number; width: number; height: number }

export function maxPopoverSize(viewport: { w: number; h: number }): { width: number; height: number } {
  return { width: Math.max(POPOVER_MIN.width, viewport.w - POPOVER_MARGIN), height: Math.max(POPOVER_MIN.height, viewport.h - POPOVER_MARGIN) }
}
export function clampPopoverSize(size: { width: number; height: number }, viewport: { w: number; h: number }): { width: number; height: number } {
  const max = maxPopoverSize(viewport)
  return { width: Math.round(Math.max(POPOVER_MIN.width, Math.min(max.width, size.width))), height: Math.round(Math.max(POPOVER_MIN.height, Math.min(max.height, size.height))) }
}

/** The box after dragging `edge` by (dx, dy) from `start` (§30: pointer-exact). The opposite edge stays put; the size is
 *  clamped to min / max, and the dragged edge stops at the viewport's margin — so a north or west drag never pushes
 *  the far side and never leaves the window. */
export function resizeBox(start: Box, edge: ResizeEdge, dx: number, dy: number, viewport: { w: number; h: number }): Box {
  const m = EDGE_MARGIN
  let { left, top, width, height } = start
  const right = start.left + start.width, bottom = start.top + start.height
  if (edge.includes('e')) width = Math.min(start.width + dx, viewport.w - m - start.left)
  if (edge.includes('s')) height = Math.min(start.height + dy, viewport.h - m - start.top)
  if (edge.includes('w')) width = Math.min(start.width - dx, right - m)
  if (edge.includes('n')) height = Math.min(start.height - dy, bottom - m)
  const size = clampPopoverSize({ width, height }, viewport)
  if (edge.includes('w')) left = right - size.width
  if (edge.includes('n')) top = bottom - size.height
  return { left, top, width: size.width, height: size.height }
}
/** How close to the window's edge a dragged edge may go. */
export const EDGE_MARGIN = 12

/** r3: the size is remembered per KIND of pop-out (`surfaces:<pane>` → `surfaces`), so one resize sets every
 *  surfaces popover, every judge card, the board. */
export const sizeKindOf = (key: string | undefined): string | undefined => key?.split(':')[0] || undefined

export const cursorFor = (edge: ResizeEdge): string => ({ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' })[edge]

const SIZE_KEY = 'hw.card-popover.sizes.v2'
export function readPopoverSizes(): Record<string, { width: number; height: number }> { try { return JSON.parse(localStorage.getItem(SIZE_KEY) ?? '{}') } catch { return {} } }
export function readPopoverSize(key: string | undefined, viewport: { w: number; h: number }): { width: number; height: number } | null {
  const kind = sizeKindOf(key)
  if (!kind) return null
  const s = readPopoverSizes()[kind]
  return s && Number.isFinite(s.width) && Number.isFinite(s.height) ? clampPopoverSize(s, viewport) : null
}
export function writePopoverSize(key: string | undefined, size: { width: number; height: number } | null): void {
  const kind = sizeKindOf(key)
  if (!kind) return
  try { const all = readPopoverSizes(); if (size) all[kind] = size; else delete all[kind]; localStorage.setItem(SIZE_KEY, JSON.stringify(all)) } catch { /* session only */ }
}
