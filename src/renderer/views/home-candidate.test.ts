import { expect, it } from 'vitest'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { arrangeHome, emptyLayout, marqueeHits, moveLayoutMany, nodeLayoutKey, readLayout } from './home-layout'
import { waitingFlow } from './home-waiting-flow'
import { contentBox, crosses, routeOutside, projectTraffic } from './home-traffic'
import { runPresentation } from './home-run-presentation'
import type { GraphRunView } from './graph-model'
import type { AgentInteraction } from '../../shared/agent-interactions'
const now = 100000
const agent = (id: string, projectId = 'a', group = 'Peers'): HomeAgent => ({ paneId: id, sessionId: `pty-${id}`, title: id, projectId, projectName: projectId, group, state: 'working' })
const run = (id: string, lead = 'lead'): GraphRunView => ({ runId: id, graph: id, root: '/a', domainId: 'a', activityCheckedAt: now, launchedBy: { paneId: lead, sessionId: 'pty', title: 'Recorded lead' }, nodes: { work: { paneId: `${id}-worker`, state: 'running', liveAgentState: 'working', attempts: 1 }, review: { state: 'pending', attempts: 0 } }, edges: { review: ['work'] }, verifies: { review: 'work' } })
const receipt = (id: string, source: HomeAgent, target: HomeAgent): AgentInteraction => ({ id, source, target, at: now - 10, updatedAt: now, text: 'Recorded work', kind: 'delegation', status: 'delivered', truncated: false })
it('packs unequal projects, puts multiple recorded leads first, keeps independent peers and collapses history', () => {
  const agents = [agent('lead','a','Lead'), agent('coordinator'), agent('Independent CEO title'), agent('other','b','Lead')]
  const runs = [run('one'),run('two','coordinator'),...Array.from({length:20},(_,i)=>({...run(`old${i}`),finished:{ok:false,reason:'failed' as const,at:now-100}}))]
  const model = homeMapModel(runs, agents, [], { now, layoutWidth: 1440 })
  // Addendum 12: in-progress runs ride on their recorded owners as badges, never as cards.
  expect(model.nodes.filter(n=>n.kind==='run')).toHaveLength(0)
  const leads = model.nodes.filter(n=>n.leadership)
  expect(leads.map(n=>n.id).sort()).toEqual(['coordinator','lead','other'])
  expect(model.nodes.find(n=>n.id==='lead')!.runBadges?.map(b=>b.runId)).toEqual(['one'])
  expect(model.nodes.find(n=>n.id==='coordinator')!.runBadges?.map(b=>b.runId)).toEqual(['two'])
  expect(model.nodes.find(n=>n.id==='Independent CEO title')!.leadership).toBeFalsy()
  const projects=model.groups.filter(g=>g.kind==='project');expect(projects[0].y).toBe(projects[1].y);expect(projects[1].x).toBeGreaterThan(projects[0].x!)
  expect(model.width/model.height).toBeGreaterThan(.7)
})
it('recurses pending graph/subgraph branches, excludes completed/replied/history, and protects cycles', () => {
  const agents=[agent('lead','a','Lead'),agent('remote','b'),agent('done'),agent('ambiguous'),agent('parent-worker'),agent('child-worker')]
  agents[3].state='idle'
  const parent=run('parent'),child={...run('child'),parentRunId:'parent',parentNodeId:'work'},completed={...run('done'),finished:{ok:true,at:now}}
  const receipts=[receipt('remote',agents[0],agents[1]),receipt('done',agents[0],agents[2]),receipt('ambiguous',agents[0],agents[3])]
  receipts.push({...receipt('reply',agents[2],agents[0]),kind:'reply',replyTo:'done'})
  receipts.push({...receipt('historical',agents[0],agent('historical')),kind:'message'})
  receipts.push(receipt('cycle',agents[1],agents[0]))
  const remote={...run('remote-run'),domainId:'b',root:'/b',nodes:{work:{state:'running',liveAgentState:'working',paneId:'remote',attempts:0}}}
  const runs=[parent,child,completed,remote], model=homeMapModel(runs,agents,receipts,{now,expandedRuns:['parent','child','remote-run']})
  const flow=waitingFlow('lead',model,runs,agents,receipts)
  // Runs are not map nodes (Addendum 12): the flow reaches the recorded workers of each pending branch.
  for(const id of ['parent-worker','child-worker','remote'])expect(flow.depth.has(id),id).toBe(true)
  for(const id of ['done','ambiguous','historical','lead'])expect(flow.depth.has(id),id).toBe(false)
  expect(flow.edges.length).toBeLessThan(20)
  const resolved=[{...remote,finished:{ok:true,at:now}},{...parent,finished:{ok:true,at:now}},{...child,finished:{ok:true,at:now}},completed]
  expect(waitingFlow('lead',model,resolved,agents,receipts).depth.has('parent-worker')).toBe(false)
  const collapsed=homeMapModel(runs,agents,receipts,{now,collapsedGroups:['b::Peers']})
  const cf=waitingFlow('lead',collapsed,runs,agents,receipts)
  // A worker inside a collapsed group resolves to that group's container.
  expect(cf.depth.has(collapsed.nodes.find(n=>n.kind==='group'&&n.group?.key==='b::Peers')!.id)).toBe(true)
  expect(cf.unanswered).toHaveLength(2)
})
it('marquee and union movement preserve offsets and serialize without dependency mutation', () => {
  const runs=[run('one')], model=homeMapModel(runs,[agent('lead','a','Lead'),agent('peer')],[],{now,expandedRuns:['one']})
  const baseline=JSON.stringify(runs),saved=emptyLayout();arrangeHome(model,saved)
  const keys=marqueeHits(model.nodes,{x:-100,y:-100},{x:2000,y:2000})
  expect(keys.size).toBe(model.nodes.length)
  const moved=moveLayoutMany(saved,keys,{x:123,y:-45}), restored=arrangeHome(model,readLayout(JSON.stringify(moved)))
  // founder.140: the selection keeps its offsets; a container it would now overlap makes way, moving its cards rigidly.
  // 209 r3, PM ruling: −77 = the −45 move + the 32 px reserve the Leads box no longer carries, i.e. exactly the change; L2c holds.
  restored.nodes.forEach((n,i)=>{expect(n.x-model.nodes[i].x).toBe(123);expect(n.y-model.nodes[i].y).toBeGreaterThanOrEqual(-45-32)})
  for(const group of new Set(restored.nodes.filter(n=>n.kind==='agent').map(n=>n.agent?.group))){const dy=new Set(restored.nodes.filter(n=>n.kind==='agent'&&n.agent?.group===group).map(n=>n.y-model.nodes.find(v=>v.id===n.id)!.y));expect(dy.size,`${group} moves rigidly`).toBe(1)}
  expect(JSON.stringify(runs)).toBe(baseline)
  expect([...keys]).toContain(nodeLayoutKey(model.nodes[0]))
})
it('routes messages outside unrelated content and aggregates exact recorded project pairs', () => {
  const a=agent('a','a'),b=agent('b','b'),model=homeMapModel([],[a,b],[receipt('1',a,b),receipt('2',a,b)],{now})
  const pairs=projectTraffic(model.nodes,model.links);expect(pairs).toHaveLength(1);expect(pairs[0]).toMatchObject({count:2,unresolved:2})
  const from={left:0,right:100,top:0,bottom:100},to={left:400,right:500,top:0,bottom:100},blocker={left:170,right:330,top:-10,bottom:160}
  const route=routeOutside(from,to,[from,to,blocker])!
  expect(route).toBeDefined();route.points.slice(1).forEach((b,i)=>expect([from,to,blocker].some(r=>crosses(route.points[i],b,r))).toBe(false))
  expect(contentBox(model.nodes[0])).toMatchObject({top:model.nodes[0].y-44,bottom:model.nodes[0].y+44})
})
it('unknown records never become nodes/groups/activity counts, retain open history outside window', () => {
  const worker=agent('worker'),unknown={sessionId:'external',title:'Unidentified caller',state:'working'}
  const r={...receipt('old',unknown,worker),at:1}
  const model=homeMapModel([],[worker],[r],{now:10000000,messageWindowMs:1})
  expect(model.nodes.map(n=>n.id)).toEqual(['worker']);expect(model.groups.filter(g=>g.kind==='project')).toHaveLength(1)
  expect(model.unknownHistory[0].items).toEqual([r]);expect(model.unknownHistory[0].unresolved).toBe(1)
  expect(model.links).toHaveLength(0)
})
it('separates run outcome from fresh worker activity and never treats stale review as live', () => {
  const r=run('x');r.nodes.review.state='awaiting-verify'
  expect(runPresentation({...r,finished:{ok:false,reason:'failed',at:now}},now).label).toBe('Recorded failure · Working 1')
  expect(runPresentation({...r,finished:{ok:false,reason:'stopped',at:now}},now).state).toBe('stopped')
  const stale={...r,activityCheckedAt:1,finished:{ok:false,reason:'failed' as const,at:100}}
  expect(runPresentation(stale,now).label).toBe('Recorded failure')
  expect(runPresentation({...stale,finished:undefined,interrupted:true},now).label).toBe('Interrupted')
})
it('preserves failed unattributed receipts without counting a synthetic live caller', () => {
  const worker=agent('w'),unknown={sessionId:'external',title:'Unknown',state:'working'}
  const failed={...receipt('failed',unknown,worker),status:'failed' as const}
  const model=homeMapModel([],[worker,unknown],[failed],{now})
  expect(model.nodes.map(n=>n.id)).toEqual(['w']);expect(model.unknownRecords).toEqual([failed]);expect(model.unknownHistory).toHaveLength(0)
})
it('does not restore a finished/archived ancestor as a default card for a still-used child', () => {
  const parent={...run('parent'),finished:{ok:false,reason:'failed' as const,at:now}},child={...run('child'),parentRunId:'parent',parentNodeId:'work'}
  const agents=[agent('lead','a','Lead'),agent('parent-worker'),agent('child-worker')]
  const model=homeMapModel([parent,child],agents,[],{now})
  // Addendum 12: no cards at all; the still-used child rides on its supervising node's pane, the finished parent on nobody.
  expect(model.nodes.some(n=>n.kind==='run')).toBe(false)
  expect(model.nodes.flatMap(n=>n.runBadges??[]).map(b=>b.runId)).toEqual(['child'])
  expect(model.nodes.find(n=>n.id==='parent-worker')!.runBadges?.map(b=>b.runId)).toEqual(['child'])
  const archived=homeMapModel([{...child,archivedAt:now} as GraphRunView],agents,[],{now})
  expect(archived.nodes.some(n=>n.runBadges||n.runGlyph)).toBe(false)
})
it('retains exact incoming/outgoing records without fabricating a reply or reversing dependencies', () => {
  const a=agent('a'),b=agent('b','b'),out=receipt('out',a,b)
  const initial=homeMapModel([],[a,b],[out],{now})
  expect(initial.links.filter(l=>l.kind==='message').map(l=>[l.from,l.to])).toEqual([['a','b']])
  const reply={...receipt('return',b,a),kind:'reply' as const,replyTo:'out'}
  const both=homeMapModel([],[a,b],[out,reply],{now})
  expect(both.links.filter(l=>l.kind==='message').map(l=>[l.from,l.to])).toEqual(expect.arrayContaining([['a','b'],['b','a']]))
  expect(both.links.find(l=>l.from==='a')!.unresolved).toBe(0)
  // Run structure is drawn in the run badge pop-out and viewer, not as map links (Addendum 12).
  const structural=homeMapModel([{...run('r'),verifies:{}}],[],[],{now,expandedRuns:['r']})
  expect(structural.links.some(l=>['dependency','contains','verification','manages'].includes(l.kind))).toBe(false)
})
