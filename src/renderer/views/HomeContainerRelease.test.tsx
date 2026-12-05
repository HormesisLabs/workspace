import {afterEach,it,expect,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
it('moves a project with collapsed groups without expanding their saved spacing or losing the displayed children',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 const agents=['Backend','Docs','Testing'].flatMap(group=>Array.from({length:12},(_,i)=>({paneId:`${group}${i}`,sessionId:`s${group}${i}`,title:`${group} ${i}`,state:'working',projectId:'p',projectName:'Project',group})))
 localStorage.setItem('home-collapsed-groups',JSON.stringify(['Backend','Docs','Testing'].map(g=>`p::${g}`)))
 const props={agents,runs:[],receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
 const r=render(<HomeActivityMap {...props}/>);const svg=screen.getByLabelText('Workspace activity map');Object.assign(svg,{setPointerCapture:vi.fn()})
 const zoom=900/Number(svg.getAttribute('viewBox')!.split(' ')[2]);const read=()=>[...document.querySelectorAll('.home-collapsed-group')].map(n=>{const fo=n.closest('foreignObject')!,[ox,oy]=((fo as unknown as HTMLElement).style.translate||'0px 0px').split(' ').map(v=>parseFloat(v)||0);return{name:n.getAttribute('aria-label'),x:Number(fo.getAttribute('x'))+ox,y:Number(fo.getAttribute('y'))+oy}});const before=read(),camera=svg.getAttribute('viewBox') // read(): attributes + a live move's CSS offset
 const header=document.querySelector('.home-map-project-header')!;fireEvent.pointerDown(header,{clientX:100,clientY:100,button:0});fireEvent.pointerMove(svg, { metaKey: true, clientX:140,clientY:130});const moving=read();fireEvent.pointerUp(svg,{clientX:140,clientY:130});fireEvent.click(header)
 expect(read()).toEqual(moving);expect(svg.getAttribute('viewBox')).toBe(camera);expect(props.onInspect).not.toHaveBeenCalled()
 for(let i=0;i<before.length;i++){expect(moving[i].x-before[i].x).toBeCloseTo(40/zoom);expect(moving[i].y-before[i].y).toBeCloseTo(30/zoom)}
 r.rerender(<HomeActivityMap {...props} agents={agents.map(a=>({...a}))}/>);expect(read()).toEqual(moving)
 r.unmount();render(<HomeActivityMap {...props}/>);expect(read()).toEqual(moving)
})
it('keeps native image drag from cancelling project movement',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 render(<HomeActivityMap runs={[]} receipts={[]} query="" agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working',projectId:'p'}]} onAgent={vi.fn()} onRun={vi.fn()}/>);
 const img=document.createElement('img');document.querySelector('.home-map-project-header')!.append(img)
 expect(fireEvent.dragStart(img)).toBe(false)
})
it('explicit Fit includes negative saved project positions without resetting their arrangement',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 render(<HomeActivityMap runs={[]} receipts={[]} query="" agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working',projectId:'p'}]} onAgent={vi.fn()} onRun={vi.fn()}/>);
 const svg=screen.getByLabelText('Workspace activity map');Object.assign(svg,{setPointerCapture:vi.fn()});const header=document.querySelector('.home-map-project-header')!
 fireEvent.pointerDown(header,{clientX:100,clientY:100,button:0});fireEvent.pointerMove(svg, { metaKey: true, clientX:-600,clientY:-500});fireEvent.pointerUp(svg)
 const node=document.querySelector('[data-home-agent]')!,x=node.getAttribute('data-world-x'),y=node.getAttribute('data-world-y');fireEvent.click(screen.getByRole('button',{name:'Fit'}));const view=svg.getAttribute('viewBox')!.split(' ').map(Number)
 expect(view[0]).toBeLessThan(Number(x)-112);expect(view[1]).toBeLessThan(Number(y)-44);expect(node.getAttribute('data-world-x')).toBe(x);expect(node.getAttribute('data-world-y')).toBe(y)
})
it('selects an edge on click and moves the project from it on drag, without panning (D2)',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 render(<HomeActivityMap runs={[]} receipts={[]} query="" agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working',projectId:'p',projectName:'Project'}]} onAgent={vi.fn()} onRun={vi.fn()}/>);
 const edge=screen.getByRole('button',{name:'Select project Project'}),svg=screen.getByLabelText('Workspace activity map');Object.assign(svg,{setPointerCapture:vi.fn()});const before=svg.getAttribute('viewBox'),node=document.querySelector('[data-home-agent]')!,x=Number(node.getAttribute('data-world-x'))
 const zoom=900/Number(before!.split(' ')[2])
 fireEvent.pointerDown(edge,{clientX:100,clientY:100,button:0});fireEvent.pointerMove(svg, { metaKey: true, clientX:140,clientY:130});fireEvent.pointerUp(svg);fireEvent.click(edge)
 expect(svg.getAttribute('viewBox')).toBe(before);expect(Number(node.getAttribute('data-world-x'))-x).toBeCloseTo(40/zoom);expect(edge).toHaveAttribute('aria-pressed','false')
 fireEvent.click(edge);expect(edge).toHaveAttribute('aria-pressed','true')
})
// Addendum 12: runs (and subgraphs) are never containers, so no run boundary or region is drawn.
it('draws no run boundary, region or card for active runs and their subgraphs',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const now=Date.now(),run=(runId:string,parentRunId?:string)=>({runId,graph:runId,root:'/p',domainId:'p',parentRunId,parentNodeId:parentRunId?'work':undefined,activityCheckedAt:now,nodes:{work:{state:'running',attempts:0,paneId:runId,liveAgentState:'working'}},edges:{},verifies:{}})
 render(<HomeActivityMap runs={[run('parent'),run('child','parent')] as any} receipts={[]} query="" now={now} agents={[]} onAgent={vi.fn()} onRun={vi.fn()}/>);
 expect(document.querySelector('.home-map-run-boundary, .home-map-run-region, .home-run-card')).toBeNull()
})

it('selects a container from its header or edge by pointer and keyboard without a move, agent selection, camera or persistence change',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const onInspect=vi.fn();render(<HomeActivityMap runs={[]} receipts={[]} query="" agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working',projectId:'p',projectName:'Project'}]} onAgent={vi.fn()} onRun={vi.fn()} onInspect={onInspect}/>);
 const svg=screen.getByLabelText('Workspace activity map'),view=svg.getAttribute('viewBox'),saved=localStorage.getItem('hw.home.layout.v1'),header=screen.getByRole('button',{name:'Select and move project Project'}),edge=screen.getByRole('button',{name:'Select project Project'});
 expect(document.querySelector('.home-container-select')).toBeNull();expect(screen.queryByRole('button',{name:'Resize project Project'})).toBeNull()
 fireEvent.pointerDown(header,{button:0,clientX:100,clientY:100});fireEvent.pointerUp(svg);fireEvent.click(header);expect(edge).toHaveAttribute('aria-pressed','true')
 expect(svg.getAttribute('viewBox')).toBe(view);expect(localStorage.getItem('hw.home.layout.v1')).toBe(saved);expect(onInspect).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'Resize project Project'})).toBeInTheDocument()
 fireEvent.keyDown(window,{key:'Escape'});expect(screen.queryByRole('button',{name:'Resize project Project'})).toBeNull()
 fireEvent.keyDown(header,{key:'Enter'});expect(screen.getByRole('button',{name:'Resize project Project'})).toBeInTheDocument()
 fireEvent.keyDown(window,{key:'Escape'});fireEvent.keyDown(edge,{key:' '});expect(edge).toHaveAttribute('aria-pressed','false') // §30.4: Space is the pan latch, never an activation
 fireEvent.keyDown(edge,{key:'Enter'});expect(edge).toHaveAttribute('aria-pressed','true')
 expect(svg.getAttribute('viewBox')).toBe(view);expect(localStorage.getItem('hw.home.layout.v1')).toBe(saved);expect(onInspect).not.toHaveBeenCalled()
})
