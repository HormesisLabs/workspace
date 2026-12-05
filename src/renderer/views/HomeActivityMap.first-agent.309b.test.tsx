import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

/** 309B (launch blocker B2, READINESS.md): on a fresh profile, a project's first agent appearing while Home is on screen
 *  crashed the whole UI ("Cannot read properties of undefined (reading 'bottom')" at projectHeaderSlot < headerFitOf <
 *  hitRects): the project group existed on that render but had no container yet (its only agent folded asleep, so nothing is
 *  drawn in it), and the header read its container with a non-null assertion. The header now waits for its container. */
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const first: HomeAgent = { paneId: 'hello-1', sessionId: 'pty-hello', title: 'Claude', state: 'idle', projectId: 'hello', projectName: 'hello-app' }
const PROJECT = 'header:["project","hello"]'
const header = () => document.querySelector(`foreignObject[data-layout-key='${PROJECT}']`)
beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('a project whose first agent appears folded while Home is on screen renders (no crash); its header waits for its container', () => {
  const r = render(<HomeActivityMap {...props} agents={[]} />)
  expect(() => r.rerender(<HomeActivityMap {...props} agents={[]} foldedAgents={[first]} asleepFolded={{ 'hello::Ungrouped': 1 }} now={Date.now() + 2000} />)).not.toThrow()
  expect(document.querySelector('.home-map-surface'), 'the map is still on screen').not.toBeNull()
  // The agent wakes: its card gets a container, and the project's header is drawn from it.
  r.rerender(<HomeActivityMap {...props} agents={[{ ...first, state: 'working' }]} now={Date.now() + 4000} />)
  expect(document.querySelector(`[data-container-key='${PROJECT}']`), 'the project has its container').not.toBeNull()
  expect(header(), 'and its header').not.toBeNull()
})

it('a project whose first agent appears live while Home is on screen draws its header at once (unchanged)', () => {
  const r = render(<HomeActivityMap {...props} agents={[]} />)
  r.rerender(<HomeActivityMap {...props} agents={[{ ...first, state: 'starting' }]} now={Date.now() + 2000} />)
  expect(header()).not.toBeNull()
})
