/** BRIEF §4 (hr-live-resize): one resize behaviour. A handle drag changes THAT box only; members compact and never
 *  clip or resize; the minimum is the compacted content; handles belong to the selected object; growing never scatters. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { legacyLeadsBand } from './legacy-leads-band.fixture'
import { birdBite, NOW, rawModel, saveLooseMap } from '../home-layout-invariants.fixtures'
import { RESIZE_HANDLES, resetHomeLayout, resizeRequest } from '../home-layout-engine'
import { withoutReactOwnerStacksInThisFile } from '../../lib/react-owner-stacks.testutil'
// The map's DEV-only owner stacks were most of these tests' time (src/renderer/lib/react-owner-stacks.testutil.ts).
withoutReactOwnerStacksInThisFile()

let surfaceWidth = 1440
const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  surfaceWidth = 1440; observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: surfaceWidth, height: 900, right: surfaceWidth, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const MARKETING = 'header:["group","birdbite::Marketing"]'
// A2 (358): a fresh map now opens arranged (slotted groups); these interactions are on a map saved before slots (`saveLooseMap`).
function mount() { const s = birdBite(); if (!localStorage.getItem(HOME_LAYOUT_KEY)) saveLooseMap(s); localStorage.setItem('home-collapsed-groups', '[]'); render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />) }
const svg = () => screen.getByLabelText('Workspace activity map')
const zoom = () => 1440 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
const box = (key: string) => { const e = [...svg().querySelectorAll('.home-container-boundary')].find(b => b.getAttribute('data-container-key') === key)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))); return { left: x, top: y, right: x + w, bottom: y + h } }
const members = (key: string) => [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile[data-layout-key]')].filter(g => g.getAttribute('data-compress-container') === key || g.getAttribute('data-layout-key')!.includes(key.includes('@leadership') ? 'bb-lead' : 'bb-mkt'))
const drawn = (g: SVGGElement) => { const halo = g.querySelector('.home-map-halo')!, [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(halo.getAttribute(k))), s = Number(g.getAttribute('data-compress-scale') ?? 1); return { left: x, top: y, right: x + w * s, bottom: y + h * s, w, h } }
const pick = (key: string) => { const edge = [...svg().querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move') === key)!; fireEvent.pointerDown(edge, { pointerId: 9, button: 0, clientX: 10, clientY: 10 }); fireEvent.pointerUp(svg(), { pointerId: 9 }); fireEvent.click(edge) }
const grip = (key: string) => [...svg().querySelectorAll<SVGGElement>('.home-container-grip')].find(g => g.getAttribute('data-container-key') === key)!
/** `altKey`: ⌥ held — the insist that pushes a group's cards in (194); without it a group stops at its cards. */
function dragHandle(key: string, handle: string, dx: number, dy: number, altKey = false) {
  const hit = grip(key).querySelector(`[data-handle="${handle}"] .home-container-grip-hit`)!
  fireEvent.pointerDown(hit, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
  fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom() / 2, clientY: 400 + dy * zoom() / 2, altKey })
  fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dx * zoom(), clientY: 400 + dy * zoom(), altKey })
  fireEvent.pointerUp(svg(), { pointerId: 1 })
}
const relative = (key: string) => { const b = box(key); return members(key).map(g => { const d = drawn(g); return [g.getAttribute('data-layout-key'), Math.round(d.left - b.left), Math.round(d.top - b.top)].join(':') }) }
const inside = (key: string) => { const b = box(key); return members(key).every(g => { const d = drawn(g); return d.left >= b.left - .5 && d.top >= b.top - .5 && d.right <= b.right + .5 && d.bottom <= b.bottom + .5 }) }

describe('resize consistency (§4)', () => {
  it('resizeRequest moves only the dragged edges; the opposite edges stay put', () => {
    const b = { left: 100, top: 100, right: 400, bottom: 300 }
    expect(resizeRequest(b, 'se', { x: 20, y: 10 })).toEqual({ left: 100, top: 100, right: 420, bottom: 310 })
    expect(resizeRequest(b, 'nw', { x: 20, y: 10 })).toEqual({ left: 120, top: 110, right: 400, bottom: 300 })
    expect(resizeRequest(b, 'e', { x: -30, y: 99 })).toEqual({ left: 100, top: 100, right: 370, bottom: 300 })
    expect(resizeRequest(b, 'n', { x: 99, y: -5 })).toEqual({ left: 100, top: 95, right: 400, bottom: 300 })
    expect(RESIZE_HANDLES).toHaveLength(8)
  })

  it('handles belong to the selected object only: eight on the selected group, none on its project or siblings', () => {
    mount()
    expect(svg().querySelectorAll('.home-container-grip-handle')).toHaveLength(0)
    pick(MARKETING)
    const handles = [...svg().querySelectorAll('.home-container-grip-handle')]
    expect(handles).toHaveLength(8)
    expect(handles.every(h => h.closest('.home-container-grip')!.getAttribute('data-container-key') === MARKETING)).toBe(true)
    // Plain §3.2 squares: 8 × 8, no glyph inside, verb tooltip and aria-label on every handle.
    for (const h of handles) { expect(h.getAttribute('width')).toBe('8'); expect(h.getAttribute('height')).toBe('8'); expect(h.closest('.home-container-grip-glyph')!.querySelector('path, text, use')).toBeNull() }
    for (const g of svg().querySelectorAll('.home-container-grip-glyph')) { expect(g.getAttribute('aria-label')).toMatch(/^Resize Marketing \(/); expect(g.querySelector('title')?.textContent).toMatch(/Resize/) }
  })

  it('shrinking a group to its minimum and growing it back keeps members inside, in place relative to the box, and unsized', () => {
    mount()
    pick(MARKETING)
    const before = box(MARKETING), rel = relative(MARKETING), sizes = members(MARKETING).map(g => { const d = drawn(g); return `${d.w}x${d.h}` })
    dragHandle(MARKETING, 'se', -2000, -2000, true)
    const min = box(MARKETING)
    // The fixture's Marketing group is two card columns wide: its width is already at the minimum; the height compacts.
    expect(min.bottom - min.top).toBeLessThan(before.bottom - before.top)
    expect(min.right - min.left).toBeGreaterThanOrEqual(Number(grip(MARKETING).getAttribute('data-min-width')) - .5)
    expect(min.bottom - min.top).toBeGreaterThanOrEqual(Number(grip(MARKETING).getAttribute('data-min-height')) - .5)
    expect(inside(MARKETING)).toBe(true)
    // A container drag never resizes a member: the halos keep their own w × h (compression is a display scale).
    expect(members(MARKETING).map(g => { const d = drawn(g); return `${d.w}x${d.h}` })).toEqual(sizes)
    expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).sizes?.['node:["pane","bb-mkt-0"]:expanded']).toBeUndefined()
    dragHandle(MARKETING, 'se', 2000, 2000)
    dragHandle(MARKETING, 'se', before.right - box(MARKETING).right, before.bottom - box(MARKETING).bottom)
    const back = box(MARKETING)
    expect(Math.abs(back.right - before.right)).toBeLessThan(2); expect(Math.abs(back.bottom - before.bottom)).toBeLessThan(2)
    expect(relative(MARKETING)).toEqual(rel)
    expect(inside(MARKETING)).toBe(true)
  })

  it('a top-edge drag changes the height from the top and keeps the bottom edge; growing never scatters members', () => {
    mount()
    pick(MARKETING)
    const before = box(MARKETING), rel = relative(MARKETING)
    dragHandle(MARKETING, 'n', 0, -120)
    const after = box(MARKETING)
    expect(Math.abs(after.bottom - before.bottom)).toBeLessThan(1)
    expect(after.top).toBeLessThan(before.top)
    // Members keep their order and spacing; the extra space stays empty.
    expect(relative(MARKETING).map(r => r.split(':')[0])).toEqual(rel.map(r => r.split(':')[0]))
    expect(inside(MARKETING)).toBe(true)
    dragHandle(MARKETING, 's', 0, 200)
    expect(Math.abs(box(MARKETING).top - after.top)).toBeLessThan(1)
    expect(box(MARKETING).bottom).toBeGreaterThan(after.bottom)
  })

  // ── §11b (hr-live-resize-2): every handle, frame by frame ──
  const LEADS = 'header:["group","birdbite::@leadership"]', PROJECT = 'header:["project","birdbite"]'
  const EDGE = { e: 'right', w: 'left', s: 'bottom', n: 'top' } as const
  /** Press a handle and move in steps of `step` world px along the handle's own direction; `check` sees every frame. */
  function gesture(key: string, handle: string, steps: number[], check: (frame: { d: number; box: ReturnType<typeof box>; atLimit: boolean; readout: string }) => void) {
    const hit = grip(key).querySelector(`[data-handle="${handle}"] .home-container-grip-hit`)!
    const dir = { x: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0, y: handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0 }
    fireEvent.pointerDown(hit, { pointerId: 1, button: 0, clientX: 400, clientY: 400 })
    for (const d of steps) {
      fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 400 + dir.x * d * zoom(), clientY: 400 + dir.y * d * zoom() })
      check({ d, box: box(key), atLimit: grip(key).getAttribute('data-at-limit') === 'true', readout: grip(key).querySelector('.home-resize-readout-pill')?.textContent ?? '' })
    }
    fireEvent.pointerUp(svg(), { pointerId: 1 })
  }
  function oneToOne(key: string, handle: string, steps: number[]): void {
    const start = box(key), moving = [...handle].map(c => EDGE[c as keyof typeof EDGE]), fixed = (['left', 'right', 'top', 'bottom'] as const).filter(e => !moving.includes(e))
    gesture(key, handle, steps, ({ d, box: b, atLimit, readout }) => {
      // The untouched edges never move — not at a limit, not ever.
      for (const e of fixed) expect(Math.abs(b[e] - start[e]), `${key} ${handle} d=${d}: ${e} edge stayed`).toBeLessThan(.6)
      for (const e of moving) {
        const outward = e === 'right' || e === 'bottom' ? 1 : -1, want = start[e] + outward * d
        if (atLimit) {
          // Stopped at a stated limit: short of the pointer, never past it, with the reason on screen.
          expect(readout, `${key} ${handle} d=${d}: limit reason`).toMatch(/Minimum|Edge of|Stopped at the cards/)
          expect((b[e] - want) * outward * Math.sign(d || 1), `${key} ${handle} d=${d}: ${e} not past the pointer`).toBeLessThan(.6)
        } else expect(Math.abs(b[e] - want), `${key} ${handle} d=${d}: ${e} follows the pointer 1:1`).toBeLessThan(.6)
        // Never "at the limit" on a frame where the edge still follows (§11b: was lit on every left/top frame).
        if (atLimit) expect(Math.abs(b[e] - want) > .6 || moving.some(m => Math.abs(b[m] - (start[m] + (m === 'right' || m === 'bottom' ? 1 : -1) * d)) > .6), `${key} ${handle} d=${d}: limit only when stopped`).toBe(true)
      }
    })
  }

  for (const [label, key] of [['Leads', LEADS], ['project', PROJECT]] as const) for (const handle of RESIZE_HANDLES) {
    it(`§11b ${label} ${handle}: grows and shrinks 1:1 from this handle, the other edges never move, a limit only when it stops`, () => {
      mount()
      pick(key)
      oneToOne(key, handle, [10, 20, 40, 60, 40, 20, 0])
      oneToOne(key, handle, [-10, -20, -40, -80, -160])
    })
  }

  it('§11b: a group can be made narrower than its layout column (the header needs its content, not the column)', () => {
    // 266c r4: an arrange now hugs the leads to their card; a band saved before that spans its column (`legacyLeadsBand`).
    const s = birdBite(), raw = rawModel(s)
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(legacyLeadsBand(raw, resetHomeLayout(raw, undefined, { width: 1440, height: 900 }, { mode: 'tree' }), 'birdbite')))
    mount()
    pick(LEADS)
    const before = box(LEADS)
    let limited = false
    gesture(LEADS, 'e', [-40, -80, -120], ({ atLimit }) => { limited ||= atLimit })
    expect(box(LEADS).right - box(LEADS).left).toBeLessThan(before.right - before.left - 100)
    expect(limited).toBe(false)
  })

  it('§11b: a left/top edge at the project edge stops there with the reason — the opposite edge never moves instead, no "min" in the readout', () => {
    mount()
    pick(LEADS)
    const before = box(LEADS)
    let seen = ''
    gesture(LEADS, 'w', [20, 200, 600], ({ box: b, atLimit, readout }) => { expect(Math.abs(b.right - before.right)).toBeLessThan(.6); if (atLimit) seen = readout })
    expect(seen).toMatch(/Edge of Birdbite: move the group or resize Birdbite to make room/)
    expect(seen).not.toMatch(/min \d/)
    const b = box(LEADS)
    expect(b.left).toBeLessThanOrEqual(before.left)
    expect(Math.abs(b.right - before.right)).toBeLessThan(.6)
  })

  it('§11b: shrinking from a left/top handle is not "at the limit" while the edge still follows (was lit on every frame)', () => {
    mount()
    pick(MARKETING)
    const lit: number[] = []
    const start = box(MARKETING)
    gesture(MARKETING, 'n', [-10, -20, -30], ({ d, box: b, atLimit }) => { if (atLimit && Math.abs(b.top - (start.top + (-d))) < .6) lit.push(d) })
    expect(lit).toEqual([])
  })
})
