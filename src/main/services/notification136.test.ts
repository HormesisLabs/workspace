import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
const f=vi.hoisted(()=>({userData:'',sent:[] as any[], native:[] as any[], inbox:[] as any[], receipts:[] as any[], group:'Lead', state:'blocked', fail:false, follow:false, mute:false, kind:'codex'}))
vi.mock('electron',()=>({BrowserWindow:{getAllWindows:()=>[{isFocused:()=>false,isMinimized:()=>false,webContents:{send:(_:string,p:any)=>f.sent.push(p)}}]},Notification:class{static isSupported(){return true} on(){} show(){f.native.push(this)}},app:{getName:()=> 'Workspace',getPath:()=>f.userData}}))
vi.mock('./logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('./database',()=>({getDb:()=>{throw Error('no branding query')},domains:{}}))
vi.mock('./agent-graph/runner',()=>({getRunStatus:()=>[]}))
vi.mock('./agent-interactions',()=>({interactions:()=>({list:async()=>f.receipts})}))
vi.mock('./memory',()=>({memoryRequest:async(p:any)=>{if(f.fail)throw Error('disk unavailable');f.inbox.push(p);return {status:'available'}}}))
vi.mock('./pty-manager',()=>({ptyManager:{getAgentStates:()=>({'worker-live':f.state})}}))
vi.mock('./settings',()=>({getNotificationPrefsSync:()=>({nativeEnabled:true,minSeverity:'info',muteAll:f.mute,agentModes:f.follow?{'pane:worker-pane':'follow'}:{}})}))
vi.mock('./tab-store',()=>({tabStore:{
 findPaneBySessionId:(id:string)=>id==='worker-live'?{tabId:'worker-tab',leaf:{id:'worker-pane',sessionId:id,paneKind:f.kind,agentIdentity:{name:'Lior'}}}:id==='lead-live'?{tabId:'lead-tab',leaf:{id:'lead-pane',sessionId:id,paneKind:'claude',agentIdentity:{name:'Atlas'}}}:undefined,
 findPaneById:(id:string)=>id==='lead-pane'?{tabId:'lead-tab',leaf:{id,sessionId:'lead-live',agentIdentity:{name:'Atlas'}}}:undefined,
 get:(id:string)=>({group:id==='lead-tab'?f.group:undefined,domainId:'project'}),getTabDisplayName:(id:string)=>id==='worker-tab'?'Lior':'Atlas',
}}))
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.userData=mkdtempSync(join(tmpdir(),'notif136-'));f.sent=[];f.native=[];f.inbox=[];f.group='Lead';f.state='blocked';f.fail=false;f.follow=false;f.mute=false;f.kind='codex';f.receipts=[{id:'delivery',at:Date.now(),kind:'delegation',status:'delivered',source:{paneId:'lead-pane',sessionId:'lead-live',tabId:'lead-tab',title:'Atlas'},target:{paneId:'worker-pane',sessionId:'worker-live'}}]})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();rmSync(f.userData,{recursive:true,force:true})})
async function emit(id='prompt-1',detail='Approve the test command'){
 const {pushAttributedAgentToast}=await import('./agent-toast-routing')
 await pushAttributedAgentToast({title:'Codex needs approval',detail,severity:'warn',ttlMs:0,source:{tabId:'worker-tab',domainName:'Workspace'},agentNotice:{kind:'permission',incidentId:id?`worker-live:${id}`:undefined,legacyCodexPermission:!id}},'worker-live',undefined,undefined,()=>f.state==='blocked')
}
it("460 admission:no-human-action: records current delegation and its deadline receipt without interrupting",async()=>{
 await emit();expect(f.inbox).toHaveLength(1);expect(f.inbox[0].params.recipientId).toBe('pane:lead-pane')
 expect(f.sent.at(-1)).toMatchObject({quiet:true,waitingFor:'lead',intendedResponder:{kind:'lead',sessionId:'lead-live'}})
 // Origin agent and action lead the headline; the coordinator appears only in the details.
 expect(f.sent.at(-1).title).toBe('Lior needs approval: Approve the test command');expect(f.sent.at(-1).title).not.toContain('Atlas');expect(f.sent.at(-1).detail).toContain("Waiting for your agent's lead (Atlas)")
 await vi.advanceTimersByTimeAsync(29000);await emit();expect(f.inbox).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(1001);expect(f.sent.filter(n=>!n.quiet)).toHaveLength(0);expect(f.native).toHaveLength(0)
 await emit();await vi.advanceTimersByTimeAsync(60000);expect(f.native).toHaveLength(0);expect(f.sent.at(-1).updateOnly).toBe(true)
})
it.each(['stale','group-only message'])("460 admission:no-human-action: %s receipt cannot authorize an unconfirmed permission interrupt",async(kind)=>{
 if(kind==='stale')f.receipts[0].target.sessionId='old-worker';else f.receipts[0].kind='message' // Lead group alone confers nothing.
 await emit();expect(f.inbox).toHaveLength(0);expect(f.sent.at(-1).quiet).toBe(true)
})
it("460 admission:no-human-action: inbox failure and Follow cannot authorize an unconfirmed permission interrupt",async()=>{
 f.fail=true;await emit();expect(f.sent.at(-1).quiet).toBe(true)
 f.fail=false;f.follow=true;await emit('prompt-2');expect(f.sent.at(-1).quiet).toBe(true);expect(f.inbox).toHaveLength(0)
})
it('matching resolution cancels human fallback and publishes a resolved inbox entry',async()=>{
 await emit();const {settleCoordinatorPermission}=await import('./permission-coordinator');settleCoordinatorPermission('worker-live','prompt-1')
 await vi.advanceTimersByTimeAsync(31000);expect(f.native).toHaveLength(0);expect(f.inbox).toHaveLength(2)
 expect(JSON.parse(f.inbox[1].params.content).status).toBe('resolved')
})
it('global mute still suppresses all user emission',async()=>{
 f.mute=true;await emit();await vi.advanceTimersByTimeAsync(31000);expect(f.sent).toHaveLength(0);expect(f.native).toHaveLength(0)
})

it("460 human:native-permission: coalesces legacy no-ID repeats by pane and prompt, without restarting grace",async()=>{
 await emit('');await vi.advanceTimersByTimeAsync(15000);await emit('')
 expect(f.inbox).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(15001)
 expect(f.native).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(60000);await emit('')
 expect(f.native).toHaveLength(1);expect(f.sent.at(-1).updateOnly).toBe(true)
})

it('a later same-text permission gets a fresh inbox episode after matching resolution',async()=>{
 await emit('');const {settleCoordinatorPermission}=await import('./permission-coordinator');settleCoordinatorPermission('worker-live')
 await emit('');expect(f.inbox).toHaveLength(3)
 expect(f.inbox[0].params.requestKey).not.toBe(f.inbox[2].params.requestKey)
})

// Execute actual Express callbacks: the regression was missing endpoint wiring,
// not the settlement helper itself. Transport/state IO alone are substituted.
async function claudeRequest(kind: 'permission' | 'tool-done' | 'stop', sessionId = 'worker-live') {
 const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
 const toolDone = kind === 'tool-done'
 const start = source.indexOf(toolDone ? "app.post('/api/agent-tool-done'" : "app.post('/api/toast'")
 const end = source.indexOf(toolDone ? '  // ── Toast' : '  // ── Projects', start)
 const script = ts.transpileModule(source.slice(start, end), {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 let handle:any
 const {pushToast, clearNativePermissionSlot, resolvePaneQuestion} = await import('./toast')
 const bindings = {
  app:{post:(_p:string,_a:unknown,h:any)=>{handle=h}}, requireAuth:()=>{},
  clearNativePermissionSlot, resolvePaneQuestion, settleCoordinatorPermission:(await import('./permission-coordinator')).settleCoordinatorPermission,
  pushToast, pushAttributedAgentToast:(await import('./agent-toast-routing')).pushAttributedAgentToast,
  finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
  graphStatus:()=>[], graphAgentStopped:vi.fn(), isResumeIdleNudge:()=>false,
  ptyManager:{takeInboxForHook:()=>null,clearAgentBlockedOnToolUse:()=>{f.state='working'},setAgentHookState:(_id:string,k:string)=>{f.state=k==='stop'?'idle':'blocked'},getSpawnedAt:()=>1},
  resolveAgentPane:()=>undefined, callerSession:()=>sessionId, tabStore:(await import('./tab-store')).tabStore,
  hookCaller:(await import('./hook-inbox-routes')).hookCaller,
 }
 new Function(...Object.keys(bindings),script)(...Object.values(bindings))
 const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
 await handle({body:toolDone?{paneId:sessionId}:{paneId:sessionId,agent:'claude',kind:kind==='stop'?'stop':'notification',title:kind==='stop'?'Claude done':'Claude needs your permission',detail:kind==='stop'?'Finished':'Claude needs your permission to use Bash',notificationType:kind==='stop'?undefined:'permission_prompt',severity:kind==='stop'?'info':'warn',ttlMs:0},header:()=>undefined},res)
 expect(res.status).not.toHaveBeenCalled()
 expect(res.json).toHaveBeenCalledWith({ok:true})
}
const humanAlerts = () => f.sent.filter(n=>!n.quiet&&!n.resolvedAttentionKey)
it.each(['tool-done','stop'] as const)("460 human:native-permission: P1: same-text Claude permission alerts again after actual %s endpoint retires the escalated episode",async(boundary)=>{
 f.kind='claude'
 await claudeRequest('permission');await vi.advanceTimersByTimeAsync(30001)
 expect(humanAlerts()).toHaveLength(1);expect(f.native).toHaveLength(1)
 await claudeRequest(boundary)
 await vi.advanceTimersByTimeAsync(5*60_000)
 await claudeRequest('permission');await vi.advanceTimersByTimeAsync(60000)
 expect(humanAlerts()).toHaveLength(2);expect(f.native).toHaveLength(2)
 expect(f.inbox).toHaveLength(0) // Claude no-ID stays on the immediate human path.
})
it("460 human:native-permission: Claude repeat without tool-done or Stop stays one episode and never restarts escalation",async()=>{
 f.kind='claude'
 await claudeRequest('permission');await vi.advanceTimersByTimeAsync(15000)
 await claudeRequest('permission');await vi.advanceTimersByTimeAsync(15001)
 expect(humanAlerts()).toHaveLength(1)
 for(let i=0;i<8;i++){await claudeRequest('permission');await vi.advanceTimersByTimeAsync(75000)}
 expect(humanAlerts()).toHaveLength(1);expect(f.native).toHaveLength(1)
 expect(f.inbox).toHaveLength(0)
 expect(f.sent.at(-1).updateOnly).toBe(true)
})

it("460 human:native-permission: R2-C: sibling tool-done cannot swallow an open delegated Claude no-ID permission",async()=>{
 f.kind='claude'
 await claudeRequest('permission')
 await vi.advanceTimersByTimeAsync(3000)
 await claudeRequest('tool-done');f.state='blocked' // Original prompt remains open; no new Notification.
 await vi.advanceTimersByTimeAsync(120000)
 expect(humanAlerts()).toHaveLength(1);expect(f.native).toHaveLength(1)
 expect(f.inbox).toHaveLength(0)
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
