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
const f=vi.hoisted(()=>({reviewText:'',runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',historyWait:null as Promise<void>|null,navigate:vi.fn(),hooks:[] as any[],diagnostics:[] as any[]}))
vi.mock('./codex-approval-evidence', async importOriginal => {
 const actual = await importOriginal<typeof import('./codex-approval-evidence')>()
 return { ...actual, readCodexGuardianReviews: async () => actual.parseCodexGuardianReviews(f.reviewText) }
})
vi.mock('electron',()=>({BrowserWindow:{getAllWindows:()=>[{isFocused:()=>false,isMinimized:()=>false,webContents:{send:(_channel:string,payload:any)=>f.sent.push(payload)}}]},Notification:class {
 static isSupported(){return true};on(){};show(){f.native.push(this)};close=vi.fn()
},app:{getName:()=> 'Workspace',focus:()=>f.navigate()}}))
vi.mock('./settings',()=>({getAgentApprovalSync:()=>f.mode,getNotificationPrefsSync:()=>({nativeEnabled:true,minSeverity:'info',muteAll:false})}))
vi.mock('./logger',()=>({getLogger:(scope:string)=>({info:(message:string,data:any)=>f.diagnostics.push({scope,message,...data}),warn:vi.fn()})}))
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
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.reviewText='';f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.historyWait=null;f.navigate.mockClear();f.hooks=[];f.diagnostics=[]})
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
 f.hooks.push(body)
 const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
 await handleAgentState({body} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500);return res
}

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

it("460 human:native-permission: ADA manual child permission survives valid guardian allow, unrelated output/completion and optional async input", async () => {
 const child='01a0cf09-a01d-71b0-8354-8901152c1970';const dir=fs.mkdtempSync(join(tmpdir(),'ada-manual-'))
 try {
  const path=join(dir,'rollout.jsonl')
  fs.writeFileSync(path,[{type:'session_meta',payload:{id:child,session_id:provider,thread_source:'subagent',source:{subagent:{thread_spawn:{parent_thread_id:provider}}}}},{type:'turn_context',payload:{turn_id:'local',root_turn_id:'root-turn'}}].map(x=>JSON.stringify(x)).join('\n')+'\n')
  f.mode='manual'
  await event('blocked','PermissionRequest','', 'worker','Bash',{session_id:provider,agent_id:child,turn_id:'local',transcript_path:path,cwd:'/fixture',tool_input:{command:'fixture-long-command'}})
  const pending=f.runtime.getCodexPendingRequests('worker');expect(pending).toHaveLength(1)
  f.reviewText=approvedReview('fixture-long-command',child)
  await event('working','PostToolUse','unrelated')
  await event('working','PreToolUse','optional','worker','functions.request_user_input_async')
  await vi.advanceTimersByTimeAsync(60000)
  expect(f.runtime.getCodexPendingRequests('worker')).toEqual(pending)
  expect(f.runtime.getAgentStates().worker).toBe('blocked')
  expect(f.native).toHaveLength(1);expect(f.native[0].close).not.toHaveBeenCalled()
  expect(f.sent.some(n=>n.resolvedAttentionKey)).toBe(false)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
it('ADA child automatic allow cannot retire a concurrent root permission or another pane request', async()=>{
 const child='01a0cf09-a01d-71b0-8354-8901152c1970';const dir=fs.mkdtempSync(join(tmpdir(),'ada-sibling-'))
 try{
  const path=join(dir,'rollout.jsonl');fs.writeFileSync(path,[{type:'session_meta',payload:{id:child,session_id:provider,thread_source:'subagent',source:{subagent:{thread_spawn:{parent_thread_id:provider}}}}},{type:'turn_context',payload:{turn_id:'local',root_turn_id:'root-turn'}}].map(x=>JSON.stringify(x)).join('\n')+'\n')
  await observedPermission('root-manual')
  await event('blocked','PermissionRequest','other-request','other','Bash',{session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}})
  await event('blocked','PermissionRequest','child-request','worker','Bash',{session_id:provider,agent_id:child,turn_id:'local',transcript_path:path,cwd:'/fixture',tool_input:{command:'fixture-long-command'}})
  await vi.advanceTimersByTimeAsync(GRACE + 1)
  f.reviewText=approvedReview('fixture-long-command',child)
  await vi.advanceTimersByTimeAsync(2001)
  expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:root-manual'])
  expect(f.runtime.getCodexPendingRequests('other')).toEqual(['call:other-request'])
  expect(f.runtime.getAgentStates().worker).toBe('blocked');expect(f.runtime.getAgentStates().other).toBe('blocked')
  const resolved=f.sent.filter(n=>n.resolvedAttentionKey).map(n=>n.resolvedAttentionKey)
  expect(resolved).toEqual([JSON.stringify(['pane:worker-pane','worker:child-request'])])
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
it("460 admission:no-human-action: ADA root completion with a different native ID preserves the documented unresolved ambiguity", async()=>{
 const fields={session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
 await event('blocked','PermissionRequest','', 'worker','Bash',fields)
 const pending=f.runtime.getCodexPendingRequests('worker')
 await event('working','PostToolUse','native-call', 'worker','Bash',fields)
 f.reviewText=approvedReview()
 await vi.advanceTimersByTimeAsync(GRACE + 1001)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(pending)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 expect(f.native).toHaveLength(0)
})


it.each([false, true])('ROOT native pre/permission/post join retires only the phantom block, visible=%s', async visible => {
 const fields={session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
 await event('working','PreToolUse','native-call','worker','Bash',fields)
 await vi.advanceTimersByTimeAsync(1)
 await event('blocked','PermissionRequest','','worker','Bash',fields)
 const pending=f.runtime.getCodexPendingRequests('worker')
 expect(pending).toHaveLength(1)
 const reviews=approvedReview()
 await vi.advanceTimersByTimeAsync(30)
 await event('working','PostToolUse','native-call','worker','Bash',fields)
 // 341: its own invocation ran inside the hold, so the hold ends with no card (it used to show until the review).
 if (visible) { await vi.advanceTimersByTimeAsync(GRACE + 1); expect(f.native).toHaveLength(0); expect(f.runtime.getCodexPendingRequests('worker')).toEqual([]) }
 f.reviewText=reviews
 await vi.advanceTimersByTimeAsync(GRACE + 1001)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.runtime.getAgentStates().worker).toBe('working')
 const permission=f.hooks.find(h=>h.event==='PermissionRequest')
 expect(permission.toolUseId).toBeUndefined()
 expect(permission.observationId).toBe(pending[0].slice(5))
 if (!visible) expect(f.diagnostics).toContainEqual(expect.objectContaining({message:'Observed approval resolved',requestId:permission.observationId,invocationId:'native-call',reason:'native-pre-post-invocation'}))
 const trace={visible,events:f.hooks.map(({event,toolUseId,observationId,providerSessionId,rootTurnId,actionKey,observedAt})=>({event,nativeToolUseId:toolUseId??null,observationId:observationId??null,providerSessionId,rootTurnId,actionKey,observedAt})),diagnostics:f.diagnostics,pendingBefore:pending,pendingAfter:f.runtime.getCodexPendingRequests('worker')}
 if(process.env.ROOT_APPROVAL_TRACE) fs.appendFileSync(process.env.ROOT_APPROVAL_TRACE,JSON.stringify(trace)+'\n')
 expect(f.native).toHaveLength(0)
 expect(f.sent.filter(n=>n.resolvedAttentionKey).map(n=>n.resolvedAttentionKey)).toEqual([JSON.stringify(['pane:worker-pane',`worker:${pending[0].slice(5)}`])])
})

// 341: 'pending' (no review read, its own invocation ran) left this list: the run settles it at the hold's end (above).
it.each(['deny','manual','second-pre','second-permission','wrong-completion','wrong-turn','other-pane','mode-changed'])(
 'ROOT preserves native obligation for %s despite same action/output', async mode => {
  const fields={session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
  if(mode==='manual') f.mode='manual'
  await event('working','PreToolUse','native-call','worker','Bash',fields)
  if(mode==='second-pre') await event('working','PreToolUse','concurrent-native','worker','Bash',fields)
  await vi.advanceTimersByTimeAsync(1)
  await event('blocked','PermissionRequest','','worker','Bash',fields)
  if(mode==='second-permission') await event('blocked','PermissionRequest','','worker','Bash',fields)
  const pending=f.runtime.getCodexPendingRequests('worker')
  const reviews=approvedReview('fixture-long-command',provider,'root-turn',mode==='deny'?'deny':'allow')
  await vi.advanceTimersByTimeAsync(30)
  await event('working','PostToolUse',mode==='wrong-completion'?'unrelated-native':'native-call',mode==='other-pane'?'other':'worker','Bash',mode==='wrong-turn'?{...fields,turn_id:'other-turn'}:fields)
  // Generic output and optional asynchronous questions never retire a request.
  await event('working','PostToolUse','unrelated-output')
  await event('working','PreToolUse','async-question','worker','functions.request_user_input_async')
  if(mode==='mode-changed') f.mode='manual'
  if(mode!=='pending') f.reviewText=reviews
  await vi.advanceTimersByTimeAsync(GRACE + 1001)
  expect(f.runtime.getCodexPendingRequests('worker')).toEqual(pending)
  expect(f.runtime.getAgentStates().worker).toBe('blocked')
  expect(f.sent.some(n=>n.resolvedAttentionKey)).toBe(false)
 })

it('ROOT command PRE is evidence only and never clears a real question', async()=>{
 await event('awaiting','PreToolUse','question','worker','functions.request_user_input')
 const pending=f.runtime.getCodexPendingRequests('worker')
 await event('working','PreToolUse','native-call','worker','Bash',{session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}})
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(pending)
 expect(f.runtime.getAgentStates().worker).toBe('awaiting')
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
