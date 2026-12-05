import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

/** 201: an agent pane that appears in a project the map has never drawn (HormesisLabs, whose only agent was a shell
 *  pane until it was promoted) lands on the map at once — in its own project, showing that it is booting — and no card
 *  already on the map moves (§30). */
const fleet: HomeAgent[] = [
  { paneId: 'hw-1', sessionId: 'pty-1', title: 'Worker', state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
  { paneId: 'hw-2', sessionId: 'pty-2', title: 'Peer', state: 'idle', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Frontend' },
]
const arriving: HomeAgent = { paneId: 'labs-1', sessionId: 'pty-labs', title: 'LogRaven', state: 'starting', projectId: 'labs', projectName: 'HormesisLabs', group: 'Lead' }
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const card = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title} · `) })
const at = (el: Element) => [Number(el.getAttribute('data-world-x')), Number(el.getAttribute('data-world-y'))]
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  // A measured surface (as in the app): only then is the layout authoritative and its anchors saved — an unmeasured
  // map re-derives every position on each render and would "move" cards for a reason the app never has.
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('a pane arriving in a project with no saved layout is drawn in its project, booting, and nothing else moves', () => {
  const r = render(<HomeActivityMap {...props} agents={fleet} />)
  const before = [at(card('Worker')), at(card('Peer'))]
  expect(screen.queryByRole('button', { name: /^LogRaven · / })).toBeNull()
  r.rerender(<HomeActivityMap {...props} agents={[...fleet, arriving]} now={Date.now() + 2000} />)
  const labs = card('LogRaven')
  expect(labs.getAttribute('aria-label')).toMatch(/starting|booting/i)
  expect([at(card('Worker')), at(card('Peer'))]).toEqual(before)
  // In its own project's container, not overlapping the other project's cards.
  const [lx, ly] = at(labs)
  const box = document.querySelector('rect[data-container-key=\'header:["project","labs"]\']')!
  const [bx, by, bw, bh] = ['x', 'y', 'width', 'height'].map(a => Number(box.getAttribute(a)))
  expect(lx > bx && lx < bx + bw && ly > by && ly < by + bh).toBe(true)
  for (const [x, y] of before) expect(Math.abs(lx - x) >= 200 || Math.abs(ly - y) >= 88).toBe(true)
})
