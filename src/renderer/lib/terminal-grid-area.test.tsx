/** A3 (358): the terminal grid reports its box and the terminal's cell to main (src/renderer/lib/terminal-grid-area.ts),
 *  so Tile fleet keeps every pane readable whichever caller tiles. */
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { measureCell, useReportGridArea } from './terminal-grid-area'
import { setTerminalPrefs } from './terminal-prefs'

let size = { width: 952, height: 706 }
let observed: Array<() => void> = []
beforeEach(() => {
  localStorage.clear()
  observed = []
  vi.stubGlobal('ResizeObserver', class { constructor(private cb: () => void) {} observe() { observed.push(this.cb) } disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0 }) // ran at once: no frame left pending
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const grid = this.dataset.grid === 'area'
    const w = grid ? size.width : 0, h = grid ? size.height : 0
    return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON() {} } as DOMRect
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function Grid({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useReportGridArea(ref, enabled)
  return <div ref={ref} data-grid="area" />
}

describe('A3 useReportGridArea', () => {
  it('reports the box and cell on mount, again only when a whole pixel moves, and after a font change', () => {
    const report = vi.fn()
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { reportGridArea: report } }
    render(<Grid enabled />)
    expect(report).toHaveBeenCalledTimes(1)
    const cell = measureCell({ fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2 })
    expect(report).toHaveBeenLastCalledWith({ widthPx: 952, heightPx: 706, ...cell })
    act(() => { size = { width: 952.3, height: 706.2 }; observed.forEach((cb) => cb()) })
    expect(report, 'a sub-pixel change sends nothing').toHaveBeenCalledTimes(1)
    act(() => { size = { width: 1400, height: 986 }; observed.forEach((cb) => cb()) })
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ widthPx: 1400, heightPx: 986 }))
    act(() => { setTerminalPrefs({ fontSize: 20 }) })
    expect(report).toHaveBeenCalledTimes(3)
    expect(report.mock.lastCall![0].cellHeightPx).toBeGreaterThan(cell.cellHeightPx)
    size = { width: 952, height: 706 }
  })

  it('sends nothing while disabled (the Home dock, or the fleet feature off) or while the grid has no size', () => {
    const report = vi.fn()
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { reportGridArea: report } }
    render(<Grid enabled={false} />)
    expect(report).not.toHaveBeenCalled()
    cleanup()
    size = { width: 0, height: 0 }
    render(<Grid enabled />)
    expect(report).not.toHaveBeenCalled()
    size = { width: 952, height: 706 }
  })
})
