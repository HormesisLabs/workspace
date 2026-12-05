import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
import {useHomeDetailSlot} from '../lib/home-detail-slot'
import {contentBox,inlineSelectionModel} from './home-traffic'

// 317 r2: a selected card's actions open from its "···" pill (an overlay; selecting never adds a row). Idempotent.
const openActions = () => { const b = screen.queryAllByRole('button', { name: /^Actions for / }).find(x => x.getAttribute('aria-expanded') !== 'true'); if (b) fireEvent.click(b) }
const lead={paneId:'lead',sessionId:'l',title:'Lead',group:'Lead',projectId:'p',state:'working'}
const worker={paneId:'worker',sessionId:'w',title:'Worker',group:'Team',projectId:'p',state:'working',activity:{availability:'available',latest:{provider:'codex',toolName:'exec',status:'started',observedAt:1,summary:'raw_transport()'},active:[]}}
const props={runs:[],agents:[lead,worker] as any,receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
const dimensions=(node:HTMLElement)=>{const r=node.querySelector('.home-map-halo')!;return ['x','y','width','height'].map(a=>Number(r.getAttribute(a)))}
afterEach(()=>{cleanup();localStorage.clear();useHomeDetailSlot.setState({element:null});vi.restoreAllMocks();vi.unstubAllGlobals()})
it('A gives bare leads three compact rows and retains stable unchipped worker slots',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 localStorage.setItem('home-pinned-agents',JSON.stringify(['lead','worker']))
 const r=render(<HomeActivityMap {...props}/>),a=dimensions(screen.getByRole('button',{name:'Lead · Working'})),b=dimensions(screen.getByRole('button',{name:'Worker · Working'}))
 expect(a[2]).toBeGreaterThan(b[2]);expect(a[3]).toBe(84);expect(b[3]).toBe(88)
 for(const state of ['working','awaiting','blocked','idle','unknown']){
  r.rerender(<HomeActivityMap {...props} agents={[{...lead,state},{...worker,state}] as any}/>)
  expect(dimensions(document.querySelector('[data-layout-key][aria-label^="Lead ·"]')!)).toEqual(a)
  const current = dimensions(document.querySelector('[data-layout-key][aria-label^="Worker ·"]')!)
  expect(current.slice(0, 3)).toEqual(b.slice(0, 3))
  expect(current[3]).toBe(88) // Unchipped worker keeps its masonry slot across state changes.
 }
})
it('selected evidence stays inside its anchored card; no summary is mounted in the dock or reserved beside the graph',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
 const r=render(<HomeActivityMap {...props}/>),node=screen.getByRole('button',{name:'Worker · Working'}),before=dimensions(node),svg=screen.getByLabelText('Workspace activity map'),camera=svg.getAttribute('viewBox')
 const writes=vi.spyOn(localStorage,'setItem');fireEvent.click(node)
 const after=dimensions(node);expect(after.slice(0,3)).toEqual(before.slice(0,3));expect(after[3]).toBe(before[3])
 const summary=(openActions(), screen.getByLabelText('Selected agent'));expect(node.contains(summary)).toBe(true);expect(summary).not.toHaveTextContent('exec');expect(screen.queryByText(/current task not recorded/i)).toBeNull();expect(summary).not.toHaveTextContent('raw_transport')
 expect(slot.childElementCount).toBe(0);expect(document.querySelector('.home-inspector-rail')).toBeNull();expect(svg.getAttribute('viewBox')).toBe(camera);expect(writes).not.toHaveBeenCalled();fireEvent.wheel(summary,{deltaY:100});expect(svg.getAttribute('viewBox')).toBe(camera)
 r.rerender(<HomeActivityMap {...props} agents={[lead,{...worker,state:'idle'}] as any}/>);expect(dimensions(node)).toEqual(after)
 slot.remove()
})
it('selection uses free space only and leaves dense neighbors and anchors untouched',()=>{
 const a:any={id:'a',kind:'agent',x:200,y:200},b:any={id:'b',kind:'agent',x:200,y:300},model={nodes:[a,b],groups:[]}
 const snapshot=JSON.stringify(model),result=inlineSelectionModel(model,'a')
 expect(result.nodes[0].x).toBe(a.x);expect(result.nodes[0].y).toBe(a.y)
 expect(contentBox(result.nodes[0]).bottom).toBeLessThanOrEqual(contentBox(b).top-8)
 expect(result.nodes[1]).toMatchObject(b);expect(inlineSelectionModel(model)).toEqual(result);expect(inlineSelectionModel(model,'b')).toEqual(result);expect(JSON.stringify(model)).toBe(snapshot)
})
// 477: Find no longer sets opacity=".2" on a tile (home-layout.css's `opacity: 1` on every unmuted card beat the attribute, so
// nothing ever dimmed): the non-matches step back as ONE group (`.home-cards-rest`, blurred and faded while a query stands) and
// the matches lift in their own (`.home-cards-found`). The computed opacity and blur are measured in Chromium under the app's
// CSS (find-on-map.477.map.test.tsx); here, which tile is where, and that no tile's geometry changes.
it('dims nonmatching agent tiles for search and restores them without changing geometry',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const tile=(name:string)=>screen.getByRole('button',{name})
 const r=render(<HomeActivityMap {...props}/>),before=dimensions(tile('Worker · Working'))
 r.rerender(<HomeActivityMap {...props} query="Lead"/>)
 expect(tile('Worker · Working')).toHaveAttribute('data-find','dim');expect(tile('Worker · Working').closest('.home-cards-rest')).not.toBeNull()
 expect(tile('Lead · Working')).toHaveAttribute('data-find','match');expect(tile('Lead · Working').closest('.home-cards-found')).not.toBeNull()
 expect(dimensions(tile('Worker · Working'))).toEqual(before)
 r.rerender(<HomeActivityMap {...props} query="wOrKeR"/>);expect(tile('Worker · Working')).toHaveAttribute('data-find','match')
 r.rerender(<HomeActivityMap {...props} query=""/>);expect(tile('Worker · Working')).not.toHaveAttribute('data-find');expect(document.querySelector('svg[data-finding]')).toBeNull();expect(document.querySelector('.home-cards-found')).toBeNull()
 expect(dimensions(tile('Worker · Working'))).toEqual(before)
})
it('keeps unconfirmed legacy waiting out of the card and leaves the inline disclosure visible',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const receipts:any=[{id:'delegation',at:10,updatedAt:10,kind:'delegation',status:'delivered',text:'Review the report',truncated:false,source:{paneId:'lead',sessionId:'l',title:'Lead'},target:{paneId:'worker',sessionId:'w',title:'Worker'}}]
 render(<HomeActivityMap {...props} agents={[lead,{...worker,state:'awaiting'}] as any} receipts={receipts}/>);fireEvent.click(screen.getByRole('button',{name:/^Worker ·/}))
 const summary=(openActions(), screen.getByLabelText('Selected agent'));expect(summary).not.toHaveTextContent('Waiting for lead');expect(summary.querySelectorAll('p')).toHaveLength(0);expect(summary.querySelector('button')).toHaveTextContent('Activity')
})
