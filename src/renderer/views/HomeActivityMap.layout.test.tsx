import { useHomeWorkSlot } from '../lib/home-work-slot'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY, HOME_CAMERA_KEY, readLayout } from './home-layout'
import type { HomeAgent } from './home-map-model'

// 317 r2: a selected card's actions open from its "···" pill (an overlay; selecting never adds a row). Idempotent.
const openActions = () => { const b = screen.queryAllByRole('button', { name: /^Actions for / }).find(x => x.getAttribute('aria-expanded') !== 'true'); if (b) fireEvent.click(b) }
const agents: HomeAgent[] = [{ paneId: 'stable-pane', sessionId: 'pty-before', title: 'Worker', state: 'working', projectId: 'project', group: 'Team' }, { paneId: 'second', sessionId: 'pty2', title: 'Peer', state: 'working', projectId: 'project', group: 'Team' }]
const props = { runs: [], receipts: [], query: '', agents, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const node = () => screen.getByRole('button', { name: 'Worker · Working' })
/** Displayed world position: the saved anchor plus a live move's CSS offset (a drag renders nothing until the drop). */
const xy = (n = node()) => { const [ox, oy] = ((n as unknown as SVGElement).style.translate || '0px 0px').split(' ').map(v => parseFloat(v) || 0); return [Number(n.getAttribute('data-world-x')) + ox, Number(n.getAttribute('data-world-y')) + oy] }
const svg = () => screen.getByLabelText('Workspace activity map')
const start = (target: Element, x = 100, y = 100) => fireEvent.pointerDown(target, { pointerId: 1, clientX: x, clientY: y, button: 0 })
const move = (x: number, y: number) => fireEvent.pointerMove(svg(), { metaKey: true,  pointerId: 1, clientX: x, clientY: y })
const end = () => fireEvent.pointerUp(svg(), { pointerId: 1 })
beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.clearAllMocks(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
it('drags at nonunit zoom, writes once after 60 frames, and restores pane identity after remount/resume', () => {
  const r = render(<HomeActivityMap {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  const zoom = 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
  const before = xy(), camera = svg().getAttribute('viewBox')
  const writes = vi.spyOn(localStorage, 'setItem')
  start(node())
  for (let i = 1; i <= 60; i++) move(100 + i * 2, 100 + i)
  expect(writes).not.toHaveBeenCalled()
  expect(xy()[0]).toBeCloseTo(before[0] + 120 / zoom)
  expect(xy()[1]).toBeCloseTo(before[1] + 60 / zoom)
  end(); fireEvent.click(node())
  expect(props.onInspect).not.toHaveBeenCalled()
  expect(writes).toHaveBeenCalledTimes(1)
  expect(svg().getAttribute('viewBox')).toEqual(camera)
  const placed = xy(); r.unmount()
  render(<HomeActivityMap {...props} agents={agents.map(a => ({ ...a, sessionId: 'resumed-pty' }))} />)
  expect(xy()).toEqual(placed)
  expect(svg().getAttribute('viewBox')).toEqual(camera)
  expect(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).version).toBe(1)
})
it('retains existing positions through polling, new nodes, selection, and query; reset retains viewport/preferences', () => {
  const r = render(<HomeActivityMap {...props} />)
  start(node()); move(700, 450); end()
  const before = xy()
  const writes = vi.spyOn(localStorage, 'setItem')
  r.rerender(<HomeActivityMap {...props} now={Date.now() + 5000} selectedPaneId="second" query="Worker" agents={[{ ...agents[0], title: 'New', paneId: 'new' }, ...agents]} />)
  expect(xy()).toEqual(before)
  const added = screen.getByRole('button', { name: 'New · Working' }); const other = xy(added)
  // 216 (PM, 26 Sep: arrivals join their group in FREE space): the arrival no longer parks a free slot 400 / 440 away; it
  // sits clear of the card the user placed (centres at least a class card apart: 224 wide, 88 tall).
  expect(Math.abs(other[0] - before[0]) >= 224 || Math.abs(other[1] - before[1]) >= 88).toBe(true)
  expect(writes).not.toHaveBeenCalled()
  const camera = svg().getAttribute('viewBox')
  localStorage.setItem('home-pinned-agents', '["second"]')
  // §16: Reset acts on the selection when there is one. With "second" selected it resets only that card: the moved
  // node stays. With nothing selected it resets the whole map.
  fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="reset"]') as HTMLElement })())
  expect(xy()).toEqual(before)
  fireEvent.keyDown(svg(), { key: 'Escape' }) // clear the selection: Reset acts on the map
  fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="reset"]') as HTMLElement })())
  expect(xy()).not.toEqual(before)
  expect(svg().getAttribute('viewBox')).toEqual(camera)
  expect(localStorage.getItem('home-pinned-agents')).toBe('["second"]')
  // founder.140: Reset writes a fresh arrangement for the visible map area once; nothing stays pinned.
  const reset = readLayout(localStorage.getItem(HOME_LAYOUT_KEY))
  expect(Object.keys(reset.positions).length).toBeGreaterThan(0)
  expect(Object.values(reset.positions).some(p => p.manual)).toBe(false)
})
it('separates tiny click, node drag, background marquee, middle-button and Space pans, and cancellation', () => {
  render(<HomeActivityMap {...props} />)
  const initial = xy(); start(node()); move(102, 102); end(); fireEvent.click(node())
  expect(props.onInspect).toHaveBeenCalledTimes(1); expect(xy()).toEqual(initial)
  const writes = vi.spyOn(localStorage, 'setItem')
  // A plain drag on empty canvas rubber-bands (§2): no camera write, nothing moves.
  const camera = svg().getAttribute('viewBox')
  start(svg()); move(180, 140); expect(svg().querySelector('.home-marquee')).not.toBeNull(); end()
  expect(xy()).toEqual(initial); expect(svg().getAttribute('viewBox')).toBe(camera); expect(writes).not.toHaveBeenCalled()
  // The middle button pans, and so does a plain drag while Space is held.
  fireEvent.pointerDown(svg(), { pointerId: 1, clientX: 100, clientY: 100, button: 1 }); move(180, 140); end()
  expect(xy()).toEqual(initial); expect(svg().getAttribute('viewBox')).not.toBe(camera); expect(writes).toHaveBeenCalledTimes(1)
  const panned = svg().getAttribute('viewBox')
  fireEvent.keyDown(window, { key: ' ' }); start(svg()); move(160, 160); end(); fireEvent.keyUp(window, { key: ' ' })
  expect(svg().getAttribute('viewBox')).not.toBe(panned); expect(writes).toHaveBeenCalledTimes(2)
  start(svg()); move(180, 140); end(); expect(svg().getAttribute('viewBox')).toBe(svg().getAttribute('viewBox')); expect(writes).toHaveBeenCalledTimes(2)
  start(node()); move(160, 160); fireEvent.pointerCancel(svg(), { pointerId: 1 })
  expect(xy()).toEqual(initial); expect(writes).toHaveBeenCalledTimes(2)
})
it('drags the group header and children together without collapsing it; the header selects and only the chevron discloses', () => {
  render(<HomeActivityMap {...props} />)
  const zoom = 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
  const before = xy(); const peer = xy(screen.getByRole('button', { name: 'Peer · Working' }))
  const group = screen.getByRole('button', { name: 'Select and move group Team' }); start(group); move(210, 210); end(); fireEvent.click(group)
  expect(screen.getByRole('button', { name: 'Team · Collapse group' })).toHaveAttribute('aria-expanded', 'true')
  expect(xy()[0] - before[0]).toBeCloseTo(110 / zoom)
  expect(xy(screen.getByRole('button', { name: 'Peer · Working' }))[0] - peer[0]).toBeCloseTo(110 / zoom)
  fireEvent.click(group); expect(screen.getByRole('button', { name: 'Select group Team' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(window, { key: 'Escape' }); const writes = vi.spyOn(localStorage, 'setItem'); fireEvent.click(screen.getByRole('button', { name: 'Team · Collapse group' }))
  expect(screen.getByRole('button', { name: 'Expand Team' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Select group Team' })).toHaveAttribute('aria-pressed', 'false')
  expect(writes.mock.calls.filter(([k]) => k === HOME_LAYOUT_KEY)).toHaveLength(0)
})
it('debounces wheel bursts into one viewport write and tolerates denied storage', () => {
  vi.useFakeTimers(); render(<HomeActivityMap {...props} />)
  const writes = vi.spyOn(localStorage, 'setItem')
  for (let i = 0; i < 20; i++) fireEvent.wheel(svg(), { deltaY: -1, clientX: 100, clientY: 100 })
  expect(writes).not.toHaveBeenCalled(); act(() => vi.advanceTimersByTime(200)); expect(writes).toHaveBeenCalledTimes(1)
  writes.mockImplementationOnce(() => { throw new Error('quota') })
  expect(() => { start(node()); move(150, 150); end() }).not.toThrow()
})
it.each([.4, 1, 2])('marquee uses world coordinates at zoom %s, Shift adds and Escape clears without inspecting', zoom => {
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({version:1,positions:{},viewport:{x:0,y:0,zoom}}))
  render(<HomeActivityMap {...props} />)
  expect(screen.getByRole('button',{name:'Select'})).toHaveAttribute('aria-pressed','true')
  const [x,y]=xy()
  // §30.4: a marquee that only partly covers a group selects nothing inside it; ⌥ takes the members it touches.
  fireEvent.pointerDown(svg(),{pointerId:1,clientX:(x-50)*zoom,clientY:(y-50)*zoom,button:0,altKey:true}); move((x+50)*zoom,(y+50)*zoom)
  fireEvent.pointerUp(svg(),{pointerId:1,clientX:(x+50)*zoom,clientY:(y+50)*zoom})
  fireEvent.click(svg())
  expect(node()).toHaveAttribute('data-multiselected','true')
  const peer=screen.getByRole('button',{name:'Peer · Working'})
  fireEvent.click(peer,{shiftKey:true});expect(peer).toHaveAttribute('data-multiselected','true')
  expect(props.onInspect).not.toHaveBeenCalled();expect(props.onAgent).not.toHaveBeenCalled()
  fireEvent.keyDown(window,{key:'Escape'});expect(node()).toHaveAttribute('data-multiselected','false');expect(peer).toHaveAttribute('data-multiselected','false')
})
it('keeps selected offsets on multi-drag and persists both nodes without opening agents', () => {
  render(<HomeActivityMap {...props} />)
  const peer=screen.getByRole('button',{name:'Peer · Working'}),before=xy(),other=xy(peer)
  fireEvent.click(node(),{shiftKey:true});fireEvent.click(peer,{shiftKey:true})
  start(node());move(250,180);end()
  expect(xy(peer)[0]-xy()[0]).toBeCloseTo(other[0]-before[0]);expect(xy(peer)[1]-xy()[1]).toBeCloseTo(other[1]-before[1])
  expect(Object.keys(readLayout(localStorage.getItem(HOME_LAYOUT_KEY)).positions).filter(k=>k.includes('pane'))).toHaveLength(2)
  expect(props.onInspect).not.toHaveBeenCalled();expect(props.onAgent).not.toHaveBeenCalled()
})
// Deleted: 'keeps nested hidden manual anchors and child disclosure through ancestor collapse and remount' — its subject was
// nested run cards and subgraph disclosure, which Addendum 12 removes from the map (see home-run-badges.test.ts for subgraph hosting).
// Addendum 12: a graph node whose pane is not in the agent inventory draws no tile; a duplicated run snapshot is one badge on its owner.
it('draws no tile for a graph node missing from agent inventory and ignores duplicate run snapshots', () => {
  const run={runId:'run',graph:'Run',root:'/p',domainId:'project',startedAt:Date.now()-1000,launchedBy:{sessionId:'pty-before',paneId:'stable-pane',title:'Worker'},nodes:{work:{state:'running',paneId:'stable-worker',attempts:0}},edges:{},verifies:{}}
  render(<HomeActivityMap {...props} runs={[run,run] as any} />)
  expect(document.querySelector('.home-run-card')).toBeNull()
  expect(within(svg()).queryByRole('button',{name:/^work · /})).toBeNull()
  expect(node().querySelectorAll('.home-run-badge')).toHaveLength(1)
  expect(screen.getAllByRole('button',{name:/^Run Run/})).toHaveLength(1)
  expect(props.onInspect).not.toHaveBeenCalled()
})
it('keeps raw tools and notification controls secondary; polling cannot open the activity details', () => {
  const detailed={...agents[0],activity:{availability:'available' as const,latest:{provider:'codex' as const,sessionId:'s',toolId:'id',toolName:'exec',summary:'text(await secret_raw_code())',status:'completed' as const,evidenceSource:'codex-rollout' as const,timestamp:null,observedAt:1},active:[]}}
  const r=render(<HomeActivityMap {...props} agents={[detailed]} />);fireEvent.click(node())
  expect(screen.queryByText(/secret_raw_code/)).toBeNull();expect(screen.queryByLabelText('Native activity')).toBeNull()
  r.rerender(<HomeActivityMap {...props} agents={[detailed]} now={5000} receipts={[]} selectedPaneId="stable-pane" />)
  expect(screen.queryByLabelText('Native activity')).toBeNull()
  fireEvent.click((openActions(), screen.getByRole('button',{name:'Activity'})));expect(screen.getByLabelText('Native activity')).not.toHaveAttribute('open')
  r.rerender(<HomeActivityMap {...props} agents={[detailed]} now={6000} />)
  expect(screen.getByRole('button',{name:'Collapse details'})).toHaveAttribute('aria-expanded','true')
})
// 223: Arrange and Reset are items of the Layout ▾ menu (data-layout-action), not toolbar buttons.

it('covers the worker name and state with the state surface, not just the activity ring', () => {
  render(<HomeActivityMap {...props} />)
  const worker = node(), surface = worker.querySelector('.home-worker-surface')!
  const contents = worker.querySelector('foreignObject')!
  expect(surface.tagName.toLowerCase()).toBe('rect')
  expect(Number(surface.getAttribute('width'))).toBeLessThan(258)
  expect(Number(surface.getAttribute('width'))).toBeGreaterThan(Number(contents.getAttribute('width')))
  expect(Number(surface.getAttribute('y')) + Number(surface.getAttribute('height'))).toBeGreaterThan(Number(contents.getAttribute('y')) + Number(contents.getAttribute('height')))
  expect(worker.getAttribute('data-work')).toBe('working')
})

// Direct-map tests supply the same host slot as the real terminal dock.
beforeEach(() => { const element = document.createElement('div'); element.dataset.testDockSlot = 'true'; document.body.appendChild(element); useHomeDetailSlot.setState({ element }); const work=document.createElement('div');work.dataset.testWorkSlot='true';document.body.appendChild(work);useHomeWorkSlot.setState({element:work}) })
afterEach(() => { useHomeDetailSlot.setState({ element: null });useHomeWorkSlot.setState({element:null});document.querySelectorAll('[data-test-work-slot]').forEach(n=>n.remove()); document.querySelectorAll('[data-test-dock-slot]').forEach(n => n.remove()) })
it('links Work rows and map selection without camera, placement, launch or dependency mutations',()=>{
 const workProps={...props,receipts:agents.map((a,i)=>({id:a.paneId!,at:Date.now(),updatedAt:Date.now(),source:agents[1-i],target:a,kind:'delegation' as const,status:'pending' as const,text:'Recorded task',truncated:false}))}
 const r=render(<HomeActivityMap {...workProps}/>),before=xy(),camera=svg().getAttribute('viewBox'),writes=vi.spyOn(localStorage,'setItem')
 const row=document.querySelector('[data-work-row="delivery:stable-pane"]')!
 fireEvent.mouseOver(row);expect(props.onInspect).not.toHaveBeenCalled()
 fireEvent.click(row);expect(props.onInspect).toHaveBeenCalledWith(expect.objectContaining({paneId:'stable-pane'}));expect(node()).toHaveAttribute('aria-pressed','true');expect(svg().getAttribute('viewBox')).toBe(camera);expect(xy()).toEqual(before)
 expect(props.onAgent).not.toHaveBeenCalled();expect(props.onRun).not.toHaveBeenCalled();expect(writes).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole('button',{name:'Peer · Working'}));expect(document.querySelector('[data-work-row="delivery:second"]')).toHaveAttribute('aria-pressed','true')
 fireEvent.keyDown(document.querySelector('[aria-label="Work rail"]')!,{key:'Escape'});expect(document.querySelector('[data-work-row="delivery:second"]')).toHaveAttribute('aria-pressed','false');expect(props.onInspect).toHaveBeenCalledTimes(2)
 r.rerender(<HomeActivityMap {...workProps} agents={agents.map(a=>({...a,sessionId:'resumed'}))}/>);expect(xy()).toEqual(before);expect(svg().getAttribute('viewBox')).toBe(camera)
})
it('commits valid surface resize before paint without persisting camera and ignores hidden zero size',()=>{
 const callbacks=new Map<Element,ResizeObserverCallback>()
 vi.stubGlobal('ResizeObserver',class { constructor(private cb:ResizeObserverCallback){} observe(el:Element){callbacks.set(el,this.cb)} disconnect(){} })
 localStorage.setItem(HOME_LAYOUT_KEY,JSON.stringify({version:1,positions:{},viewport:{x:0,y:0,zoom:1.1}}))
 render(<HomeActivityMap {...props}/>);const surface=document.querySelector('.home-map-surface')!,cb=callbacks.get(surface)!,writes=vi.spyOn(localStorage,'setItem')
 const emit=(width:number,height:number)=>cb([{contentRect:{width,height}} as ResizeObserverEntry],{} as ResizeObserver)
 const zoom=900/Number(svg().getAttribute('viewBox')!.split(' ')[2]);act(()=>emit(450,500))
 expect(Number(svg().getAttribute('viewBox')!.split(' ')[2])).toBeCloseTo(450/zoom)
 const camera=svg().getAttribute('viewBox');act(()=>emit(0,0));expect(svg().getAttribute('viewBox')).toBe(camera);expect(writes).not.toHaveBeenCalled()
})
// Addendum 12: there is no active-run cap or "runs not shown" control; each run's Work row still shows its project on request.
it('keeps active assignments accessible from Work and reveals their project only on Show on map',()=>{
 const runs=Array.from({length:9},(_,i)=>({runId:`cap-${i}`,graph:`Run ${i}`,root:'/project',domainId:'project',startedAt:Date.now()-1000+i,activityCheckedAt:Date.now(),nodes:{work:{state:'running' as const,attempts:0,paneId:`cap-pane-${i}`,liveAgentState:'working' as const}},edges:{},verifies:{}}))
 render(<HomeActivityMap {...props} runs={runs}/>)
 expect(screen.queryByRole('button',{name:/active runs not shown/})).toBeNull();expect(document.querySelector('.home-run-card')).toBeNull()
 const hidden=runs[8]
 const row=[...document.querySelectorAll('[data-work-row]')].find(n=>n.getAttribute('data-work-row')===`node:${JSON.stringify([hidden.runId,'work'])}`)!
 expect(row).toBeTruthy()
 const show=[...row.closest('article')!.querySelectorAll('button')].find(b=>b.textContent==='Show on map')!
 expect(show).not.toBeDisabled();const before=svg().getAttribute('viewBox');fireEvent.click(row);expect(svg().getAttribute('viewBox')).toBe(before)
 fireEvent.click(show);expect(screen.queryByRole('button',{name:'Show fewer active runs'})).toBeNull();expect(props.onRun).not.toHaveBeenCalled();expect(props.onAgent).not.toHaveBeenCalled()
})

it('selects the project from its header when a manual child extends far above the region; the grip stays at the real corner',()=>{
 let r=render(<HomeActivityMap {...props}/>);start(node());move(110,-4900);end();fireEvent.click(node());r.unmount();
 r=render(<HomeActivityMap {...props}/>);
 const header=document.querySelector('.home-map-project-header')!.closest('foreignObject')!;
 const control=screen.getByRole('button',{name:/^Select and move project/});expect(header.contains(control)).toBe(true);expect(document.querySelector('.home-container-select')).toBeNull()
 fireEvent.click(control);const grip=screen.getByRole('button',{name:/^Resize project/}),boundary=document.querySelector('.home-container-boundary[data-container-kind="project"]')!
 // The bottom-right handle sits HANDLE_OUTSET (11 screen px) outside the real corner (§3.2): same offset on both axes.
 const glyph=grip.querySelector('.home-container-grip-glyph[data-handle="se"]')!,corner=glyph.getAttribute('transform')!.match(/translate\(([^,]+),([^\)]+)/)!.slice(1).map(Number)
 const out=corner[0]-(Number(boundary.getAttribute('x'))+Number(boundary.getAttribute('width')))
 expect(out).toBeGreaterThan(0);expect(corner[1]-(Number(boundary.getAttribute('y'))+Number(boundary.getAttribute('height')))).toBeCloseTo(out,6)
 // 11 screen px: the glyph's scale is 1/zoom, so out × zoom = 11.
 expect(out/Number(glyph.getAttribute('transform')!.match(/scale\(([^)]+)\)/)![1])).toBeCloseTo(11,6)
})

it('keeps a completed pan on implicit capture loss before pointerup, saving once; Escape still cancels',async()=>{
 render(<HomeActivityMap {...props}/>);const before=svg().getAttribute('viewBox');const writes=vi.spyOn(localStorage,'setItem');fireEvent.pointerDown(svg(),{pointerId:1,clientX:100,clientY:100,button:1});move(170,150);await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });const final=svg().getAttribute('viewBox');expect(final).not.toBe(before);expect(writes).not.toHaveBeenCalled();
 // The old assertion required pan to rewrite document geometry. Camera-only
 // persistence is now intentional: the document must remain byte-for-byte stable.
 fireEvent.lostPointerCapture(svg(),{pointerId:1});expect(svg().getAttribute('viewBox')).toBe(final);end();expect(writes.mock.calls.filter(c=>c[0]===HOME_CAMERA_KEY)).toHaveLength(1);expect(writes.mock.calls.filter(c=>c[0]===HOME_LAYOUT_KEY)).toHaveLength(0);
 fireEvent.pointerDown(svg(),{pointerId:1,clientX:100,clientY:100,button:1});move(140,125);await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });fireEvent.keyDown(window,{key:'Escape'});expect(svg().getAttribute('viewBox')).toBe(final)
})
