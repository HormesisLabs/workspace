/** founder.141 items 4 and 6, rendered. Resizing a group compresses its cards in place (card → chip → dot, one uniform
 *  scale anchored at the content's top-left), never reflows or hides them, and the round trip back is exact. Selected,
 *  related and everything else are three distinct treatments. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY } from './home-layout'
import { birdBite, NOW, type Scene } from './home-layout-invariants.fixtures'
import { RING_OUTSET_PX } from './home/SelectionLayer'
import { TREE_GAPS } from './home-tree-metrics'
import { CARD_BASE_H } from './home/card-width'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const KEY = 'header:["group","birdbite::Marketing"]'
const svg = () => screen.getByLabelText('Workspace activity map')
const zoom = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
function mountScene(s: Scene) {
  localStorage.setItem('home-collapsed-groups', JSON.stringify(s.options.collapsedGroups ?? []))
  return render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}
const box = () => { const e = [...svg().querySelectorAll('.home-container-boundary')].find(b => b.getAttribute('data-container-key') === KEY)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))); return { left: x, top: y, right: x + w, bottom: y + h } }
const tiles = () => [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile[data-layout-key*="bb-mkt"]')]
/** A card as drawn: its halo, scaled about its top-left by the tile's compression transform. */
const drawn = (g: SVGGElement) => {
  const halo = g.querySelector('.home-map-halo')!, [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(halo.getAttribute(k)))
  const s = Number(g.getAttribute('data-compress-scale') ?? 1)
  return { left: x, top: y, right: x + w * s, bottom: y + h * s }
}
const within = (outer: ReturnType<typeof box>, inner: ReturnType<typeof box>) => inner.left >= outer.left - .01 && inner.top >= outer.top - .01 && inner.right <= outer.right + .01 && inner.bottom <= outer.bottom + .01
const geometry = () => [...svg().querySelectorAll('.home-container-boundary, rect.home-map-halo')].map(e => ['x', 'y', 'width', 'height'].map(k => e.getAttribute(k)).join(',')).join('|') + tiles().map(t => t.getAttribute('transform')).join('|')
const writes = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length
/** Handles exist for the selected container only (§4): select it by its edge band first. */
const pick = (key: string) => { const edge = [...svg().querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move') === key); if (edge && edge.getAttribute('aria-pressed') !== 'true') fireEvent.click(edge) }
function dragGrip(dx: number, dy: number, release = true) {
  pick(KEY)
  const grip = [...svg().querySelectorAll('.home-container-grip')].find(g => g.getAttribute('data-container-key') === KEY)!
  fireEvent.pointerDown(grip.querySelector('.home-container-grip-hit')!, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
  fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom() / 2, clientY: 400 + dy * zoom() / 2 })
  fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom(), clientY: 400 + dy * zoom() })
  if (release) fireEvent.pointerUp(svg(), { pointerId: 1 })
}

describe('resize compresses a group in place', () => {
  it('shrinking by the grip keeps every member drawn, inside the box and in the same order; nothing hidden, no "+N more"', () => {
    mountScene(birdBite())
    const keys = tiles().map(t => t.getAttribute('data-layout-key')), full = box()
    const order = () => tiles().toSorted((a, b) => drawn(a).top - drawn(b).top || drawn(a).left - drawn(b).left).map(t => t.getAttribute('data-layout-key'))
    const before = order()
    dragGrip(0, -(full.bottom - full.top) * .55)
    expect(tiles().map(t => t.getAttribute('data-layout-key'))).toEqual(keys)
    expect(order()).toEqual(before)
    const b = box()
    expect(b.bottom - b.top).toBeCloseTo((full.bottom - full.top) * .45, 3)
    expect(tiles().filter(t => !within(b, drawn(t))).map(t => t.getAttribute('data-layout-key'))).toEqual([])
    expect(svg().querySelector('.home-overflow-chip, .home-overflow-chips')).toBeNull()
    expect(svg().textContent).not.toMatch(/\+\d+ more|not shown/)
    // R-FLOOR (196): each card is on a rung, and some stepped down.
    expect(tiles().every(t => ['1', '0.45', '0.12'].includes(t.getAttribute('data-compress-scale') ?? '1'))).toBe(true)
    expect(tiles().some(t => t.hasAttribute('data-compress-scale'))).toBe(true)
  })

  it('pointer-down on the grip changes nothing; a resize writes once; the round trip back to full size draws every card full and packed', () => {
    mountScene(birdBite())
    const full = box(), rects = geometry(), spy = vi.spyOn(localStorage, 'setItem')
    pick(KEY); const rectsSelected = geometry()
    const grip = [...svg().querySelectorAll('.home-container-grip')].find(g => g.getAttribute('data-container-key') === KEY)!
    fireEvent.pointerDown(grip.querySelector('.home-container-grip-hit')!, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
    expect(geometry()).toBe(rectsSelected); fireEvent.pointerUp(svg(), { pointerId: 1 }); expect(geometry()).toBe(rects); expect(writes(spy)).toBe(0)
    const dy = -(full.bottom - full.top) * .6
    dragGrip(0, dy); expect(writes(spy)).toBe(1); expect(geometry()).not.toBe(rects)
    dragGrip(0, -dy); expect(writes(spy)).toBe(2)
    expect(box()).toEqual(full)
    expect(tiles().some(t => t.hasAttribute('data-compress-scale') || t.hasAttribute('transform'))).toBe(false)
    // PM ruling 196: the push packed the members (this fixture's grid had 24 px between rows); growing back keeps them
    // packed — one undo is the way back to the old spacing. Rows now step card height + the card gap (209 r2: the slot is
    // the class box the card is painted at, so no reserve sits between packed rows).
    // 281: a card PAINTS at its variant height from the top of its class slot, so rows still step the slot + the gap.
    const tops = [...new Set(tiles().map(t => drawn(t).top))].sort((a, b) => a - b)
    expect(tops.slice(1).map((t, i) => t - tops[i])).toEqual(tops.slice(1).map(() => CARD_BASE_H.worker + TREE_GAPS.cardGap))
    expect(tiles().every(t => within(full, drawn(t)))).toBe(true)
  })

  it('scale and level of detail follow the size, continuously: full card, then chip, never below chip (266 A2)', () => {
    mountScene(birdBite())
    const full = box(), h = full.bottom - full.top, seen: Array<[number, string]> = [], totals: number[] = []
    let previousDy = 0
    // R-FLOOR (196): the members step card → chip one at a time, least relevant first, so the group's total shrinks with the
    // box; each card's level of detail is its rung. 266 A2: chip is the floor (no dot): past it the group stops shrinking.
    for (const f of [.8, .55, .4, .2]) {
      const dy = -h * (1 - f) - previousDy; previousDy += dy
      dragGrip(0, dy)
      const now = tiles().map(t => [Number(t.getAttribute('data-compress-scale') ?? 1), t.getAttribute('data-lod') ?? 'full'] as [number, string])
      seen.push(...now); totals.push(now.reduce((sum, [s]) => sum + s, 0))
      for (const t of tiles().filter(t => t.hasAttribute('data-lod'))) expect(t.querySelector('.home-compress-dot')!.getAttribute('data-shown')).toBe(String(t.getAttribute('data-lod') === 'dot'))
    }
    expect(totals).toEqual(totals.toSorted((a, b) => b - a))
    expect(totals[0]).toBeGreaterThan(totals.at(-1)!)
    expect(new Set(seen.map(([, lod]) => lod))).toEqual(new Set(['full', 'chip']))
    for (const [s, lod] of seen) { expect(s).toBeGreaterThanOrEqual(.45); expect(lod).toBe(s >= .7 ? 'full' : 'chip') }
  })

  // 194 (founder): a plain step stops at the cards; ⌥ is the insist that pushes/compresses (group-resize-stop-push.test.tsx).
  it('keyboard resize (⌥ Shift+Arrow on the selected grip) compresses the same way, and is written once per step', () => {
    mountScene(birdBite())
    const full = box(), spy = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    const grip = screen.getByRole('button', { name: 'Resize group Marketing' })
    for (let i = 0; i < 10; i++) fireEvent.keyDown(grip, { key: 'ArrowUp', shiftKey: true, altKey: true })
    expect(box().bottom - box().top).toBeCloseTo(full.bottom - full.top - 400, 5)
    expect(writes(spy)).toBe(10)
    expect(tiles().some(t => Number(t.getAttribute('data-compress-scale')) < 1)).toBe(true)
  })

  it('a compressed card that is selected gets a ring hugging its drawn size, not its full-size slot', () => {
    mountScene(birdBite())
    // 209 r2: cards pack at their class box (88), so half the height still holds every card at full size; shrink until
    // the push has to compress, and ring a card that is compressed.
    const full = box(); dragGrip(0, -(full.bottom - full.top) * .7)
    fireEvent.click(svg()) // the browser's click after the grip drag is swallowed
    const t = tiles().find(v => Number(v.getAttribute('data-compress-scale') ?? 1) < 1)!, card = drawn(t)
    fireEvent.click(t)
    const ring = svg().querySelector(`[data-selection-key='${t.getAttribute('data-layout-key')}'] .home-selection-ring`)!
    const [x, y, w, hh] = ['x', 'y', 'width', 'height'].map(k => Number(ring.getAttribute(k)))
    // data-compress-scale is rounded to 3 decimals, so allow half a world unit.
    expect(x + w / 2).toBeCloseTo((card.left + card.right) / 2, 0)
    expect(w).toBeCloseTo(card.right - card.left + 2 * RING_OUTSET_PX / zoom(), 0)
    expect(hh).toBeLessThan(88)
    void y
  })
})

describe('selected vs related (Addendum 10)', () => {
  const css = readFileSync(resolve(__dirname, 'home-compress.css'), 'utf8')
  const rule = (selector: RegExp) => css.split('}').find(r => selector.test(r)) ?? ''
  it('selected is a 2.5 px ring in the selection colour (GAPS 9 + 424, home/selection.css); related is a thin dotted neutral outline, never amber', () => {
    const ringCss = readFileSync(resolve(__dirname, 'home/selection.css'), 'utf8')
    const selected = ringCss.split('}').find(r => /\.home-selection-ring \{/.test(r)) ?? '', related = rule(/\[data-related='true'\]:not\(\[data-selected='true'\]\) \.home-map-halo/)
    expect(selected).toMatch(/stroke: rgb\(var\(--selection\)\)/); expect(selected).toMatch(/stroke-width: 2\.5/); expect(selected).toMatch(/fill: none/)
    expect(related).toMatch(/stroke-dasharray/); expect(related).toMatch(/--fg/); expect(related).not.toMatch(/--accent|--home-outgoing|--warn/)
    const strip = rule(/\.home-collapsed-group\[data-related='true'\]/)
    expect(strip).toMatch(/box-shadow: none/); expect(strip).not.toMatch(/--accent|--home-outgoing/)
  })

  it('selecting a card marks it selected, its relations related, and dims everything else', () => {
    mountScene(birdBite())
    fireEvent.click(screen.getByRole('button', { name: /^bb lead ·/ }))
    const lead = svg().querySelector('g.home-agent-tile[data-layout-key*="bb-lead"]')!
    expect(lead).toHaveAttribute('data-selected', 'true')
    // The selection itself carries data-related too; the related treatment applies only where it isn't selected.
    const related = [...svg().querySelectorAll('g.home-agent-tile[data-related="true"]:not([data-selected="true"])')]
    expect(related.length).toBeGreaterThan(0)
    expect(svg().querySelectorAll('[data-selection-dim="true"], [data-muted="true"]').length).toBeGreaterThan(0)
  })
})
