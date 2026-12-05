/** 329 r3 (VERDICT-r2 probe D), on the real map: the founder drops a card into another group in a pane Home, then opens
 *  Home within one poll (before `setGroup` reports back). Home takes the writer lease and reconciles ITS model into the one
 *  document: with a per-map pending group it regrouped the card back (and re-tidied the project twice). The pending group
 *  and the stored lists are shared by every mounted map now, so the drop holds through the handover. */
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from './home-layout'

const now = Date.now()
const agent = (group: string, i: number) => ({ paneId: `lograven-${group}-${i}`, tabId: `tab-lograven-${group}-${i}`, sessionId: `s-lograven-${group}-${i}`, title: `LogRaven ${group} ${i}`, state: 'working', projectId: 'lograven', projectName: 'LogRaven', group })
const agents = ['Backend', 'Frontend'].flatMap(g => [0, 1].map(i => agent(g, i)))
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const groupOf = (paneId: string) => (JSON.parse(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).geometry?.membership || '[]') as string[][]).find(m => m[0] === `node:${JSON.stringify(['pane', paneId])}`)?.[2]
const FRONTEND = 'header:["group","lograven::Frontend"]'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  // Measured surfaces (as in the app): only a measured map is authoritative (the hidden Home stays measured, 325).
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
  localStorage.clear()
  // setGroup accepted, but the poll has not reported it yet: the agents prop keeps the card in Backend for the whole test.
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, tabs: { setGroup: vi.fn(async () => ({ ok: true })) } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('a pane drop, then Home opened within one poll: the card stays in its new group, stored and drawn', () => {
  const homeBox = document.createElement('div'), paneBox = document.createElement('div')
  document.body.append(homeBox, paneBox)
  // The founder opened Home in a pane: that tab is in front, the always-mounted Home is hidden behind it.
  const home = render(<HomeActivityMap {...props} visible={false} />, { container: homeBox })
  const pane = render(<HomeActivityMap {...props} visible />, { container: paneBox })
  act(() => { vi.advanceTimersByTime(1_000) })
  const map = within(paneBox), svg = () => map.getByLabelText('Workspace activity map')
  const zoom = () => 1440 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
  const boxOf = (root: HTMLElement, key: string) => { const r = [...root.querySelectorAll('rect.home-container-boundary')].find(e => e.getAttribute('data-container-key') === key)!; const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))); return { left: x, top: y, right: x + w, bottom: y + h } }
  const card = map.getByRole('button', { name: /^LogRaven Backend 0 · Working/ })
  const target = boxOf(paneBox, FRONTEND)
  const from = { x: Number(card.getAttribute('data-world-x')), y: Number(card.getAttribute('data-world-y')) }, to = { x: (target.left + target.right) / 2, y: target.bottom - 30 }
  const [vx, vy] = svg().getAttribute('viewBox')!.split(' ').map(Number), client = (p: { x: number; y: number }) => ({ x: (p.x - vx) * zoom(), y: (p.y - vy) * zoom() })
  fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: client(from).x, clientY: client(from).y })
  fireEvent.pointerMove(svg(), { pointerId: 1, clientX: client(to).x, clientY: client(to).y, metaKey: true })
  fireEvent.pointerUp(svg(), { pointerId: 1 })
  act(() => { vi.advanceTimersByTime(1_000) })
  expect(groupOf('lograven-Backend-0')).toBe('Frontend')
  // Within the poll: the founder switches to Home (the pane's tab goes behind). Home takes the writer lease.
  home.rerender(<HomeActivityMap {...props} visible />)
  pane.rerender(<HomeActivityMap {...props} visible={false} />)
  act(() => { vi.advanceTimersByTime(1_000) })
  // A poll that has not caught up yet (same agents, new objects).
  home.rerender(<HomeActivityMap {...props} agents={structuredClone(agents) as never} visible />)
  act(() => { vi.advanceTimersByTime(1_000) })
  expect(groupOf('lograven-Backend-0')).toBe('Frontend')
  // Home draws the card inside Frontend, where the pane dropped it.
  const homeCard = within(homeBox).getByRole('button', { name: /^LogRaven Backend 0 · Working/ }), front = boxOf(homeBox, FRONTEND)
  const at = { x: Number(homeCard.getAttribute('data-world-x')), y: Number(homeCard.getAttribute('data-world-y')) }
  expect(at.x > front.left && at.x < front.right && at.y > front.top && at.y < front.bottom, `card ${JSON.stringify(at)} in Frontend ${JSON.stringify(front)}`).toBe(true)
})
