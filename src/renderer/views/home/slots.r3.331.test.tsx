/** 331 r3, rendered (the Codex verdict on r2, tmp/next191/331-stable-map/r2/VERDICT.md; its probes, kept as tests):
 *  P1-1 a slotted card keeps its cell: a departure leaves a hole, the next arrival takes it, a restart draws the same cells;
 *  P1-2 every "More groups" row is reachable (the strip scrolls in its cell, no "+N more groups" line);
 *  P1-3 a new group whose only member falls asleep stays in its project; P2-4 a strip row's list holds the sleepers it counts.
 *  Same surface simulation as SlotsIntro.331.test.tsx. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { arrangeBefore368 } from './legacy-slots.331.fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { agent, birdBite, NOW, saveLooseMap, type Scene } from '../home-layout-invariants.fixtures'

const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
// 368: these suites are about maps arranged BEFORE 368 (reserved cell, strip, slots for asleep groups).
beforeEach(arrangeBefore368)
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mountScene(s: Scene, extra: Record<string, unknown> = {}) {
  // A2 (358): a fresh map opens arranged; the card is for a map saved before slots (`saveLooseMap`).
  if (!localStorage.getItem(HOME_LAYOUT_KEY)) saveLooseMap(s)
  const props = { runs: s.runs, agents: s.agents, receipts: s.receipts, recent: s.options.recent ?? {}, now: NOW, query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn(), ...extra }
  const view = render(<HomeActivityMap {...props} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1440, height: 900 } }]) })
  return { props, unmount: view.unmount, rerender: (patch: Record<string, unknown>) => view.rerender(<HomeActivityMap {...props} {...patch} />) }
}
const saved = () => JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY) ?? '{}')
const projectBox = (key: string) => { const r = document.querySelector(`rect.home-container-boundary[data-container-key='${key}']`)!; return ['x', 'y', 'width', 'height'].map(a => Math.round(Number(r.getAttribute(a)))).join() }
const BB = 'header:["project","birdbite"]'
const arrangeNow = () => fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
const xy = (id: string) => { const e = document.querySelector(`g.home-agent-tile[data-layout-key='node:["pane","${id}"]']`); return e ? ['data-world-x', 'data-world-y'].map(k => e.getAttribute(k)).join(',') : undefined }

describe('P1-1: a slotted card keeps its cell', () => {
  it('a departure leaves its gap (nobody moves up or sideways) and the next arrival takes that cell', () => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    const gap = xy('bb-content-0'), kept = ['bb-content-1', 'bb-content-2'].map(xy)
    expect(gap).toBeTruthy()
    const remaining = s.agents.filter(a => a.paneId !== 'bb-content-0')
    h.rerender({ agents: remaining })
    expect(['bb-content-1', 'bb-content-2'].map(xy), 'the others stay in their cells').toEqual(kept)
    h.rerender({ agents: [...remaining, agent('arrival', 'birdbite', 'Content', 'working')] })
    expect(xy('arrival'), 'the arrival fills the hole').toBe(gap)
    expect(['bb-content-1', 'bb-content-2'].map(xy)).toEqual(kept)
  })
  it('the occupancy is saved: after a restart every card is drawn in the same cell, and a render at rest writes nothing', () => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    const remaining = s.agents.filter(a => a.paneId !== 'bb-content-0')
    h.rerender({ agents: remaining })
    const before = ['bb-content-1', 'bb-content-2'].map(xy)
    expect(saved().slots['header:["group","birdbite::Content"]'].cells, 'the hole is saved').toContain(null)
    h.unmount()
    const writes = vi.spyOn(localStorage, 'setItem')
    const again = mountScene({ ...s, agents: remaining })
    expect(['bb-content-1', 'bb-content-2'].map(xy)).toEqual(before)
    again.rerender({ now: NOW + 1000 })
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY), 'nothing changed: no layout write').toHaveLength(0)
  })
})

describe('P1-2: every "More groups" row is reachable', () => {
  it('eight new groups: one row each in a list that scrolls inside the cell; BirdBite keeps its size', () => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    const before = projectBox(BB)
    h.rerender({ agents: [...s.agents, ...Array.from({ length: 8 }, (_, i) => agent(`new-${i}`, 'birdbite', `New${i}`, 'working'))] })
    const strip = document.querySelector('[data-slot-strip="birdbite::@reserve"]')!
    expect(strip.querySelector('.home-slot-strip-rows'), 'a scrolling list').toBeTruthy()
    for (let i = 0; i < 8; i++) expect(screen.queryByRole('button', { name: new RegExp(`^New${i}:`) }), `New${i}`).toBeTruthy()
    expect(strip.textContent).not.toMatch(/more groups/)
    expect(projectBox(BB)).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: /^New7:/ }))
    expect(screen.getByRole('dialog', { name: /^New7/ })).toBeTruthy()
  })
})

describe('P1-3: a new group stays when its only member falls asleep', () => {
  it('Infra (no slot of its own) keeps the reserved cell, as an asleep group; BirdBite keeps its size', () => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    const before = projectBox(BB), infra = agent('new-infra', 'birdbite', 'Infra', 'working')
    h.rerender({ agents: [...s.agents, infra] })
    expect(screen.queryByRole('button', { name: 'Select and move group Infra' })).toBeTruthy()
    h.rerender({ agents: s.agents, foldedAgents: [{ ...infra, asleep: true, state: 'idle' }] })
    expect(screen.queryByRole('button', { name: 'Select and move group Infra' }), 'still on the map').toBeTruthy()
    expect(document.querySelector('[data-slot-reserve="birdbite::Infra"]'), 'its asleep row').toBeTruthy()
    expect(projectBox(BB)).toBe(before)
  })
})

describe('P2-4: a strip row lists the sleepers it counts', () => {
  it('Infra with one awake and one asleep: its list holds both; the sleeper wears the asleep mark', () => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    const sleepy = agent('new-sleepy', 'birdbite', 'Infra', 'idle', { asleep: true } as never)
    h.rerender({ agents: [...s.agents, agent('new-infra', 'birdbite', 'Infra', 'working'), agent('new-docs', 'birdbite', 'Docs', 'working')], foldedAgents: [sleepy] })
    fireEvent.click(screen.getByRole('button', { name: /^Infra:.*1 asleep/ }))
    const list = screen.getByRole('dialog')
    expect([...list.querySelectorAll('.home-asleep-row')].map(r => r.getAttribute('data-pane')).sort()).toEqual(['new-infra', 'new-sleepy'])
    expect(list.querySelector('[data-pane="new-sleepy"] svg, [data-pane="new-sleepy"] .home-icon'), 'asleep mark').toBeTruthy()
  })
})

/** r3b (Codex verdict on r3, r3/VERDICT.md P1; the agent's probe, coordinates corrected): the map's native wheel listener zoomed
 *  the camera and cancelled the wheel over an overflowing strip, so the strip could not scroll. */
describe('r3b: the wheel scrolls an overflowing strip, and zooms the map everywhere else', () => {
  const camera = () => document.querySelector('svg[aria-label="Workspace activity map"]')?.getAttribute('viewBox')
  const wheel = (target: Element) => {
    const event = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })
    // happy-dom's WheelEvent extends UIEvent and ignores clientX/clientY in its init.
    Object.defineProperties(event, { clientX: { value: 600 }, clientY: { value: 400 } })
    act(() => { target.dispatchEvent(event) })
    return event
  }
  const withStrip = (overflow: boolean) => {
    const s = birdBite(), h = mountScene(s); arrangeNow()
    h.rerender({ agents: [...s.agents, ...Array.from({ length: 12 }, (_, i) => agent(`new-${i}`, 'birdbite', `New${i}`, 'working'))] })
    const rows = document.querySelector('.home-slot-strip-rows') as HTMLElement
    Object.defineProperty(rows, 'scrollHeight', { configurable: true, value: overflow ? 400 : 100 })
    Object.defineProperty(rows, 'clientHeight', { configurable: true, value: 100 })
    return rows
  }
  it('an overflowing strip: the wheel is left to native scrolling (not cancelled) and the camera does not move', () => {
    const rows = withStrip(true), before = camera()
    const event = wheel(rows.querySelector('.home-slot-strip-row')!)
    expect(event.defaultPrevented, 'the map must not cancel the strip\'s scroll').toBe(false)
    expect(camera()).toBe(before)
  })
  // Wheel camera updates paint on the next animation frame.
  it('a strip that fits: the wheel zooms the map as before', async () => {
    const rows = withStrip(false), before = camera()
    expect(wheel(rows).defaultPrevented).toBe(true)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(camera()).not.toBe(before)
  })
  it('the map beside an overflowing strip: the wheel zooms it as before', async () => {
    withStrip(true); const before = camera()
    expect(wheel(document.querySelector('.home-map-surface')!).defaultPrevented).toBe(true)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(camera()).not.toBe(before)
  })
})
