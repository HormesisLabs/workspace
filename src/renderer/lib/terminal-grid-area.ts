/**
 * A3 (358): the terminal grid tells main its size and the terminal's cell, so Tile fleet can keep every pane readable
 * (`fleetPages`, src/shared/fleet-tiling.ts; main keeps the last report in services/terminal-grid-area.ts). Sent when
 * the grid's box or the terminal font changes, at most once a frame, and only when a whole pixel moved.
 */
import { useEffect, type RefObject } from 'react'
import { loadTerminalPrefs, type TerminalPrefs } from './terminal-prefs'
import type { GridArea } from '../../shared/fleet-tiling'

/** The cell xterm will draw for these prefs, measured the way xterm measures it (a run of 'W' in the font, height at
 *  the line's normal height, times lineHeight). Without layout (jsdom) it falls back to the font's usual proportions. */
export function measureCell(prefs: TerminalPrefs, doc: Document = document): { cellWidthPx: number; cellHeightPx: number } {
  const span = doc.createElement('span')
  span.textContent = 'W'.repeat(32)
  span.setAttribute('aria-hidden', 'true')
  span.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre;line-height:normal;font-family:${prefs.fontFamily};font-size:${prefs.fontSize}px`
  doc.body.appendChild(span)
  const box = span.getBoundingClientRect()
  span.remove()
  const charW = box.width > 0 ? box.width / 32 : prefs.fontSize * 0.6
  const charH = box.height > 0 ? box.height : Math.ceil(prefs.fontSize * 1.17)
  return { cellWidthPx: charW, cellHeightPx: Math.floor(charH * prefs.lineHeight) }
}

export function gridAreaOf(el: HTMLElement, cell: { cellWidthPx: number; cellHeightPx: number }): GridArea | null {
  const { width, height } = el.getBoundingClientRect()
  if (!(width > 0 && height > 0)) return null
  return { widthPx: Math.round(width), heightPx: Math.round(height), ...cell }
}

const sameArea = (a: GridArea | null, b: GridArea) => !!a && a.widthPx === b.widthPx && a.heightPx === b.heightPx
  && Math.abs(a.cellWidthPx - b.cellWidthPx) < 0.01 && Math.abs(a.cellHeightPx - b.cellHeightPx) < 0.01

/** Reports `ref`'s box while `enabled` (the main grid, not the Home dock's one-pane view). */
export function useReportGridArea(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const el = ref.current, report = window.workspace?.tabs?.reportGridArea
    if (!enabled || !el || typeof report !== 'function') return
    let cell = measureCell(loadTerminalPrefs()), last: GridArea | null = null, frame = 0
    const send = () => {
      frame = 0
      const area = gridAreaOf(el, cell)
      if (!area || sameArea(last, area)) return
      last = area
      report(area)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(send) }
    const onPrefs = () => { cell = measureCell(loadTerminalPrefs()); schedule() }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(el)
    window.addEventListener('workspace-terminal-prefs-changed', onPrefs)
    schedule()
    return () => {
      observer?.disconnect()
      window.removeEventListener('workspace-terminal-prefs-changed', onPrefs)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [ref, enabled])
}
