import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
const f=vi.hoisted(()=>({runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',historyWait:null as Promise<void>|null,navigate:vi.fn()}))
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
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.historyWait=null;f.navigate.mockClear()})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()})
async function event(state:string,event:string,id='one',paneId='worker'){
 const {handleAgentState}=await import('./agent-state-route')
 const {codexStateScript}=await import('./codex-hooks')
 const callbacks:Record<string,(data?:string)=>void>={};let body:any
 runInNewContext(codexStateScript('/fixture-key',7020),{
  setTimeout:()=>1,process:{env:{HORMESIS_PANE_ID:paneId},exit:()=>{},stdin:{setEncoding:()=>{},on:(name:string,cb:any)=>{callbacks[name]=cb}}},
  require:(name:string)=>name==='node:crypto'?crypto:name==='node:fs'?{readFileSync:()=> 'fixture-key'}:{request:()=>({on:()=>{},end:(raw:string)=>{body=JSON.parse(raw)}})},
 })
 callbacks.data(JSON.stringify({hook_event_name:event,tool_name:'fixture',tool_input:{command:'same-shape'},tool_use_id:id||undefined}));callbacks.end()
 expect(body.state).toBe(state)
 const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
 await handleAgentState({body} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500);return res
}
const log=(...a:any[])=>process.stderr.write('\nPROBE '+a.join(' ')+'\n')
it('explicit escalation / authored question from a Codex pane, then its turn ends',async()=>{
 const {pushToast}=await import('./toast')
 const {applyCodexLifecycle}=await import('./agent-state-route')
 pushToast({severity:'warn',ttlMs:0,title:'Needs you',detail:'Pick option A or B',source:{tabId:'worker'},agentNotice:{kind:'question',paneId:'worker-pane',sessionId:'worker',humanRequest:{basis:'explicit-escalation',reason:'Pick'}}})
 const card=f.sent.at(-1)
 log('escalation card quiet=',card.quiet,'attentionKey=',card.attentionKey,'natives=',f.native.length)
 applyCodexLifecycle('worker','idle')  // api-server Codex Stop path
 const res=f.sent.find(n=>n.resolvedAttentionKey)
 log('after Stop: resolvedAttentionKey=',res?.resolvedAttentionKey,'matches card=',res?.resolvedAttentionKey===card.attentionKey,'native closed=',f.native[0]?.close.mock.calls.length)
})
it('10s grace: review 9s + cmd 0.5s, and review 11s',async()=>{
 await event('blocked','PermissionRequest','a'); await vi.advanceTimersByTimeAsync(9500); await event('working','PostToolUse','a'); await vi.advanceTimersByTimeAsync(11000)
 log('9.5s total: nonquiet=',f.sent.filter(n=>!n.resolvedAttentionKey&&!n.quiet).length,'natives=',f.native.length)
 await event('blocked','PermissionRequest','b'); await vi.advanceTimersByTimeAsync(11000)
 log('11s pending: nonquiet=',f.sent.filter(n=>!n.resolvedAttentionKey&&!n.quiet).length,'natives=',f.native.length)
 await event('idle','Interrupt','')
 log('after interrupt: resolved=',f.sent.filter(n=>n.resolvedAttentionKey).map(n=>n.resolvedAttentionKey).join('|'),'native closed=',f.native[0]?.close.mock.calls.length,'state=',f.runtime.getAgentStates().worker)
})
