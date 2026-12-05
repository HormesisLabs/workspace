import { contentBox, routeOutside } from './home-traffic'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeActivityMap } from './HomeActivityMap'
import * as mapModule from './home-map-model'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { arrangeHome, emptyLayout, nodeLayoutKey, moveLayout, readLayout } from './home-layout'
const agents: HomeAgent[] = ['Backend','Backend','Docs','Docs','Frontend','Frontend'].map((group,i)=>({paneId:`pane${i}`,sessionId:`pty${i}`,title:`Worker ${i}`,group,projectId:'a',state:group==='Frontend'?'working':'idle'})) // hr-live-2 §6: the collapsed groups' members are idle (working members surface through a collapsed header)
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
it('does not restore an older camera when the selected pane is temporarily absent from the map snapshot',()=>{
 let renders=0;const original=mapModule.homeMapModel;vi.spyOn(mapModule,'homeMapModel').mockImplementation((...args)=>{if(++renders>30)throw new Error('Selected missing pane entered a camera-reset render loop');return original(...args)})
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 render(<HomeActivityMap runs={[]} agents={agents} receipts={[]} query="" selectedPaneId="not-in-this-snapshot" onAgent={vi.fn()} onRun={vi.fn()} />)
 const svg=screen.getByLabelText('Workspace activity map'),before=svg.getAttribute('viewBox')
 fireEvent.pointerDown(svg,{pointerId:1,clientX:100,clientY:100,button:1}) // middle button pans (a plain drag on empty canvas rubber-bands, §2)
 fireEvent.pointerMove(svg, { metaKey: true, pointerId:1,clientX:200,clientY:180})
 fireEvent.pointerUp(svg,{pointerId:1})
 expect(svg.getAttribute('viewBox')).not.toBe(before)
})
// Geometry ruling: disclosure does not repack siblings. The old less-than assertion
// passing was the defect: hiding content moved unrelated document anchors.
it('collapsing groups preserves sibling and saved child anchors',()=>{
 const options={layoutWidth:1400},saved=emptyLayout()
 const before=arrangeHome(homeMapModel([],agents,[],options),saved)
 const after=arrangeHome(homeMapModel([],agents,[],{...options,collapsedGroups:['a::Backend','a::Docs']}),saved)
 const b=before.groups.find(g=>g.key==='a::Frontend')!,a=after.groups.find(g=>g.key==='a::Frontend')!
 expect(a.x).toBe(b.x);expect(a.y).toBe(b.y)
 const dy=a.y-b.y
 expect(after.nodes.filter(n=>n.agent?.group==='Frontend').map(n=>[n.id,n.x,n.y-dy])).toEqual(before.nodes.filter(n=>n.agent?.group==='Frontend').map(n=>[n.id,n.x,n.y]))
 const reopened=arrangeHome(homeMapModel([],agents,[],options),saved)
 expect(reopened.nodes.map(n=>[n.id,n.x,n.y])).toEqual(before.nodes.map(n=>[n.id,n.x,n.y]))
})
it('routes hidden-agent messages to collapsed group containers and retains real record endpoints',()=>{
 const receipt:any={id:'message',source:agents[0],target:agents[4],kind:'message',status:'delivered',text:'Recorded report',at:Date.now(),updatedAt:Date.now(),truncated:false}
 const model=homeMapModel([],agents,[receipt],{collapsedGroups:['a::Backend','a::Frontend']})
 expect(model.nodes.filter(n=>n.kind==='group' as any)).toHaveLength(2)
 expect(model.links.filter(l=>l.kind==='message')).toHaveLength(1)
 expect(model.links.find(l=>l.kind==='message')!.connection!.items[0]).toBe(receipt)
})
it('preserves manual unrelated anchors and exact hidden child positions across collapse, persistence and polling',()=>{
 const saved=emptyLayout(),before=arrangeHome(homeMapModel([],agents,[],{}),saved)
 const worker=before.nodes.find(n=>n.agent?.paneId==='pane4')!
 const key=nodeLayoutKey(worker),manual=moveLayout(saved,key,{x:650,y:100}) // 141: not above its own header
 const snapshot=JSON.stringify(Object.fromEntries(Object.entries(manual.positions).map(([key,{projection,...p}])=>[key,p])))
 // GAPS 23: the collapsed groups free their bands, so the worker's group closes up and takes the dropped card with it —
 // its place inside the group is kept exactly.
 const closed=arrangeHome(homeMapModel([],agents,[],{collapsedGroups:['a::Backend','a::Docs']}),manual)
 const groupDy=(m:typeof closed)=>m.groups.find(g=>g.key==='a::Frontend')!.y-before.groups.find(g=>g.key==='a::Frontend')!.y
 expect(closed.nodes.find(n=>n.id===worker.id)).toMatchObject({x:worker.x+650,y:worker.y+100+groupDy(closed)})
 expect(JSON.stringify(Object.fromEntries(Object.entries(manual.positions).map(([key,{projection,...p}])=>[key,p])))).toBe(snapshot)
 const restored=readLayout(JSON.stringify(manual))
 const polled=arrangeHome(homeMapModel([],agents.map(a=>({...a,sessionId:'resumed',state:'idle'})),[],{collapsedGroups:['a::Backend','a::Docs'],expandedGroups:['a::Frontend']}),restored)
 expect(polled.nodes.find(n=>n.id===worker.id)).toMatchObject({x:worker.x+650,y:worker.y+100+groupDy(polled)})
 const opened=arrangeHome(homeMapModel([],agents,[],{}),restored)
 // founder.140: the dropped card and its group stay; a neighbouring group it now overlaps makes way downward, rigidly.
 const shift=new Map<string,number>()
 for(const n of opened.nodes.filter(n=>n.id!==worker.id)){const b=before.nodes.find(v=>v.id===n.id)!,g=n.agent?.group??'';expect(n.x,n.id).toBe(b.x);expect(n.y-b.y,n.id).toBeGreaterThanOrEqual(0);if(shift.has(g))expect(n.y-b.y,n.id).toBe(shift.get(g));shift.set(g,n.y-b.y)}
 expect(shift.get(worker.agent!.group!)??0).toBe(0)
})
it('aggregates only matching directed container endpoints and preserves each original record',()=>{
 const receipt=(id:string,from:number,to:number):any=>({id,source:agents[from],target:agents[to],kind:'message',status:'delivered',text:id,at:Date.now(),updatedAt:Date.now(),truncated:false})
 const records=[receipt('out1',0,4),receipt('out2',1,5),receipt('in',4,0)]
 const model=homeMapModel([],agents,records,{collapsedGroups:['a::Backend','a::Frontend']})
 const messages=model.links.filter(l=>l.kind==='message')
 expect(messages).toHaveLength(2)
 expect(messages.flatMap(l=>l.connections!.flatMap(c=>c.items)).map(r=>r.id).sort()).toEqual(['in','out1','out2'])
 expect(messages[0].from).toBe(messages[1].to);expect(messages[0].to).toBe(messages[1].from)
 expect(messages.every(l=>model.nodes.some(n=>n.id===l.from)&&model.nodes.some(n=>n.id===l.to))).toBe(true)
 for (const l of messages) expect(routeOutside(contentBox(model.nodes.find(n=>n.id===l.from)!),contentBox(model.nodes.find(n=>n.id===l.to)!),model.nodes.map(contentBox))).toBeDefined()
})
it('drags a projected collapsed container from its visible anchor, restores children, and writes only at completion',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)
 localStorage.setItem('home-collapsed-groups',JSON.stringify(['a::Backend','a::Docs']))
 const props={runs:[],agents,receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
 const r=render(<HomeActivityMap {...props}/>),svg=screen.getByLabelText('Workspace activity map')
 const target=screen.getByRole('button',{name:/^Collapsed Docs/}),foreign=target.closest('foreignObject')!,before=Number(foreign.getAttribute('y')),zoom=900/Number(svg.getAttribute('viewBox')!.split(' ')[2])
 const writes=vi.spyOn(localStorage,'setItem')
 fireEvent.pointerDown(target,{pointerId:1,clientX:100,clientY:100,button:0})
 for(let i=1;i<=20;i++)fireEvent.pointerMove(svg, { metaKey: true, pointerId:1,clientX:100+i*2,clientY:100+i*3})
 expect(writes).not.toHaveBeenCalled();expect(Number(foreign.getAttribute('y'))+(parseFloat(((foreign as unknown as SVGElement).style.translate||'0px 0px').split(' ')[1])||0)).toBeCloseTo(before+60/zoom)
 fireEvent.pointerUp(svg,{pointerId:1});fireEvent.click(target)
 expect(writes).toHaveBeenCalledTimes(1);expect(props.onInspect).not.toHaveBeenCalled();expect(props.onAgent).not.toHaveBeenCalled()
 const placed=foreign.getAttribute('y'),camera=svg.getAttribute('viewBox')
 r.unmount();render(<HomeActivityMap {...props}/>)
 expect(screen.getByRole('button',{name:/^Collapsed Docs/}).closest('foreignObject')).toHaveAttribute('y',placed)
 expect(screen.getByLabelText('Workspace activity map')).toHaveAttribute('viewBox',camera)
 fireEvent.click(screen.getByRole('button',{name:'Expand Docs'}))
 expect(screen.getByRole('button',{name:'Worker 2 · Idle'})).toBeInTheDocument()
})
it.each([true, false])('compact containers yield locally to manual content (tagged: %s) without rewriting its anchor',tagged=>{
 const saved=emptyLayout(),full=arrangeHome(homeMapModel([],agents,[],{}),saved),raw=homeMapModel([],agents,[],{collapsedGroups:['a::Backend','a::Docs']})
 const container=arrangeHome(raw,saved).nodes.find(n=>n.kind==='group')!,worker=full.nodes.find(n=>n.agent?.paneId==='pane4')!
 const placed=moveLayout(saved,nodeLayoutKey(worker),{x:container.x+150-worker.x,y:container.y-worker.y})
 if (!tagged) delete placed.positions[nodeLayoutKey(worker)].manual
 const model=arrangeHome(raw,placed),fixed=model.nodes.find(n=>n.id===worker.id)!,moved=model.nodes.find(n=>n.id===container.id)!
 // 141: a card dropped onto another group's header can't sit above its own header; it lands under it, clear of the
 // collapsed container, and its saved anchor is not rewritten.
 const own=model.groups.find(g=>g.kind==='group'&&g.key===`a::${worker.agent!.group}`)!
 expect(fixed.x).toBe(container.x+150);expect(contentBox(fixed).top).toBeGreaterThanOrEqual(own.y+36-4)
 const a=contentBox(fixed),b=contentBox(moved);expect(Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)&&Math.min(a.right,b.right)>Math.max(a.left,b.left)).toBe(false)
})
it('keeps legacy default anchors and ambiguous legacy manual positions in place when groups collapse (F4)',()=>{
 const saved=emptyLayout(),before=arrangeHome(homeMapModel([],agents,[],{}),saved)
 for(const entry of Object.values(saved.positions))delete entry.manual
 // A legacy entry (no manual flag) counts as placed by the human: its band is never closed (GAPS 23), so the group
 // is drawn exactly at its saved anchor when its siblings collapse.
 const closed=arrangeHome(homeMapModel([],agents,[],{collapsedGroups:['a::Backend','a::Docs']}),saved)
 expect(closed.groups.find(g=>g.key==='a::Frontend')!.y).toBe(saved.positions['header:["group","a::Frontend"]'].y)
 void before
 const worker=before.nodes.find(n=>n.agent?.paneId==='pane4')!,entry=saved.positions[nodeLayoutKey(worker)];entry.x+=77;entry.y+=33
 const again=arrangeHome(homeMapModel([],agents,[],{collapsedGroups:['a::Backend','a::Docs']}),saved)
 expect(again.nodes.find(n=>n.id===worker.id)).toMatchObject({x:entry.x,y:entry.y})
})
