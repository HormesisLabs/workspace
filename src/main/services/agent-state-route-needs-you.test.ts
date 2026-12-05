import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { AUTO_REVIEW_NOTICE_GRACE_MS as GRACE } from './agent-state-route'
const f=vi.hoisted(()=>({reviewText:'',runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',historyWait:null as Promise<void>|null,navigate:vi.fn()}))
vi.mock('./codex-approval-evidence', async importOriginal => {
 const actual = await importOriginal<typeof import('./codex-approval-evidence')>()
 return { ...actual, readCodexGuardianReviews: async () => actual.parseCodexGuardianReviews(f.reviewText) }
})
vi.mock('electron',()=>({BrowserWindow:{getAllWindows:()=>[{isFocused:()=>false,isMinimized:()=>false,webContents:{send:(_channel:string,payload:any)=>f.sent.push(payload)}}]},Notification:class {
 static isSupported(){return true};on(){};show(){f.native.push(this)};close=vi.fn()
},app:{getName:()=> 'Workspace',focus:()=>f.navigate()}}))
vi.mock('./settings',()=>({getAgentApprovalSync:()=>f.mode,getNotificationPrefsSync:()=>({nativeEnabled:true,minSeverity:'info',muteAll:false})}))
vi.mock('./logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('./agent-graph/runner',()=>({getRunStatus:()=>[]}))
vi.mock('./agent-interactions',()=>({interactions:()=>({list:async()=>{await f.historyWait;return [{id:'old',at:1,status:'delivered',kind:'delegation',source:{paneId:'lead-pane'},target:{paneId:'worker-pane'}}]} })}))
vi.mock('./database',()=>({getDb:vi.fn(),domains:{}}))
vi.mock('./tab-store',()=>({tabStore:{findPaneBySessionId:(id:string)=>f.runtime.sessions.has(id)?{tabId:id,leaf:{id:id==='worker'?'worker-pane':'other-pane',sessionId:id,paneKind:'codex'}}:null,
 findPaneById:()=>({tabId:'lead-tab',leaf:{id:'lead-pane',sessionId:'lead'}}),findLeafBySession:(id:string)=>({tabId:id,paneId:id==='worker'?'worker-pane':'other-pane'}),get:()=>({}),getTabDisplayName:()=>undefined,getTabDomainId:()=>undefined}}))
vi.mock('./pty-manager',()=>({ptyManager:{setCodexLifecycle:(...args:any[])=>f.runtime.setCodexLifecycle(...args),getCodexPendingRequests:(id:string)=>f.runtime.getCodexPendingRequests?.(id)}}))
/** Actual PTY lifecycle methods, external PTY/process creation excluded. */
function runtime(){
 const text=readFileSync('src/main/services/pty-manager.ts','utf8'),file=ts.createSourceFile('pty.ts',text,ts.ScriptTarget.Latest,true)
 const cls=file.statements.find(n=>ts.isClassDeclaration(n)&&n.members.some(m=>m.name?.getText(file)==='setCodexLifecycle')) as ts.ClassDeclaration
 const names=['setCodexLifecycle','getCodexPendingRequests','getAgentStates','agentStateOf','codexStateOf']
 const methods=cls.members.filter(m=>m.name&&names.includes(m.name.getText(file))).map(m=>m.getText(file)).join('\n')
 const source=`class Probe { sessions=new Map([['worker',{id:'worker',kind:'codex'}],['other',{id:'other',kind:'codex'}]]);codexLifecycle=new Map([['worker','working'],['other','working']]);codexWaitingTools=new Map();codexCompletedCalls=new Map();monitoring={get:()=>null};kickStateProbes(){};noteHookSeen(){};confirmSubmit(){};${methods}}`
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 // D30: the display-evidence probes are not lifecycle; stub them, keep the real settle step.
 return new Function('isAgentSession','settleAgentState','limitNoticeLifecycleChanged',js+';return new Probe()')(()=>true,settleAgentState,()=>{})
}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.reviewText='';f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.historyWait=null;f.navigate.mockClear()})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()})
async function event(_state:string,event:string,id='one',paneId='worker',toolName='fixture',extra:Record<string,unknown>={}){
 const {handleAgentState}=await import('./agent-state-route')
 const {codexStateScript}=await import('./codex-hooks')
 const callbacks:Record<string,(data?:string)=>void>={};let body:any
 runInNewContext(codexStateScript('/fixture-key',7020),{
  Buffer,Date,setTimeout:()=>1,process:{env:{HORMESIS_PANE_ID:paneId},exit:()=>{},stdin:{setEncoding:()=>{},on:(name:string,cb:any)=>{callbacks[name]=cb}}},
  require:(name:string)=>name==='node:crypto'?crypto:name==='node:fs'?{...fs,readFileSync:(p:string,...args:any[])=>p==='/fixture-key'?'fixture-key':(fs.readFileSync as any)(p,...args)}:{request:()=>({on:()=>{},end:(raw:string)=>{body=JSON.parse(raw)}})},
 })
 callbacks.data(JSON.stringify({hook_event_name:event,tool_name:toolName,tool_input:{command:'same-shape'},tool_use_id:id||undefined,...extra}));callbacks.end()
 if (!body) return
 const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
 await handleAgentState({body} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500);return res
}

it('optional async input never claims that the worker stopped or emits a blocking notice', async () => {
 await event('working', 'PreToolUse', 'optional', 'worker', 'functions.request_user_input_async')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.sent).toHaveLength(0)
})
it("460 human:native-permission: a real question cannot hide a concurrent unresolved permission", async () => {
 f.mode='manual'
 await event('blocked','PermissionRequest','permission')
 await event('awaiting','PreToolUse','question','worker','functions.request_user_input')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker').sort()).toEqual(['call:permission','call:question'])
 await event('working','PostToolUse','question')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native[0].close).not.toHaveBeenCalled()
 await event('working','PostToolUse','permission')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.native[0].close).toHaveBeenCalledOnce()
})
it('real questions surface and exact completion retires their notice', async () => {
 await event('awaiting','PreToolUse','question','worker','functions.request_user_input')
 expect(f.runtime.getAgentStates().worker).toBe('awaiting')
 expect(f.sent.some(n=>n.agentNotice?.kind==='question' || n.title?.includes('Codex asked you something'))).toBe(true)
 await event('working','PostToolUse','question')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['pane:worker-pane','worker:question']))
})
it("460 human:native-permission: late and duplicate optional inputs preserve a concurrent genuine blocker", async () => {
 f.mode='manual'
 await event('blocked','PermissionRequest','permission')
 await event('working','PostToolUse','optional')
 for(let i=0;i<2;i++) await event('working','PreToolUse','optional','worker','functions.request_user_input_async')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:permission'])
 expect(f.native[0].close).not.toHaveBeenCalled()
})

it.each(['request_user_input_async', 'functions.request_user_input_async', 'functions.exec'])(
 'non-blocking %s produces no human-blocked lifecycle, even after the notice grace', async toolName => {
  await event('working','PreToolUse','optional','worker',toolName)
  await vi.advanceTimersByTimeAsync(60000)
  expect(f.runtime.getAgentStates().worker).toBe('working')
  expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
  expect(f.sent).toHaveLength(0)
  expect(f.native).toHaveLength(0)
 })
it("460 human:native-permission: manual unresolved permission survives fresh optional input and unrelated completion", async () => {
 f.mode='manual'
 await event('blocked','PermissionRequest','permission')
 await event('working','PreToolUse','optional','worker','functions.request_user_input_async')
 await event('working','PostToolUse','optional')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:permission'])
 expect(f.native).toHaveLength(1)
 expect(f.native[0].close).not.toHaveBeenCalled()
})
it('completion-before-question and duplicate completion never resurrect a question', async () => {
 await event('working','PostToolUse','question')
 await event('awaiting','PreToolUse','question','worker','request_user_input')
 await event('working','PostToolUse','question')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.sent).toHaveLength(0)
})

const provider = '01a0cc64-943b-7d70-ab40-b2622a457f14'
async function observedPermission(id: string, command = 'fixture-long-command') {
 const { handleAgentState } = await import('./agent-state-route')
 const { codexActionKey } = await import('./codex-approval-evidence')
 const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
 await handleAgentState({body:{paneId:'worker',state:'blocked',event:'PermissionRequest',toolUseId:id,
   providerSessionId:provider,rootTurnId:'root-turn',observedAt:Date.now(),
   actionKey:codexActionKey('exec_command',{cmd:command},'/fixture')}} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500)
}
function approvedReview(command = 'fixture-long-command', parent = provider, root = 'root-turn', outcome = 'allow') {
 const at = Date.now() + 10
 return [
  {type:'session_meta',payload:{id:'guardian',parent_thread_id:parent,source:{subagent:{other:'guardian'}},thread_source:'guardian_review'}},
  {type:'event_msg',payload:{type:'task_started',turn_id:'review-1',root_turn_id:root}},
  {timestamp:new Date(at).toISOString(),type:'response_item',payload:{type:'message',role:'user',content:[
   {text:JSON.stringify({tool:'exec_command',command:['/bin/zsh','-lc',command],cwd:'/fixture'})},
   {text:'>>> APPROVAL REQUEST END\n'}]}},
  {type:'response_item',payload:{type:'message',role:'assistant',content:[{text:JSON.stringify({outcome})}]}},
  {timestamp:new Date(at+10).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:'review-1'}},
 ].map(r=>JSON.stringify(r)).join('\n')+'\n'
}
it("460 admission:no-human-action: guardian approval settles the exact pending request without a native banner", async () => {
 await observedPermission('observation:long')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native).toHaveLength(0)
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(1001)
 // No PostToolUse, output activity, Stop or new prompt has arrived.
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.native).toHaveLength(0)
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['pane:worker-pane','worker:observation:long']))
})
// 341 (founder, 5 Oct: "auto-reviewed never reaches the founder"; supersedes 279 r3 rule b): an approval frees the
// pane and raises no card even when the approved command has not run yet. The other, unreviewed request still does.
it("460 admission:no-human-action: approval before grace preserves the other pending request without interrupting", async () => {
 await observedPermission('observation:long')
 await observedPermission('observation:other','different-command')
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:observation:other'])
 expect(f.sent.filter(n=>!n.resolvedAttentionKey && !n.quiet)).toHaveLength(0)
 expect(f.native).toHaveLength(0)
 await event('working','PostToolUse','observation:other')
 expect(f.runtime.getAgentStates().worker).toBe('working')
})
it.each(['wrong-parent','wrong-turn','deny','ambiguous'])("460 admission:no-human-action: wrong-parent, wrong-turn, denial and ambiguity never settle a request or authorize an interrupt (%s)", async kind => {
 await observedPermission('observation:long')
 if(kind==='ambiguous') await observedPermission('observation:duplicate')
 f.reviewText = approvedReview('fixture-long-command',kind==='wrong-parent'?'other':provider,kind==='wrong-turn'?'other':'root-turn',kind==='deny'?'deny':'allow')
 await vi.advanceTimersByTimeAsync(GRACE + 1001)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native).toHaveLength(0)
})

it("460 admission:no-human-action: legacy automatic observation settles only on its exact key, without a banner", async () => {
 const { handleAgentState } = await import('./agent-state-route')
 const send = (state:string,event:string,toolKey:string) => handleAgentState({body:{paneId:'worker',state,event,toolKey}} as never,
  {json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()} as never)
 await send('blocked','PermissionRequest','Bash:legacy')
 expect(f.native).toHaveLength(0)
 await send('working','PostToolUse','Bash:unrelated')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native).toHaveLength(0)
 await send('working','PostToolUse','Bash:legacy')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.native).toHaveLength(0)
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['codex-native-permission','pane:worker-pane','worker']))
})
it("460 admission:no-human-action: ambiguous legacy keys retain concurrent pending work without a banner", async () => {
 const { handleAgentState } = await import('./agent-state-route')
 const send = (state:string,event:string) => handleAgentState({body:{paneId:'worker',state,event,toolKey:'Bash:identical'}} as never,
  {json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()} as never)
 await send('blocked','PermissionRequest'); await send('blocked','PermissionRequest')
 await send('working','PostToolUse')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native).toHaveLength(0)
})

it("460 admission:no-human-action: ID-less installed-hook identity survives approval matching without a banner", async () => {
 await event('blocked','PermissionRequest','','worker','exec_command',{
  session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{cmd:'fixture-long-command'},
 })
 const pending = f.runtime.getCodexPendingRequests('worker')
 expect(pending).toHaveLength(1)
 expect(pending[0]).toMatch(/^call:observation:/)
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.native).toHaveLength(0)
 f.reviewText=approvedReview()
 await vi.advanceTimersByTimeAsync(1001)
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.native).toHaveLength(0)
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['pane:worker-pane',`worker:${pending[0].slice(5)}`]))
})
it("460 human:native-permission: manual no-ID permissions retain their native fail-open path", async () => {
 f.mode='manual'
 await event('blocked','PermissionRequest','','worker','exec_command',{
  session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{cmd:'fixture-long-command'},
 })
 expect(f.native).toHaveLength(1)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker')[0]).toMatch(/^tool:/)
})

// 341: a third-party MCP server: Workspace's own tools are allowed by the hook at once (codex-hooks codexAutoAllow).
it("460 admission:no-human-action: exact MCP approval settles the pending call without a human card", async () => {
 const args={action:'fixture-action',params:{id:'fixture-request'}}
 await event('blocked','PermissionRequest','','worker','mcp__fixture_docs__docs_memory',{
  session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:args,
 })
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.native).toHaveLength(0)
 const review=approvedReview().trim().split('\n').map(line=>JSON.parse(line))
 review[2].payload.content=[
  {text:JSON.stringify({tool:'mcp_tool_call',server:'fixture-docs',tool_name:'docs.memory',arguments:args})},
  {text:'>>> APPROVAL REQUEST END\n'},
  {text:'<guardian_tool_descriptions>fixture description</guardian_tool_descriptions>'},
 ]
 f.reviewText=review.map(r=>JSON.stringify(r)).join('\n')+'\n'
 await vi.advanceTimersByTimeAsync(1001)
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.native).toHaveLength(0)
 expect(f.sent.filter(n=>n.title && !n.quiet && !n.resolvedAttentionKey)).toEqual([])
})
// Ada independent adversarial replay: completion races the guardian poll.
it('ADA retains genuine equal-action permission when sibling completes before its review is read', async () => {
 await observedPermission('first-call')
 await observedPermission('still-pending-call')
 const firstReview = approvedReview()
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 const noticeCount = f.sent.length
 // This completed allow belongs to first-call; still-pending-call has no decision.
 f.reviewText = firstReview
 await event('working','PostToolUse','first-call')
 expect.soft(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:still-pending-call'])
 await vi.advanceTimersByTimeAsync(1001)
 expect.soft(f.runtime.getAgentStates().worker).toBe('blocked')
 expect.soft(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:still-pending-call'])
 expect.soft(f.sent.slice(noticeCount).some(n => n.resolvedAttentionKey === JSON.stringify(['pane:worker-pane','worker:still-pending-call']))).toBe(false)
})

it.each(['shell','MCP'].flatMap(tool => ['post-first','late-permission','duplicate-late','completion-only'].map(order=>({tool,order}))))(
 'preserves B and its actionable notice for $tool / $order delayed approval', async ({tool,order}) => {
 const args={action:'fixture-action',params:{id:'fixture-request'}}
 const permission = async (id:string) => tool==='shell' ? observedPermission(id) : event('blocked','PermissionRequest',id,'worker','mcp__fixture_docs__docs_memory',{
  session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:args,
 })
 if(order!=='late-permission' && order!=='completion-only') await permission('A')
 await permission('B')
 const review=approvedReview().trim().split('\n').map(line=>JSON.parse(line))
 if(tool==='MCP') review[2].payload.content[0].text=JSON.stringify({tool:'mcp_tool_call',server:'fixture-docs',tool_name:'docs.memory',arguments:args})
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 const notices=f.sent.length
 await event('working','PostToolUse','A')
 if(order==='completion-only') {
  await event('working','PostToolUse','A','worker',tool==='shell'?'exec_command':'mcp__fixture_docs__docs_memory',{
   session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:tool==='shell'?{cmd:'fixture-long-command'}:args,
  })
 } else if(order!=='post-first') await permission('A')
 f.reviewText=review.map(r=>JSON.stringify(r)).join('\n')+'\n'
 await vi.advanceTimersByTimeAsync(1001)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:B'])
 expect(f.sent.slice(notices).some(n=>n.resolvedAttentionKey===JSON.stringify(['pane:worker-pane','worker:B']))).toBe(false)
 // An exact native completion still settles B; ambiguity does not disable it.
 await event('working','PostToolUse','B')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['pane:worker-pane','worker:B']))
})


it.each(['before-grace','after-visible','wrong-parent','wrong-turn','denied','ambiguous','missing-context','manual','completion-before-review'])(
 "460 admission:no-human-action: native child hook → actual route/PTY notice lifecycle: %s", async mode => {
  const child = '01a0cf09-a01d-71b0-8354-8901152c1970'
  const dir = fs.mkdtempSync(join(tmpdir(),'hw190-child-route-'))
  try {
   const path = join(dir,'rollout.jsonl')
   fs.writeFileSync(path,[
    {type:'session_meta',payload:{id:child,session_id:provider,thread_source:'subagent',source:{subagent:{thread_spawn:{parent_thread_id:provider}}}}},
    {type:'turn_context',payload:{turn_id:mode==='missing-context'?'other-turn':'child-turn',root_turn_id:'root-turn'}},
   ].map(x=>JSON.stringify(x)).join('\n')+'\n')
   const fields = {session_id:provider,agent_id:child,turn_id:'child-turn',transcript_path:path,cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
   if(mode==='manual') f.mode='manual'
   await event('blocked','PermissionRequest','', 'worker','Bash',fields)
   if(mode==='ambiguous') await event('blocked','PermissionRequest','', 'worker','Bash',fields)
   if(mode==='completion-before-review') await event('working','PostToolUse','native-call', 'worker','Bash',fields)
   const waiting = f.runtime.getCodexPendingRequests('worker')
   expect(waiting).toHaveLength(mode==='ambiguous'?2:1)
   if(mode==='after-visible') {
    await vi.advanceTimersByTimeAsync(GRACE + 1)
    expect(f.native).toHaveLength(0)
   }
   f.reviewText=approvedReview('fixture-long-command',mode==='wrong-parent'?provider:child,mode==='wrong-turn'?'child-turn':'root-turn',mode==='denied'?'deny':'allow')
   await vi.advanceTimersByTimeAsync(GRACE + 1001)
   if(mode==='before-grace'||mode==='after-visible') {
    expect(f.runtime.getAgentStates().worker).toBe('working')
    expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
    // 341 (supersedes 279 r3 rule b): approved before the grace → no card, run or not.
    if(mode==='before-grace') { expect(f.native).toHaveLength(0); expect(f.sent.filter(n=>n.title&&!n.resolvedAttentionKey&&!n.quiet)).toEqual([]) }
    else expect(f.native).toHaveLength(0)
   } else {
    expect(f.runtime.getAgentStates().worker).toBe('blocked')
    expect(f.runtime.getCodexPendingRequests('worker')).toEqual(waiting)
    expect(f.native).toHaveLength(mode === 'manual' ? 1 : 0)
   }
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
 })

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
