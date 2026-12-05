import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeActivityMap } from './HomeActivityMap'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
const agents: HomeAgent[] = [['A','Backend'],['B','Backend'],['C','Frontend']].map(([t,group],i)=>({paneId:`p${i}`,tabId:`t${i}`,sessionId:`s${i}`,title:t,group,projectId:'a',state:group==='Frontend'?'working':'idle'}) as HomeAgent) // hr-live-2 §6: collapsed Backend's members are idle so the group stays a collapsed card
const rec=(id:string,f:number,t:number):any=>({id,source:agents[f],target:agents[t],kind:'message',status:'delivered',text:id,at:Date.now()-1000+Number(id.slice(-1)),updatedAt:Date.now(),truncated:false})
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();useHomeDetailSlot.setState({element:null})})
const env=()=>{vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null)}
// Addendum 12: runs are not map cards, so the P1 subject is the run's badge host (an agent tile) and a collapsed container.
it.each([undefined,'shell-pane-not-an-agent'])('P1 badge-host tile and container selection survive while external selectedPaneId=%s is absent', sel=>{
  env()
  const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
  localStorage.setItem('home-collapsed-groups',JSON.stringify(['a::Backend']))
  const run:any={runId:'r1',graph:'Run one',root:'/a',domainId:'a',startedAt:Date.now()-1000,activityCheckedAt:Date.now(),launchedBy:{sessionId:'s2',paneId:'p2',title:'C'},nodes:{work:{paneId:'rp',state:'running',liveAgentState:'working',attempts:1}},edges:{},verifies:{}}
  render(<HomeActivityMap runs={[run]} agents={agents} receipts={[]} query="" selectedPaneId={sel} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  expect(document.querySelector('.home-run-card')).toBeNull()
  const host=screen.getByRole('button',{name:'C · Working'})
  expect(host.querySelector('.home-run-badge')).toBeTruthy()
  fireEvent.click(host)
  const hostPressed=host.getAttribute('aria-pressed')
  const container=document.querySelector('.home-collapsed-group') as HTMLElement
  fireEvent.click(container)
  const groupPressed=(document.querySelector('.home-collapsed-group') as HTMLElement).getAttribute('aria-pressed')
  expect([hostPressed,groupPressed]).toEqual(['true','true'])
})
it('P2 aggregated container link: dock thread direction for two distinct hidden senders', ()=>{
  env()
  const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
  localStorage.setItem('home-collapsed-groups',JSON.stringify(['a::Backend']))
  const receipts=[rec('m1',0,2),rec('m2',1,2)]
  const model=homeMapModel([],agents,receipts,{collapsedGroups:['a::Backend']})
  const msgs=model.links.filter(l=>l.kind==='message');console.log('P2 links',msgs.map(l=>[l.from,l.to,l.count]))
  render(<HomeActivityMap runs={[]} agents={agents} receipts={receipts} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  fireEvent.click(document.querySelector('.home-collapsed-group')!)
  console.log('P2 buttons',screen.getAllByRole('button').map(b=>b.getAttribute('aria-label')).filter(Boolean).filter(x=>/→/.test(x!)))
  const link=screen.getAllByRole('button').find(b=>/Backend — C/.test(b.getAttribute('aria-label')??''))!
  fireEvent.click(link); fireEvent.click(screen.getByRole('button',{name:/^Details/}))
  const items=[...slot.querySelectorAll('.home-thread li')].map(li=>[li.querySelector('p')!.textContent!.split('·')[1]?.trim(),li.getAttribute('data-direction')])
  console.log('P2 thread',JSON.stringify(items))
  expect(items.every(([,d])=>d==='out')).toBe(true)
})
// Addendum 12: a subgraph worker is an agent tile in its group, so external selection lands on that tile (no run-card ancestor).
it('P3 external selection of a subgraph worker selects its tile; map clicks are not locked, camera and subgraph state unchanged', ()=>{
  env()
  const slot=document.createElement('div');document.body.appendChild(slot);useHomeDetailSlot.setState({element:slot})
  const now=Date.now()
  const lead={sessionId:'sl',paneId:'lead',title:'Lead',projectId:'a',group:'Lead',state:'working'}
  const parent:any={runId:'parent',graph:'Parent run',root:'/a',domainId:'a',startedAt:now-1000,activityCheckedAt:now,launchedBy:{sessionId:'sl',paneId:'lead',title:'Lead'},nodes:{work:{paneId:'pw',state:'running',liveAgentState:'working',attempts:1}},edges:{},verifies:{}}
  const child:any={runId:'child',graph:'Child run',root:'/a',domainId:'a',startedAt:now-1000,parentRunId:'parent',parentNodeId:'work',activityCheckedAt:now,nodes:{impl:{paneId:'cw',state:'running',liveAgentState:'working',attempts:1}},edges:{},verifies:{}}
  const other:any={runId:'other',graph:'Other run',root:'/a',domainId:'a',startedAt:now-1000,activityCheckedAt:now,launchedBy:{sessionId:'sl',paneId:'lead',title:'Lead'},nodes:{w:{paneId:'ow',state:'running',liveAgentState:'working',attempts:1}},edges:{},verifies:{}}
  const worker=(paneId:string,title:string)=>({sessionId:`s-${paneId}`,paneId,title,projectId:'a',group:'Workers',state:'working'})
  localStorage.setItem('home-collapsed-subgraphs',JSON.stringify(['parent']))
  const props={runs:[parent,child,other],agents:[lead,worker('pw','Parent worker'),worker('cw','Child worker'),worker('ow','Other worker')] as HomeAgent[],receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
  const r=render(<HomeActivityMap {...props} />)
  const svg=screen.getByLabelText('Workspace activity map');const camera=svg.getAttribute('viewBox')
  expect(document.querySelectorAll('.home-run-card')).toHaveLength(0)
  r.rerender(<HomeActivityMap {...props} selectedPaneId="cw" />)
  expect(screen.getByRole('button',{name:/^Child worker · /})).toHaveAttribute('aria-pressed','true')
  expect(svg.getAttribute('viewBox')).toBe(camera)
  expect(localStorage.getItem('home-collapsed-subgraphs')).toBe('["parent"]')
  fireEvent.click(screen.getByRole('button',{name:/^Other worker · /}))
  expect(screen.getByRole('button',{name:/^Other worker · /})).toHaveAttribute('aria-pressed','true')
  r.rerender(<HomeActivityMap {...props} selectedPaneId="cw" now={now+5000} />)
  expect(screen.getByRole('button',{name:/^Other worker · /})).toHaveAttribute('aria-pressed','true')
  expect(svg.getAttribute('viewBox')).toBe(camera)
  expect(props.onInspect.mock.calls.map(([a]:any)=>a.paneId)).toEqual(['ow'])
})

it('an explicit map choice supersedes an absent-pane request even if that pane later arrives',()=>{
 env();const props={runs:[],agents,receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
 const r=render(<HomeActivityMap {...props} selectedPaneId="late" />)
 fireEvent.click(screen.getByRole('button',{name:'C · Working'}))
 r.rerender(<HomeActivityMap {...props} selectedPaneId="late" agents={[...agents,{paneId:'late',sessionId:'remapped',title:'Late',state:'working',projectId:'a'}]}/>)
 expect(screen.getByRole('button',{name:'C · Working'})).toHaveAttribute('aria-pressed','true')
 expect(screen.getByRole('button',{name:'Late · Working'})).toHaveAttribute('aria-pressed','false')
})
// Addendum 12 + hidden idle removed: there is no run cap, every run worker is a tile in its group.
it('a selected run worker among eight active runs is its own tile; a map click is not locked and adds no geometry',()=>{
 env();const now=Date.now(),runs=Array.from({length:8},(_,i)=>({runId:`r${i}`,graph:`Run ${i}`,root:'/a',domainId:'a',startedAt:now-1000,activityCheckedAt:now,nodes:{w:{paneId:`worker${i}`,state:'running',liveAgentState:'working',attempts:0}},edges:{},verifies:{}}))
 const workers=runs.map((_,i)=>({sessionId:`s${i}`,paneId:`worker${i}`,title:`Worker ${i}`,projectId:'a',group:'Workers',state:'working'})) as HomeAgent[]
 const props={runs,agents:workers,receipts:[],query:'',now,onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
 const r=render(<HomeActivityMap {...props} selectedPaneId="worker7" />)
 const camera=screen.getByLabelText('Workspace activity map').getAttribute('viewBox')
 expect(document.querySelectorAll('.home-run-card')).toHaveLength(0)
 expect(screen.getByRole('button',{name:/^Worker 7 · /})).toHaveAttribute('aria-pressed','true')
 const tiles=document.querySelectorAll('.home-agent-tile').length
 const tile=screen.getByRole('button',{name:/^Worker 0 · /});fireEvent.click(tile)
 r.rerender(<HomeActivityMap {...props} selectedPaneId="worker7" now={now+5000} />)
 expect(screen.getByRole('button',{name:/^Worker 0 · /})).toHaveAttribute('aria-pressed','true');expect(document.querySelectorAll('.home-agent-tile')).toHaveLength(tiles)
 expect(tiles).toBe(8)
 expect(screen.getByLabelText('Workspace activity map')).toHaveAttribute('viewBox',camera)
})
