/** 430 (founder, 13 Oct: "None of the layout options work"). On a map that is already arranged, Arrange map only re-framed
 *  the camera and said nothing; Arrange of one project or one group did nothing and said nothing; a Reset of one that moved
 *  no box still said "Reset X" with an Undo. With the picture distorted by a stale collapsed list (425a) and the document
 *  already arranged, every click was a click without an answer. Now each says, in one line, that there is nothing to do.
 *  The real map, an arranged document, then a restart (a new mount from storage), as the founder's morning. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { layoutDocument } from './layout-store'

vi.setConfig({ testTimeout: 120_000 })
const NAMES: Record<string, string> = { bb: 'BirdBite', hw: 'HormesisWorkspace' }
const a = (paneId: string, projectId: string, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId, projectName: NAMES[projectId], group, state: 'working', ...extra })
const lead = (paneId: string, projectId: string) => a(paneId, projectId, 'Lead', { agentIdentity: { name: paneId, role: 'Lead', source: 'user' } as never })
const many = (n: number, prefix: string, projectId: string, group: string) => Array.from({ length: n }, (_, i) => a(`${prefix}-${i + 1}`, projectId, group))
const FLEET: HomeAgent[] = [lead('hw-pm', 'hw'), ...many(4, 'hw-fe', 'hw', 'Frontend'), ...many(2, 'hw-ts', 'hw', 'Testing'), ...many(2, 'hw-be', 'hw', 'Backend'), lead('bb-lead', 'bb'), ...many(2, 'bb-be', 'bb', 'Backend')]

const props = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1512, H = 900
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const G = (project: string, group: string) => `header:${JSON.stringify(['group', `${project}::${group}`])}`
const P = (project: string) => `header:${JSON.stringify(['project', project])}`
const boxes = () => JSON.stringify([...document.querySelectorAll('rect.home-container-boundary[data-container-key]')].map(r => [r.getAttribute('data-container-key'), r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height')]))
const cards = () => JSON.stringify([...document.querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key'), e.getAttribute('data-world-x'), e.getAttribute('data-world-y')]))
/** The layout the document holds, without the camera (Arrange map still frames the map). */
const placed = () => { const { viewport: _camera, ...rest } = layoutDocument.current as unknown as Record<string, unknown>; return JSON.stringify(rest) }
const said = () => [...new Set([...document.querySelectorAll('[role="status"], .home-undo-toast')].map(e => e.textContent ?? '').filter(Boolean))].join(' | ')

function mount() {
  const view = render(<HomeActivityMap {...props} agents={FLEET} foldedAgents={[]} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  const draw = () => { view.rerender(<HomeActivityMap {...props} agents={FLEET} foldedAgents={[]} />); view.rerender(<HomeActivityMap {...props} agents={FLEET} foldedAgents={[]} />) }
  draw()
  return { view, draw }
}
const press = (action: string) => { fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); const b = document.querySelector<HTMLElement>(`[data-layout-action="${action}"]`); expect(b, action).toBeTruthy(); fireEvent.click(b!) }
const select = (keys: string[]) => keys.forEach((key, i) => {
  const el = [...document.querySelectorAll<HTMLElement>('[data-layout-key]')].find(e => e.getAttribute('data-layout-key') === key && e.tagName.toLowerCase() !== 'rect')
  expect(el, key).toBeTruthy()
  fireEvent.click(el!.tagName.toLowerCase() === 'foreignobject' ? (el!.firstElementChild as HTMLElement | null) ?? el! : el!, { shiftKey: i > 0 })
})
/** An arranged map, the app restarted. */
async function arranged() {
  const first = mount()
  press('arrange'); first.draw(); first.draw()
  first.view.unmount(); observers.length = 0
  for (let i = 0; i < 5; i++) await Promise.resolve()
  const second = mount(); second.draw()
  return second
}
/** Press, and report what the person can tell: the words on the map, and whether anything drawn or saved moved. */
function after(draw: () => void, act: () => void) {
  const was = { boxes: boxes(), cards: cards(), placed: placed() }
  act(); draw()
  return { said: said(), moved: was.boxes !== boxes() || was.cards !== cards(), wrote: was.placed !== placed() }
}

describe('430 · a Layout action with nothing to do says so', () => {
  it('Arrange map on an arranged map: nothing moves, nothing is written, and it says the map is already arranged', async () => {
    const { draw } = await arranged()
    const r = after(draw, () => press('arrange'))
    expect(r).toEqual({ said: 'Nothing to arrange: the map is already arranged.', moved: false, wrote: false })
  })

  it('Arrange of one project that is already tidy says so', async () => {
    const { draw } = await arranged()
    select([P('hw')]); draw()
    const r = after(draw, () => press('arrange'))
    expect(r).toEqual({ said: 'Nothing to tidy: HormesisWorkspace is already tidy.', moved: false, wrote: false })
  })

  it('Arrange of one group that is already tidy says so', async () => {
    const { draw } = await arranged()
    select([G('hw', 'Frontend')]); draw()
    const r = after(draw, () => press('arrange'))
    expect(r).toEqual({ said: 'Nothing to tidy: Frontend is already tidy.', moved: false, wrote: false })
  })

  it('Arrange whole map, offered beside a selection, says it too', async () => {
    const { draw } = await arranged()
    select([G('hw', 'Frontend')]); draw()
    const r = after(draw, () => press('arrange-map'))
    expect(r).toEqual({ said: 'Nothing to arrange: the map is already arranged.', moved: false, wrote: false })
  })

  it('Reset of one group that moves nothing says nothing moved, writes nothing and adds no undo entry', async () => {
    const { draw } = await arranged()
    select([G('hw', 'Frontend')]); draw()
    const r = after(draw, () => press('reset'))
    expect(r).toEqual({ said: 'Nothing moved: Frontend is already at its default layout.', moved: false, wrote: false })
    // No undo entry for something never visible (235c amended): Undo stays unavailable after the restart.
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ }))
    expect((screen.getByRole('menuitem', { name: /^Undo/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Reset of two groups that moves nothing says it of the selection', async () => {
    const { draw } = await arranged()
    select([G('hw', 'Frontend'), G('hw', 'Testing')]); draw()
    const r = after(draw, () => press('reset'))
    expect(r).toEqual({ said: 'Nothing moved: the 2 selected items are already at their default layout.', moved: false, wrote: false })
  })

  it('controls: an action that DOES move something keeps its own words and its Undo', async () => {
    const { draw } = await arranged()
    // The whole-map Reset re-lays the map: boxes move.
    const reset = after(draw, () => press('reset'))
    expect(reset.moved).toBe(true)
    expect(reset.said).toMatch(/^Reset layout/)
    expect(reset.said).not.toMatch(/Nothing/)
    // And an Arrange after it has work to do again.
    const again = after(draw, () => press('arrange'))
    expect(again.moved).toBe(true)
    expect(again.said).toMatch(/^Arranged \d+ items in 2 projects/)
  })
})
