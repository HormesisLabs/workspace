/**
 * 283 · the map camera never moves on user operations (founder, 1 Oct: "we should not move the window of the user when
 * he's selecting an agent like this; he should just be selected"). On the real map, the viewBox (the camera) is read
 * before and after: clicking a card, a selection made elsewhere (the inspection request an Open from Work / Needs you /
 * the sidebar makes), a fleet counter, a group's count icon. Each selects in place; the viewBox is unchanged.
 * Explicit navigation (⇧2 Frame selection) still moves it, so the assertion can tell a still camera from a dead one.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { useHome } from '../lib/open-home'
import { fullyOffscreen } from './home-camera'

const W = 1440, H = 900
const fleet: HomeAgent[] = [
  { paneId: 'risk-1', sessionId: 'pty-1', title: 'Checker', state: 'working', projectId: 'risk', projectName: 'Risk', group: 'Checkers' },
  { paneId: 'risk-2', sessionId: 'pty-2', title: 'Placement', state: 'working', projectId: 'risk', projectName: 'Risk', group: 'Checkers' },
  { paneId: 'ops-1', sessionId: 'pty-3', title: 'Residuals', state: 'working', projectId: 'ops', projectName: 'Ops', group: 'Leads' },
  { paneId: 'ops-2', sessionId: 'pty-4', title: 'Ledger', state: 'idle', projectId: 'ops', projectName: 'Ops', group: 'Leads' },
]
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const viewBox = () => screen.getByLabelText('Workspace activity map').getAttribute('viewBox')
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this)
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('283 · user operations select in place; the camera stays', () => {
  it('clicking a card', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    fireEvent.click(screen.getByRole('button', { name: /^Residuals · / }))
    await settle()
    expect(viewBox()).toBe(before)
  })

  it('a selection made elsewhere (Open from Work / Needs you / sidebar: the inspection request)', async () => {
    const { rerender } = render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    act(() => useHome.getState().inspect({ tabId: 't', paneId: 'ops-2', title: 'Ledger' }, true))
    rerender(<HomeActivityMap {...props} agents={fleet} selectedPaneId="ops-2" />)
    await settle()
    expect(screen.getByRole('button', { name: /^Ledger · / }).getAttribute('data-selected')).toBe('true')
    expect(viewBox()).toBe(before)
  })

  it('a fleet counter (selects those agents and pulses them; ⇧2 is how to frame them)', async () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const before = viewBox()
    const counters = within(screen.getByRole('group', { name: 'Counters' })).getAllByRole('button').filter(b => !b.hasAttribute('data-zero'))
    expect(counters.length).toBeGreaterThan(0)
    fireEvent.click(counters[0])
    await settle()
    expect(counters[0].getAttribute('aria-pressed')).toBe('true') // it did select
    expect(viewBox()).toBe(before)
    // Control: explicit navigation still moves the camera (the assertion above is not a dead camera).
    fireEvent.keyDown(screen.getByLabelText('Workspace activity map'), { key: '@', code: 'Digit2', shiftKey: true })
    await settle()
    expect(viewBox()).not.toBe(before)
  })
})

describe('283 · fullyOffscreen: the one condition for a "go to that agent" move', () => {
  const view = { x: 0, y: 0, zoom: 1 }, size = { width: 1000, height: 800 }
  it('any part showing → stay; entirely outside the safe rect → may move', () => {
    expect(fullyOffscreen({ left: 100, top: 100, right: 200, bottom: 160 }, view, size)).toBe(false)
    expect(fullyOffscreen({ left: 950, top: 100, right: 1100, bottom: 160 }, view, size)).toBe(false) // partly visible
    expect(fullyOffscreen({ left: 1200, top: 100, right: 1300, bottom: 160 }, view, size)).toBe(true)
    expect(fullyOffscreen({ left: 100, top: -300, right: 200, bottom: -10 }, view, size)).toBe(true)
    // Under the top chrome (inset 60) counts as off-screen: the human cannot see it there.
    expect(fullyOffscreen({ left: 100, top: 10, right: 200, bottom: 50 }, view, size, { top: 60, right: 0, bottom: 0, left: 0 })).toBe(true)
  })
})
