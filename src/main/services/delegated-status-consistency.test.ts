import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { AUTO_REVIEW_NOTICE_GRACE_MS as GRACE } from './agent-state-route'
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
it('quiets a short automatic review until its exact completion and restores actual lifecycle',async()=>{
 await event('blocked','PermissionRequest')
 expect(f.sent.filter(n=>!n.resolvedAttentionKey)).toHaveLength(0)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 await event('working','PostToolUse')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.native).toHaveLength(0);expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['pane:worker-pane','worker:one']))
})
it("460 admission:no-human-action: unrelated parallel work and generic working cannot clear a pending obligation",async()=>{
 await event('blocked','PermissionRequest')
 await event('working','PostToolUse','unrelated')
 f.runtime.setCodexLifecycle('worker','working')
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 // Round 2 amendment: still pending after the grace = human-owned native permission.
 expect(f.sent.filter(n=>n.title && !n.quiet)).toEqual([])
 expect(f.native).toHaveLength(0)
 await event('working','PostToolUse')
 expect(f.runtime.getAgentStates().worker).toBe('working');expect(f.native).toHaveLength(0)
})
it('does not resurrect a blocker when the exact completion arrives before its permission hook',async()=>{
 await event('working','PostToolUse')
 await event('blocked','PermissionRequest')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.runtime.getAgentStates().worker).toBe('working');expect(f.sent).toHaveLength(0);expect(f.native).toHaveLength(0)
})
it("460 human:native-permission: manual human permissions bypass grace and resolve only by their matching completion",async()=>{
 f.mode='manual';await event('blocked','PermissionRequest')
 expect(f.sent.at(-1)).toMatchObject({quiet:false,intendedResponder:{kind:'human'}})
 expect(f.native).toHaveLength(1)
 await event('working','PostToolUse','different')
 expect(f.native[0].close).not.toHaveBeenCalled()
 await event('working','PostToolUse')
 expect(f.native[0].close).toHaveBeenCalledOnce()
})
it("460 admission:no-human-action: missing identity remains pending without gaining interruption authority",async()=>{
 await event('blocked','PermissionRequest','')
 expect(f.sent.filter(n=>n.title && !n.quiet)).toEqual([])
 await event('working','PostToolUse','different')
 expect(f.sent.some(n=>n.resolvedAttentionKey)).toBe(false)
})
it("460 admission:no-human-action: restored/different PTY completion cannot settle the old session obligation",async()=>{
 await event('blocked','PermissionRequest')
 await event('working','PostToolUse','one','other')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.runtime.getAgentStates().worker).toBe('blocked');expect(f.sent.filter(n=>n.title && !n.quiet)).toEqual([])
})
it("460 admission:no-human-action: repeated same-call permission bursts do not postpone fallback or create repeated native banners",async()=>{
 await event('blocked','PermissionRequest')
 await vi.advanceTimersByTimeAsync(GRACE - 1000)
 await event('blocked','PermissionRequest')
 await vi.advanceTimersByTimeAsync(1001)
 expect(f.native).toHaveLength(0)
 expect(f.navigate).not.toHaveBeenCalled()
})

it("460 admission:no-human-action: matching completion during asynchronous attribution cannot resurrect the alert",async()=>{
 let finish!:()=>void
 f.historyWait=new Promise<void>(resolve=>{finish=resolve})
 const beginning=event('blocked','PermissionRequest')
 await vi.waitFor(()=>expect(f.runtime.getAgentStates().worker).toBe('blocked'))
 await vi.advanceTimersByTimeAsync(GRACE)
 // Round 2 amendment: a native permission still pending after the grace reaches
 // the human without awaiting the stalled attribution lookup.
 expect(f.native).toHaveLength(0)
 const alerted=f.sent.filter(n=>!n.resolvedAttentionKey).length
 await event('working','PostToolUse')
 expect(f.native).toHaveLength(0)
 finish();await beginning;await Promise.resolve();await vi.advanceTimersByTimeAsync(60000)
 // Late attribution completion cannot resurrect the resolved alert.
 expect(f.native).toHaveLength(0)
 expect(f.sent.filter(n=>!n.resolvedAttentionKey)).toHaveLength(alerted)
})


it('composed flood: five auto-reviewed calls complete during grace with zero cards or banners', async () => {
 for(let i=0;i<5;i++) {
  await event('blocked','PermissionRequest',`flood-${i}`)
  await vi.advanceTimersByTimeAsync(1000)
  await event('working','PostToolUse',`flood-${i}`)
  await vi.advanceTimersByTimeAsync(2000)
 }
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.native).toHaveLength(0)
 expect(f.sent.filter(n=>!n.resolvedAttentionKey)).toHaveLength(0)
})
it("460 admission:no-human-action: five unresolved calls remain pending without any native banner after grace", async () => {
 for(let i=0;i<5;i++) {
  await event('blocked','PermissionRequest',`unresolved-${i}`)
  await vi.advanceTimersByTimeAsync(3000)
 }
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.sent.filter(n=>!n.resolvedAttentionKey && !n.quiet)).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})


it.each(['Interrupt','UserPromptSubmit'])("460 human:native-permission: explicit %s settles denied/manual pending requests and closes their notices", async (boundary) => {
 f.mode='manual'
 await event('blocked','PermissionRequest','denied')
 expect(f.native).toHaveLength(1)
 await event(boundary==='Interrupt'?'idle':'working',boundary,'')
 expect(f.runtime.getAgentStates().worker).toBe(boundary==='Interrupt'?'idle':'working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.sent.some(n=>n.resolvedAttentionKey===JSON.stringify(['pane:worker-pane','worker:denied']))).toBe(true)
 expect(f.native[0].close).toHaveBeenCalledOnce()
 await vi.advanceTimersByTimeAsync(60000)
 expect(f.native).toHaveLength(1)
})
// 279 r3 (the agent, 2 Oct, fail safe): a new turn is no proof the command ran, so it raises the held card once.
it("460 admission:no-human-action: auto denial followed by a new user turn ends grace without an interrupt",async()=>{
 await event('blocked','PermissionRequest','auto-denied')
 await vi.advanceTimersByTimeAsync(5001)
 await event('working','UserPromptSubmit','')
 await vi.advanceTimersByTimeAsync(60000)
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.native).toHaveLength(0)
})
it("460 human:native-permission: hookless Stop retires requests through the same wrapper used by the API",async()=>{
 f.mode='manual';await event('blocked','PermissionRequest','stopped')
 const {applyCodexLifecycle}=await import('./agent-state-route')
 applyCodexLifecycle('worker','idle')
 expect(f.runtime.getAgentStates().worker).toBe('idle')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.native[0].close).toHaveBeenCalledOnce()
 await event('blocked','PermissionRequest','stopped')
 expect(f.runtime.getAgentStates().worker).toBe('idle')
 expect(f.native).toHaveLength(1)
})
it('latency fallback covers a 7s review plus 1s command, but does not pretend to observe approval',async()=>{
 await event('blocked','PermissionRequest','latency')
 await vi.advanceTimersByTimeAsync(8000)
 expect(f.native).toHaveLength(0)
 await event('working','PostToolUse','latency')
 await vi.advanceTimersByTimeAsync(3000)
 expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: a long command without a decision event remains pending without interrupting",async()=>{
 await event('blocked','PermissionRequest','long-approved')
 await vi.advanceTimersByTimeAsync(GRACE + 1)
 expect(f.native).toHaveLength(0)
 expect(f.runtime.getAgentStates().worker).toBe('blocked')
 await vi.advanceTimersByTimeAsync(20000)
 await event('working','PostToolUse','long-approved')
 expect(f.runtime.getAgentStates().worker).toBe('working')
 expect(f.native).toHaveLength(0)
})

it("460 human:native-permission: explicit turn boundary also retires the legacy missing-ID permission observation",async()=>{
 f.mode='manual';await event('blocked','PermissionRequest','')
 expect(f.sent.at(-1).quiet).toBe(false)
 await event('idle','Interrupt','')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(f.sent.at(-1).resolvedAttentionKey).toBe(JSON.stringify(['codex-native-permission','pane:worker-pane','worker']))
 expect(f.native[0].close).toHaveBeenCalledOnce()
})


it.each(['Stop','Interrupt','UserPromptSubmit'].flatMap(boundary=>['escalation','authored-question'].map(kind=>({boundary,kind}))))("460 human:declared-decision / default:question: $kind survives $boundary while owned permission incidents resolve",async({boundary,kind})=>{
 const {pushToast}=await import('./toast')
 const {applyCodexLifecycle}=await import('./agent-state-route')
 pushToast({severity:'warn',ttlMs:0,title:kind,source:{tabId:'worker'},agentNotice:{kind:'question',paneId:'worker-pane',sessionId:'worker',
  // 341: both are declared asks (an undeclared one with no producer stamp never alerts).
  ...(kind==='escalation'?{humanRequest:{basis:'explicit-escalation' as const,reason:'Human decision'},needsYou:{ask:'escalation' as const,need:'decision' as const}}:{needsYou:{ask:'question' as const}})}})
 const protectedCard=f.sent.at(-1);expect(f.native).toHaveLength(0)
 expect(protectedCard.quiet).toBe(kind === 'authored-question');expect(protectedCard.attentionKey).toBe('pane:worker-pane')
 f.mode='manual';await event('blocked','PermissionRequest','')
 const legacyCard=f.sent.at(-1)
 await event('blocked','PermissionRequest','identified')
 const identifiedCard=f.sent.at(-1)
 expect(legacyCard.attentionKey).not.toBe(protectedCard.attentionKey)
 if(boundary==='Stop') applyCodexLifecycle('worker','idle')
 else await event(boundary==='Interrupt'?'idle':'working',boundary,'')
 const resolved=f.sent.filter(n=>n.resolvedAttentionKey).map(n=>n.resolvedAttentionKey)
 expect(resolved).toContain(legacyCard.attentionKey)
 expect(resolved).toContain(identifiedCard.attentionKey)
 expect(resolved).not.toContain(protectedCard.attentionKey)
 expect(protectedCard.attention.channel).toBe(kind === 'escalation' ? 'next-sitting' : 'board')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
