/** The rendered mark: one per card edge, expanding on hover to the links it stands for and never to a "+N more"
 *  (GUIDELINES §3.6), neutral rather than hazardous, and centred on the card's border line at every size (281). */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortMarks, PORT_MARK_HOVER_MS } from './PortMarks'
import { rollUpEdgeMarks, type PortLink } from './port-marks'

beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); vi.useRealTimers() })

const card = { left: 0, top: 0, right: 240, bottom: 120 }
const boxOf = (id: string) => (id === 'card' ? card : undefined)
const link = (key: string, y: number): PortLink => ({ key, ownerId: 'card', at: { x: card.left, y }, unresolved: 2, waiting: false, title: `${key} has 2 requests without a recorded reply` })
const mount = (links: PortLink[], zoom = 1, onPickLink?: (k: string) => void) =>
  render(<svg className="home-arrange"><PortMarks marks={rollUpEdgeMarks(links, boxOf)} boxOf={boxOf} zoom={zoom} onPickLink={onPickLink} /></svg>)
const rest = (el: Element) => { fireEvent.pointerEnter(el); act(() => { vi.advanceTimersByTime(PORT_MARK_HOVER_MS + 1) }) }

describe('PortMarks', () => {
  it('five links on one edge draw ONE mark, not five', () => {
    const { container } = mount([link('a', 10), link('b', 30), link('c', 50), link('d', 70), link('e', 90)])
    expect(container.querySelectorAll('[data-port-mark]')).toHaveLength(1)
    expect(container.querySelectorAll('.home-port-mark-roll')).toHaveLength(1)
    expect(container.querySelector('[data-port-mark]')!.getAttribute('data-links')).toBe('5')
  })

  it('the mark is a NEUTRAL attention mark, never the hazard triangle', () => {
    const { container } = mount([link('a', 10), link('b', 50)])
    const icon = container.querySelector('.home-link-state')!
    expect(icon.getAttribute('data-link-state')).toBe('unconfirmed')
    expect(icon.querySelector('.home-link-state-dots')!.querySelectorAll('circle')).toHaveLength(3)
    // The triangle is the hazard path; nothing in a port mark may draw it.
    for (const p of container.querySelectorAll('path')) expect(p.getAttribute('d')).not.toMatch(/L4\.4 3\.4 H-4\.4 Z/)
  })

  it('hovering expands to the individual links — one mark each, every link reachable, no "+N more"', () => {
    const links = [link('a', 10), link('b', 40), link('c', 70), link('d', 100)]
    const { container } = mount(links)
    const mark = container.querySelector('[data-port-mark]')!
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    rest(mark)
    expect(mark.getAttribute('data-expanded')).toBe('true')
    const fanned = [...container.querySelectorAll('.home-port-mark-link')]
    expect(fanned).toHaveLength(links.length)
    expect(fanned.map(g => g.getAttribute('data-link'))).toEqual(['a', 'b', 'c', 'd'])
    for (const l of links) expect(container.textContent).toContain(l.title)
    expect(container.textContent).not.toMatch(/\+\d+ more|\d+ more/)
    fireEvent.pointerLeave(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
  })

  it('the expansion takes a pointer REST, not a pass-through', () => {
    const { container } = mount([link('a', 10), link('b', 50)])
    const mark = container.querySelector('[data-port-mark]')!
    fireEvent.pointerEnter(mark)
    act(() => { vi.advanceTimersByTime(PORT_MARK_HOVER_MS - 10) })
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    fireEvent.pointerLeave(mark)
    act(() => { vi.advanceTimersByTime(500) })
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
  })

  it('keyboard reaches it: focus expands, Enter on a fanned link picks that link', () => {
    const picked: string[] = []
    const { container } = mount([link('a', 10), link('b', 50)], 1, k => picked.push(k))
    const roll = container.querySelector('.home-port-mark-roll')!
    expect(roll.getAttribute('role')).toBe('button')
    expect(roll.getAttribute('aria-label')).toContain('without a recorded reply')
    fireEvent.focus(container.querySelector('[data-port-mark]')!)
    const b = container.querySelector('.home-port-mark-link[data-link="b"]')!
    fireEvent.keyDown(b, { key: 'Enter' })
    expect(picked).toEqual(['b'])
  })

  // 196: the founder clicked the ⋯ mark and nothing happened. It was role=button and answered Enter/Space, but a
  // pointer click had no handler. In Chromium (probe-portmark/base195.log) the focus a mousedown takes did open it, but
  // the pointer leaving closed it again, Escape did nothing, and a fanned link's click was lost: focus moving to it
  // blurred the mark, which closed the fan under the click. The toggle is on pointerdown, the event a real click
  // starts with (by mouseup a fanned link can sit on the spot), and that is what these tests press.
  const press = (el: Element) => fireEvent.pointerDown(el, { button: 0 })
  it('a pointer click opens the fan and a second click closes it — the same toggle as Enter', () => {
    const { container } = mount([link('a', 10), link('b', 40), link('c', 70)])
    const mark = container.querySelector('[data-port-mark]')!
    press(container.querySelector('.home-port-mark-roll')!)
    expect(mark.getAttribute('data-expanded')).toBe('true')
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(3)
    // A clicked-open fan stays while the pointer travels to it; hovering alone still closes on leave.
    fireEvent.pointerLeave(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(3)
    press(container.querySelector('.home-port-mark-roll')!)
    expect(mark.getAttribute('data-expanded')).toBeNull()
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
  })

  it('a click outside, or Escape, closes a clicked-open fan', () => {
    const { container } = mount([link('a', 10), link('b', 50)])
    const roll = container.querySelector('.home-port-mark-roll')!
    press(roll)
    press(container.querySelector('.home-port-mark-link')!) // inside: stays
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
    press(document.body)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    press(roll)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
  })

  it('closed on purpose, it stays closed while the pointer is on it, and hover works again once it has left', () => {
    const { container } = mount([link('a', 10), link('b', 50)])
    const mark = container.querySelector('[data-port-mark]')!
    rest(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    rest(mark) // Chromium re-enters the mark when the fanned link under the pointer unmounts.
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    fireEvent.pointerLeave(mark); rest(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
  })

  it('closed by a click elsewhere, with the pointer already away, the next hover opens it', () => {
    const { container } = mount([link('a', 10), link('b', 50)])
    const mark = container.querySelector('[data-port-mark]')!
    fireEvent.pointerEnter(mark); press(container.querySelector('.home-port-mark-roll')!); fireEvent.pointerLeave(mark); press(document.body)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    rest(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
  })

  it('clicking a fanned link picks it, even when focus moves there from the mark', () => {
    const picked: string[] = []
    const { container } = mount([link('a', 10), link('b', 50)], 1, k => picked.push(k))
    const roll = container.querySelector('.home-port-mark-roll')!
    press(roll); fireEvent.focus(roll)
    const b = container.querySelector('.home-port-mark-link[data-link="b"]')!
    press(b); fireEvent.blur(roll, { relatedTarget: b }); fireEvent.focus(b)
    fireEvent.click(container.querySelector('.home-port-mark-link[data-link="b"]')!)
    expect(picked).toEqual(['b'])
  })

  // r2 (verifier C, VERDICT-196-port-mark.md M4): Escape is the fan's only while a fan is on screen. A pinned mark whose
  // links got a reply disappears; r1 kept its state and swallowed Escape app-wide (a terminal's Esc included).
  const escapeReachesWindow = () => {
    const seen = vi.fn(); window.addEventListener('keydown', seen)
    try { fireEvent.keyDown(document, { key: 'Escape' }) } finally { window.removeEventListener('keydown', seen) }
    return seen.mock.calls.length
  }
  const layer = (links: PortLink[]) => <svg className="home-arrange"><PortMarks marks={rollUpEdgeMarks(links, boxOf)} boxOf={boxOf} zoom={1} /></svg>
  it('M4 a pinned mark that disappears (its links resolved) does not keep swallowing Escape', () => {
    const { container, rerender } = render(layer([link('a', 10), link('b', 50)]))
    press(container.querySelector('.home-port-mark-roll')!)
    expect(escapeReachesWindow()).toBe(0) // on screen: Escape closes the fan and is the fan's
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    press(container.querySelector('.home-port-mark-roll')!) // pinned again, then its links resolve
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(2)
    rerender(layer([]))
    expect(escapeReachesWindow()).toBe(1)
  })

  it('M4 with another mark still drawn: the vanished one is forgotten, Escape passes, and it returns closed', () => {
    const top = (key: string, x: number): PortLink => ({ ...link(key, 0), at: { x, y: card.top } })
    const { container, rerender } = render(layer([link('a', 10), link('b', 50), top('t', 120)]))
    const left = () => container.querySelector('[data-port-mark][data-side="left"]')
    press(left()!.querySelector('.home-port-mark-roll')!)
    expect(left()!.getAttribute('data-expanded')).toBe('true')
    rerender(layer([top('t', 120)]))
    expect(escapeReachesWindow()).toBe(1)
    rerender(layer([link('a', 10), link('b', 50), top('t', 120)]))
    expect(left()!.getAttribute('data-expanded')).toBeNull()
  })

  it('M4 a pinned mark that vanishes is forgotten: its links reappearing later draw it closed, and nothing holds Escape', () => {
    const { container, rerender } = render(layer([link('a', 10), link('b', 50)]))
    press(container.querySelector('.home-port-mark-roll')!)
    rerender(layer([]))
    rerender(layer([link('a', 10), link('b', 50)]))
    expect(container.querySelector('[data-port-mark]')!.getAttribute('data-expanded')).toBeNull()
    expect(escapeReachesWindow()).toBe(1)
  })

  it('M4 a pinned mark still in the list but not drawn at this zoom does not keep Escape either', () => {
    const at = (zoom: number) => <svg className="home-arrange"><PortMarks marks={rollUpEdgeMarks([link('a', 10), link('b', 50)], boxOf)} boxOf={boxOf} zoom={zoom} /></svg>
    const { container, rerender } = render(at(1))
    press(container.querySelector('.home-port-mark-roll')!)
    rerender(at(0.02))
    expect(container.querySelectorAll('[data-port-mark]')).toHaveLength(0)
    expect(escapeReachesWindow()).toBe(1)
  })

  it('an edge that cannot seat them all draws NO fan — never two marks on one centre', () => {
    // 240×120 at zoom 0.2: the edge has three usable slots and the roll-up carries five links. The old fan-out put
    // the last three on the last slot (REVIEW-connections.md); it now declines, visibly, and the roll-up stays.
    const links = [link('a', 10), link('b', 30), link('c', 55), link('d', 80), link('e', 105)]
    const { container } = mount(links, 0.2)
    const mark = container.querySelector('[data-port-mark]')!
    rest(mark)
    expect(container.querySelectorAll('.home-port-mark-link')).toHaveLength(0)
    expect(mark.getAttribute('data-expanded')).toBeNull()
    expect(mark.getAttribute('data-fan')).toBe('crowded')
    expect(container.querySelector('.home-port-mark-roll')!.getAttribute('aria-label')).toContain('too many to show separately')
    expect(container.querySelectorAll('.home-port-mark-roll')).toHaveLength(1)
    expect(container.textContent).not.toMatch(/\+\d+ more|\d+ more/)
  })

  it('below the glyph floor nothing is drawn — the card\'s own badge carries the roll-up', () => {
    const tiny = { left: 0, top: 0, right: 16, bottom: 16 }
    const { container } = render(<svg className="home-arrange"><PortMarks marks={rollUpEdgeMarks([{ ...link('a', 8), at: { x: 0, y: 8 } }], () => tiny)} boxOf={() => tiny} zoom={1} /></svg>)
    expect(container.querySelectorAll('[data-port-mark]')).toHaveLength(0)
  })

  it('281: the drawn mark is centred on the card\'s border line at every zoom, and never past a corner', () => {
    for (const zoom of [0.2, 0.45, 1, 2]) {
      const { container, unmount } = mount([link('a', 10), link('b', 60), link('c', 110)], zoom)
      for (const g of container.querySelectorAll('[data-port-glyph]')) {
        const [, x, y, k] = /translate\((-?[\d.]+),(-?[\d.]+)\) scale\(([\d.e-]+)\)/.exec(g.getAttribute('transform')!)!.map(Number)
        const half = 8 * k     // LinkStateIcon's disc is r=8 in its own units
        expect(x, `z${zoom} on the left border`).toBeCloseTo(card.left, 6)
        expect(y - half, `z${zoom} top`).toBeGreaterThanOrEqual(card.top - 1e-6)
        expect(y + half, `z${zoom} bottom`).toBeLessThanOrEqual(card.bottom + 1e-6)
      }
      unmount()
    }
  })
})
