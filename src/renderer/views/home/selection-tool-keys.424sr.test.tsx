/**
 * 424-select-regress (founder on release294: "Clicking any agent doesn't select it", "it stopped working somehow weirdly
 * while we were running"). Reproduced in Chromium on 293 and 294 alike: after a card click the map holds the keyboard
 * focus, and a sentence meant for the agent switched it, letter by letter, to the Hand tool ("hello there") or Add agent
 * ("check what happens"); from then on every card click was refused until Esc or V. Now (PM, A + B): the V / H / A keys
 * pick a tool only when the map got its focus from the keyboard (Tab, ⌘Esc), never after a pointer press, and a click on
 * a card selects it under the Hand and Add agent tools too (a drag still pans; a press on empty map still places).
 */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { flushAfterPaint } from '../../lib/after-paint'
import { useHome } from '../../lib/open-home'

const bb = { projectId: 'bb', projectName: 'BirdBite', group: 'Lead' }
const lead: HomeAgent = { ...bb, paneId: 'big', sessionId: 'pty-big', tabId: 'tab-big', title: 'BirdBite BigLead', state: 'idle' }
const pair: HomeAgent = { ...bb, paneId: 'pair', sessionId: 'pty-pair', tabId: 'tab-pair', title: 'Hana Z. — Codex pair', state: 'idle' }
const worker: HomeAgent = { ...bb, group: 'Ops', paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'Worker', state: 'working' }
const fleet = [lead, pair, worker]

const tile = (paneId: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*='"${paneId}"']`)!
const svg = () => screen.getByLabelText('Workspace activity map')
const tool = () => svg().getAttribute('data-map-tool')
const settle = () => act(async () => { flushAfterPaint(); for (let i = 0; i < 4; i++) await Promise.resolve() })
const human = <T extends Event>(ev: T): T => { Object.defineProperty(ev, 'isTrusted', { value: true }); return ev }
const at = (x: number, y: number) => ({ bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 1 }) as MouseEventInit

/** A person's click on `el` (pointerdown, pointerup, click), with an optional drift before release. */
async function press(el: Element, dx = 0) {
  await act(async () => { el.dispatchEvent(human(new MouseEvent('pointerdown', at(200, 200)))) })
  if (dx) await act(async () => { for (const f of [0.5, 1]) window.dispatchEvent(human(new MouseEvent('pointermove', at(200 + dx * f, 200)))) })
  await act(async () => {
    window.dispatchEvent(human(new MouseEvent('pointerup', { ...at(200 + dx, 200), buttons: 0 })))
    ;(dx > 3 ? svg() : el).dispatchEvent(human(new MouseEvent('click', { ...at(200 + dx, 200), buttons: 0, detail: 1 })))
  })
  await settle()
}
/** Keys typed where the focus is (the map, after a click), a keydown and a keyup each, as a person types. */
async function type(text: string) {
  await act(async () => { for (const key of text) { const at = document.activeElement ?? svg(); at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); at.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true })) } })
}
/** The map focused from the keyboard: Tab moves the focus in from outside the map. */
async function tabIntoMap() {
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); svg().focus() })
}
const selected = (paneId: string) => tile(paneId).getAttribute('data-selected') === 'true'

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

describe('424-select-regress · typing never strands the map, and a card click always selects', () => {
  it.each(['hello there', 'check what happens', 'Have a look at this'])('after a card click, typing "%s" leaves the Select tool and the next card click selects', async text => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('big'))
    expect(selected('big')).toBe(true)
    expect(svg().closest('.home-map-shell')!.contains(document.activeElement), 'the click left the focus in the map (the case measured)').toBe(true)
    await type(text)
    expect(tool()).toBe('select')
    clock.t += 5000
    await press(tile('w1'))
    expect(selected('w1')).toBe(true)
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'w1' }))
  })

  it('focused from the keyboard, V / H / A still pick the tool; other printable keys never change it', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await tabIntoMap()
    await type('h'); expect(tool()).toBe('hand')
    await type('a'); expect(tool()).toBe('add-agent')
    await type('v'); expect(tool()).toBe('select')
    await type('xyz qw 1.?'); expect(tool()).toBe('select')
  })

  it('after a click, Tab back into the map turns the letters on again', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await press(tile('big'))
    await type('h'); expect(tool()).toBe('select')
    await tabIntoMap()
    await type('h'); expect(tool()).toBe('hand')
  })

  it('under the Hand tool a card click selects the card; a drag still pans and selects nothing', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await tabIntoMap(); await type('h'); expect(tool()).toBe('hand')
    await press(tile('w1'))
    expect(selected('w1')).toBe(true)
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'w1' }))
    clock.t += 5000
    const view = svg().getAttribute('viewBox')
    await press(tile('pair'), 40)
    expect(selected('pair')).toBe(false)
    expect(svg().getAttribute('viewBox'), 'the drag panned').not.toBe(view)
    expect(tool()).toBe('hand')
  })

  it('under the Add agent tool a card click selects the card and opens no placement', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    await tabIntoMap(); await type('a'); expect(tool()).toBe('add-agent')
    await press(tile('w1'))
    expect(selected('w1')).toBe(true)
    expect(onInspect).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: 'w1' }))
    expect(document.querySelector('.map-add-popover'), 'no placement popover').toBeNull()
  })

  it('Space held still refuses a card click, and the log says why with the tool', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<HomeActivityMap {...props} agents={fleet} />)
    await act(async () => { svg().focus(); svg().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })) })
    await press(tile('w1'))
    await act(async () => { svg().dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true })) })
    expect(selected('w1')).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[home\] card click not a selection: space held \(pan\); tool select \(/))
  })
})
