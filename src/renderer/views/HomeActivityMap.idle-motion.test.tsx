import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { captured140 } from './home-captured-140.data'
import { useHome } from '../lib/open-home'

/**
 * THE IDLE-FRAME BUDGET GUARD (renderer-perf lane).
 *
 * The map's ambient motion is expensive per animating tile: `working.css` animates `fill-opacity` and
 * `lod.css` animates an `opacity` that sits under a `drop-shadow` — both PAINT properties, so Blink repaints
 * the whole tile every frame instead of handing it to the compositor. The only thing keeping that bounded is
 * `data-motion-visible`, which pauses tiles the camera is not showing.
 *
 * That pause was dead for two releases: the visibility read looked for `x`/`y` on nodes that are <g> elements
 * and have neither, so every agent card reported visible for ever and an idle 95-agent map repainted a fleet
 * nobody was looking at. Nothing failed, because nothing counted. This counts.
 *
 * The app's own renderer probe cannot see this class of bug at all — it reports `longtask` (>50 ms) blocks,
 * and per-frame repaint is many small frames, never one long task. So the guard has to live here.
 */

beforeEach(() => {
  const slot = document.createElement('div'); document.body.appendChild(slot); useHomeDetailSlot.setState({ element: slot })
})
afterEach(() => {
  useHomeDetailSlot.getState().element?.remove(); useHomeDetailSlot.setState({ element: null })
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear()
  useHome.setState({ inspectionRequest: 0, terminal: undefined })
})

/** The founder's captured fleet, every agent working — the worst case for ambient motion. */
const workingFleet = () => captured140.agents.map(a => ({ ...a, state: 'working' as const }))

const renderFounderMap = (agents: ReturnType<typeof workingFleet>) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  render(<HomeActivityMap runs={[]} receipts={[]} query="" onInspect={vi.fn()} onAgent={vi.fn()} onRun={vi.fn()} agents={agents} />)
  return screen.getByLabelText('Workspace activity map')
}

/** Every agent card the map drew, and the world box each one reports. */
const cards = () => [...document.querySelectorAll('[data-home-agent][data-layout-key]')]

it("does not leave the whole fleet animating: off-camera cards are paused", () => {
  const agents = workingFleet()
  const svg = renderFounderMap(agents)

  const drawn = cards()
  expect(drawn.length, 'the founder fixture should draw its fleet').toBeGreaterThan(50)

  // Every card must have been judged — an unjudged card is one the pause silently skipped.
  const unjudged = drawn.filter(c => c.getAttribute('data-motion-visible') == null)
  expect(unjudged.map(c => c.getAttribute('data-layout-key')), 'every card is judged for motion').toEqual([])

  // Each card must carry a readable world box. This is the attribute contract `motion-visibility.ts` reads;
  // if a card ever stops emitting it, the predicate fails open and the pause quietly dies again.
  for (const c of drawn) {
    expect(c.getAttribute('data-world-x'), `${c.getAttribute('data-layout-key')} world x`).toBeTruthy()
    expect(c.getAttribute('data-world-w'), `${c.getAttribute('data-layout-key')} world width`).toBeTruthy()
  }

  // The fixture's world is ~2080 x 2156; the test viewport cannot contain all of it, so SOME card must be
  // paused. "All of them animate" is exactly the bug, and it is what this assertion refuses.
  const animating = drawn.filter(c => c.getAttribute('data-motion-visible') === 'true')
  const [, , vw, vh] = svg.getAttribute('viewBox')!.split(' ').map(Number)
  expect(animating.length, `all ${drawn.length} cards animating in a ${vw}x${vh} camera means the off-screen pause is dead`)
    .toBeLessThan(drawn.length)
})

it('pauses every card while the document is hidden', () => {
  const agents = workingFleet()
  renderFounderMap(agents)
  const before = cards().filter(c => c.getAttribute('data-motion-visible') === 'true').length
  expect(before, 'something animates while the map is on screen').toBeGreaterThan(0)

  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))

  expect(cards().filter(c => c.getAttribute('data-motion-visible') === 'true').length,
    'a hidden window must animate nothing').toBe(0)
})

it('keeps the map alive: a working card the camera is showing still breathes', () => {
  // Liveness is half the brief. Cutting CPU by pausing everything would be the other failure.
  renderFounderMap(workingFleet())
  const animating = cards().filter(c => c.getAttribute('data-motion-visible') === 'true')
  expect(animating.length, 'working cards in view must keep breathing').toBeGreaterThan(0)
})
