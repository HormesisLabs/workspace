import { beforeEach, describe, expect, it } from 'vitest'
import { clampPopoverSize, readPopoverSize, resizeBox, sizeKindOf, writePopoverSize } from './popover-resize'

const vp = { w: 1512, h: 945 }
describe('popover resize (§7 addendum)', () => {
  beforeEach(() => localStorage.clear())
  it('clamps to 320×240 and the window minus 32', () => {
    expect(clampPopoverSize({ width: 100, height: 100 }, vp)).toEqual({ width: 320, height: 240 })
    expect(clampPopoverSize({ width: 5000, height: 5000 }, vp)).toEqual({ width: 1480, height: 913 })
  })
  it('§30: the dragged edge follows the pointer and the opposite edge stays put — the grip grows from the top-left, a west/north drag moves that edge only and stops at the minimum', () => {
    const start = { left: 400, top: 200, width: 420, height: 300 }
    expect(resizeBox(start, 'se', 100, 50, vp)).toEqual({ left: 400, top: 200, width: 520, height: 350 })
    // Priya on r2: W drag −60 must move the WEST edge −60 and leave the east edge where it was.
    expect(resizeBox(start, 'w', -60, 0, vp)).toEqual({ left: 340, top: 200, width: 480, height: 300 })
    expect(resizeBox(start, 'w', 60, 0, vp)).toEqual({ left: 460, top: 200, width: 360, height: 300 })
    expect(resizeBox(start, 'n', 0, -36, vp)).toEqual({ left: 400, top: 164, width: 420, height: 336 })
    expect(resizeBox(start, 'nw', 500, 500, vp)).toEqual({ left: 500, top: 260, width: 320, height: 240 })
  })
  it('the dragged edge stops 12 px inside the window (never pushes the far side, never leaves the window)', () => {
    const start = { left: 400, top: 200, width: 420, height: 300 }
    expect(resizeBox(start, 'e', 5000, 0, vp)).toEqual({ left: 400, top: 200, width: 1100, height: 300 })
    expect(resizeBox(start, 's', 0, 5000, vp)).toEqual({ left: 400, top: 200, width: 420, height: 733 })
    expect(resizeBox(start, 'w', -5000, 0, vp)).toEqual({ left: 12, top: 200, width: 808, height: 300 })
    expect(resizeBox(start, 'n', 0, -5000, vp)).toEqual({ left: 400, top: 12, width: 420, height: 488 })
    // The window-minus-32 cap still holds when the panel starts at the margin.
    expect(resizeBox({ left: 12, top: 12, width: 420, height: 300 }, 'se', 5000, 5000, vp)).toEqual({ left: 12, top: 12, width: 1480, height: 913 })
  })
  it('remembers a size per KIND of pop-out (r3) and clamps what it reads back; null forgets it', () => {
    expect([sizeKindOf('surfaces:p1'), sizeKindOf('judge:abc'), sizeKindOf('board'), sizeKindOf(undefined), sizeKindOf('')]).toEqual(['surfaces', 'judge', 'board', undefined, undefined])
    writePopoverSize('surfaces:p1', { width: 700, height: 500 })
    expect(readPopoverSize('surfaces:p1', vp)).toEqual({ width: 700, height: 500 })
    expect(readPopoverSize('surfaces:p2', vp), 'another surfaces popover shares it').toEqual({ width: 700, height: 500 })
    expect(readPopoverSize('judge:c1', vp), 'a judge card does not').toBeNull()
    expect(readPopoverSize('surfaces:p1', { w: 600, h: 400 })).toEqual({ width: 568, height: 368 })
    writePopoverSize('surfaces:p2', null)
    expect(readPopoverSize('surfaces:p1', vp)).toBeNull()
    expect(readPopoverSize(undefined, vp)).toBeNull()
  })
})
