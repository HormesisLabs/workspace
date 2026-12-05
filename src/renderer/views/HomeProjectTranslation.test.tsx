import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
import {headerLayoutKey} from './home-layout'
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks()})
// Ruling Q4=B (founder, 21 Sep): dragging and resizing a CONTAINER is a Near-only gesture. At a packed stop the box is
// DERIVED — it hugs what the stop draws — so there is no world rect and no saved size for either gesture to write, and
// the map refuses visibly instead (no handles, not-allowed cursor, a reason). These zooms are therefore Near only; the
// packed-stop behaviour is asserted in `container-gesture-near-only.test.tsx`, not by a different number here.
it.each([false,true].flatMap(collapsed=>[1,2].map(zoom=>({collapsed,zoom}))))('translates a compacted project through rebuild/restart ($collapsed at $zoom)',({collapsed,zoom})=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 localStorage.setItem('hw.home.layout.v1',JSON.stringify({version:1,positions:{},viewport:{x:0,y:0,zoom}}))
 localStorage.setItem('home-collapsed-groups',JSON.stringify(['a::Testing',...(collapsed?['b::Testing']:[])]))
 const agents=[...Array.from({length:12},(_,i)=>({paneId:`a${i}`,sessionId:`a${i}`,title:`Alpha ${i}`,projectId:'a',projectName:'Alpha',group:'Testing',state:'working'})),...Array.from({length:3},(_,i)=>({paneId:`b${i}`,sessionId:`b${i}`,title:`Beta ${i}`,projectId:'b',projectName:'Beta',group:'Testing',state:'working'}))]
 const props={runs:[],agents,receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),now:Date.now()};const r=render(<HomeActivityMap {...props}/>),svg=screen.getByLabelText('Workspace activity map'),key=headerLayoutKey('project','b')
 const header=()=>[...svg.querySelectorAll('foreignObject[data-layout-group]')].find(e=>e.getAttribute('data-layout-key')===key)!
 const bounds=()=>{const rect=[...svg.querySelectorAll('.home-container-boundary')].find(e=>e.getAttribute('data-container-key')===key)!;return ['x','y','width','height'].map(k=>Number(rect.getAttribute(k)))}
 const children=()=>[...svg.querySelectorAll('[data-home-agent]')].filter(e=>e.getAttribute('data-layout-key')?.includes('\"b')).map(e=>[Number(e.getAttribute('data-world-x')),Number(e.getAttribute('data-world-y'))]);const beforeChildren=children();const before=bounds(),start=[Number(header().getAttribute('x')),Number(header().getAttribute('y'))],writes=vi.spyOn(localStorage,'setItem');writes.mockClear()
 fireEvent.pointerDown(header().firstElementChild!,{button:0,pointerId:1,clientX:100,clientY:100});fireEvent.pointerMove(svg, { metaKey: true, pointerId:1,clientX:180,clientY:140});fireEvent.pointerUp(svg,{pointerId:1,clientX:180,clientY:140});const after=bounds(),delta=[after[0]-before[0],after[1]-before[1]] // GAPS 23: the header strip's top follows its title box, which grows into the room a move opens above it — the container box is the translation
 expect(Number(header().getAttribute('x'))-start[0]).toBeCloseTo(delta[0])
 expect(delta[0]).toBeCloseTo(80/zoom);expect(delta[1]).toBeCloseTo(40/zoom);expect(after[2]).toBeCloseTo(before[2]);expect(after[3]).toBeCloseTo(before[3]);expect(after[0]-before[0]).toBeCloseTo(delta[0]);expect(after[1]-before[1]).toBeCloseTo(delta[1]);expect(writes.mock.calls.filter(([k])=>k==='hw.home.layout.v1')).toHaveLength(1)
 children().forEach((v,i)=>{expect(v[0]-beforeChildren[i][0]).toBeCloseTo(delta[0]);expect(v[1]-beforeChildren[i][1]).toBeCloseTo(delta[1])});r.rerender(<HomeActivityMap {...props} agents={[...agents]} now={props.now+5500}/>);expect(bounds()).toEqual(after);r.unmount();render(<HomeActivityMap {...props}/>);const rect=[...screen.getByLabelText('Workspace activity map').querySelectorAll('.home-container-boundary')].find(e=>e.getAttribute('data-container-key')===key)!;expect(['x','y','width','height'].map(k=>Number(rect.getAttribute(k)))).toEqual(after)
})

it('preserves hidden expanded anchors and manual flags without doubling a parent/child selection',async()=>{
 const {materializeDraggedLayout,moveLayoutMany,saveLayout,loadLayout}=await import('./home-layout')
 const p=headerLayoutKey('project','p'),g=headerLayoutKey('group','p::g'),h='node:["pane","hidden"]',other='node:["pane","other"]'
 const base={version:1 as const,positions:{[p]:{x:0,y:1000,parents:[],manual:false},[g]:{x:10,y:1200,parents:[p],manual:false},[h]:{x:20,y:1300,parents:[p,g],manual:true},[other]:{x:900,y:0,parents:[],manual:true}}}
 const model={nodes:[],groups:[{kind:'project',key:'p',x:0,y:100},{kind:'group',key:'p::g',x:10,y:200}]} as never
 const keys=new Set([p,g]),next=moveLayoutMany(materializeDraggedLayout(base,model,keys),keys,{x:80,y:40})
 expect(next.positions[p]).toMatchObject({x:80,y:140});expect(next.positions[g]).toMatchObject({x:90,y:240});expect(next.positions[h]).toMatchObject({x:100,y:1340,manual:true});expect(next.positions[other]).toEqual(base.positions[other]);expect(base.positions[p].y).toBe(1000)
 saveLayout(next);expect(loadLayout()).toEqual(next)
})

it.each([1,2])('reopens an automatic group after project drag in place, growing the project, without pinning or overlap at zoom %s',zoom=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 localStorage.setItem('hw.home.layout.v1',JSON.stringify({version:1,positions:{},viewport:{x:0,y:0,zoom}}))
 localStorage.setItem('home-collapsed-groups',JSON.stringify(['p::Backend']))
 const agents=(['Backend','Docs','Frontend','Testing'] as const).flatMap(group=>Array.from({length:{Backend:6,Docs:5,Frontend:8,Testing:16}[group]},(_,i)=>({paneId:`${group}-${i}`,sessionId:`${group}-${i}`,title:`${group} ${i}`,projectId:'p',projectName:'Project',group,state:group==='Backend'?'idle':'working'}))) // hr-live-2 §6: a collapsed group whose members work surfaces them, so the collapsed one here is idle
 const props={runs:[],agents,receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),now:Date.now()},r=render(<HomeActivityMap {...props}/>),key=headerLayoutKey('project','p')
 const geometry=()=>{
  const svg=screen.getByLabelText('Workspace activity map')
  const rect=(e:Element)=>Object.fromEntries(['x','y','width','height'].map(k=>[k,Number(e.getAttribute(k))])) as Record<'x'|'y'|'width'|'height',number>
  const bounds=[...svg.querySelectorAll('.home-container-boundary')], project=rect(bounds.find(e=>e.getAttribute('data-container-key')===key)!)
  const tiles=[...svg.querySelectorAll('.home-agent-tile .home-map-halo')].map(rect),groups=bounds.filter(e=>e.getAttribute('data-container-kind')==='group').map(rect)
  const headers=[...svg.querySelectorAll('foreignObject[data-layout-group]')].map(rect)
  const overlap=(a:ReturnType<typeof rect>,b:ReturnType<typeof rect>)=>Math.min(a.x+a.width,b.x+b.width)>Math.max(a.x,b.x)+1&&Math.min(a.y+a.height,b.y+b.height)>Math.max(a.y,b.y)+1
  return {project,tiles,groups,overlaps:tiles.flatMap((a,i)=>tiles.slice(i+1).filter(b=>overlap(a,b))).length,headerOverlaps:tiles.flatMap(a=>headers.filter(b=>overlap(a,b))).length,groupOverlaps:groups.flatMap((a,i)=>groups.slice(i+1).filter(b=>overlap(a,b))).length}
 }
 const before=geometry(),svg=screen.getByLabelText('Workspace activity map'),header=[...svg.querySelectorAll('foreignObject[data-layout-group]')].find(e=>e.getAttribute('data-layout-key')===key)!
 fireEvent.pointerDown(header.firstElementChild!,{button:0,pointerId:1,clientX:100,clientY:100});fireEvent.pointerMove(svg, { metaKey: true, pointerId:1,clientX:220,clientY:160});fireEvent.pointerUp(svg,{pointerId:1,clientX:220,clientY:160})
 fireEvent.click(header.firstElementChild!) // Browser click following pointerup is suppressed as part of the drag.
 expect(geometry().project.height).toBe(before.project.height)
 const saved=JSON.parse(localStorage.getItem('hw.home.layout.v1')!).positions
 expect(Object.entries(saved).filter(([id])=>id!==key).every(([,p])=>(p as {manual:boolean}).manual===false)).toBe(true)
 fireEvent.click(screen.getByRole('button',{name:'Expand Backend'}))
 // founder.140: a collapsed group is its header; expanding grows the project to fit, in place.
 const expanded=geometry();expect(expanded.project.height).toBeGreaterThan(before.project.height);expect([expanded.project.x,expanded.project.y]).toEqual([before.project.x+120/zoom,before.project.y+60/zoom])
 expect(expanded.tiles.length).toBeGreaterThan(before.tiles.length);expect(expanded.overlaps).toBe(0);expect(expanded.headerOverlaps).toBe(0);expect(expanded.groupOverlaps).toBe(0)
 r.unmount();render(<HomeActivityMap {...props}/>);expect(geometry()).toEqual(expanded)
})
