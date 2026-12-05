/** 225-r2 (founder, relayed by the PM): the decision deck he answers WHILE reviewing side-by-side images was a centred
 *  modal with full-screen dimming, and it blocked him. The unanchored pop-out is now a NON-MODAL floating panel: no
 *  backdrop, the content behind stays usable (a click there neither closes it nor is swallowed), draggable by its grip
 *  or the card header (pointer-exact), snaps, remembered per panel kind and display, ⤓ / double-click re-centres,
 *  resizable, and no press on its frame takes focus from the terminal. The anchored popover (152 §7) is unchanged. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PopOut } from './PopOut'
import { STATUS_BAR_HEIGHT_PX } from '../shared/StatusBar'
import { FLOAT_STORAGE_KEY } from '../shared/useFloatingPanel'
import { STACK_MARGIN } from '../shared/toast-stack-position'
import { JudgeViewer } from '../judge/JudgeViewer'
import type { JudgeCard } from '../../../shared/judge'

const W = window.innerWidth, H = window.innerHeight, PANEL = { width: 760, height: 520 }
let rect = { left: 0, top: 0 }
beforeEach(() => {
  localStorage.clear()
  rect = { left: (W - PANEL.width) / 2, top: (H - PANEL.height) / 2 }
  const real = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('hw-pop-floating')) return real.call(this)
    return { x: rect.left, y: rect.top, left: rect.left, top: rect.top, ...PANEL, right: rect.left + PANEL.width, bottom: rect.top + PANEL.height, toJSON() {} } as DOMRect
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const Deck = ({ onClose = vi.fn() }: { onClose?: () => void }) => <>
  <textarea aria-label="terminal" />
  <button type="button">Behind: next image</button>
  <PopOut label="Decision 2/2: Mila E. — Agent wants to run a command" floating="judge-deck" pinKey="judge:c1" onClose={onClose}>
    <header className="judge-head"><h2>Mila E. — Agent wants to run a command</h2><button type="button" aria-label="Close">×</button></header>
    <div className="judge-body"><button type="button">Approve</button></div>
  </PopOut>
</>
const panel = () => screen.getByRole('dialog') as HTMLElement
const drag = (from: Element, to: { x: number; y: number }) => {
  const start = { x: rect.left + 40, y: rect.top + 6 }
  fireEvent.pointerDown(from, { pointerId: 1, button: 0, clientX: start.x, clientY: start.y })
  fireEvent.pointerMove(panel(), { pointerId: 1, clientX: start.x, clientY: start.y })
  expect(panel().style.left).toBe(`${rect.left}px`); expect(panel().style.top).toBe(`${rect.top}px`) // no jump on grab
  fireEvent.pointerMove(panel(), { pointerId: 1, clientX: to.x, clientY: to.y })
  rect = { left: parseFloat(panel().style.left), top: parseFloat(panel().style.top) }
  fireEvent.pointerUp(panel(), { pointerId: 1, clientX: to.x, clientY: to.y })
}

describe('the decision deck is a non-modal floating panel', () => {
  it('has no dimming backdrop and does not trap the page: aria-modal false, the layer is click-through, a click behind does not close it', () => {
    const onClose = vi.fn()
    render(<Deck onClose={onClose} />)
    expect(document.querySelector('.judge-backdrop')).toBeNull()
    expect(panel()).toHaveAttribute('aria-modal', 'false')
    const layer = document.querySelector('[data-floating]')!
    expect(layer).toHaveClass('hw-pop-float-layer'); expect(layer).not.toHaveClass('judge-backdrop')
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Behind: next image' })); fireEvent.click(screen.getByRole('button', { name: 'Behind: next image' }))
    fireEvent.mouseDown(layer)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(panel(), { key: 'Escape' }); expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('drags by the grip (pointer-exact), rests where dropped, and is remembered for the next deck on this display', () => {
    const view = render(<Deck />)
    expect(panel().style.position).toBe('') // centred by the layer until moved
    drag(document.querySelector('.hw-pop-grip')!, { x: 900, y: 200 })
    expect(panel().style.position).toBe('fixed')
    const rest = { left: panel().style.left, right: panel().style.right, top: panel().style.top }
    expect(JSON.parse(localStorage.getItem(FLOAT_STORAGE_KEY)!)).toHaveProperty([`judge-deck@${window.screen.width}x${window.screen.height}`])
    view.unmount(); render(<Deck />)
    expect({ left: panel().style.left, right: panel().style.right, top: panel().style.top }).toEqual(rest)
  })
  it('drags from the card header too, but never from a control in it; snaps to an edge; ⤓ and double-click re-centre', () => {
    render(<Deck />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Close' }), { pointerId: 2, button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(panel(), { pointerId: 2, clientX: 400, clientY: 400 })
    expect(panel().style.position).toBe('')
    drag(document.querySelector('.judge-head h2')!, { x: 50, y: 10 })
    expect(panel().style.left).toBe(`${STACK_MARGIN}px`); expect(panel().style.top).toBe(`${STACK_MARGIN}px`)
    fireEvent.click(screen.getByRole('button', { name: 'Put back in the middle' }))
    expect(panel().style.position).toBe('')
    drag(document.querySelector('.hw-pop-grip')!, { x: 300, y: 300 })
    fireEvent.doubleClick(document.querySelector('.hw-pop-grip')!)
    expect(panel().style.position).toBe('')
    expect(JSON.parse(localStorage.getItem(FLOAT_STORAGE_KEY)!)).toEqual({})
  })
  it('is resizable from an edge and rests where the resize left it', () => {
    render(<Deck />)
    const west = document.querySelector('.card-popover-resize[data-edge="w"]')!
    west.setPointerCapture = () => {}
    fireEvent.pointerDown(west, { pointerId: 3, button: 0, clientX: rect.left, clientY: rect.top + 100 })
    fireEvent.pointerMove(west, { pointerId: 3, clientX: rect.left - 100, clientY: rect.top + 100 })
    expect(panel().style.left).toBe(`${rect.left - 100}px`); expect(panel().style.width).toBe(`${PANEL.width + 100}px`)
    fireEvent.pointerUp(west, { pointerId: 3, clientX: rect.left - 100, clientY: rect.top + 100 })
    expect(panel().style.position).toBe('fixed')
  })
  it('no press on its frame takes focus from the terminal; the panel stays above the status bar when clamped', () => {
    render(<Deck />)
    const term = screen.getByLabelText('terminal'); term.focus()
    expect(fireEvent.mouseDown(document.querySelector('.hw-pop-grip')!)).toBe(false)
    expect(fireEvent.pointerDown(document.querySelector('.hw-pop-grip')!, { pointerId: 4, button: 0, clientX: 5, clientY: 5 })).toBe(false)
    fireEvent.pointerUp(panel(), { pointerId: 4, clientX: 5, clientY: 5 })
    expect(document.activeElement).toBe(term)
    act(() => { localStorage.setItem(FLOAT_STORAGE_KEY, JSON.stringify({ [`judge-deck@${window.screen.width}x${window.screen.height}`]: { h: 'left', v: 'bottom', x: 5000, y: 5000 } })) })
    cleanup(); render(<Deck />)
    expect(parseFloat(panel().style.left)).toBeLessThanOrEqual(W - PANEL.width)
    expect(parseFloat(panel().style.bottom)).toBeLessThanOrEqual(H - 48)
    expect(parseFloat(panel().style.bottom)).toBeGreaterThanOrEqual(STATUS_BAR_HEIGHT_PX)
  })
})

describe('JudgeViewer uses it', () => {
  const card = { id: 'c1', key: 'approval:803e', version: 1, supersedes: null, supersededBy: null, title: 'Run a command', question: 'Mila E. — Agent wants to run a command',
    artifacts: [], choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date().toISOString(),
    provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Mila E.', provider: 'claude', group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: '/r', git: null },
    state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [] } as unknown as JudgeCard
  beforeEach(() => { (window as unknown as { workspace: Record<string, unknown> }).workspace = { judge: { decide: vi.fn(), viewed: vi.fn(async () => ({ card: null })), onUpdated: vi.fn(() => () => {}) }, readTextFile: vi.fn(async () => ({ ok: true, text: '' })) } })
  it('the deck (2/2) and a single card open as the non-modal floating panel; opened from a map card it stays the anchored popover', () => {
    const deck = render(<JudgeViewer card={card} now={Date.now()} deck={{ index: 1, total: 2, onPrev: vi.fn(), onNext: vi.fn() }} onClose={vi.fn()} onOpenCard={vi.fn()} />)
    expect(document.querySelector('.judge-backdrop')).toBeNull()
    expect(document.querySelector('[data-floating] .hw-pop-floating')).not.toBeNull()
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false')
    deck.unmount()
    render(<JudgeViewer card={card} now={Date.now()} at={{ anchor: { x: 100, y: 100, width: 40, height: 20 } }} onClose={vi.fn()} onOpenCard={vi.fn()} />)
    expect(document.querySelector('[data-floating]')).toBeNull()
  })
})

describe('225-r3 (founder on 5fd29b72: "it should be smaller")', () => {
  it('a floating card without a picture sizes to its content (520 px, height auto, capped); with a picture it keeps 760 × 700; the question wraps, never cut', async () => {
    const { readFileSync } = await import('fs'), { join } = await import('path')
    const css = readFileSync(join(__dirname, '../judge/judge.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (re: RegExp) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find(m => re.test(m[1]))?.[2] ?? ''
    const compact = rule(/hw-pop-floating:not\(\[data-resized\]\):not\(\[data-size='large'\]\):not\(:has\(\.jd-media img/)
    expect(compact).toMatch(/width:\s*min\(520px, 100%\)/); expect(compact).toMatch(/height:\s*auto/); expect(compact).toMatch(/max-height:\s*min\(78vh, 700px\)/)
    expect(rule(/hw-pop-floating:not\(\[data-resized\]\):not\(\[data-size='large'\]\)\s*$/)).toMatch(/width:\s*min\(760px, 100%\)/)
    expect(rule(/hw-pop-floating\.jd-card:not\(\[data-size='large'\]\) \.jd-headline/)).toMatch(/white-space:\s*normal/)
  })
})
