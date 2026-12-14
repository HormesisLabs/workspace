import { describe, expect, it } from 'vitest'
import { applyWorkReports, cleanWorkText, promptNeedsYou, finalLine, INBOX_NEEDS_YOU_AFTER_MS, inboxNeedsYou, inboxTask, OPEN_HANDOFF_HORIZON_MS, orderedWorkRows, readWorkCloses, reportCloses, serializeWorkCloses, workOwnerName, workRowRelated, workRows, type WorkLastMessage, type WorkObligation } from './home-work-model'
import type { GraphRunView } from './graph-model'
import type { AgentInteraction } from '../../shared/agent-interactions'
// Local noon, not a UTC instant: "Done today" starts at local midnight, and 07:00Z is local midnight in UTC-7.
const now = new Date(2026, 8, 14, 12).getTime()
const agent = { paneId:'pane',sessionId:'current-pty',title:'Worker',state:'working',projectId:'p',displayName:'Lior' }
const run = (extra:Partial<GraphRunView>={}):GraphRunView => ({runId:'r_mtznresv_6g4b',graph:'Guided inbox & try it',root:'/p',activityCheckedAt:now,domainId:'p',nodes:{design:{state:'running',attempts:2,paneId:'pane',liveSessionId:'restored',liveAgentState:'starting',brief:'**Design** restoration contracts.',lastVerdict:'restoration sequencing, operation handoff/adoption, and storage/entry fallback contracts still require revision.'},design_review:{state:'pending',attempts:0},implement:{state:'pending',attempts:0},verify:{state:'pending',attempts:0}},edges:{design_review:['design'],implement:['design'],verify:['implement']},verifies:{design_review:'design',verify:'implement'},...extra})
const receipt=(id:string,extra:Partial<AgentInteraction>={}):AgentInteraction=>({id,kind:'delegation',status:'delivered',at:now-1000,updatedAt:now-1000,source:{sessionId:'lead',paneId:'lead',title:'Lead'},target:agent,text:'Review **storage** contracts.',truncated:false,...extra})
const project=(runs:GraphRunView[]=[],receipts:AgentInteraction[]=[])=>workRows({runs,receipts,agents:[agent],now})
describe('recorded Work rail projection',()=>{
 it('shows the real repair attempt and starting separately, with pending reviewers still waiting',()=>{
  const result=project([run()]);const design=result.rows.find(r=>r.nodeId==='design')!
  expect(design.state).toBe('Starting · Attempt 3');expect(design.reason).toMatch(/^After review FAIL: restoration sequencing/);expect(design.group).toBe('Waiting');expect(design.glyph).not.toBe('working');expect(design.task).not.toContain('**')
  expect(result.rows.find(r=>r.nodeId==='design_review')).toMatchObject({group:'Waiting',state:'Not started',reason:'Waiting for design'})
  expect(result.rows.some(r=>r.source==='activity')).toBe(false)
 })
 it('reads explicit run-level needsResume and clears that label when the latest list is empty',()=>{
  const resumed=run() as GraphRunView&{needsResume:Array<{node:string;reason:string}>};resumed.needsResume=[{node:'design',reason:'Current session requires resume'}]
  expect(project([resumed]).rows.find(r=>r.nodeId==='design')!.state).toBe('Paused · Resume')
  resumed.needsResume=[];expect(project([resumed]).rows.find(r=>r.nodeId==='design')!.state).not.toBe('Paused · Resume')
 })
 it('uses latest observed work independently from outcome and avoids stale live activity',()=>{
  const r=run({nodes:{work:{state:'passed',attempts:0,paneId:'pane',liveAgentState:'working',reportAt:now-100}},finished:{ok:true,at:now-100,reason:'completed'}})
  const rows=project([r]).rows;expect(rows.find(r=>r.source==='graph')?.group).toBe('Done today');expect(rows.some(r=>r.source==='activity')).toBe(false)
  const stale=run({activityCheckedAt:now-60000,nodes:{work:{state:'running',attempts:0,paneId:'pane',liveAgentState:'working'}}});expect(project([stale]).rows[0].state).toBe('No updates yet')
 })
 it('shows an open delegation as sender → recipient with the brief first line, age and recipient state',()=>{
  const lead={paneId:'lead',sessionId:'lead-pty',title:'Lead',state:'idle',displayName:'Ada'}
  const rows=workRows({runs:[],agents:[agent,lead],receipts:[receipt('d',{source:lead,text:'You are Mila Z. — Agent.\n\nImplement **storage** contracts\nsecond line'})],now}).rows
  expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({id:'delivery:d',task:'Implement storage contracts',group:'Working',state:'Working',glyph:'working',owner:{paneId:'pane',title:'Lior'},sender:{paneId:'lead',title:'Ada'},at:now-1000})
  expect(workRows({runs:[],agents:[{...agent,state:'idle'}],receipts:[receipt('d')],now}).rows[0]).toMatchObject({group:'Waiting',state:'Sent'})
  expect(workRows({runs:[],agents:[{...agent,state:'idle'}],receipts:[receipt('r',{kind:'review'})],now}).rows[0]).toMatchObject({group:'In review',state:'Waiting for review by Lior',glyph:'waiting'})
  expect(workRows({runs:[],agents:[agent],receipts:[receipt('r',{kind:'review'})],now}).rows[0]).toMatchObject({group:'In review',state:'In review',glyph:'review'})
  expect(workRows({runs:[],agents:[],receipts:[receipt('d')],now}).rows[0]).toMatchObject({group:'Waiting',state:'Not opened yet'})
 })
 it('closes a handoff when the recipient turn ends on DELIVERED or NOT DELIVERED, never on an earlier turn',()=>{
  const at=now-1000,input={runs:[],agents:[agent],receipts:[receipt('d')],now}
  const report=(text:string,extra={})=>({pane:{text,timestamp:now-10,turnEnded:true,turnStartedAt:at+5,...extra}})
  expect(workRows({...input,reports:report('Done.\nDELIVERED: storage contracts shipped')}).rows[0]).toMatchObject({group:'Done today',state:'Finished',glyph:'accepted',reason:'storage contracts shipped',at:now-10})
  expect(workRows({...input,reports:report('**NOT DELIVERED:** CI is broken upstream; cannot finish')}).rows[0]).toMatchObject({group:'Done today',state:"Couldn't finish: CI is broken upstream; cannot finish",glyph:'failed',reason:'CI is broken upstream; cannot finish'})
  // 434e: a NOT DELIVERED that is work in flight ("waiting on CI") is a report: the hand-off stays open.
  expect(workRows({...input,reports:report('**NOT DELIVERED:** waiting on CI')}).rows[0]).toMatchObject({group:'Working'})
  expect(workRows({...input,reports:report('DELIVERED: old',{timestamp:at-50,turnStartedAt:at-90})}).rows[0].group).toBe('Working')
  expect(workRows({...input,reports:report('DELIVERED: old turn',{turnStartedAt:at-90})}).rows[0].group).toBe('Working')
  expect(workRows({...input,reports:report('DELIVERED: mid-turn',{turnEnded:false})}).rows[0].group).toBe('Working')
  expect(workRows({...input,reports:report('I think it is done')}).rows[0]).toMatchObject({group:'Working',reason:'Finished a turn without reporting'})
  // Queued, not yet delivered: the recipient's current turn is not an answer to it.
  expect(workRows({...input,receipts:[receipt('q',{status:'pending'})],reports:report('DELIVERED: other work')}).rows[0]).toMatchObject({group:'Waiting',state:'Not opened yet'})
  expect(finalLine('DELIVERED: x\nmore')).toBeUndefined()
 })
 it('closes a handoff on a delivered reply, deduplicates receipts and ignores failed deliveries and runner receipts',()=>{
  const pending=receipt('queued',{status:'pending'});expect(project([],[pending,pending]).rows.filter(r=>r.source==='delivery')).toHaveLength(1)
  const reply=receipt('answer',{kind:'reply',replyTo:'queued',at:now-10,source:agent,target:{paneId:'lead',sessionId:'lead',title:'Lead'}})
  expect(project([],[pending,reply]).rows.filter(r=>r.source==='delivery')).toEqual([expect.objectContaining({id:'delivery:queued',group:'Done today',state:'Replied',at:now-10})])
  expect(project([],[receipt('f',{status:'failed'}),receipt('run:r1:n'),receipt('m',{kind:'message'})]).rows).toHaveLength(0)
 })
 it('closes a handoff when the graph node its recipient runs finishes after it',()=>{
  const finished=run({nodes:{work:{state:'passed',attempts:0,paneId:'pane',reportAt:now-100}},finished:{ok:true,at:now-100,reason:'completed'}})
  const rows=project([finished],[receipt('d')]).rows
  expect(rows.find(r=>r.source==='delivery')).toMatchObject({group:'Done today',state:'Done'})
  expect(project([run({nodes:{work:{state:'passed',attempts:0,paneId:'pane',reportAt:now-5000}}})],[receipt('d')]).rows.find(r=>r.source==='delivery')?.group).toBe('Working')
 })
 it('keeps persisted handoffs open across a restart by pane identity and ages them out past the agent-gc horizon',()=>{
  const restarted=[{...agent,sessionId:'new-pty-after-restart'}],old=receipt('d',{target:{...agent,sessionId:'pty-before-restart'}})
  expect(workRows({runs:[],agents:restarted,receipts:[old],now}).rows[0]).toMatchObject({owner:{paneId:'pane',sessionId:'new-pty-after-restart'},group:'Working'})
  const stale=receipt('s',{at:now-OPEN_HANDOFF_HORIZON_MS-1})
  expect(workRows({runs:[],agents:restarted,receipts:[stale],now})).toMatchObject({rows:[],unconfirmedRequests:1})
 })
 it('includes only explicit pending human prompts, retaining unknown owners honestly',()=>{
  const common={id:'ask',title:'Choose storage',createdAt:now,pending:true,intendedResponder:{kind:'human' as const,basis:'explicit-escalation' as const,reason:'Product decision'}}
  const make=(prompts:any[])=>workRows({runs:[],receipts:[],agents:[],now,prompts}).rows
  expect(make([common])[0]).toMatchObject({group:'Needs you',owner:undefined})
  expect(make([{...common,resolvedAt:now}])).toHaveLength(0);expect(make([{...common,intendedResponder:{kind:'unknown'}}])).toHaveLength(0)
  expect(make([{...common,intendedResponder:{kind:'lead',sessionId:'lead'}}])).toHaveLength(0)
 })
 it('uses obligation nextActor and explicit blocker resolver, never treats a blocked lifecycle as Needs you',()=>{
  const obligation:WorkObligation={assignmentId:'a',obligationId:'o',state:'active',owner:{paneId:'lead'},nextActor:{paneId:'pane'},label:'Review contracts',kind:'review',attempt:'a3',awaited:'ack',deliveryState:'delivered'}
  const make=(o:WorkObligation)=>workRows({runs:[],receipts:[],agents:[agent],now,obligations:[o]}).rows.find(r=>r.source==='obligation')!
  expect(make(obligation)).toMatchObject({owner:{paneId:'pane'},group:'Waiting',state:'Waiting for Lior'})
  expect(make({...obligation,blocker:{reason:'Choose storage',resolver:'human',recovery:'Ask user'}}).group).toBe('Needs you')
  expect(make({...obligation,blocker:{reason:'Review',resolver:{paneId:'lead'},recovery:'Ask lead'}}).group).toBe('Waiting')
  expect(workRows({runs:[],receipts:[],agents:[{...agent,state:'blocked'}],now}).rows).toHaveLength(0)
 })
 it('orders stably across polling and appended work, retains pane identity across PTY remap and duplicate runs',()=>{
  const order=new Map<string,number>(),r=run();const first=orderedWorkRows(project([r,r]).rows,order)
  expect(first.filter(r=>r.nodeId==='design')).toHaveLength(1)
  const changed=run({nodes:{extra:{state:'pending',attempts:0},...r.nodes}});const next=orderedWorkRows(workRows({runs:[changed],agents:[{...agent,sessionId:'new-pty',title:'Different title'}],receipts:[],now}).rows,order)
  expect(next.slice(0,first.length).map(r=>r.id)).toEqual(first.map(r=>r.id));expect(next.find(r=>r.nodeId==='design')?.owner?.paneId).toBe('pane')
  expect(workRowRelated(next[0],'pane')).toBe(true);expect(workRowRelated(next[0],undefined,r.runId)).toBe(true)
 })
 it('keeps older accepted work out of Done today without changing recorded runs',()=>{
  const r=run({nodes:{work:{state:'passed',attempts:0,reportAt:now-86400000}},finished:{ok:true,at:now-86400000}}),before=JSON.stringify(r)
  expect(project([r]).rows.filter(r=>r.source==='graph')).toHaveLength(0);expect(JSON.stringify(r)).toBe(before)
 })
})
it('sanitises markdown, paths and long lines at token boundaries; no noisy terminal title impersonates a name',()=>{
 expect(cleanWorkText('# **Design** [storage](https://example.test) `contracts`')).toBe('Design storage contracts')
 expect(cleanWorkText('Use /Users/me/secret/project/BRIEF.md and repair storage.')).toBe('Use and repair storage.')
 expect(cleanWorkText('Alpha beta gamma delta',16)).toBe('Alpha beta…')
 expect(cleanWorkText('```js\nexec(secret)\n```\n**Choose** storage')).toBe('Choose storage')
 expect(workOwnerName({...agent,title:'[ . ] Action Required | Fix MCP startup',displayName:undefined})).toBe('Agent pane')
 expect(workOwnerName({...agent,title:'[ . ] Action Required | Fix MCP startup'})).toBe('Lior')
})

it.each([['awaiting','Waiting'],['idle','Idle'],['unknown','No updates yet'],[undefined,'No updates yet']] as const)('preserves fresh recorded %s on a running assignment', (live,state)=>{
 const r=run();r.nodes.design={...r.nodes.design,attempts:0,lastVerdict:undefined,liveAgentState:live}
 expect(project([r]).rows.find(row=>row.nodeId==='design')).toMatchObject({state,group:'Waiting'})
 r.activityCheckedAt=now-120_000
 expect(project([r]).rows.find(row=>row.nodeId==='design')?.state).toBe('No updates yet')
})
it('names only the explicit current prompt responder, never a historical sender',()=>{
 const r=run();r.nodes.design={...r.nodes.design,attempts:0,lastVerdict:undefined,liveAgentState:'awaiting'}
 const prompt={id:'question',pending:true,createdAt:now, title:'Question',agentNotice:{paneId:'pane',kind:'question' as const},intendedResponder:{kind:'lead' as const,sessionId:'lead-session'}}
 const input={runs:[r],agents:[agent,{paneId:'lead-pane',sessionId:'lead-session',title:'Recorded coordinator',state:'idle'}],receipts:[receipt('old')],prompts:[prompt],now}
 expect(workRows(input).rows.find(row=>row.nodeId==='design')?.state).toBe('Waiting for Recorded coordinator')
 expect(workRows({...input,prompts:[{...prompt,pending:false}]}).rows.find(row=>row.nodeId==='design')?.state).toBe('Waiting')
 expect(workRows({...input,prompts:[{...prompt,intendedResponder:{kind:'human',basis:'explicit-escalation',reason:'User choice'}}]}).rows.find(row=>row.nodeId==='design')?.state).toBe('Needs you')
})

it('keeps assignment-free PM activity out of Work across repeated status polls',()=>{
 const pm={...agent,title:'Hormesis Workpace PM',displayName:'Hormesis Workpace PM',activity:{latest:{toolName:'Read',status:'started' as const,observedAt:now,provider:'claude' as const,sessionId:'pm',toolId:'read',summary:'Reading',timestamp:null,evidenceSource:'claude-jsonl' as const}}};
 for(let poll=0;poll<4;poll++)expect(workRows({runs:[],receipts:[],agents:[pm],now:now+poll*5000}).rows).toEqual([])
 expect(workRows({runs:[],receipts:[receipt('pending',{status:'pending'})],agents:[pm],now}).rows).toHaveLength(1)
 expect(workRows({runs:[run({nodes:{bare:{state:'running',attempts:0,paneId:'pane',liveAgentState:'working'}}})],receipts:[],agents:[pm],now}).rows.map(r=>r.task)).toEqual(['bare · Guided inbox & try it'])
})

it('keeps a recorded DELIVERED close when the recipient starts another turn, and bounds what it reads back',()=>{
 const rows=workRows({runs:[],agents:[agent],receipts:[receipt('d')],now}).rows,at=now-1000
 const delivered={pane:{text:'DELIVERED: shipped',timestamp:now-10,turnEnded:true,turnStartedAt:at+5}}
 const closes=reportCloses(rows,delivered);expect(closes).toEqual({d:{kind:'delivered',summary:'shipped',at:now-10}})
 // Next turn: the last message no longer carries the final line.
 for(const next of [{text:'Working on the follow-up',timestamp:now,turnEnded:false,turnStartedAt:now-5},{text:'Done with something else',timestamp:now,turnEnded:true,turnStartedAt:now-5},undefined]){
  const reports:Record<string,WorkLastMessage>=next?{pane:next}:{}
  expect(applyWorkReports(rows,reports,now).find(r=>r.id==='delivery:d')?.group).not.toBe('Done today')
  expect(applyWorkReports(rows,reports,now,closes).find(r=>r.id==='delivery:d')).toMatchObject({group:'Done today',state:'Finished',reason:'shipped',at:now-10})
 }
 expect(reportCloses(workRows({runs:[],agents:[agent],receipts:[receipt('q',{status:'pending'})],now}).rows,delivered)).toEqual({})
 const raw=serializeWorkCloses({...closes,old:{kind:'not-delivered',summary:'x',at:now-OPEN_HANDOFF_HORIZON_MS-1},bad:{kind:'maybe',summary:'x',at:now} as never})
 expect(readWorkCloses(raw,now)).toEqual(closes);expect(readWorkCloses('nope',now)).toEqual({});expect(readWorkCloses('{"version":2,"closes":{}}',now)).toEqual({})
 const many=Object.fromEntries(Array.from({length:600},(_,i)=>[`r${i}`,{kind:'delivered' as const,summary:'',at:now-i}]))
 const bounded=readWorkCloses(serializeWorkCloses(many),now);expect(Object.keys(bounded)).toHaveLength(500);expect(bounded.r0).toBeDefined();expect(bounded.r599).toBeUndefined()
})
it('WS-027 r8 #3: a message parked at a pane for over two minutes is a Waiting row that says why it waits',()=>{
  const parked=(over:Partial<{parkedSince:number;redeliverAt:number;draft:boolean;kept:boolean;count:number}>={})=>({count:1,oldestAt:now-3*60_000,reason:'someone is writing in this pane',parkedSince:now-3*60_000,...over})
  expect(workRows({runs:[],receipts:[],agents:[agent],now,inbox:{'current-pty':parked({parkedSince:now-INBOX_NEEDS_YOU_AFTER_MS+1000})}}).rows).toEqual([])
  // 282b (PM ruling, 1 Oct): a message held by the human's own draft is not a Needs-you row (the pane chip shows it).
  expect(workRows({runs:[],receipts:[],agents:[agent],now,inbox:{'current-pty':parked({draft:true})}}).rows).toEqual([])
  const waiting=workRows({runs:[],receipts:[],agents:[agent],now,inbox:{'current-pty':parked()}}).rows
  expect(waiting).toHaveLength(1);expect(waiting[0]).toMatchObject({id:'inbox:current-pty',source:'inbox',group:'Waiting',state:'Waiting',glyph:'waiting',task:'Message waiting',owner:{paneId:'pane',title:'Lior'},projectId:'p',at:now-3*60_000,inboxSessionId:'current-pty',inbox:{count:1}})
  expect(workRows({runs:[],receipts:[],agents:[agent],now,inbox:{'current-pty':parked({count:2,redeliverAt:now+272_000})}}).rows[0].task).toBe('2 messages waiting · delivers in 4:32')
  expect(workRows({runs:[],receipts:[],agents:[agent],now,inbox:{'current-pty':parked({kept:true})}}).rows[0].task).toBe('Message waiting · kept parked')
  expect(inboxTask({count:1},now)).toBe('Message waiting');expect(inboxTask({count:1,redeliverAt:now-5000},now)).toBe('Message waiting · delivers in 0:00')
  // A pane Home does not know (no agent row): still listed, with no owner.
  expect(workRows({runs:[],receipts:[],agents:[],now,inbox:{'other':parked()}}).rows[0]).toMatchObject({source:'inbox',owner:undefined})
 })

it('460: parked age alone never creates a human action', () => {
  expect(inboxNeedsYou({ count: 1, oldestAt: 1, reason: 'parked', draft: false, plumbing: false }, 86400000)).toBe(false)
})


describe('460 pending admission reconciliation', () => {
 it('removes proved non-actions and old stated waits without closing their source task', () => {
  const base = { pending: true, intendedResponder: { kind: 'human' as const, basis: 'native-permission' as const, reason: 'live prompt' } }
  expect(promptNeedsYou({ ...base, attention: { admission: 'none' } })).toBe(false)
  expect(promptNeedsYou({ ...base, agentNotice: { kind: 'question', turnWait: { stated: true, asksNothing: true } } } as never)).toBe(false)
  expect(promptNeedsYou({ ...base, agentNotice: { kind: 'question', humanRequest: { basis: 'explicit-escalation' } } } as never)).toBe(true) // an ambiguous legacy ask is not proved settled
  expect(promptNeedsYou({ ...base, attention: { admission: 'human:native-permission' } })).toBe(true)
  expect(promptNeedsYou(base)).toBe(true) // unknown legacy prompts are not declared settled
 })
})
