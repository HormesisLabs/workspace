/** 323c: the independent verifier's probes for 323b (VERDICT-268.md, V1–V12, kept as written). Constants are local so the same file runs RED on release266. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { flushAfterPaint } from '../lib/after-paint'
import { useHome } from '../lib/open-home'

const SLOP = 3, CLICK_MS = 500
const bb = { projectId: 'bb', projectName: 'BirdBite', group: 'Lead' }
const lead: HomeAgent = { ...bb, paneId: 'big', sessionId: 'pty-big', tabId: 'tab-big', title: 'BirdBite BigLead', state: 'idle' }
const pair: HomeAgent = { ...bb, paneId: 'pair', sessionId: 'pty-pair', tabId: 'tab-pair', title: 'Pair', state: 'idle' }
const worker: HomeAgent = { ...bb, group: 'Ops', paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'Worker', state: 'working' }
const fleet = [lead, pair, worker]

const tile = (paneId: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*='"${paneId}"']`)!
const svg = () => screen.getByLabelText('Workspace activity map')
const settle = () => act(async () => { flushAfterPaint(); for (let i = 0; i < 4; i++) await Promise.resolve() })
const human = <T extends Event>(ev: T): T => { Object.defineProperty(ev, 'isTrusted', { value: true }); return ev }
const at = (x: number, y: number, extra: MouseEventInit = {}) => ({ bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 1, ...extra }) as MouseEventInit
const clock = { t: 1000 }

/** Press on el, move through `path` (offsets from the press), hold, release at the last point, then the native click
 *  (on the svg if the pointer travelled past the slop at any time — capture — else on the card). */
async function gesture(el: Element, path: Array<[number, number]>, opts: { holdMs?: number; detail?: number } = {}) {
  const x = 200, y = 200
  await act(async () => { el.dispatchEvent(human(new MouseEvent('pointerdown', at(x, y, { detail: opts.detail ?? 1 })))) })
  await act(async () => { for (const [dx, dy] of path) window.dispatchEvent(human(new MouseEvent('pointermove', at(x + dx, y + dy)))) })
  if (opts.holdMs) clock.t += opts.holdMs
  const [ex, ey] = path[path.length - 1] ?? [0, 0]
  const captured = path.some(([dx, dy]) => Math.hypot(dx, dy) > SLOP)
  await act(async () => {
    window.dispatchEvent(human(new MouseEvent('pointerup', at(x + ex, y + ey, { buttons: 0 }))))
    ;(captured ? svg() : el).dispatchEvent(human(new MouseEvent('click', at(x + ex, y + ey, { buttons: 0, detail: opts.detail ?? 1 }))))
  })
  await settle()
}
const worldX = (paneId: string) => tile(paneId).getAttribute('data-world-x')

const onInspect = vi.fn(), onAgent = vi.fn()
const props = { runs: [], receipts: [], query: '', onAgent, onRun: vi.fn(), onInspect }

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  clock.t = 1000; vi.spyOn(performance, 'now').mockImplementation(() => clock.t)
  const w = window as unknown as { workspace?: Record<string, unknown> }
  w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), revealPane: async () => ({ ok: true }), unarchivePane: async () => ({ ok: true }) }, archive: { counts: async () => ({ total: 0 }) } }
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  onAgent.mockReset(); onInspect.mockReset()
  onInspect.mockImplementation((a?: HomeAgent) => useHome.getState().inspect(a?.paneId ? { paneId: a.paneId, tabId: a.tabId ?? '', title: a.title } : undefined, true))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('v268 · drift click boundaries', () => {
  it('V1 exactly 8 px drift, 499 ms: selects + docks, card stays, exactly one inspect', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const x0 = worldX('big'), view = svg().getAttribute('viewBox')
    await gesture(tile('big'), [[4, 0], [8, 0]], { holdMs: CLICK_MS - 1 })
    expect(useHome.getState().terminal?.paneId).toBe('big')
    expect(tile('big').getAttribute('data-selected')).toBe('true')
    expect(onInspect).toHaveBeenCalledTimes(1)
    expect(worldX('big')).toBe(x0)
    expect(svg().getAttribute('viewBox')).toBe(view)
  })
  it('V2 diagonal 5,6 (7.8 px) selects', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[2, 3], [5, 6]])
    expect(useHome.getState().terminal?.paneId).toBe('big')
  })
  it('V3 9 px drift is a move, not a click', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[5, 0], [9, 0]])
    expect(useHome.getState().terminal).toBeUndefined()
  })
  it('V4 out 14 px and back to 2 px is a drag (max travel), not a click', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[7, 0], [14, 0], [2, 0]])
    expect(onInspect).not.toHaveBeenCalled()
  })
  it('V5 6 px at 501 ms is a nudge, not a click', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[6, 0]], { holdMs: CLICK_MS + 1 })
    expect(onInspect).not.toHaveBeenCalled()
  })
  it('V6 a 40 px drag still moves the card', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const x0 = worldX('big')
    await gesture(tile('big'), [[20, 0], [40, 0]])
    expect(worldX('big')).not.toBe(x0)
    expect(onInspect).not.toHaveBeenCalled()
  })
  it('V7 a drifting click right after a real drag of another card still selects', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('w1'), [[20, 0], [40, 0]])
    clock.t += 100
    await gesture(tile('big'), [[5, 0]])
    expect(useHome.getState().terminal?.paneId).toBe('big')
  })
  it('V8 two drifting clicks in a row on two cards switch the dock both times', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('pair'), [[5, 0]])
    clock.t += 150
    await gesture(tile('big'), [[0, 6]])
    expect(useHome.getState().terminal?.paneId).toBe('big')
    expect(tile('pair').getAttribute('data-selected')).not.toBe('true')
  })
})

describe('v268 · double-click', () => {
  const dbl = (el: Element, init: MouseEventInit = {}) => act(async () => { el.dispatchEvent(human(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2, ...init }))) })
  it('V9 a still double-click opens the agent once', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [])
    clock.t += 120
    await gesture(tile('big'), [], { detail: 2 })
    await dbl(tile('big')); await settle()
    expect(onAgent).toHaveBeenCalledTimes(1)
    expect(onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'big' }))
  })
  it('V10 a double-click whose first press drifts 5 px still opens the agent', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[5, 0]])
    clock.t += 120
    await gesture(tile('big'), [], { detail: 2 })
    await dbl(tile('big')); await settle()
    expect(onAgent).toHaveBeenCalledTimes(1)
  })
  it('V12 a double-click whose second press drifts 5 px still opens the agent', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [])
    clock.t += 120
    await gesture(tile('big'), [[0, 5]], { detail: 2 })
    await dbl(svg()); await settle()
    expect(onAgent).toHaveBeenCalledTimes(1)
  })
  it('V11 a double-click after a real drag (within 400 ms) does not open', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await gesture(tile('big'), [[20, 0], [40, 0]])
    clock.t += 50
    await dbl(svg()); await settle()
    expect(onAgent).not.toHaveBeenCalled()
  })
})
