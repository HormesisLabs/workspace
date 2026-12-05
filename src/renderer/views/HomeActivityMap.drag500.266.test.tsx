/** 266 A4 (founder: "we see a ton of agents and can't rearrange"; FINDINGS §5.5: long tasks 44–274/min, peaking at 1.5 s):
 *  dragging a card stays responsive with 500 panes on the map. The budget is per pointer move through the real map (the
 *  hook's move session, the preview and React's render), measured in jsdom: a regression guard, not browser frame time. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { withoutReactOwnerStacks } from '../lib/react-owner-stacks.testutil'

const NOW = 1_800_000_000_000
const GROUPS = ['Ops', 'Backend', 'Research', 'Frontend', 'Design', 'Testing', 'Marketing', 'Docs', 'Infra', 'Data']
const PROJECTS = ['bb', 'hw', 'rs']
const agents: HomeAgent[] = Array.from({ length: 500 }, (_, i) => ({ paneId: `p-${i}`, sessionId: `s-${i}`, tabId: `t-${i}`, title: `Agent ${i}`,
  state: i % 7 === 0 ? 'working' : 'idle', projectId: PROJECTS[i % 3], projectName: PROJECTS[i % 3], group: GROUPS[i % 10] }))
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
/** Per pointer move (median, 90th percentile), the first move (it starts the move session) and the drop (the commit and the
 *  map's re-render), ms. Measured 30 Sep at load ~14: p50 5–6, p90 7–8, first 54–57, drop 862–1622. The drop is a real
 *  long task at this scale (266 DELIVERY: open); its budget is a regression guard, not a target. */
export const DRAG_BUDGET = { p50: 16, p90: 40, first: 400, drop: 2500 }
/** The budget times what production React does. React's DEV-only owner stacks (an Error per element) were 74 % of the
 *  drop's CPU on 500 cards (src/renderer/lib/react-owner-stacks.testutil.ts), so they are off only while a gesture is timed. */
function measured<T>(gesture: () => T): T {
  const restore = withoutReactOwnerStacks()
  try { return gesture() } finally { restore() }
}

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: PROJECTS.map(id => ({ id, name: id, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 })) as never })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

it(`dragging a card among 500 panes: per move p50 ≤ ${DRAG_BUDGET.p50} ms (a 60 Hz frame), p90 ≤ ${DRAG_BUDGET.p90} ms; first move ≤ ${DRAG_BUDGET.first} ms; drop ≤ ${DRAG_BUDGET.drop} ms`, () => {
  render(<HomeActivityMap {...props} agents={agents} />)
  const svg = screen.getByLabelText('Workspace activity map')
  expect(document.querySelectorAll('[data-home-agent]').length).toBeGreaterThan(400)
  const card = document.querySelector('[data-home-agent]')!
  fireEvent.pointerDown(card, { pointerId: 1, clientX: 100, clientY: 100, button: 0 })
  const times: number[] = []
  measured(() => {
    for (let i = 1; i <= 30; i++) {
      const t = performance.now()
      fireEvent.pointerMove(svg, { pointerId: 1, clientX: 100 + i * 9, clientY: 100 + i * 4 })
      times.push(performance.now() - t)
    }
  })
  // The gesture is a real card move (past the slop, owned by the map), and the drop lands it.
  expect(svg.getAttribute('data-home-gesture')).toBe('move')
  const x0 = Number(card.getAttribute('data-world-x'))
  const drop = measured(() => { const t = performance.now(); fireEvent.pointerUp(svg, { pointerId: 1 }); return performance.now() - t })
  expect(Number(document.querySelector(`[data-home-agent="${card.getAttribute('data-home-agent')}"]`)!.getAttribute('data-world-x'))).not.toBe(x0)
  const sorted = times.slice(3).toSorted((a, b) => a - b), q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  const report = { p50: Math.round(q(.5)), p90: Math.round(q(.9)), max: Math.round(sorted.at(-1)!), first: times.slice(0, 3).map(Math.round), drop: Math.round(drop) }
  if (process.env.HW_DRAG_REPORT) require('fs').writeFileSync(process.env.HW_DRAG_REPORT, JSON.stringify(report))
  expect(report.p50, JSON.stringify(report)).toBeLessThanOrEqual(DRAG_BUDGET.p50)
  expect(report.p90, JSON.stringify(report)).toBeLessThanOrEqual(DRAG_BUDGET.p90)
  expect(times[0], JSON.stringify(report)).toBeLessThanOrEqual(DRAG_BUDGET.first)
  expect(report.drop, JSON.stringify(report)).toBeLessThanOrEqual(DRAG_BUDGET.drop)
}, 120_000)
