/** 194 (founder 24 Sep): "Shrinking should stop at cards and only push them inward somehow if I insist" and "trying to
 *  move a lead card in the group just increases the group horizontal size". Rendered map, real pointer events:
 *  a group resize stops at its cards; 24 screen px of overdrag or ⌥ previews a push (ghosts, nothing real moves); backing
 *  off returns to the stop; the release writes once; one undo reverts it. A card moved inside its group never resizes it. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, headerLayoutKey } from '../home-layout'
import { resetHomeLayout } from '../home-layout-engine'
import { homeMapModel } from '../home-map-model'
import { TREE_GAPS } from '../home-tree-metrics'
import { PUSH_OVERDRAG_PX, packMembers } from './group-resize'
import { legacyLeadsBand } from './legacy-leads-band.fixture'
import { CHIP_SCALE, COMPRESS_MIN_SCALE, fitMembers } from '../home-compress'
import { withoutReactOwnerStacksInThisFile } from '../../lib/react-owner-stacks.testutil'
// The map's DEV-only owner stacks were most of these tests' time (src/renderer/lib/react-owner-stacks.testutil.ts).
withoutReactOwnerStacksInThisFile()

const a = (paneId: string, group: string) => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group })
const groups: Record<string, number> = { Backend: 3, Frontend: 3, Testing: 2, Docs: 2, Design: 2, Ops: 2 }
const agents = [a('hw', 'Lead'), a('pm', 'Lead'), ...Object.entries(groups).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => a(`${g}${i}`, g)))]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const BAND = headerLayoutKey('group', 'hw::@leadership'), HW = 'node:["pane","hw"]', PM = 'node:["pane","pm"]', pad = TREE_GAPS.cardPad
const raw = homeMapModel([], agents as never, [], { order: Object.fromEntries(agents.map((x, i) => [x.paneId, i])) } as never)
/** The tree arrange at 1800 × 1100 as saved before 266c r4: the Leads band spans its row (1188 wide) with the two leads spread
 *  over it (an arrange now hugs the leads; a saved band like this is what the stop and the push act on: `legacyLeadsBand`). */
const arranged = legacyLeadsBand(raw, resetHomeLayout(raw, { x: 0, y: 0, zoom: 1 }, { width: 1800, height: 1100 }, { mode: 'tree' }), 'hw')

const svg = () => screen.getByLabelText('Workspace activity map')
const keyed = (sel: string, attr: string, key: string) => [...svg().querySelectorAll(sel)].find(e => e.getAttribute(attr) === key)
const band = () => { const e = keyed('.home-container-boundary', 'data-container-key', BAND)!; return { left: +e.getAttribute('x')!, top: +e.getAttribute('y')!, width: +e.getAttribute('width')!, height: +e.getAttribute('height')! } }
const cardX = (key: string) => Number(keyed('[data-home-agent]', 'data-layout-key', key)!.getAttribute('data-world-x'))
const grip = () => keyed('.home-container-grip', 'data-container-key', BAND)!
const mode = () => grip().getAttribute('data-resize-mode')
const writes = () => (localStorage.setItem as unknown as { mock: { calls: string[][] } }).mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY).length
const mount = (layout = arranged) => { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...layout, version: 1 })); render(<HomeActivityMap {...props} />); vi.spyOn(localStorage, 'setItem') }
const select = () => fireEvent.click(keyed('[data-home-move]', 'data-home-move', BAND)!)
/** Press the E handle and move to `dxs` in turn (screen px from the press; zoom 1 → world px); returns `release`. */
const dragEast = (...moves: Array<[number, boolean?]>) => {
  select()
  fireEvent.pointerDown(grip().querySelector('[data-handle="e"] .home-container-grip-hit')!, { button: 0, pointerId: 1, clientX: 1000, clientY: 300 })
  for (const [dx, alt] of moves) fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 1000 + dx, clientY: 300, altKey: !!alt })
  const [dx, alt] = moves.at(-1)!
  return () => fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 1000 + dx, clientY: 300, altKey: !!alt })
}

beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null); localStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('a group resize stops at its cards; insisting pushes them', () => {
  // Measured in the fixture, not assumed: the right-most lead's drawn right edge, where the E edge must stop.
  const stopRight = () => cardX(PM) + 129 + pad
  const toStop = () => band().left + band().width - stopRight()

  it('fixture: the band has room to the right of its cards (the stop is a real limit, not the drawn edge)', () => {
    mount()
    expect(toStop()).toBeGreaterThan(100)
  })

  it('stop: the dragged edge rests on the cards, the blocking card lights up, nothing moves or compresses', () => {
    mount(); const before = band(), hw = cardX(HW), pm = cardX(PM), over = toStop() + PUSH_OVERDRAG_PX - 1
    const release = dragEast([-over])
    expect(mode()).toBe('stop')
    expect(band().left + band().width).toBeCloseTo(stopRight(), 6)
    expect(svg().querySelector(`[data-resize-blocking='${PM}']`)).not.toBeNull()
    expect(svg().querySelector('[data-resize-ghosts]')).toBeNull()
    release()
    expect(band().left).toBe(before.left)
    expect(band().left + band().width).toBeCloseTo(stopRight(), 6)
    expect([cardX(HW), cardX(PM)]).toEqual([hw, pm])
    expect(svg().querySelector('[data-compress-scale]')).toBeNull()
  })

  it(`overdrag of ${PUSH_OVERDRAG_PX} screen px past the stop enters push: ghosts preview it, the real cards stay put`, () => {
    mount(); const hw = cardX(HW), pm = cardX(PM), over = toStop() + PUSH_OVERDRAG_PX + 40, startRight = band().left + band().width
    dragEast([-over])
    expect(mode()).toBe('push')
    expect(svg().querySelectorAll('[data-resize-ghost]')).toHaveLength(2)
    // CAD: previews only — the drawn cards and the drawn box stay at the stop until the release.
    expect([cardX(HW), cardX(PM)]).toEqual([hw, pm])
    expect(band().left + band().width).toBeCloseTo(stopRight(), 6)
    // The ghost box is where the pointer is; every ghost card is inside it.
    const ghostBox = svg().querySelector('.home-resize-ghost-box')!, gRight = +ghostBox.getAttribute('x')! + +ghostBox.getAttribute('width')!
    expect(gRight).toBeCloseTo(startRight - over, 6)
    for (const gh of svg().querySelectorAll('[data-resize-ghost]')) expect(+gh.getAttribute('x')! + +gh.getAttribute('width')!).toBeLessThanOrEqual(gRight - pad + 1e-6)
  })

  it('one px short of the threshold is still a stop (the threshold is the one that bites)', () => {
    mount(); dragEast([-(toStop() + PUSH_OVERDRAG_PX - 1)])
    expect(mode()).toBe('stop')
  })

  it('⌥ enters push at once, with no overdrag', () => {
    mount(); dragEast([-(toStop() + 4), true])
    expect(mode()).toBe('push')
  })

  it('backing off below the threshold before release returns to the stop, and the release writes the stop only', () => {
    mount(); const hw = cardX(HW), pm = cardX(PM)
    const release = dragEast([-(toStop() + PUSH_OVERDRAG_PX + 60)], [-(toStop() + 5)])
    expect(mode()).toBe('stop')
    expect(svg().querySelector('[data-resize-ghosts]')).toBeNull()
    release()
    expect([cardX(HW), cardX(PM)]).toEqual([hw, pm])
    expect(band().left + band().width).toBeCloseTo(stopRight(), 6)
  })

  it('the release commits the push once: one write, the box where it was let go, every card inside it', () => {
    mount(); const start = band(), over = toStop() + PUSH_OVERDRAG_PX + 300
    const release = dragEast([-(toStop() + 30)], [-over])
    expect(writes()).toBe(0)
    release()
    expect(writes()).toBe(1)
    const b = band()
    expect(b.left).toBe(start.left)
    expect(b.left + b.width).toBeCloseTo(start.left + start.width - over, 6)
    for (const k of [HW, PM]) expect(cardX(k) + 129).toBeLessThanOrEqual(b.left + b.width - pad + 1e-6)
  })

  it('one undo reverts the whole push: box and cards', () => {
    mount(); const start = band(), hw = cardX(HW), pm = cardX(PM)
    dragEast([-(toStop() + PUSH_OVERDRAG_PX + 300)])()
    expect(cardX(HW)).not.toBe(hw)
    fireEvent.keyDown(document.querySelector('.home-map-shell')!, { key: 'z', metaKey: true, ctrlKey: true })
    expect(band()).toEqual(start)
    expect([cardX(HW), cardX(PM)]).toEqual([hw, pm])
  })

  it('keyboard: an arrow step stops at the cards; ⌥ pushes', () => {
    mount(); select(); const hw = cardX(HW)
    const kb = () => grip()
    for (let i = 0; i < 40; i++) fireEvent.keyDown(kb(), { key: 'ArrowLeft', shiftKey: true })
    expect(band().left + band().width).toBeCloseTo(stopRight(), 6)
    expect(cardX(HW)).toBe(hw)
    fireEvent.keyDown(kb(), { key: 'ArrowLeft', shiftKey: true, altKey: true })
    expect(cardX(HW)).toBeLessThan(hw)
  })
})

describe('rule 1: moving a card within its group never resizes the group', () => {
  // The founder's shape: the two leads side by side and the band hugging them.
  const tight = structuredClone(arranged)
  tight.positions[HW] = { ...tight.positions[HW], x: 180, manual: true }
  tight.positions[PM] = { ...tight.positions[PM], x: 446, manual: true }
  delete tight.sizes![`${BAND}:expanded`]; delete tight.geometry
  const dragCard = (key: string, dx: number) => {
    const el = keyed('[data-home-agent]', 'data-layout-key', key)!
    fireEvent.pointerDown(el, { button: 0, pointerId: 2, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(svg(), { pointerId: 2, metaKey: true, clientX: 500 + dx, clientY: 300 })
    fireEvent.pointerUp(svg(), { pointerId: 2, metaKey: true, clientX: 500 + dx, clientY: 300 })
  }

  it('a card dropped inside the band leaves the band its size; the neighbour it would shove out stays inside', () => {
    mount(tight); const start = band()
    dragCard(HW, 80)
    expect(band()).toEqual(start)
    expect(cardX(PM) + 129).toBeLessThanOrEqual(start.left + start.width - pad + 1e-6)
    expect(cardX(HW)).toBeGreaterThanOrEqual(180)
  })

  it('a card dropped past the band\'s edge still grows it (infinite canvas, 182)', () => {
    mount(tight); const start = band()
    dragCard(PM, 300)
    expect(band().width).toBeGreaterThan(start.width)
  })
})

describe('195: nothing persists mid-gesture (verifier B, VERDICT-194-resize)', () => {
  // A MEASURED surface: with the zero-size default the map never becomes `ready`, which disables the 500 ms autosave —
  // the path that wrote the held preview in real Chrome. Every test here holds past that autosave.
  const measured = () => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1800, bottom: 1100, width: 1800, height: 1100, toJSON() { return {} } } as DOMRect)
  const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // Verbatim from verifier B (b194/resize-hold.test.tsx.txt).
  it('VERIFY holding a push preview past 500ms never persists it before release', async () => {
    measured()
    mount(); await settle(1000)
    vi.mocked(localStorage.setItem).mockClear()
    const before = localStorage.getItem(HOME_LAYOUT_KEY)
    dragEast([-500, true]); expect(mode()).toBe('push')
    await settle(600)
    expect(localStorage.getItem(HOME_LAYOUT_KEY), 'preview must remain provisional until release').toBe(before)
    expect(writes()).toBe(0)
  })

  it.each([['stopped at the cards', false], ['pushing (⌥)', true]] as const)('a group resize held %s writes nothing; the release writes once and that is what stays', async (_name, alt) => {
    measured()
    mount(); await settle(1000)
    vi.mocked(localStorage.setItem).mockClear()
    const before = localStorage.getItem(HOME_LAYOUT_KEY)
    const release = dragEast([-(band().left + band().width - (cardX(PM) + 129 + pad) + 10), alt])
    expect(mode()).toBe(alt ? 'push' : 'stop')
    await settle(1500)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(before)
    expect(writes()).toBe(0)
    release()
    expect(writes()).toBe(1)
    const committed = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).sizes[`${BAND}:expanded`]
    await settle(1500)
    expect(JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!).sizes[`${BAND}:expanded`]).toEqual(committed)
    expect(committed.width).toBeCloseTo(band().width, 6)
  })

  it('a project resize held past the autosave writes nothing until release (the older resize path)', async () => {
    measured()
    mount(); await settle(1000)
    vi.mocked(localStorage.setItem).mockClear()
    const before = localStorage.getItem(HOME_LAYOUT_KEY), PROJECT = headerLayoutKey('project', 'hw')
    fireEvent.click(keyed('[data-home-move]', 'data-home-move', PROJECT)!)
    const g = keyed('.home-container-grip', 'data-container-key', PROJECT)!
    fireEvent.pointerDown(g.querySelector('[data-handle="se"] .home-container-grip-hit')!, { button: 0, pointerId: 3, clientX: 1000, clientY: 800 })
    fireEvent.pointerMove(svg(), { pointerId: 3, clientX: 1080, clientY: 860 })
    await settle(1500)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(before)
    fireEvent.pointerUp(svg(), { pointerId: 3, clientX: 1080, clientY: 860 })
    expect(writes()).toBe(1)
  })

  it('a map unmounted mid-resize drops the gesture: a later pointer-up writes nothing', async () => {
    measured()
    mount(); await settle(1000)
    vi.mocked(localStorage.setItem).mockClear()
    const before = localStorage.getItem(HOME_LAYOUT_KEY)
    dragEast([-500, true])
    cleanup()
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 500, clientY: 300 })
    await settle(1500)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(before)
    expect(writes()).toBe(0)
  })

  it('Escape during a held resize restores the document and writes nothing, before or after', async () => {
    measured()
    mount(); await settle(1000)
    vi.mocked(localStorage.setItem).mockClear()
    const before = localStorage.getItem(HOME_LAYOUT_KEY), start = band()
    dragEast([-(band().left + band().width - (cardX(PM) + 129 + pad) + 10)])
    await settle(700)
    fireEvent.keyDown(window, { key: 'Escape' }); fireEvent.pointerUp(svg(), { pointerId: 1 })
    await settle(1500)
    expect(band()).toEqual(start)
    expect(localStorage.getItem(HOME_LAYOUT_KEY)).toBe(before)
    expect(writes()).toBe(0)
  })
})

describe('196: a push packs the members together (PM ruling on 195: "pack them together")', () => {
  // A lead card is 258 wide; data-world-x is its centre (the stop tests above use centre + 129 for its right edge).
  const gap = TREE_GAPS.cardGap, W = 258
  const ghosts = () => [...svg().querySelectorAll('[data-resize-ghost]')].map(e => ({ key: e.getAttribute('data-resize-ghost')!, left: +e.getAttribute('x')!, width: +e.getAttribute('width')!, height: +e.getAttribute('height')! })).sort((p, q) => p.left - q.left)

  it('pushed to the floor: the leads close up at the card gap, full size, in order; the box holds at pad + cards + gap + pad', () => {
    mount(); const start = band(), hw = cardX(HW), pm = cardX(PM)
    // Non-vacuous: the spread leaves far more than the card gap between the two leads.
    expect(pm - hw - W).toBeGreaterThan(200)
    const release = dragEast([-(start.width + 400)])
    expect(mode()).toBe('push')
    const [g1, g2] = ghosts()
    expect([g1.key, g2.key]).toEqual([HW, PM])
    expect([g1.width, g2.width]).toEqual([W, W])
    expect(g2.left - (g1.left + g1.width)).toBeCloseTo(gap, 6)
    const gb = svg().querySelector('.home-resize-ghost-box')!
    expect(+gb.getAttribute('width')!).toBeCloseTo(pad + W + gap + W + pad, 6)
    expect(g1.left).toBeCloseTo(start.left + pad, 6)
    release()
    expect(band().width).toBeCloseTo(pad + W + gap + W + pad, 6)
    expect(cardX(PM) - cardX(HW) - W).toBeCloseTo(gap, 6)
    // Never scaled by the push: nothing is drawn compressed after the release.
    expect(svg().querySelector('[data-compress-scale]')).toBeNull()
  })

  it('a partial push closes the empty space first: box where the pointer is, cards full size and inside, gap between floor and spread', () => {
    mount(); const start = band(), hw = cardX(HW), pm = cardX(PM), spread = pm - hw - W
    const want = pad + W + gap + W + pad + 100
    const release = dragEast([-(start.width - want)])
    expect(mode()).toBe('push')
    const [g1, g2] = ghosts(), between = g2.left - (g1.left + g1.width)
    expect([g1.width, g2.width]).toEqual([W, W])
    expect(between).toBeGreaterThanOrEqual(gap - 1e-6)
    expect(between).toBeLessThan(spread)
    expect(g2.left + g2.width).toBeLessThanOrEqual(start.left + want - pad + 1e-6)
    release()
    expect(band().width).toBeCloseTo(want, 6)
    expect(svg().querySelector('[data-compress-scale]')).toBeNull()
  })
})

describe('196: packMembers keeps order and rows', () => {
  const r = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h })
  it('rows top to bottom, columns left to right, a column stacks; every step is the gap', () => {
    // Row 1: a tall card, then (300 px away) two cards stacked in one column, then a far card. Row 2 below, spread.
    const cards = [
      { key: 'far', rect: r(1000, 0, 100, 50) }, { key: 'tall', rect: r(0, 0, 100, 200) },
      { key: 'stackB', rect: r(400, 120, 120, 60) }, { key: 'stackA', rect: r(410, 10, 100, 60) },
      { key: 'row2b', rect: r(700, 500, 100, 50) }, { key: 'row2a', rect: r(50, 520, 100, 50) },
    ]
    const p = packMembers(cards, 8)
    expect(Object.fromEntries(p)).toEqual({
      tall: { x: 0, y: 0 }, stackA: { x: 108, y: 0 }, stackB: { x: 108, y: 68 }, far: { x: 344, y: 0 },
      row2a: { x: 0, y: 208 }, row2b: { x: 236, y: 208 }, // a grid: row2b keeps its own column, between the stack and far
    })
  })
  it('a staggered layout (a card overlapping two columns of the row above) packs row by row', () => {
    const p = packMembers([{ key: 'p', rect: r(0, 0, 100, 50) }, { key: 'q', rect: r(110, 0, 100, 50) }, { key: 's', rect: r(50, 100, 110, 50) }], 8)
    expect(Object.fromEntries(p)).toEqual({ p: { x: 0, y: 0 }, q: { x: 108, y: 0 }, s: { x: 0, y: 58 } })
  })
})

describe('196 R-FLOOR: a push past the packed floor never shrinks an important agent', () => {
  // Two rows of three (asserted below): m0 working, m1 idle, m2 awaiting / m3, m4, m5 idle. The middle column and the
  // bottom row are all idle; every other column and row holds an important member.
  const mixed = [a('hw', 'Lead'), a('m0', 'Mixed'), { ...a('m1', 'Mixed'), state: 'idle' }, { ...a('m2', 'Mixed'), state: 'awaiting' }, { ...a('m3', 'Mixed'), state: 'idle' }, { ...a('m4', 'Mixed'), state: 'idle' }, { ...a('m5', 'Mixed'), state: 'idle' }]
  const MIXED = headerLayoutKey('group', 'hw::Mixed'), important = ['m0', 'm2'], idle = ['m1', 'm3', 'm4', 'm5']
  const rawMixed = homeMapModel([], mixed as never, [], { order: Object.fromEntries(mixed.map((x, i) => [x.paneId, i])) } as never)
  const tile = (pane: string) => keyed('[data-home-agent]', 'data-layout-key', `node:["pane","${pane}"]`)!
  const scale = (pane: string) => Number(tile(pane).getAttribute('data-compress-scale') ?? 1)
  const box = () => { const e = keyed('.home-container-boundary', 'data-container-key', MIXED)!; return { left: +e.getAttribute('x')!, top: +e.getAttribute('y')!, right: +e.getAttribute('x')! + +e.getAttribute('width')!, bottom: +e.getAttribute('y')! + +e.getAttribute('height')! } }
  const mountMixed = () => {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...resetHomeLayout(rawMixed, { x: 0, y: 0, zoom: 1 }, { width: 1800, height: 1100 }, { mode: 'tree' }), version: 1 }))
    render(<HomeActivityMap {...props} agents={mixed as never} />)
  }
  /** Press a handle of the Mixed group and drag it (screen px, zoom 1) with ⌥ held: the insist. */
  const push = (handle: string, dx: number, dy: number) => {
    fireEvent.click(keyed('[data-home-move]', 'data-home-move', MIXED)!)
    const grip = keyed('.home-container-grip', 'data-container-key', MIXED)!
    fireEvent.pointerDown(grip.querySelector(`[data-handle="${handle}"] .home-container-grip-hit`)!, { button: 0, pointerId: 1, clientX: 1000, clientY: 600 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 1000 + dx, clientY: 600 + dy, altKey: true })
    fireEvent.pointerUp(svg(), { pointerId: 1, clientX: 1000 + dx, clientY: 600 + dy, altKey: true })
  }
  const everyTileInside = () => {
    const b = box()
    for (const p of [...important, ...idle]) {
      const t = tile(p), halo = t.querySelector('.home-map-halo')!, [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(halo.getAttribute(k)))
      expect(x >= b.left - .01 && y >= b.top - .01 && x + w <= b.right + .01 && y + h <= b.bottom + .01, `${p}'s full slot inside`).toBe(true)
    }
  }

  it('fixture: two rows of three in order, both kinds, all full cards before the push', () => {
    mountMixed()
    const at = (p: string) => [Number(tile(p).getAttribute('data-world-x')), Number(tile(p).getAttribute('data-world-y'))]
    expect(new Set(['m0', 'm1', 'm2'].map(p => at(p)[1])).size).toBe(1)
    expect(new Set(['m3', 'm4', 'm5'].map(p => at(p)[1])).size).toBe(1)
    expect(at('m3')[1]).toBeGreaterThan(at('m0')[1])
    for (const [top, bottom] of [['m0', 'm3'], ['m1', 'm4'], ['m2', 'm5']]) expect(at(top)[0]).toBe(at(bottom)[0])
    for (const p of [...important, ...idle]) expect(tile(p).getAttribute('data-compress-scale'), p).toBeNull()
    expect(important.map(p => tile(p).getAttribute('data-work'))).not.toContain('idle')
    expect(idle.map(p => tile(p).getAttribute('data-work'))).toEqual(['idle', 'idle', 'idle', 'idle'])
  })

  it('e: only the all-idle middle column steps down; the important ones and the idle ones beside them stay full cards', () => {
    mountMixed(); push('e', -3000, 0)
    expect([scale('m1'), scale('m4')].every(s => s < 1)).toBe(true)
    for (const p of [...important, 'm3', 'm5']) expect(tile(p).getAttribute('data-compress-scale'), p).toBeNull()
    everyTileInside()
  })

  it('s: no rung frees height (the top row holds important cards; the bottom row\'s slots need their full height), so nothing steps down', () => {
    mountMixed(); push('s', 0, -3000)
    for (const p of [...important, ...idle]) expect(tile(p).getAttribute('data-compress-scale'), p).toBeNull()
    everyTileInside()
  })

  it('se: pushed to the hard floor, no important agent is compressed; exactly the idle ones that free room are', () => {
    mountMixed(); push('se', -3000, -3000)
    for (const p of important) {
      expect(tile(p).getAttribute('data-compress-scale'), `${p} is important`).toBeNull()
      expect(tile(p).getAttribute('data-lod'), `${p} is important`).toBeNull()
    }
    expect(idle.filter(p => scale(p) < 1)).toEqual(['m1', 'm4'])
    everyTileInside()
  })
})

describe('196: fitMembers takes the fewest rungs, least relevant first, every chip before any dot', () => {
  const r = (left: number) => ({ left, top: 0, right: left + 100, bottom: 50 })
  // One row: an important card each end, three idle ones between (relevance b < c < a).
  const cards = [
    { key: 'lead', rect: r(0), compressible: false, relevance: 1, order: 0 },
    { key: 'a', rect: r(200), compressible: true, relevance: .5, order: 1 },
    { key: 'b', rect: r(400), compressible: true, relevance: .08, order: 2 },
    { key: 'c', rect: r(600), compressible: true, relevance: .3, order: 3 },
    { key: 'tail', rect: r(800), compressible: false, relevance: 1, order: 4 },
  ]
  const scales = (width: number) => Object.fromEntries([...fitMembers(cards, { left: 0, top: 0, right: width, bottom: 50 })].map(([k, v]) => [k, v.scale]))
  const C = CHIP_SCALE, D = COMPRESS_MIN_SCALE
  it.each([
    [532, { lead: 1, a: 1, b: 1, c: 1, tail: 1 }], // packed full size fits: the gaps close, nothing steps down
    [480, { lead: 1, a: 1, b: C, c: 1, tail: 1 }], // one rung: the least relevant
    [425, { lead: 1, a: 1, b: C, c: C, tail: 1 }],
    [370, { lead: 1, a: C, b: C, c: C, tail: 1 }], // every one a chip before any dot
    [330, { lead: 1, a: C, b: D, c: D, tail: 1 }],
    [10, { lead: 1, a: D, b: D, c: D, tail: 1 }],  // below the hard floor: drawn at it
  ])('room %i wide', (width, want) => expect(scales(width)).toEqual(want))

  it('the last slot of a row never steps down: the room needs its full-size slot whatever it draws', () => {
    const row = cards.slice(0, 4), fit = fitMembers(row, { left: 0, top: 0, right: 330, bottom: 50 })
    expect(Object.fromEntries([...fit].map(([k, v]) => [k, v.scale]))).toEqual({ lead: 1, a: C, b: C, c: 1 })
  })
})

describe('196: a rung that makes no room is never taken', () => {
  it('a room narrower than an important card: stepping the idle one below it down gains no width, so it stays a card', () => {
    const cards = [
      { key: 'lead', rect: { left: 0, top: 0, right: 100, bottom: 50 }, compressible: false, relevance: 1, order: 0 },
      { key: 'x', rect: { left: 0, top: 100, right: 100, bottom: 150 }, compressible: true, relevance: 0, order: 1 },
    ]
    const fit = fitMembers(cards, { left: 0, top: 0, right: 50, bottom: 1000 })
    expect([fit.get('lead')!.scale, fit.get('x')!.scale]).toEqual([1, 1])
    // The gap still closes (packed) — and the idle one is placed under the lead at the card gap.
    expect(fit.get('x')!.dy).toBeCloseTo(-42, 6)
  })
})

describe('196: the gaps close only as far as the room needs', () => {
  it('a room between the spread (700) and packed (424) eases the gaps: the last card ends at the room edge, gaps stay above the card gap', () => {
    const r = (left: number) => ({ left, top: 0, right: left + 100, bottom: 50 })
    const cards = ['p', 'q', 's', 't'].map((key, i) => ({ key, rect: r(i * 200), compressible: true, relevance: 0, order: i }))
    const fit = fitMembers(cards, { left: 0, top: 0, right: 600, bottom: 50 })
    const lefts = cards.map(c => c.rect.left + fit.get(c.key)!.dx)
    expect(cards.map(c => fit.get(c.key)!.scale)).toEqual([1, 1, 1, 1])
    expect(lefts[3] + 100).toBeCloseTo(600, 6)
    for (let i = 1; i < 4; i++) expect(lefts[i] - lefts[i - 1] - 100).toBeGreaterThan(TREE_GAPS.cardGap + 20)
  })
})
