import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
import {homeSelection} from './home-selection'
import {headerLayoutKey,nodeLayoutKey} from './home-layout'
import {homeMapModel} from './home-map-model'
import {homeContainers} from './home-containers'
const agents=[{paneId:'a',sessionId:'s-a',title:'Alpha',state:'working',projectId:'p',projectName:'Project',group:'Backend'},{paneId:'b',sessionId:'s-b',title:'Beta',state:'working',projectId:'q',projectName:'Other',group:'Frontend'}]
const runs=[{runId:'r',graph:'Feature',domainId:'p',root:'/p',nodes:{work:{state:'running',paneId:'w',liveAgentState:'working'}},edges:{},verifies:{}}] as never
const props={agents,runs,receipts:[],query:'',now:Date.now(),onAgent:vi.fn(),onRun:vi.fn()}
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
it('frames mixed stable keys once each and excludes invisible stale selection',()=>{
 const m=homeMapModel(runs,agents,[],{now:Date.now()}),c=homeContainers(m,undefined),keys=new Set([...m.nodes.map(nodeLayoutKey),...c.map(c=>c.key),'stale'])
 const s=homeSelection(m,c,keys);expect(s.keys.has('stale')).toBe(false);expect(s.keys.size).toBe(keys.size-1)
 expect(new Set(s.frames.map(f=>f.kind))).toEqual(new Set(['project','group','agent'])) // runs and nodes are not map objects (Addendum 12)
 expect(new Set(s.frames.map(f=>f.key)).size).toBe(s.frames.length)
 // §11c r2: no fallback ring on the inspected card — the rings are exactly the map selection.
 expect(homeSelection(m,c,new Set(),m.nodes[0].id).keys).toEqual(new Set())
})
it.each([.4,1,2])('keeps agent and container rings visible without camera/layout writes at zoom %s',zoom=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 localStorage.setItem('hw.home.layout.v1',JSON.stringify({version:1,positions:{},viewport:{x:0,y:0,zoom}}))
 render(<HomeActivityMap {...props}/>);const svg=screen.getByLabelText('Workspace activity map'),camera=svg.getAttribute('viewBox'),writes=vi.spyOn(localStorage,'setItem')
 const chip=()=>document.querySelector('.home-scope-chip')!.textContent
 fireEvent.click(screen.getByRole('button',{name:'Alpha · Working'}));expect(chip()).toContain('Alpha');expect(chip()).toContain('(selected)');expect(svg.querySelector('[data-selection-kind="agent"] .home-selection-ring')).toBeTruthy();expect(svg.querySelectorAll('[data-selection-dim="true"]').length).toBeGreaterThan(0)
 fireEvent.click(screen.getByRole('button',{name:'Beta · Working'}),{shiftKey:true});expect(chip()).toContain('2 selected');expect(svg.querySelectorAll('[data-selection-kind="agent"] .home-selection-ring')).toHaveLength(2)
 fireEvent.click(screen.getByRole('button',{name:'Select project Project'}));expect(chip()).toContain('Project');expect(chip()).toContain('(selected)');expect(svg.querySelector(`[data-selection-key='${headerLayoutKey('project','p')}'] .home-selection-ring`)).toBeTruthy()
 expect(svg.getAttribute('viewBox')).toBe(camera);expect(writes.mock.calls.filter(([k])=>k==='hw.home.layout.v1')).toHaveLength(0)
})

it('moves the ring on external and keyboard selection; Escape clears only the highlight',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const r=render(<HomeActivityMap {...props} selectedPaneId="a"/>),svg=screen.getByLabelText('Workspace activity map')
 const selectedKeys=()=>[...svg.querySelectorAll('[data-selection-key]')].map(e=>e.getAttribute('data-selection-key'))
 fireEvent.click(screen.getByRole('button',{name:'Alpha · Working'}));r.rerender(<HomeActivityMap {...props} selectedPaneId="b"/>);
 expect(selectedKeys()).toEqual(['node:["pane","b"]'])
 fireEvent.keyDown(screen.getByRole('button',{name:'Alpha · Working'}),{key:'Enter'});expect(selectedKeys()).toEqual(['node:["pane","a"]'])
 fireEvent.keyDown(svg,{key:'Escape'});expect(svg.querySelector('.home-selection-ring')).toBeNull();expect(screen.queryByText('1 selected')).toBeNull()
})

it.each(['click','keyboard'])('clears card rings and count when a relationship is selected by %s',method=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const receipts:any=Array.from({length:3},(_,i)=>({id:`m${i}`,kind:'message',source:agents[0],target:agents[1],status:'delivered',text:'Recorded',at:props.now-i,updatedAt:props.now-i}))
 render(<HomeActivityMap {...props} receipts={receipts}/>);const svg=screen.getByLabelText('Workspace activity map')
 const chip=()=>document.querySelector('.home-scope-chip')!.textContent
 fireEvent.click(screen.getByRole('button',{name:'Alpha · Working'}));expect(chip()).toContain('(selected)')
 const link=svg.querySelector('.home-map-link')!;expect(link).toBeTruthy()
 if(method==='click')fireEvent.click(link);else fireEvent.keyDown(link,{key:'Enter'})
 expect(svg.querySelector('.home-selection-ring')).toBeNull();expect(chip()).not.toContain('selected');expect(svg.querySelector('[data-selection-dim="true"]')).toBeNull()
})
