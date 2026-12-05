import {render,screen,act} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {useAgentPaneRows,__resetAgentPaneStates} from '../stores/agentPaneStates'
function Probe(){const rows=useAgentPaneRows();return <output>{rows[0]?.state}</output>}
it('STATUS delayed older packed reply cannot overwrite a newer native blocker',async()=>{
 __resetAgentPaneStates();vi.useFakeTimers()
 const {packAgentPanes}=await import('../../shared/agent-panes-wire')
 const row={sessionId:'pty',paneId:'pane',tabId:'tab',state:'working',projectId:null,projectName:null,title:'Status probe'}
 let old!:(reply:any)=>void
 const poll=vi.fn().mockImplementationOnce(()=>new Promise(r=>{old=r})).mockResolvedValue(packAgentPanes<any>([{...row,state:'blocked'}]))
 const original=window.workspace.agentPanesPoll
 Object.assign(window.workspace,{agentPanesPoll:poll})
 const view=render(<Probe/> )
 try{
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000)})
  expect(screen.getByRole('status')).toHaveTextContent('blocked')
  await act(async()=>{old(packAgentPanes<any>([row]));await Promise.resolve()})
  expect(screen.getByRole('status')).toHaveTextContent('blocked')
 }finally{view.unmount();window.workspace.agentPanesPoll=original;vi.useRealTimers();__resetAgentPaneStates()}
})

import {activityCounts} from './home-overview-model'
import {activitySentence} from './home/home-copy'
it('STATUS blocked and awaiting panes cannot inflate a working group count',()=>{
 const counts=activityCounts([{state:'blocked'},{state:'awaiting'},{state:'working'},{state:'starting'}])
 expect(counts.active).toBe(1)
 expect(activitySentence(counts)).toBe('1 working, 1 starting, 2 waiting') // 416: starting is its own count
})

import {countsFromRows} from '../components/shared/StatusBar'
it('STATUS unconfirmed and exited panes are not counted as idle',()=>{
 const result=countsFromRows(['starting','unknown','gone','idle'].map(state=>({sessionId:state,state})) as any)
 expect(result.idle).toBe(1)
 expect(result.running).toBe(0)
})

import {AgentInteractions} from './AgentInteractions'
it('STATUS Home and statusbar consume the same current packed rows',async()=>{
 __resetAgentPaneStates()
 const original=window.workspace
 const row={sessionId:'pty',paneId:'pane',tabId:'tab',state:'blocked',projectId:null,projectName:null,title:'Status probe',group:'Backend'}
 const {packAgentPanes}=await import('../../shared/agent-panes-wire')
 Object.assign(window,{workspace:{...original,agentPanesPoll:vi.fn().mockResolvedValue(packAgentPanes<any>([row])),agentPanes:vi.fn().mockResolvedValue([{...row,state:'working'}]),agentInteractions:vi.fn().mockResolvedValue([]),graph:{status:vi.fn().mockResolvedValue({runs:[]})}}})
 const view=render(<><AgentInteractions tabId="home" paneId="home" visible state={{}}/><Probe/></>)
 // 416: "Needs you" only with a Needs-you row; the blocked state here has none, so the card waits quietly.
 try {await screen.findByRole('button',{name:/^Status probe · Waiting/});expect(screen.getByRole('status')).toHaveTextContent('blocked')}
 finally{view.unmount();Object.assign(window,{workspace:original});__resetAgentPaneStates()}
})

it('STATUS shared cache publishes identity-only updates for the canonical pane',async()=>{
 __resetAgentPaneStates();vi.useFakeTimers()
 const {packAgentPanes}=await import('../../shared/agent-panes-wire')
 const original=window.workspace
 const row={sessionId:'pty',paneId:'pane',tabId:'tab',state:'idle',title:'unchanged',displayName:'Before',agentIdentity:{name:'Before',role:'Worker'},group:'Before'}
 const poll=vi.fn().mockResolvedValueOnce(packAgentPanes<any>([row])).mockResolvedValue(packAgentPanes<any>([{...row,displayName:'After',agentIdentity:{name:'After',role:'Reviewer'},group:'After'}]))
 Object.assign(window,{workspace:{...original,agentPanesPoll:poll}})
 function Identity(){const [r]=useAgentPaneRows();return <output>{JSON.stringify(r)}</output>}
 const view=render(<Identity/> )
 try{await act(async()=>{await vi.advanceTimersByTimeAsync(2000)});expect(screen.getByRole('status')).toHaveTextContent('Reviewer')}
 finally{view.unmount();Object.assign(window,{workspace:original});vi.useRealTimers();__resetAgentPaneStates()}
})
