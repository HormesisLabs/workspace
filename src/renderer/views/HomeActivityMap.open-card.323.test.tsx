/**
 * 323 (founder, 4 Oct, release265): "clicking the BirdBite lead card on the map doesn't switch to that agent". A click on
 * a card selects it and previews it in Home's dock (unchanged since 262: selecting selects); nothing on a card ever
 * switched to the agent's own terminal. A double-click on a card now does: the same open as the inspector's Open
 * terminal (`onAgent`), for a live, an asleep (woken by its clicks) and a queued (revealed by its clicks) lead, with
 * the camera left where it is. Human clicks take a different path from synthetic ones (map-perf s3: ring first, the
 * selection after paint), so each case is driven both ways.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { flushAfterPaint } from '../lib/after-paint'
import { useHome } from '../lib/open-home'

const bb = { projectId: 'bb', projectName: 'BirdBite', group: 'Lead' }
const live: HomeAgent = { ...bb, paneId: 'big', sessionId: 'pty-big', tabId: 'tab-big', title: 'BirdBite BigLead', state: 'idle' }
const asleep: HomeAgent = { ...bb, paneId: 'prod', sessionId: 'pty-prod', tabId: 'tab-prod', title: 'PROD Lead', state: 'asleep', asleep: true, asleepLead: true }
const queued: HomeAgent = { ...bb, paneId: 'pm', sessionId: 'pty-pm', tabId: 'tab-pm', title: 'PM BirdBite', state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60 } }
const worker: HomeAgent = { ...bb, group: 'Ops', paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'Worker', state: 'working' }
const fleet = [live, asleep, queued, worker]

const tile = (paneId: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*='"${paneId}"']`)!
const viewBox = () => screen.getByLabelText('Workspace activity map').getAttribute('viewBox')
const settle = () => act(async () => { flushAfterPaint(); for (let i = 0; i < 4; i++) await Promise.resolve() })
const human = <T extends Event>(ev: T): T => { Object.defineProperty(ev, 'isTrusted', { value: true }); return ev }
/** What a person's double-click delivers: press/release/click twice, then dblclick — trusted, so the map takes its human path. */
function humanDoubleClick(el: Element, init: MouseEventInit = {}) {
  for (const detail of [1, 2]) {
    const o = { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5, detail, ...init, pointerId: 1 } as MouseEventInit
    el.dispatchEvent(human(new MouseEvent('pointerdown', o))); el.dispatchEvent(human(new MouseEvent('pointerup', o)))
    window.dispatchEvent(human(new MouseEvent('pointerup', o))); el.dispatchEvent(human(new MouseEvent('click', o)))
  }
  el.dispatchEvent(human(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2, ...init })))
}
function syntheticDoubleClick(el: Element) { fireEvent.click(el, { detail: 1 }); fireEvent.click(el, { detail: 2 }); fireEvent.doubleClick(el) }

const onAgent = vi.fn(), onInspect = vi.fn()
const props = { runs: [], receipts: [], query: '', onAgent, onRun: vi.fn(), onInspect }
const revealPane = vi.fn(async (_paneId: string) => ({ ok: true, action: 'restore' }))
const unarchivePane = vi.fn(async (_tabId: string, _paneId: string) => ({ ok: true }))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const w = window as unknown as { workspace?: Record<string, unknown> }
  w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), revealPane, unarchivePane }, archive: { counts: async () => ({ total: 0 }) } }
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  onAgent.mockClear(); onInspect.mockClear(); revealPane.mockClear(); unarchivePane.mockClear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('323 · a double-click on a card switches to that agent', () => {
  it.each([['human', humanDoubleClick], ['synthetic', syntheticDoubleClick]] as const)('a live lead opens its terminal, camera still (%s)', async (_how, dbl) => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    await act(async () => dbl(tile('big'))); await settle()
    expect(onAgent).toHaveBeenCalledTimes(1)
    expect(onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'big', tabId: 'tab-big' }))
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'big' })) // its clicks still select it
    expect(viewBox()).toBe(before)
    expect(revealPane).not.toHaveBeenCalled(); expect(unarchivePane).not.toHaveBeenCalled()
  })

  it.each([['human', humanDoubleClick], ['synthetic', syntheticDoubleClick]] as const)('an asleep lead is woken once and opened (%s)', async (_how, dbl) => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    await act(async () => dbl(tile('prod'))); await settle()
    expect(unarchivePane).toHaveBeenCalledTimes(1)
    expect(unarchivePane).toHaveBeenCalledWith('tab-prod', 'prod')
    expect(onAgent).toHaveBeenCalledTimes(1)
    expect(onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'prod' }))
    expect(viewBox()).toBe(before)
  })

  it.each([['human', humanDoubleClick], ['synthetic', syntheticDoubleClick]] as const)('a queued lead is revealed once and opened (%s)', async (_how, dbl) => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    await act(async () => dbl(tile('pm'))); await settle()
    expect(revealPane).toHaveBeenCalledTimes(1)
    expect(revealPane).toHaveBeenCalledWith('pm')
    expect(onAgent).toHaveBeenCalledTimes(1)
    expect(onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'pm' }))
    expect(viewBox()).toBe(before)
  })

  it('a single click still only selects: dock preview, no switch', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    fireEvent.click(tile('big')); await settle()
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'big' }))
    expect(onAgent).not.toHaveBeenCalled()
  })

  it('a modifier double-click (multi-select) or one with the Hand tool never opens', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await act(async () => humanDoubleClick(tile('big'), { shiftKey: true })); await settle()
    await act(async () => humanDoubleClick(tile('big'), { metaKey: true })); await settle()
    expect(onAgent).not.toHaveBeenCalled()
    // 424-select-regress: after the clicks above the letters pick no tool; the palette does.
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Map tools' })).getByRole('button', { name: 'Hand' }))
    await act(async () => humanDoubleClick(tile('big'))); await settle()
    expect(onAgent).not.toHaveBeenCalled()
  })
})
