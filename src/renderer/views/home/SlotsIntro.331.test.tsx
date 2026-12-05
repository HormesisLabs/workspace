/** 331 r2, rendered: the one-time "Keep the map still" card (nothing changes until it is clicked; Arrange gives every group
 *  its slot and every project its reserved cell, which is never drawn while unused); two new groups become the cell's
 *  "More groups" strip without the project changing size; a slot resizes from the keyboard by whole cells. Same surface
 *  simulation as HomeLayoutMenu.test.tsx. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { arrangeBefore368 } from './legacy-slots.331.fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { agent, birdBite, NOW, saveLooseMap, type Scene } from '../home-layout-invariants.fixtures'
import { SLOTS_INTRO_KEY } from './SlotsIntro'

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

describe('the one-time card', () => {
  it('shows while no group has a slot; "Arrange now" gives every group a slot (one undoable write) and leaves', () => {
    mountScene(birdBite())
    expect(screen.getByRole('region', { name: 'Keep the map still' })).toBeTruthy()
    expect(saved().slots, 'nothing written before the click').toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
    const slots = saved().slots
    expect(Object.keys(slots)).toEqual(expect.arrayContaining(['header:["group","birdbite::Marketing"]', 'header:["group","birdbite::@reserve"]']))
    expect(screen.queryByRole('region', { name: 'Keep the map still' })).toBeNull()
    // Marketing (32) shows its slot's worth and a chip; the unused reserved cell is neither drawn nor hit.
    expect(document.querySelector('[data-slot-more="birdbite::Marketing"]')).toBeTruthy()
    expect(document.querySelector('[data-reserve-cell]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })
  it('"Not now" hides it for good', () => {
    const first = mountScene(birdBite())
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: 'Keep the map still' })).toBeNull()
    expect(localStorage.getItem(SLOTS_INTRO_KEY)).toBe('dismissed')
    first.unmount()
    mountScene(birdBite())
    expect(screen.queryByRole('region', { name: 'Keep the map still' })).toBeNull()
  })
})

describe('the first Arrange saves where it put what it drew for the first time', () => {
  it('an all-asleep group never drawn before gets a placed anchor (no newcomer left) and a second Arrange writes nothing', () => {
    const sleepers = [agent('bb-res-0', 'birdbite', 'Research', 'idle', { asleep: true } as never), agent('bb-res-1', 'birdbite', 'Research', 'idle', { asleep: true } as never)]
    mountScene(birdBite(), { foldedAgents: sleepers })
    expect(document.querySelector('[data-slot-reserve="birdbite::Research"]'), 'off the map before Arrange').toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
    expect(document.querySelector('[data-slot-reserve="birdbite::Research"]')).toBeTruthy()
    for (const k of ['header:["group","birdbite::Research"]', 'header:["group","birdbite::@reserve"]']) expect(saved().positions[k], k).toMatchObject({ x: expect.any(Number) })
    for (const k of ['header:["group","birdbite::Research"]', 'header:["group","birdbite::@reserve"]']) expect(saved().positions[k].arrival, `${k} placed by the Arrange`).toBeUndefined()
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(screen.getByRole('button', { name: 'Layout' })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]') as HTMLElement)
    expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(0)
  })
})

describe('the reserved cell, rendered', () => {
  it('two new groups become the "More groups" strip; BirdBite keeps its size', () => {
    const s = birdBite(), home = mountScene(s)
    fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
    const before = projectBox(BB)
    home.rerender({ agents: [...s.agents, agent('bb-infra-0', 'birdbite', 'Infra', 'working'), agent('bb-docs-0', 'birdbite', 'Docs', 'awaiting')] })
    const strip = document.querySelector('[data-slot-strip="birdbite::@reserve"]')!
    expect(strip).toBeTruthy()
    expect([...strip.querySelectorAll('.home-slot-strip-name')].map(e => e.textContent)).toEqual(['Docs', 'Infra'])
    expect(document.querySelector('[data-reserve-cell]')).toBeTruthy()
    expect(projectBox(BB)).toBe(before)
    // A row lists its group's agents.
    fireEvent.click(screen.getByRole('button', { name: /^Docs: / }))
    expect(screen.getByRole('dialog', { name: 'Docs · 1 more' })).toBeTruthy()
  })
})

describe('a full Leads slot, rendered', () => {
  it('two leads arriving after Arrange are drawn (707: Leads are never hidden), as compact rows; nothing rides in the Leads chip', () => {
    const s = birdBite(), home = mountScene(s)
    fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
    home.rerender({ agents: [...s.agents, agent('bb-lead-2', 'birdbite', 'Lead', 'idle'), agent('bb-lead-3', 'birdbite', 'Lead', 'idle')] })
    for (const id of ['bb-lead', 'bb-lead-2', 'bb-lead-3']) expect(document.querySelector(`g.home-agent-tile[data-layout-key='node:["pane","${id}"]']`), id).toBeTruthy()
    expect(document.querySelector('[data-slot-more="birdbite::@leadership"]'), 'no chip: nobody is hidden').toBeNull()
  })
})

describe('slot resize from the keyboard', () => {
  it('an arrow key steps the slot one whole cell (a row), one write', () => {
    mountScene(birdBite())
    fireEvent.click(screen.getByRole('button', { name: 'Arrange now' }))
    const key = 'header:["group","birdbite::Content"]', was = saved().slots[key]
    fireEvent.click(screen.getByRole('button', { name: 'Select and move group Content' }))
    const grip = document.querySelector(`g.home-container-grip[data-container-key='${key}']`)!
    fireEvent.keyDown(grip, { key: 'ArrowDown' })
    expect(saved().slots[key]).toMatchObject({ cols: was.cols, rows: Math.min(3, was.rows + 1) })
  })
})
