import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CardPopover, covers, placePopover } from './CardPopover'

afterEach(() => { cleanup(); localStorage.clear() })
const vp = { w: 1512, h: 945 }
const size = { width: 420, height: 500 }
const card = (x: number, y = 300) => ({ x, y, width: 232, height: 96 })
const glyph = (c: { x: number; y: number; width: number; height: number }) => ({ x: c.x + c.width - 40, y: c.y + c.height - 12, width: 34, height: 18 })

describe('placePopover (152 §7)', () => {
  it('sits to the right of a card with room, arrow at the glyph, never covering the card', () => {
    const c = card(300), p = placePopover(glyph(c), c, size, vp)
    expect(p.side).toBe('right'); expect(p.left).toBe(c.x + c.width + 10)
    expect(covers(p, c)).toBe(false)
    expect(p.top + p.arrow).toBeCloseTo(glyph(c).y + 9, 0)
  })
  it('flips to the left at the right edge, below when neither side has room, above at the bottom', () => {
    const right = card(1512 - 232 - 20), pl = placePopover(glyph(right), right, size, vp)
    expect(pl.side).toBe('left'); expect(covers(pl, right)).toBe(false); expect(pl.left).toBeGreaterThanOrEqual(12)
    const narrow = { w: 700, h: 945 }, mid = card(150), pb = placePopover(glyph(mid), mid, size, narrow)
    expect(pb.side).toBe('below'); expect(covers(pb, mid)).toBe(false); expect(pb.left + pb.width).toBeLessThanOrEqual(narrow.w - 12)
    const low = card(150, 800), pa = placePopover(glyph(low), low, { width: 420, height: 300 }, narrow)
    expect(pa.side).toBe('above'); expect(covers(pa, low)).toBe(false); expect(pa.top).toBeGreaterThanOrEqual(12)
  })
  it('stays inside the viewport at the left edge', () => {
    const c = card(0), p = placePopover(glyph(c), c, size, vp)
    expect(p.left).toBeGreaterThanOrEqual(12); expect(p.top).toBeGreaterThanOrEqual(12); expect(p.top + p.height).toBeLessThanOrEqual(vp.h - 12)
  })
})

describe('CardPopover', () => {
  const open = (props: Partial<Parameters<typeof CardPopover>[0]> = {}) => {
    const onClose = vi.fn(), onPin = vi.fn()
    const opener = document.createElement('button'); opener.textContent = 'glyph'; document.body.appendChild(opener); opener.focus()
    const c = card(300)
    const r = render(<CardPopover anchor={glyph(c)} avoid={c} label="Surfaces · Lior" onClose={onClose} onPin={onPin} pinKey="t" opener={opener} header={<h2>Lior · surfaces</h2>} {...props}><button>First</button><p>body</p></CardPopover>)
    return { ...r, onClose, onPin, opener }
  }
  it('is a non-modal dialog with an arrow, focuses its first control, and returns focus to the opener on close', async () => {
    const { onClose, opener, unmount } = open()
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(undefined))) })
    const dialog = screen.getByRole('dialog', { name: 'Surfaces · Lior' })
    expect(dialog).toHaveAttribute('data-side', 'right')
    expect(dialog.querySelector('.card-popover-arrow')).not.toBeNull()
    expect(document.querySelector('.judge-backdrop')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
    fireEvent.keyDown(window, { key: 'Escape' }); expect(onClose).toHaveBeenCalledTimes(1)
    unmount(); expect(document.activeElement).toBe(opener)
  })
  it('closes on a click outside, not inside', () => {
    const { onClose } = open()
    fireEvent.pointerDown(screen.getByText('body')); expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body); expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('Pin makes it a floating panel: no arrow, no click-outside close, draggable by its header, position remembered', () => {
    const { onPin, onClose, rerender } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    expect(onPin).toHaveBeenCalledWith(true)
    const c = card(300)
    rerender(<CardPopover anchor={glyph(c)} avoid={c} label="Surfaces · Lior" onClose={onClose} onPin={onPin} pinKey="t" pinned header={<h2>Lior · surfaces</h2>}><button>First</button></CardPopover>)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('data-pinned'); expect(dialog.querySelector('.card-popover-arrow')).toBeNull()
    fireEvent.pointerDown(document.body); expect(onClose).not.toHaveBeenCalled()
    const head = dialog.querySelector('.card-popover-head')!
    ;(head as HTMLElement & { setPointerCapture: () => void }).setPointerCapture = () => {}
    act(() => { fireEvent.pointerDown(head, { button: 0, clientX: 600, clientY: 320, pointerId: 1 }); fireEvent.pointerMove(head, { clientX: 700, clientY: 420, pointerId: 1 }); fireEvent.pointerUp(head, { clientX: 700, clientY: 420, pointerId: 1 }) })
    expect(JSON.parse(localStorage.getItem('hw.card-popover.pins.v1')!).t).toBeDefined()
    expect(screen.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('§7 addendum: resizable', () => {
  const open = (props: Partial<Parameters<typeof CardPopover>[0]> = {}) => {
    const c = card(300)
    return render(<CardPopover anchor={glyph(c)} avoid={c} label="Surfaces · Lior" onClose={() => {}} onPin={() => {}} pinKey="surfaces:p1" header={<h2>Lior</h2>} {...props}><p>body</p></CardPopover>)
  }
  const rect = (el: Element, r: { left: number; top: number; width: number; height: number }) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON() {} } as DOMRect)
  // jsdom's window is 1024 × 768: the panel starts at (300, 200) so a 180 × 100 corner drag stays inside the 12 px margin.
  it('has eight handles with the grip at the south-east corner; a corner drag sets the size and remembers it per KIND; double-click resets', () => {
    localStorage.clear()
    const { unmount } = open()
    const dialog = screen.getByRole('dialog')
    const handles = dialog.querySelectorAll('.card-popover-resize')
    expect(handles.length).toBe(8)
    const grip = dialog.querySelector('.card-popover-grip')!
    expect(grip).toHaveAttribute('data-edge', 'se')
    rect(dialog, { left: 300, top: 200, width: 420, height: 400 })
    fireEvent.pointerDown(grip, { pointerId: 1, button: 0, clientX: 720, clientY: 600 })
    fireEvent.pointerMove(grip, { pointerId: 1, clientX: 900, clientY: 700 })
    expect(dialog.style.width).toBe('600px'); expect(dialog.style.height).toBe('500px')
    expect(dialog).toHaveAttribute('data-resized')
    // §30: the anchored popover holds its placement for the gesture — its top-left is exactly where it started.
    expect(dialog).toHaveAttribute('data-held'); expect(dialog.style.left).toBe('300px'); expect(dialog.style.top).toBe('200px')
    rect(dialog, { left: 300, top: 200, width: 600, height: 500 })
    fireEvent.pointerUp(grip, { pointerId: 1, clientX: 900, clientY: 700 })
    expect(JSON.parse(localStorage.getItem('hw.card-popover.sizes.v2')!)).toEqual({ surfaces: { width: 600, height: 500 } })
    unmount()
    // Remembered per kind: the next surfaces popover comes back at 600×500 (another pane too); a judge card does not.
    const again = open(); expect(screen.getByRole('dialog').style.width).toBe('600px'); again.unmount()
    const other = open({ pinKey: 'surfaces:p2' }); expect(screen.getByRole('dialog').style.width).toBe('600px'); other.unmount()
    const judge = open({ pinKey: 'judge:c1' }); expect(screen.getByRole('dialog').style.width).toBe('420px'); judge.unmount()
    const back = open()
    fireEvent.doubleClick(screen.getByRole('dialog').querySelector('.card-popover-grip')!)
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-resized'); expect(screen.getByRole('dialog')).not.toHaveAttribute('data-held')
    expect(localStorage.getItem('hw.card-popover.sizes.v2')).toBe('{}')
    back.unmount()
  })
  it('never goes under 320×240; the dragged edge stops at the window margin, and the size never exceeds the window minus 32', () => {
    localStorage.clear()
    open()
    const dialog = screen.getByRole('dialog'); const grip = dialog.querySelector('.card-popover-grip')!
    rect(dialog, { left: 300, top: 200, width: 420, height: 400 })
    fireEvent.pointerDown(grip, { pointerId: 2, button: 0, clientX: 720, clientY: 600 })
    fireEvent.pointerMove(grip, { pointerId: 2, clientX: 100, clientY: 100 })
    expect(dialog.style.width).toBe('320px'); expect(dialog.style.height).toBe('240px')
    fireEvent.pointerMove(grip, { pointerId: 2, clientX: 9000, clientY: 9000 })
    expect(dialog.style.width).toBe(`${window.innerWidth - 12 - 300}px`); expect(dialog.style.height).toBe(`${window.innerHeight - 12 - 200}px`)
    expect(dialog.style.left).toBe('300px'); expect(dialog.style.top).toBe('200px')
  })
  it('§30 (Priya on r2): on the ANCHORED popover a west drag of −60 moves the west edge −60 and the east edge 0; a south drag near the bottom never moves the top', () => {
    localStorage.clear()
    open()
    const dialog = screen.getByRole('dialog')
    rect(dialog, { left: 300, top: 200, width: 420, height: 400 })
    const w = dialog.querySelector('.card-popover-resize[data-edge="w"]')!
    fireEvent.pointerDown(w, { pointerId: 4, button: 0, clientX: 300, clientY: 400 })
    fireEvent.pointerMove(w, { pointerId: 4, clientX: 240, clientY: 400 })
    expect(dialog.style.left).toBe('240px'); expect(dialog.style.width).toBe('480px')
    expect(parseFloat(dialog.style.left) + parseFloat(dialog.style.width)).toBe(720)
    rect(dialog, { left: 240, top: 200, width: 480, height: 400 })
    fireEvent.pointerUp(w, { pointerId: 4, clientX: 240, clientY: 400 })
    // After the gesture the box stays as dragged (no re-placement jump).
    expect(dialog.style.left).toBe('240px'); expect(dialog.style.top).toBe('200px')
    const s = dialog.querySelector('.card-popover-resize[data-edge="s"]')!
    fireEvent.pointerDown(s, { pointerId: 5, button: 0, clientX: 400, clientY: 600 })
    fireEvent.pointerMove(s, { pointerId: 5, clientX: 400, clientY: 2000 })
    expect(dialog.style.top).toBe('200px'); expect(dialog.style.height).toBe(`${window.innerHeight - 12 - 200}px`)
  })
  it('a pinned panel dragged by its west edge moves so its right edge stays put', () => {
    localStorage.clear()
    open({ pinned: true })
    const dialog = screen.getByRole('dialog')
    rect(dialog, { left: 600, top: 300, width: 420, height: 400 })
    const w = dialog.querySelector('.card-popover-resize[data-edge="w"]')!
    fireEvent.pointerDown(w, { pointerId: 3, button: 0, clientX: 600, clientY: 500 })
    fireEvent.pointerMove(w, { pointerId: 3, clientX: 540, clientY: 500 })
    expect(dialog.style.width).toBe('480px'); expect(dialog.style.left).toBe('540px')
  })
})
