/** Rendered Home layout invariants (founder.137 harness): the same rules as
 *  home-layout-invariants.test.ts, read back from the SVG HomeActivityMap actually renders
 *  (container rects, agent tile halos, run and collapsed-group foreignObjects).
 *  happy-dom has no layout, so the surface is given a measured width and the dock/Work rail
 *  are simulated by resizing it through ResizeObserver, as WorkspaceLayout does. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { agent, birdBite, clone, sixProjects, NOW, type Scene } from './home-layout-invariants.fixtures'

let surfaceWidth = 1440
const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  surfaceWidth = 1440; observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: surfaceWidth, height: 900, right: surfaceWidth, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** The Home surface is resized (dock opens/closes, Work rail toggles). */
const resize = (width: number) => { surfaceWidth = width; act(() => { for (const cb of observers) cb([{ contentRect: { width, height: 900 } }]) }) }

function mountScene(s: Scene, extra: Record<string, unknown> = {}) {
  localStorage.setItem('home-collapsed-groups', JSON.stringify(s.options.collapsedGroups ?? []))
  localStorage.setItem('home-expanded-runs', JSON.stringify(s.options.expandedRuns ?? []))
  const props = { runs: s.runs, agents: s.agents, receipts: s.receipts, recent: s.options.recent ?? {}, now: NOW, query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn(), ...extra }
  const view = render(<HomeActivityMap {...props} />)
  return { props, rerender: (patch: Record<string, unknown>) => view.rerender(<HomeActivityMap {...props} {...patch} />) }
}

type Box = [number, number, number, number]
/** Every rendered project, group and run boundary, agent tile, run card and collapsed group, in world units. */
function geometry(): Map<string, Box> {
  const svg = screen.getByLabelText('Workspace activity map')
  const box = (e: Element): Box => ['x', 'y', 'width', 'height'].map(k => Number(e.getAttribute(k))) as Box
  const out = new Map<string, Box>()
  for (const e of svg.querySelectorAll('.home-container-boundary[data-container-key]')) out.set(`${e.getAttribute('data-container-kind')}:${e.getAttribute('data-container-key')}`, box(e))
  svg.querySelectorAll('.home-map-run-region').forEach((e, i) => out.set(`run-boundary#${i}:${e.closest('g')?.getAttribute('data-state')}`, box(e)))
  for (const e of svg.querySelectorAll('g.home-agent-tile[data-layout-key] > rect.home-map-halo')) out.set(`agent:${e.parentElement!.getAttribute('data-layout-key')}`, box(e))
  for (const e of svg.querySelectorAll('foreignObject[data-home-agent][data-layout-key]')) out.set(`run-card:${e.getAttribute('data-layout-key')}`, box(e))
  for (const e of svg.querySelectorAll('foreignObject[data-layout-group]')) if (e.querySelector('.home-collapsed-group')) out.set(`collapsed:${e.getAttribute('data-layout-key')}`, box(e))
  return out
}
function changed(before: Map<string, Box>, after: Map<string, Box>) {
  return [...before].filter(([k, b]) => { const a = after.get(k); return !a || a.some((v, i) => v !== b[i]) }).map(([k, b]) => `${k} [${b}] → [${after.get(k) ?? 'gone'}]`)
}
const expectStable = (before: Map<string, Box>, after = geometry()) => { const moved = changed(before, after); expect(moved, moved.slice(0, 8).join('\n')).toEqual([]) }
const tile = (paneId: string) => screen.getByLabelText('Workspace activity map').querySelector(`g.home-agent-tile[data-layout-key='node:["pane","${paneId}"]']`)!

describe('Rendered Home layout invariants · BirdBite-like fleet', () => {
  it('poll refresh with unchanged data keeps every rendered rect', () => {
    const s = birdBite(), home = mountScene(s), before = geometry()
    home.rerender({ runs: clone(s.runs), agents: clone(s.agents), receipts: clone(s.receipts), recent: { ...s.options.recent }, now: NOW + 5_000 })
    expectStable(before)
  })
  it('hover keeps every rendered rect', () => {
    mountScene(birdBite()); const before = geometry()
    fireEvent.pointerOver(tile('bb-mkt-13')); fireEvent.mouseEnter(tile('bb-mkt-13')); fireEvent.pointerMove(tile('bb-mkt-13'), { pointerId: 9, clientX: 10, clientY: 10 })
    expectStable(before)
  })
  it('legend toggle keeps every rendered rect', () => {
    mountScene(birdBite()); const before = geometry()
    fireEvent.click(screen.getByRole('button', { name: 'Legend' })); expectStable(before)
    fireEvent.click(screen.getByRole('button', { name: 'Legend' })); expectStable(before)
  })
  it('camera pan and zoom keep every rendered rect', () => {
    mountScene(birdBite()); const before = geometry(), svg = screen.getByLabelText('Workspace activity map')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.wheel(svg, { deltaY: 240, clientX: 300, clientY: 200 })
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 50, clientY: 50 }); fireEvent.pointerMove(svg, { pointerId: 1, clientX: 250, clientY: 170 }); fireEvent.pointerUp(svg, { pointerId: 1, clientX: 250, clientY: 170 })
    expectStable(before)
  })
  it('selecting a container keeps every rendered rect', () => {
    mountScene(birdBite()); const before = geometry()
    fireEvent.click(screen.getByRole('button', { name: 'Select group Marketing' }))
    expectStable(before)
  })
  it('F1 clicking an agent keeps every rendered rect (136: the selected tile grows by the inline detail)', () => {
    mountScene(birdBite()); const before = geometry()
    fireEvent.click(tile('bb-content-2'))
    expectStable(before)
  })
  it('F3 search highlight keeps every rendered rect (136: quiet matches join and Marketing grows)', () => {
    const home = mountScene(birdBite()), before = geometry()
    home.rerender({ query: 'mkt 3' })
    expectStable(before)
  })
  it('F3 selecting a quiet agent from the sidebar keeps every rendered rect (136: it and its peer join, Marketing grows)', () => {
    const home = mountScene(birdBite()), before = geometry()
    home.rerender({ selectedPaneId: 'bb-mkt-28' })
    expectStable(before)
  })
  it('F4 collapsing a group changes only that group and its project (136: Marketing moved up)', () => {
    mountScene(birdBite()); const before = geometry()
    fireEvent.click(screen.getByRole('button', { name: /^Content/, expanded: true }))
    const outside = changed(before, geometry()).filter(line => !/Content|bb-content|project:header:\["project","birdbite"\]/.test(line))
    expect(outside, outside.slice(0, 8).join('\n')).toEqual([])
  })
})

describe('Rendered Home layout invariants · six projects with collapsed groups', () => {
  it('F2 opening the dock keeps every rendered rect (136: projects on other shelves move and resize)', () => {
    mountScene(sixProjects()); const before = geometry()
    resize(749)
    expectStable(before)
  })
  it('F2 toggling the Work rail keeps every rendered rect', () => {
    mountScene(sixProjects()); const before = geometry()
    resize(1192)
    expectStable(before)
  })
  it('F1+F2 selecting an agent as shipped (click → inspect → dock opens → selectedPaneId) keeps every rendered rect', () => {
    const home = mountScene(sixProjects()), before = geometry()
    fireEvent.click(tile('echo-backend-0'))
    surfaceWidth = 749; home.rerender({ selectedPaneId: 'echo-backend-0' }); resize(749)
    expectStable(before)
  })
  it('control: the same fleet without collapsed groups keeps every rendered rect when the dock opens', () => {
    const s = sixProjects(); s.options.collapsedGroups = []
    mountScene(s); const before = geometry()
    resize(749)
    expectStable(before)
  })
})

it.each(['agent','run'])('arrival of %s after dock selection preserves every unrelated rect',kind=>{
 const s=sixProjects(),home=mountScene(s),before=geometry()
 fireEvent.click(tile('billing-backend-0'));home.rerender({selectedPaneId:'billing-backend-0'});resize(749)
 expectStable(before)
 const project=kind==='agent'?'echo':'cortex'
 const agents=kind==='agent'?[...s.agents,agent('echo-new','echo','Testing')]:s.agents
 const runs=kind==='run'?[...s.runs,{...clone(s.runs.find(r=>r.runId==='cortex-ship')!),runId:'cortex-new',nodes:{work:{state:'running',attempts:0,paneId:'cortex-new-w',liveAgentState:'working'}},edges:{},launchedBy:undefined} as never]:s.runs
 home.rerender({selectedPaneId:'billing-backend-0',agents,runs,now:NOW+5000})
 const arrived=geometry(),allowed=new Set([`project:header:["project","${project}"]`,...(kind==='agent'?['group:header:["group","echo::Testing"]']:[])])
 // founder.140: rects the grown project would overlap make way downward (same x and size); nothing else changes.
 // A genuine membership transaction may now compact its project's default
 // arrangement to meet density. The old down-only rule inside that project
 // forced sparse rows to survive arrivals. Unaffected projects retain their sizes.
 const affected = new Set([...arrived.keys()].filter(key => key.includes(`"${project}::`) || key === `project:header:["project","${project}"]`))
 const unrelated=[...before].filter(([key])=>!affected.has(key)&&!key.startsWith('run-boundary#'))
 const wrong=unrelated.filter(([key,b])=>{const a=arrived.get(key);return !a||a[0]!==b[0]||a[2]!==b[2]||a[3]!==b[3]||a[1]<b[1]}).map(([key])=>key)
 expect(wrong,wrong.slice(0,8).join('\n')).toEqual([])
 for(const key of allowed){const a=arrived.get(key)!;expect(a).toBeDefined();expect(a[2]).toBeGreaterThan(0);expect(a[3]).toBeGreaterThan(0)}
 const boxes=[...arrived].filter(([k])=>k.startsWith('group:')).map(([k,b])=>({key:k,left:b[0],top:b[1],right:b[0]+b[2],bottom:b[1]+b[3]}))
 for(const a of boxes)for(const b of boxes)if(a.key<b.key)expect(Math.min(a.right,b.right)-Math.max(a.left,b.left)>.5&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.5,`${a.key} overlaps ${b.key}`).toBe(false)
 resize(1440);expectStable(arrived)
})
