/** 225: the toast / Needs-you stack is movable (founder: "a card stuck over the content blocks the decision").
 *  Drag by the grip (pointer-exact), snap to edges, remembered per display size across remounts, clamped back on screen,
 *  dock back (⤓ / double-click), tuck to an edge tab that keeps the count and the newest title, new cards arrive in the
 *  moved stack, and no press takes focus from the terminal. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { STATUS_BAR_HEIGHT_PX } from './StatusBar'
import { notificationCenter } from '../../stores/notificationCenter'
import { clamp, clampWhole, DEFAULT_POS, fromBox, restingStyle, STACK_MARGIN, STORAGE_KEY, readPos, writePos } from './toast-stack-position'

const W = window.innerWidth, H = window.innerHeight, CARD = { width: 400, height: 120 }
const vp = { w: W, h: H, bottomInset: STATUS_BAR_HEIGHT_PX }

describe('toast-stack-position (pure)', () => {
  it('a dropped box keeps its edge distances; near an edge it snaps to the margin', () => {
    expect(fromBox({ left: 68, top: 94, ...CARD }, vp)).toEqual({ h: 'left', v: 'top', x: 68, y: 94 })
    expect(fromBox({ left: 10, top: 5, ...CARD }, vp)).toEqual({ h: 'left', v: 'top', x: STACK_MARGIN, y: STACK_MARGIN })
    const usable = H - STATUS_BAR_HEIGHT_PX
    expect(fromBox({ left: W - CARD.width - 3, top: usable - CARD.height - 200, ...CARD }, vp)).toEqual({ h: 'right', v: 'bottom', x: STACK_MARGIN, y: 200 })
  })
  it('clamps a remembered spot back on screen after a resize or a smaller display', () => {
    expect(clamp({ h: 'left', v: 'top', x: 5000, y: 5000 }, CARD, vp)).toEqual({ h: 'left', v: 'top', x: W - CARD.width, y: H - STATUS_BAR_HEIGHT_PX - 48 })
    expect(clamp(DEFAULT_POS, CARD, vp)).toBe(DEFAULT_POS)
    expect(clampWhole(DEFAULT_POS, CARD, vp)).toBe(DEFAULT_POS)
  })
  it('225-r4 S-R2: clampWhole keeps the WHOLE expanded stack on screen, not just its grip (the deck keeps clamp), on either vertical edge', () => {
    const usable = H - STATUS_BAR_HEIGHT_PX, tall = { width: 400, height: 568 }
    // The verifier's case: a stored spot of 5000 / 5000 (display change) with a 568 px expanded stack.
    expect(clampWhole({ h: 'left', v: 'top', x: 5000, y: 5000 }, tall, vp)).toEqual({ h: 'left', v: 'top', x: W - 400, y: usable - 568 })
    expect(clampWhole({ h: 'right', v: 'bottom', x: 12, y: 5000 }, tall, vp)).toEqual({ h: 'right', v: 'bottom', x: 12, y: usable - 568 })
    // Taller than the screen: its top (the grip) stays on screen whichever edge it is anchored to.
    const huge = { width: 400, height: usable + 200 }
    expect(clampWhole({ h: 'left', v: 'top', x: 40, y: 300 }, huge, vp)).toMatchObject({ y: 0 })
    expect(clampWhole({ h: 'left', v: 'bottom', x: 40, y: 300 }, huge, vp)).toMatchObject({ y: -200 })
  })
  it('rests above the status bar at the default corner (the old right-3 / bar + 12)', () => {
    expect(restingStyle(DEFAULT_POS, vp)).toEqual({ right: 12, bottom: STATUS_BAR_HEIGHT_PX + 12 })
  })
  it('stores one spot per display; the default corner is not stored; garbage reads as the default', () => {
    const mem = new Map<string, string>(), s = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
    writePos('1512x982', { h: 'left', v: 'top', x: 40, y: 50 }, s); writePos('2560x1440', { h: 'right', v: 'top', x: 12, y: 12 }, s)
    expect(readPos('1512x982', s)).toEqual({ h: 'left', v: 'top', x: 40, y: 50 })
    expect(readPos('2560x1440', s)).toEqual({ h: 'right', v: 'top', x: 12, y: 12 })
    writePos('1512x982', DEFAULT_POS, s)
    expect(JSON.parse(mem.get(STORAGE_KEY)!)).not.toHaveProperty('1512x982')
    mem.set(STORAGE_KEY, '{"x":{"h":"up"}}'); expect(readPos('x', s)).toBe(DEFAULT_POS)
  })
})

describe('ToastContainer: the movable stack', () => {
  let rect = { left: 0, top: 0 }
  beforeEach(() => {
    notificationCenter.reset(); localStorage.clear()
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
      onToast: vi.fn(() => () => {}), toastAction: vi.fn(async () => {}),
      settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    }
    rect = { left: W - STACK_MARGIN - CARD.width, top: H - STATUS_BAR_HEIGHT_PX - STACK_MARGIN - CARD.height }
    const real = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('toast-stack')) return real.call(this)
      return { x: rect.left, y: rect.top, left: rect.left, top: rect.top, ...CARD, right: rect.left + CARD.width, bottom: rect.top + CARD.height, toJSON() {} } as DOMRect
    })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks() })
  let n = 0
  const sticky = (title: string) => act(() => { window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: { id: `t${++n}`, createdAt: Date.now() + n, severity: 'warn', ttlMs: 0, title, source: { tabId: `other-${n}` } } })) })
  const stack = () => document.querySelector('.toast-stack') as HTMLElement
  const grip = () => document.querySelector('.toast-grip') as HTMLElement
  const dragTo = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    fireEvent.pointerDown(grip(), { pointerId: 1, button: 0, clientX: from.x, clientY: from.y })
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: from.x, clientY: from.y })
    // Pointer-exact: a grab with no movement leaves the box exactly where it was drawn.
    expect(stack().style.left).toBe(`${rect.left}px`); expect(stack().style.top).toBe(`${rect.top}px`)
    fireEvent.pointerMove(grip(), { pointerId: 1, clientX: to.x, clientY: to.y })
    const during = { left: parseFloat(stack().style.left), top: parseFloat(stack().style.top) }
    rect = during
    fireEvent.pointerUp(grip(), { pointerId: 1, clientX: to.x, clientY: to.y })
    return during
  }

  it('drags by the grip, pointer-exact, rests where dropped, and new cards arrive in the moved stack', async () => {
    render(<ToastContainer currentTabId={null} />)
    sticky('[question] Oscar asks: which image?')
    await screen.findByText('[question] Oscar asks: which image?')
    expect(stack().style.right).toBe(`${STACK_MARGIN}px`); expect(stack().style.bottom).toBe(`${STATUS_BAR_HEIGHT_PX + STACK_MARGIN}px`)
    const grab = { x: rect.left + 30, y: rect.top + 8 }
    const during = dragTo(grab, { x: 130, y: 110 })
    expect(during).toEqual({ left: 100, top: 102 })
    expect(stack().style.left).toBe('100px'); expect(stack().style.top).toBe('102px')
    expect(stack().style.right).toBe(''); expect(stack().style.bottom).toBe('')
    sticky('Permission: run tests?')
    expect(stack()).toContainElement(await screen.findByText('Permission: run tests?'))
    expect(stack().style.left).toBe('100px')
  })
  it('snaps to an edge, is remembered across a remount (restart), and ⤓ / double-click dock it back', async () => {
    const view = render(<ToastContainer currentTabId={null} />)
    sticky('Needs you'); await screen.findByText('Needs you')
    dragTo({ x: rect.left + 30, y: rect.top + 8 }, { x: 36, y: 16 })
    expect(stack().style.left).toBe(`${STACK_MARGIN}px`); expect(stack().style.top).toBe(`${STACK_MARGIN}px`)
    view.unmount()
    render(<ToastContainer currentTabId={null} />)
    sticky('Still needs you'); await screen.findByText('Still needs you')
    expect(stack().style.left).toBe(`${STACK_MARGIN}px`); expect(stack().style.top).toBe(`${STACK_MARGIN}px`)
    fireEvent.click(screen.getByRole('button', { name: 'Dock back to the corner' }))
    expect(stack().style.right).toBe(`${STACK_MARGIN}px`); expect(stack().style.bottom).toBe(`${STATUS_BAR_HEIGHT_PX + STACK_MARGIN}px`)
    expect(screen.queryByRole('button', { name: 'Dock back to the corner' })).toBeNull()
    dragTo({ x: rect.left + 30, y: rect.top + 8 }, { x: 200, y: 200 })
    expect(stack().style.left).not.toBe('')
    fireEvent.doubleClick(grip())
    expect(stack().style.right).toBe(`${STACK_MARGIN}px`)
  })
  it('225-r4 S-R1: dropped across the middle, the grip stays on the side it was held (no jump to the other end on release)', async () => {
    const view = render(<ToastContainer currentTabId={null} />)
    sticky('Needs you'); await screen.findByText('Needs you')
    // Default corner: right-anchored, the grip at the stack's right end.
    expect(stack()).toHaveClass('items-end')
    const grab = { x: rect.left + CARD.width - 20, y: rect.top + 8 }
    dragTo(grab, { x: 300, y: 200 })
    // Now anchored to the LEFT edge (its centre is left of the middle) …
    expect(stack().style.left).not.toBe(''); expect(stack()).toHaveAttribute('data-edge', 'left')
    // … but the grip stays at the end he held (items-end), so it is still under the pointer.
    expect(stack()).toHaveClass('items-end'); expect(stack()).not.toHaveClass('items-start')
    // Remembered with the spot (restart).
    view.unmount()
    render(<ToastContainer currentTabId={null} />)
    sticky('Still'); await screen.findByText('Still')
    expect(stack()).toHaveAttribute('data-edge', 'left'); expect(stack()).toHaveClass('items-end')
    // ⤓ docks back with the default grip.
    fireEvent.click(screen.getByRole('button', { name: 'Dock back to the corner' }))
    expect(stack()).toHaveClass('items-end'); expect(stack()).toHaveAttribute('data-edge', 'right')
    // The mirror case: held at the left end, dropped in the right half, the grip stays at the left end.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [`${window.screen.width}x${window.screen.height}`]: { h: 'left', v: 'top', x: 40, y: 40 } }))
    cleanup(); render(<ToastContainer currentTabId={null} />)
    sticky('Left'); await screen.findByText('Left')
    expect(stack()).toHaveClass('items-start')
    rect = { left: 40, top: 40 }
    dragTo({ x: 60, y: 48 }, { x: W - 200, y: 48 })
    expect(stack()).toHaveAttribute('data-edge', 'right'); expect(stack()).toHaveClass('items-start')
  })
  it('225-r4 S-R1: a right-end grip lays out its row from the right, so ⤓ appearing on release grows away from the handle', async () => {
    // jsdom has no layout: guard the rule (real Chrome, before it: the first drag out of the corner moved the handle 27.8 px on release).
    const { readFileSync } = await import('fs'), { join } = await import('path')
    const css = readFileSync(join(__dirname, 'toast-stack.css'), 'utf8')
    expect(css).toMatch(/\.toast-grip\[data-edge='right'\]\s*\{\s*flex-direction:\s*row-reverse;/)
  })
  it('225-r4 S-R2: a stored spot off the current display restores with the whole expanded stack on screen', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [`${window.screen.width}x${window.screen.height}`]: { h: 'left', v: 'top', x: 5000, y: 5000 } }))
    render(<ToastContainer currentTabId={null} />)
    sticky('One'); await screen.findByText('One')
    expect(stack().style.top).toBe(`${H - STATUS_BAR_HEIGHT_PX - CARD.height}px`)
    expect(stack().style.left).toBe(`${W - CARD.width}px`)
  })
  it('tucks to an edge tab that keeps the count and the newest title; the tab brings the stack back', async () => {
    render(<ToastContainer currentTabId={null} />)
    sticky('Older'); sticky('[question] Newest asks'); await screen.findByText('[question] Newest asks')
    fireEvent.click(screen.getByRole('button', { name: 'Tuck to the edge' }))
    const tab = screen.getByRole('button', { name: /2 notifications need you, newest: \[question\] Newest asks · show/ })
    expect(tab).toHaveAttribute('data-edge', 'right')
    expect(screen.queryByText('Older')).toBeNull()
    sticky('Even newer')
    expect(await screen.findByRole('button', { name: /3 notifications need you, newest: Even newer/ })).toBeInTheDocument()
    expect(document.querySelector('.toast-stack')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /3 notifications need you/ }))
    expect(stack()).toContainElement(screen.getByText('Even newer'))
  })
  it('never takes focus: every press on the grip, dock and tuck is preventDefault-ed; arrows move it from the keyboard', async () => {
    render(<><textarea aria-label="terminal" /><ToastContainer currentTabId={null} /></>)
    const terminal = screen.getByLabelText('terminal'); terminal.focus()
    sticky('Needs you'); await screen.findByText('Needs you')
    expect(fireEvent.mouseDown(grip())).toBe(false)
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: /^Move notifications/ }))).toBe(false)
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Tuck to the edge' }))).toBe(false)
    expect(document.activeElement).toBe(terminal)
    const handle = screen.getByRole('button', { name: /^Move notifications/ }); handle.focus()
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true })
    expect(stack().style.right).toBe(`${STACK_MARGIN + 160}px`)
  })
})
