/** 335 r6 (the agent, R5-F3 and R5-F4, her probes): the persisted Home model. F3: a sleeping pair keeps the partner its leaf
 *  records (`spawnedByPaneId`), with no receipt. F4: a main lead the human archived by hand leaves the map with no tier stamp. */
import {expect,it} from 'vitest'
import {asleepAgents} from './readiness'
import {foldAsleep} from './fold-rule'
import {placePairs} from './lead-placement'
import {homeMapModel,type HomeAgent} from '../home-map-model'
import type {TerminalTab} from '../../stores/terminalStore'
const now=1_800_000_000_000
const lead:HomeAgent={paneId:'lead',sessionId:'s-lead',tabId:'t-lead',title:'Main',projectId:'p',projectName:'Project',group:'Lead',state:'idle',agentIdentity:{name:'Main',role:'Lead',source:'user'}}
const tab=(id:string,role:string,extra:Record<string,unknown>):TerminalTab=>({id:'t-'+id,title:id,cwd:'/p',domainId:'p',group:'Lead',tree:{kind:'leaf',id,sessionId:'s-'+id,paneKind:role==='Lead'?'claude':'codex',agentIdentity:{name:id,role,source:'user'},archived:{at:now-1000,reason:'idle'},...extra}} as TerminalTab)
const facts={now,windowMs:3600000,open:new Set<string>(),showGroup:()=>false}
it('335 independent: persisted spawner survives sleep into pair placement and icon facts',()=>{
 const pairTab=tab('pair','Codex pair',{spawnedByPaneId:'lead'})
 const pair=asleepAgents([pairTab],()=> 'Project')[0]
 expect(pair.asleep).toBe(true)
 const placed=placePairs([lead,pair])
 // Control: the known spawner is enough when passed through explicitly.
 expect(placePairs([lead,{...pair,spawnedBy:'lead'}]).partner.get('pair')?.paneId).toBe('lead')
 const shown=foldAsleep(placed.agents,{...facts,showGroup:()=>true}).shown
 const node=homeMapModel([],shown,[]).nodes.find(n=>n.agent?.paneId==='pair')
 expect(node?.pairedWith?.paneId).toBe('lead')
 expect(node?.agent?.group).toBe('Lead')
 expect(node?.lead).toBeUndefined()
})
it('335 independent: manual archive of main lead hides it without an invented tier stamp',()=>{
 // 514: main's main-lead pick comes from archiveTierStore, not the leaf.
 const manual=asleepAgents([tab('main','Lead',{archived:{at:now-1000,reason:'manual'}})],()=>null,{tierAt:{},mainLead:{main:true}})[0]
 expect(manual).toMatchObject({mainLead:true,archivedByHand:true,asleepLead:true})
 expect(manual.archivedTier).toBeUndefined() // archiveLeaf writes only at/reason.
 const auto={...manual,archivedByHand:undefined}
 expect(foldAsleep([auto],facts).shown.map(a=>a.paneId)).toEqual(['main'])
 expect(foldAsleep([manual],facts).shown).toEqual([])
})
