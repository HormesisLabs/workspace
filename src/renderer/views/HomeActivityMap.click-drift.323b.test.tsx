/**
 * 323b (founder, 4 Oct, release265): "clicking the BirdBite lead card does nothing — it doesn't even select, the dock
 * keeps the previous agent; hover works". Measured in a rig with his captured layout, fleet and tab trees: a click
 * whose pointer drifts past HOME_DRAG_SLOP (3 screen px; a firm trackpad click drifts 3–6) started a card MOVE. The
 * drop snapped the card back (or 6 px over), and the click was swallowed as the move's own: no selection, no dock.
 * A card press that travels at most CARD_CLICK_SLOP_PX and is released within CARD_CLICK_MS is now a click: the
 * micro-move is undone, nothing is written, and the card is selected and shown in the dock. Real drags still move.
 */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { CARD_CLICK_MS, CARD_CLICK_SLOP_PX, HOME_DRAG_SLOP } from './useHomeLayout'
import { flushAfterPaint } from '../lib/after-paint'
import { useHome } from '../lib/open-home'

const bb = { projectId: 'bb', projectName: 'BirdBite', group: 'Lead' }
const lead: HomeAgent = { ...bb, paneId: 'big', sessionId: 'pty-big', tabId: 'tab-big', title: 'BirdBite BigLead', state: 'idle' }
const pair: HomeAgent = { ...bb, paneId: 'pair', sessionId: 'pty-pair', tabId: 'tab-pair', title: 'Hana Z. — Codex pair', state: 'idle' }
const worker: HomeAgent = { ...bb, group: 'Ops', paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'Worker', state: 'working' }
const fleet = [lead, pair, worker]

const tile = (paneId: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*='"${paneId}"']`)!
const svg = () => screen.getByLabelText('Workspace activity map')
const settle = () => act(async () => { flushAfterPaint(); for (let i = 0; i < 4; i++) await Promise.resolve() })
const human = <T extends Event>(ev: T): T => { Object.defineProperty(ev, 'isTrusted', { value: true }); return ev }
const at = (x: number, y: number, extra: MouseEventInit = {}) => ({ bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 1, ...extra }) as MouseEventInit

/** A person's press on `el` that drifts (dx, dy) before release, as Chromium delivers it: pointerdown on the card,
 *  window pointermoves, a window pointerup, then the click — on the svg once the gesture captured the pointer. */
async function press(el: Element, dx: number, dy: number, opts: { holdMs?: number; extra?: MouseEventInit } = {}) {
  const x = 200, y = 200, extra = opts.extra ?? {}
  await act(async () => { el.dispatchEvent(human(new MouseEvent('pointerdown', at(x, y, extra)))) })
  await act(async () => {
    for (const f of [0.5, 1]) window.dispatchEvent(human(new MouseEvent('pointermove', at(x + dx * f, y + dy * f, extra))))
  })
  if (opts.holdMs) clock.t += opts.holdMs
  await act(async () => {
    window.dispatchEvent(human(new MouseEvent('pointerup', at(x + dx, y + dy, { ...extra, buttons: 0 }))))
    const moved = Math.hypot(dx, dy) > HOME_DRAG_SLOP
    ;(moved ? svg() : el).dispatchEvent(human(new MouseEvent('click', at(x + dx, y + dy, { ...extra, buttons: 0, detail: 1 }))))
  })
  await settle()
}
const worldX = (paneId: string) => tile(paneId).getAttribute('data-world-x')

const clock = { t: 1000 }
const onInspect = vi.fn()
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect }

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  clock.t = 1000; vi.spyOn(performance, 'now').mockImplementation(() => clock.t)
  const w = window as unknown as { workspace?: Record<string, unknown> }
  w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), revealPane: async () => ({ ok: true }), unarchivePane: async () => ({ ok: true }) }, archive: { counts: async () => ({ total: 0 }) } }
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  onInspect.mockReset()
  onInspect.mockImplementation((a?: HomeAgent) => useHome.getState().inspect(a?.paneId ? { paneId: a.paneId, tabId: a.tabId ?? '', title: a.title } : undefined, true))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('323b · a click on a card that drifts a few px is still a click', () => {
  it('the drift is past the drag slop and inside the click tolerance (the case measured)', () => {
    expect(HOME_DRAG_SLOP).toBeLessThan(4)
    expect(CARD_CLICK_SLOP_PX).toBeGreaterThanOrEqual(6)
  })

  it.each([[4, 0], [3, 3], [0, 5], [6, -4]])('a %i,%i px drift selects the lead and shows it in the dock, nothing moves', async (dx, dy) => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const x0 = worldX('big'), view = svg().getAttribute('viewBox'), saved = localStorage.getItem('hw.home.layout.v1')
    await press(tile('big'), dx, dy)
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'big' }))
    expect(useHome.getState().terminal?.paneId).toBe('big')
    expect(tile('big').getAttribute('data-selected')).toBe('true')
    expect(worldX('big')).toBe(x0)
    expect(svg().getAttribute('viewBox')).toBe(view)
    expect(localStorage.getItem('hw.home.layout.v1')).toBe(saved)
  })

  it('with the dock already showing another agent, a drifting click switches the dock to the clicked card', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('pair'), 0, 0)
    expect(useHome.getState().terminal?.paneId).toBe('pair')
    await press(tile('big'), 5, 2)
    expect(useHome.getState().terminal?.paneId).toBe('big')
    expect(tile('big').getAttribute('data-selected')).toBe('true')
    expect(tile('pair').getAttribute('data-selected')).not.toBe('true')
  })

  it('every card on the map takes a drifting click (not only the lead)', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    for (const a of fleet) {
      await press(tile(a.paneId!), 4, 1)
      expect(useHome.getState().terminal?.paneId).toBe(a.paneId)
    }
  })

  it('a still click is unchanged: one selection, one dock', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('big'), 0, 0)
    expect(onInspect).toHaveBeenCalledTimes(1)
    expect(useHome.getState().terminal?.paneId).toBe('big')
  })

  it('a real drag still moves the card and is not a selection', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const x0 = worldX('big')
    await press(tile('big'), 60, 0)
    expect(onInspect).not.toHaveBeenCalled()
    expect(useHome.getState().terminal).toBeUndefined()
    expect(worldX('big')).not.toBe(x0)
  })

  it('a small press held longer than a click is a deliberate nudge: it moves, it does not select', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('big'), 6, 0, { holdMs: CARD_CLICK_MS + 200 })
    expect(onInspect).not.toHaveBeenCalled()
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('⇧ with a drift still toggles the multi-selection and opens no dock', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('big'), 4, 0, { extra: { shiftKey: true } })
    expect(onInspect).not.toHaveBeenCalled()
    expect(tile('big').getAttribute('data-multiselected')).toBe('true')
  })

  // 424-select-regress: the Hand tool no longer refuses a card click (selection-tool-keys.424sr.test.tsx); Space held does.
  it('a click the map refuses (Space held) says why in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<HomeActivityMap {...props} agents={fleet} />)
    await act(async () => { svg().focus(); svg().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })) })
    clock.t += 5000
    await press(tile('big'), 0, 0)
    await act(async () => { svg().dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true })) })
    expect(onInspect).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/card click not a selection: space held \(pan\); tool select/))
  })
})
