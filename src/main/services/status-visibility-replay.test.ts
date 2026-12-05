import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
const f=vi.hoisted(()=>({verdict:undefined as any,reviewText:'',runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',historyWait:null as Promise<void>|null,navigate:vi.fn(),hooks:[] as any[],diagnostics:[] as any[]}))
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
 const names=['setCodexLifecycle','getCodexPendingRequests','getAgentStates','agentStateOf','codexStateOf','getAgentActivity','getAgentLastOutput','programStatusFields']
 const methods=cls.members.filter(m=>m.name&&names.includes(m.name.getText(file))).map(m=>m.getText(file)).join('\n')
 const source=`class Probe { sessions=new Map([['worker',{id:'worker',kind:'codex'}],['other',{id:'other',kind:'codex'}]]);codexLifecycle=new Map([['worker','working'],['other','working']]);codexWaitingTools=new Map();codexCompletedCalls=new Map();monitoring={get:()=>null};getSession(id){return this.sessions.get(id)};kickStateProbes(){};noteHookSeen(id){const s=this.sessions.get(id);if(s)s.hookSeenAt=Date.now()};confirmSubmit(){};${methods}}`
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 // D30: the display-evidence probes are not lifecycle; stub them, keep the real settle step.
 return new Function('isAgentSession','settleAgentState','limitNoticeLifecycleChanged',js+';return new Probe()')(()=>true,settleAgentState,()=>{})
}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.verdict=undefined;f.reviewText='';f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.historyWait=null;f.navigate.mockClear();f.hooks=[];f.diagnostics=[]})
afterEach(async()=>{
 if(process.env.STATUS_GUARD_PATH && /(?:ROOT|ADA) /.test(expect.getState().currentTestName??'')){
  const pane={kind:'codex',sessionId:'worker',paneId:'worker-pane',tabId:'worker-tab',domainId:null,cwd:'/fixture',tabTitle:'Status probe',displayName:'Status probe',agentIdentity:{name:'Status probe',role:'Verifier',source:'user'},codexSessionId:provider,group:'Backend',lastActivityMs:1}
  const agentsList=buildAgentList({panes:[pane] as any,activity:f.runtime.getAgentActivity(),selfSession:null,resolveProjectName:()=>null})
  const packed=await realIpcRows([pane]).packed(null,{since:null});const rows=unpackAgentPanes<any>(packed)
  fs.appendFileSync(process.env.STATUS_GUARD_PATH,JSON.stringify({name:expect.getState().currentTestName,at:Date.now(),rows,packed,agentsList,notifications:f.sent,hooks:f.hooks,diagnostics:f.diagnostics,pending:f.runtime.getCodexPendingRequests('worker')})+'\n')
 }
 vi.clearAllTimers();vi.useRealTimers()
})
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

import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { buildAgentList } from './agent-list'
import { classifyPaneLiveness } from './agent-liveness'
import { probeExecutionCapability } from './agent-runtime-capability'
import { packAgentPanes, packAgentPanesDelta, unpackAgentPanes } from '../../shared/agent-panes-wire'
import { AUTO_REVIEW_NOTICE_GRACE_MS as GRACE } from './agent-state-route'

function realIpcRows(panes: any[], pollActivity:()=>Promise<Map<string,unknown>>=async()=>new Map()) {
 const source=readFileSync('src/main/ipc/handlers.ts','utf8')
 const start=source.indexOf('const agentPaneRows = async () => {')
 const registration=source.slice(start,source.indexOf('  ipcMain.on(IPC.TERMINAL_NUDGE_REPAINT',start))
 const handlers:Record<string,any>={}
 const deps={ipcMain:{handle:(name:string,fn:any)=>{handlers[name]=fn}},IPC:{TERMINAL_AGENT_PANES:'rows',TERMINAL_AGENT_PANES_POLL:'packed'},ptyManager:f.runtime,tabStore:{listActiveAgentPanes:()=>panes},agentActivity:{poll:pollActivity},agentLivenessHost:()=>({livenessOf:()=>f.verdict}),visibleAgentStatus,restartResume:()=>({list:()=>[]}),packAgentPanes,packAgentPanesDelta,accountStore:()=>({snapshot:()=>({profiles:[]})}),DEFAULT_CLAUDE_ACCOUNT_ID:'default',pendingMoveOf:()=>null,contextCaps:()=>({last:()=>null}),paneWaitOf:()=>undefined}
 new Function(...Object.keys(deps),ts.transpileModule(registration,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(...Object.values(deps))
 return handlers
}
it('STATUS exports native-like state through actual lifecycle, agents.list, IPC and packing',async()=>{
 f.runtime.sessions.delete('other')
 const fields={session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
 const pane={kind:'codex',sessionId:'worker',paneId:'worker-pane',tabId:'worker-tab',domainId:null,cwd:'/fixture',tabTitle:'Status probe',displayName:'Status probe',agentIdentity:{name:'Status probe',role:'Verifier',source:'user'},codexSessionId:provider,group:'Backend',lastActivityMs:1}
 const ipc=realIpcRows([pane]);const stages:any[]=[]
 const snapshot=async(name:string,extra:Record<string,unknown>={})=>{
  const state=f.runtime.getAgentStates()[pane.sessionId]
  const capability=await probeExecutionCapability({state,now:Date.now(),loadedHost:extra.runtimeUnavailable?undefined:'/fixture/codex-code-mode-host',reportedHost:extra.runtimeUnavailable?'/fixture/missing/codex-code-mode-host':undefined},async()=>{throw Object.assign(new Error('fixture missing host'),{code:'ENOENT'})})
  const verdict=classifyPaneLiveness({kind:'codex',now:Date.now(),startedAt:Date.now()-120000,lastAgentOutputAt:0,agentProcessAlive:f.runtime.sessions.has(pane.sessionId),deferred:!!f.runtime.sessions.get(pane.sessionId)?.suspendedUntilReveal,conversationPath:'/fixture/root.jsonl',conversationWrittenAt:1,capability})
  f.verdict={...verdict,observedAt:Date.now()}
  const list=buildAgentList({sessionFacts:id=>f.runtime.getSession(id),panes:[pane] as any,activity:f.runtime.getAgentActivity(),selfSession:null,resolveProjectName:()=>null,liveness:()=>f.verdict,now:Date.now()})
  const packed=await ipc.packed(null,{since:null});const rows=unpackAgentPanes<any>(packed)
  // 437 ruling 5: agents.list names the one projection the IPC row spells as unknown + suspended: `asleep`. Every
  // other state agrees exactly.
  const asleep=rows![0].state==='unknown'&&rows![0].availability==='suspended'
  expect((list.agents[0] as any).state).toBe(asleep?'asleep':rows![0].state)
  if(name==='suspended') expect(asleep).toBe(true)
  stages.push({name,at:Date.now(),agentsList:list,rows,packed,pending:f.runtime.getCodexPendingRequests('worker'),notifications:structuredClone(f.sent),hooks:structuredClone(f.hooks),diagnostics:structuredClone(f.diagnostics),...extra})
 }
 await event('working','UserPromptSubmit','', 'worker','Bash',fields)
 await snapshot('working')
 await vi.advanceTimersByTimeAsync(60000)
 await snapshot('working-silent')
 await event('working','PreToolUse','root-command','worker','Bash',fields)
 await vi.advanceTimersByTimeAsync(1)
 await event('blocked','PermissionRequest','','worker','Bash',fields)
 const review=approvedReview();await vi.advanceTimersByTimeAsync(30)
 await event('working','PostToolUse','root-command','worker','Bash',fields)
 await snapshot('auto-complete-before-poll')
 f.reviewText=review;await vi.advanceTimersByTimeAsync(1001)
 await snapshot('auto-settled')
 const {applyCodexLifecycle}=await import('./agent-state-route')
 applyCodexLifecycle('worker','idle')
 await snapshot('turn-completed')
 await event('working','UserPromptSubmit','','worker','Bash',fields)
 await event('working','PreToolUse','optional','worker','functions.request_user_input_async')
 await snapshot('optional-question')
 f.mode='manual'
 await event('blocked','PermissionRequest','','worker','Bash',fields)
 await snapshot('manual-blocked')
 await event('working','PostToolUse','unrelated-native','worker','Bash',fields)
 await vi.advanceTimersByTimeAsync(60000)
 await snapshot('manual-still-blocked')
 applyCodexLifecycle('worker','idle')
 await snapshot('manual-turn-completed')
 await event('working','UserPromptSubmit','','worker','Bash',fields)
 await event('awaiting','PreToolUse','real-question','worker','functions.request_user_input',{session_id:provider,turn_id:'root-turn',tool_input:{questions:[{question:'Which branch should I use?'}]}})
 await snapshot('real-question')
 applyCodexLifecycle('worker','idle')
 await snapshot('question-turn-completed')
 await snapshot('parked-draft',{inbox:{worker:{count:1,oldestAt:1,parkedSince:1,reason:'human draft',draft:true,kept:true}}})
 f.runtime.sessions.get('worker').pendingAutoCommand='resume fixture'
 await snapshot('pending-launch')
 f.runtime.sessions.get('worker').pendingAutoCommand=null
 f.runtime.sessions.get('worker').suspendedUntilReveal=true
 await snapshot('suspended')
 f.runtime.sessions.get('worker').suspendedUntilReveal=false
 f.runtime.sessions.delete('worker')
 await snapshot('exited')
 const archivedPacked=await realIpcRows([]).packed(null,{since:null})
 stages.push({name:'archived',at:Date.now(),agentsList:buildAgentList({panes:[],archived:[{...pane,archivedAt:Date.now(),archiveReason:'fixture'}] as any,activity:new Map(),selfSession:null,resolveProjectName:()=>null}),rows:[],packed:archivedPacked,pending:[],notifications:structuredClone(f.sent)})
 pane.sessionId='resumed-pty'
 f.runtime.sessions.set(pane.sessionId,{id:pane.sessionId,kind:'codex'})
 f.runtime.codexLifecycle.set(pane.sessionId,'working')
 await snapshot('resumed-same-pane-root')
 f.runtime.codexLifecycle.set(pane.sessionId,'idle')
 await snapshot('runtime-unavailable',{runtimeUnavailable:true})
 if(process.env.STATUS_REPLAY_PATH) fs.writeFileSync(process.env.STATUS_REPLAY_PATH,JSON.stringify({provenance:'synthetic native-like hooks; actual lifecycle/list/IPC/packing; isolated PTY/process/DB sinks',stages},null,2)+'\n')
})

it('STATUS IPC cannot publish a pre-await working snapshot after a native manual block',async()=>{
 f.mode='manual'
 let finish!:(x:Map<string,unknown>)=>void
 const ipc=realIpcRows([{kind:'codex',sessionId:'worker',paneId:'worker-pane',tabId:'worker-tab',domainId:null}],()=>new Promise(r=>{finish=r}))
 const inFlight=ipc.rows()
 await event('blocked','PermissionRequest','manual-call','worker','Bash')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 finish(new Map())
 expect((await inFlight)[0].state).toBe('blocked')
})

it('STATUS native synchronous user question is human-owned without generic awaiting escalation',async()=>{
 await event('awaiting','PreToolUse','user-question','worker','functions.request_user_input',{tool_input:{questions:[{question:'Which branch?'}]}})
 expect(f.sent).toContainEqual(expect.objectContaining({intendedResponder:expect.objectContaining({kind:'human',basis:'direct-user'})}))
})

it('STATUS startup scheduler row agrees between API and IPC before a PTY exists',async()=>{
 const pane={kind:'codex',sessionId:'not-spawned',paneId:'queued',tabId:'tab',domainId:null,restoring:true}
 const list=buildAgentList({panes:[pane] as any,activity:new Map(),selfSession:null,resolveProjectName:()=>null})
 const ipc=realIpcRows([pane])
 expect((list.agents[0] as any).state).toBe((await ipc.rows())[0].state)
})

it('STATUS explicit deferred and unavailable execution reach API and IPC without false idle',async()=>{
 const pane={kind:'codex',sessionId:'worker',paneId:'worker-pane',tabId:'tab',domainId:null}
 f.runtime.codexLifecycle.set('worker','idle')
 for(const reason of ['suspended','runtime-unavailable','exited'] as const){
  f.runtime.sessions.get('worker').suspendedUntilReveal=reason==='suspended'
  f.verdict={observedAt:Date.now(),liveness:reason==='exited'?'exited':'live',detail:'fixture',capability:reason==='runtime-unavailable'?{state:reason,checkedAt:Date.now(),reason:'missing-host'}:undefined}
  const list=buildAgentList({panes:[pane] as any,activity:f.runtime.getAgentActivity(),sessionFacts:id=>f.runtime.getSession(id),liveness:()=>f.verdict,selfSession:null,resolveProjectName:()=>null})
  const rows=await realIpcRows([pane]).rows()
  expect((list.agents[0] as any).availability).toBe(reason)
  expect(rows[0].availability).toBe(reason)
  expect(rows[0].state).toBe(reason==='exited'?'gone':'unknown')
 }
})

it('ROOT completion after guardian poll remains working without answering a permission',async()=>{
 const fields={session_id:provider,turn_id:'root-turn',cwd:'/fixture',tool_input:{command:'fixture-long-command'}}
 await event('working','PreToolUse','after-poll','worker','Bash',fields)
 await vi.advanceTimersByTimeAsync(1)
 await event('blocked','PermissionRequest','','worker','Bash',fields)
 f.reviewText=approvedReview();await vi.advanceTimersByTimeAsync(GRACE + 1001)
 await event('working','PostToolUse','after-poll','worker','Bash',fields)
 await vi.advanceTimersByTimeAsync(2001)
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
})
it('STATUS execution projection preserves native input and ignores older native-era, future or unclocked negative probes',()=>{
 const now=500000
 for(const state of ['blocked','awaiting'] as const)expect(visibleAgentStatus(state,false,{}, {observedAt:now,liveness:'exited'},now).state).toBe(state)
 for(const at of [undefined,now+1]) expect(visibleAgentStatus('working',false,{}, {observedAt:at,liveness:'exited'},now).state).toBe('working')
 expect(visibleAgentStatus('working',false,{hookSeenAt:now},{observedAt:now-1,liveness:'exited'},now).state).toBe('working')
 expect(visibleAgentStatus('working',false,{agentStartedAt:now},{liveness:'live',capability:{state:'runtime-unavailable',checkedAt:now-1}},now).state).toBe('working')
 expect(visibleAgentStatus('working',false,{hookSeenAt:now-1},{observedAt:now,liveness:'exited'},now)).toEqual({state:'gone',availability:'exited'})
 // 298: a resume that has not fired is no launch in flight: asleep. A launch line typed and waiting on the shell prompt is.
 expect(visibleAgentStatus('idle',false,{pendingAutoCommand:'resume'},undefined,now)).toEqual({state:'unknown',availability:'suspended'})
 expect(visibleAgentStatus('starting',false,{launchPending:{},agentStartedAt:now},undefined,now)).toEqual({state:'starting',availability:'pending'})
})

it('STATUS expiration of a negative probe cannot resurrect a working label',()=>{
 expect(visibleAgentStatus('working',false,{hookSeenAt:1},{observedAt:2,liveness:'exited'},200000)).toEqual({state:'unknown',availability:'execution-unconfirmed'})
 expect(visibleAgentStatus('working',false,{hookSeenAt:1},{liveness:'live',capability:{state:'runtime-unavailable',checkedAt:2}},200000)).toEqual({state:'unknown',availability:'execution-unconfirmed'})
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
