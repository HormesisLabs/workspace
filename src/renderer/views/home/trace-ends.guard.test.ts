import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { HIT_DEBUG_KEY } from './hit-model'

/**
 * 229 guard (founder-79.png: a link segment left on the map, ending in empty space, after the PM closed 14 panes):
 * every drawn link has two live, drawn ends. On the founder's saved layout (captured140), with live traffic — a
 * pending request to a pane (a parked packet) and a fresh message — and a selected card, close panes and assert:
 *  - every path of every trace and packet starts and ends on a PAINTED card, header or container (the hit model's
 *    painted rects, the ones a pointer hits): on or within the port keep-out of a box's OUTLINE, never deep inside one;
 *  - no drawn trace is keyed on a closed pane (checked non-vacuously: such traces were drawn before the close).
 */

// Each test mounts the founder's 140-agent map and re-renders it three times: 1-2 s on a quiet host, past the 5 s
// default under load (10 Oct, load 40-60).
vi.setConfig({ testTimeout: 60_000 })

type R = { left: number; top: number; right: number; bottom: number }
type Agent = (typeof captured140.agents)[number]

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
/**
 * 407: a test that times out must not break the tests after it. Vitest abandons a timed-out body where it awaits, here
 * inside an async act(); the next test's render() then nests in that open act scope, whose queue React flushes only at
 * the outermost exit, so nothing commits and the next tests fail in milliseconds with "Unable to find a label with the
 * text of: Workspace activity map" over an empty div (seen under host load in lanes 397 and 406). So: the body stops at
 * its next settle() once the test's signal is aborted, and afterEach waits for it to leave act() before cleanup.
 */
let body: Promise<void> | undefined
afterEach(async () => { await body?.catch(() => {}); body = undefined; cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const settle = async (signal: AbortSignal) => { await act(async () => { await new Promise(r => setTimeout(r, 20)) }); signal.throwIfAborted() }

const svg = () => screen.getByLabelText('Workspace activity map')
const num = (e: Element, a: string) => Number(e.getAttribute(a))
const paintedRects = (): R[] => [...svg().querySelectorAll('[data-hit-rect][data-hit-painted="true"]')]
  .map(e => ({ left: num(e, 'x'), top: num(e, 'y'), right: num(e, 'x') + num(e, 'width'), bottom: num(e, 'y') + num(e, 'height') }))
/** Distance to the rect's OUTLINE: a link attaches at a port on a box's edge, so an end deep inside a container (where a
 *  card used to be) is as loose as one in empty space. */
const dist = (p: { x: number; y: number }, r: R) => {
  const outside = Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom))
  return outside > 0 ? outside : Math.min(p.x - r.left, r.right - p.x, p.y - r.top, r.bottom - p.y)
}
/** A path's first and last point (M … L/A …: the last two numbers of an arc are its end). */
const ends = (d: string) => { const n = (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number); return n.length >= 4 ? [{ x: n[0], y: n[1] }, { x: n[n.length - 2], y: n[n.length - 1] }] : [] }
function drawnPaths() {
  const out: { trace: string; d: string }[] = []
  for (const g of svg().querySelectorAll('[data-trace]')) for (const p of g.querySelectorAll('path:not(.home-map-hit)')) { const d = p.getAttribute('d'); if (d) out.push({ trace: g.getAttribute('data-trace')!, d }) }
  for (const p of svg().querySelectorAll('path.home-packet-trace')) { const d = p.getAttribute('d'); if (d) out.push({ trace: `packet:${p.closest('[data-packet]')?.getAttribute('data-packet')}`, d }) }
  return out
}
/** Ends farther than the port keep-out (4 screen px) + stroke slack from every painted rect. */
const dangling = (zoom: number) => {
  const rects = paintedRects(), tol = 10 / zoom
  expect(rects.length, 'the hit model is drawn (HIT_DEBUG_KEY)').toBeGreaterThan(0)
  return drawnPaths().flatMap(p => ends(p.d).flatMap((e, i) => { const near = Math.min(...rects.map(r => dist(e, r))); return near > tol ? [`${p.trace} ${i ? 'to' : 'from'} (${Math.round(e.x)},${Math.round(e.y)}) is ${Math.round(near)} from any drawn box`] : [] }))
}
const rc = (id: string, kind: string, s: unknown, t: unknown, at: number, status = 'delivered') =>
  ({ id, kind, status, source: s, target: t, text: `${kind} ${id}`, at, updatedAt: at, truncated: false })

const SCENARIOS: Record<string, (agents: Agent[], lead: Agent) => Agent[]> = {
  // The PM's 18:24: fourteen finished workers of one project closed at once, one of them selected.
  'fourteen workers': (ag, lead) => ag.filter(a => a.projectId === lead.projectId && a.paneId !== lead.paneId).slice(0, 14),
  // The hub itself: every trace on the map ends at it.
  'the lead': (_ag, lead) => [lead],
}

describe('229 guard: links vanish with their end pane', () => {
  for (const zoom of [0.45, 1]) for (const [name, pick] of Object.entries(SCENARIOS)) it(`z${zoom}, close ${name}: every drawn path has two drawn ends, none keyed on a closed pane`, ({ signal }) => (body = (async () => {
    const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
    localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
    localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
    localStorage.setItem(HIT_DEBUG_KEY, '1')
    const lead = captured140.agents.find(a => a.group === 'Lead')!
    const agents = structuredClone(captured140.agents).map(a => a.paneId === lead.paneId ? { ...a, state: 'working' } : a.projectId === lead.projectId ? { ...a, spawnedBy: lead.paneId } : a)
    const others = agents.filter(a => a.paneId !== lead.paneId)
    const history = [...others.map((m, i) => rc(`d${i}`, 'delegation', lead, m, NOW - (i + 1) * 60_000)), ...others.map((m, i) => rc(`b${i}`, 'message', m, lead, NOW - (i + 3) * 20_000))]
    const base = { runs: [], recent: {}, query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
    const view = render(h(HomeActivityMap, { ...base, agents: agents as never, receipts: history as never, now: NOW }))
    await settle(signal)

    const closing = pick(agents, lead), closed = new Set(closing.map(a => a.paneId!))
    const victims = closing.filter(a => a.paneId !== lead.paneId).slice(0, 4)
    const t = Date.now()
    const receipts = [...history, ...victims.map((m, i) => rc(`live-p${i}`, 'review', lead, m, t, 'pending')), ...victims.map((m, i) => rc(`live-m${i}`, 'message', m, lead, t))]
    view.rerender(h(HomeActivityMap, { ...base, agents: agents as never, receipts: receipts as never, now: NOW + 1000 }))
    if (victims[0]) fireEvent.click([...svg().querySelectorAll('g.home-agent-tile')].find(g => g.getAttribute('data-layout-key')?.includes(JSON.stringify(victims[0].paneId)))!)
    await settle(signal)
    // A pane id inside a trace key, whole (pane-1 is not pane-12).
    const onClosed = (key: string) => [...closed].some(id => new RegExp(`(?<![\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(key))
    const before = drawnPaths()
    expect(dangling(zoom), 'before the close').toEqual([])
    expect(before.filter(p => onClosed(p.trace)).length, 'traces to the panes about to close are drawn (else the check below is vacuous)').toBeGreaterThan(0)

    // The close: main stops listing the panes; two polls follow.
    for (const now of [NOW + 2000, NOW + 4000]) {
      view.rerender(h(HomeActivityMap, { ...base, agents: agents.filter(a => !closed.has(a.paneId!)) as never, receipts: receipts as never, now }))
      await settle(signal)
    }
    expect(dangling(zoom), 'after the close').toEqual([])
    expect(drawnPaths().filter(p => onClosed(p.trace)).map(p => p.trace), 'traces keyed on a closed pane').toEqual([])
  })()))
})
