import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import * as fs from 'node:fs'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
const f=vi.hoisted(()=>({reviewText:'',runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',historyWait:null as Promise<void>|null,navigate:vi.fn(),readCompleted:vi.fn(async (_session: string) => [] as Array<{ id: string; turn: string; actionKey: string; at: number }>)}))
// The fixture provider id is a real Codex session on the founder's machine (its 5 Oct incident), so the 30 s hold's
// rollout lookup opened that file: real disk I/O that raced the next hook and lost under load (release325 gate, also
// on release324). Hermetic here: no fixture has a completed command in a rollout.
vi.mock('./codex-command-completion', async importOriginal => ({ ...await importOriginal<typeof import('./codex-command-completion')>(), readCompletedCodexCommands: f.readCompleted }))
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
 return new Function('isAgentSession','settleAgentState',js+';return new Probe()')(()=>true,settleAgentState)
}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.reviewText='';f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.historyWait=null;f.navigate.mockClear();f.readCompleted.mockClear()})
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

/**
 * 279 r2 · the automatic-review grace (the agent, 1 Oct: proposal A). A Codex pane
 * on `--approve-for-me` fires PermissionRequest BEFORE its reviewer decides; on
 * 1 Oct 36 of 119 such requests were decided after the old 10 s grace and each
 * had already become a founder card (tmp/next191/279-codex-quiet/approvals-0110.txt).
 * Only WHEN the card shows changes. Real hook script + real PTY lifecycle, as in
 * agent-state-route-needs-you.test.ts.
 */
it('the grace is 30 s', async () => {
 const { AUTO_REVIEW_NOTICE_GRACE_MS } = await import('./agent-state-route')
 expect(AUTO_REVIEW_NOTICE_GRACE_MS).toBe(30_000)
})
it('decided within 30 s (the command ran at 15 s, as on 1 Oct 18:06): no card, ever', async () => {
 await event('blocked','PermissionRequest','call-15s')
 await vi.advanceTimersByTimeAsync(15_000)
 expect(f.native).toHaveLength(0)
 await event('working','PostToolUse','call-15s')
 await vi.advanceTimersByTimeAsync(120_000)
 expect(f.sent.filter(n=>!n.resolvedAttentionKey)).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
/** A native PRE for the same action, so an allow can later be proven to have RUN (its PostToolUse). */
async function observedInvocation(kind: 'PreToolUse' | 'PostToolUse', nativeId: string, command = 'fixture-long-command') {
 const { handleAgentState } = await import('./agent-state-route')
 const { codexActionKey } = await import('./codex-approval-evidence')
 const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
 await handleAgentState({body:{paneId:'worker',state:'working',event:kind,toolUseId:nativeId,
   providerSessionId:provider,rootTurnId:'root-turn',observedAt:Date.now(),
   actionKey:codexActionKey('exec_command',{cmd:command},'/fixture')}} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500)
}
const cards = () => f.sent.filter(n=>!n.resolvedAttentionKey && n.title && !n.quiet)
const retired = () => f.sent.filter(n=>n.resolvedAttentionKey)

/** 279 r3 F2 · the agent, 2 Oct, rule (b): an allow is not a run. The hold keeps running until the exec's PostToolUse. */
it('reviewer allow at 5 s, exec ran (PostToolUse) at 15 s: no card, ever', async () => {
 await observedInvocation('PreToolUse','call_native_ok')
 await observedPermission('observation:allowed-ran')
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(5_000)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 await vi.advanceTimersByTimeAsync(10_000)
 await observedInvocation('PostToolUse','call_native_ok')
 await vi.advanceTimersByTimeAsync(120_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
// 341 (supersedes 279 r3 rule (b) for an ALLOW; brief: "auto-reviewed or sandbox-approved never reach the founder"):
// once the auto-reviewer allowed a request there is nothing left for the founder to approve, whether or not it has run.
it('341: reviewer allow at 5 s, exec has not run by 30 s: no card (5 Oct 07:40:45: allowed 07:40:22, ran 07:44:13)', async () => {
 await observedInvocation('PreToolUse','call_native_slow')
 await observedPermission('observation:allowed-slow')
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(5_000)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 await vi.advanceTimersByTimeAsync(120_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
it('341: reviewer allow, exec never ran (verifier probe B): no card', async () => {
 await observedPermission('observation:allowed')
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
})
it('341: reviewer allow at 5 s, then the turn ends at 12 s without a run: no card', async () => {
 await observedPermission('observation:allowed-stop')
 f.reviewText = approvedReview()
 await vi.advanceTimersByTimeAsync(12_000)
 const { applyCodexLifecycle } = await import('./agent-state-route')
 applyCodexLifecycle('worker','idle',{event:'Stop'})
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
})

/** 279 r3 F1 · a matched reviewer deny raises the card at once; a turn end never silently retires it. */
it("460 admission:no-human-action: reviewer denial at 5 s and Stop at 12 s never interrupt", async () => {
 await observedPermission('observation:denied')
 await vi.advanceTimersByTimeAsync(4_000)
 f.reviewText = approvedReview('fixture-long-command', provider, 'root-turn', 'deny')
 await vi.advanceTimersByTimeAsync(1_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(7_000)
 const { applyCodexLifecycle } = await import('./agent-state-route')
 applyCodexLifecycle('worker','idle',{event:'Stop'})
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: reviewer denial with an open turn never interrupts, including after the grace", async () => {
 await observedPermission('observation:denied-open')
 f.reviewText = approvedReview('fixture-long-command', provider, 'root-turn', 'deny')
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(120_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: late reviewer denial and Stop never turn an observation into an interrupt", async () => {
 await observedPermission('observation:denied-late')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(cards()).toHaveLength(0)
 f.reviewText = approvedReview('fixture-long-command', provider, 'root-turn', 'deny')
 await vi.advanceTimersByTimeAsync(2_000)
 const { applyCodexLifecycle } = await import('./agent-state-route')
 applyCodexLifecycle('worker','idle',{event:'Stop'})
 await vi.advanceTimersByTimeAsync(10_000)
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: unmatched denial then Stop never grants human-action authority", async () => {
 await event('blocked','PermissionRequest','call-deny')
 await vi.advanceTimersByTimeAsync(12_000)
 expect(cards()).toHaveLength(0)
 const { applyCodexLifecycle } = await import('./agent-state-route')
 applyCodexLifecycle('worker','idle',{event:'Stop'})
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it('ran, then the turn ends: still no card (a clear "ran" is the only silent drop)', async () => {
 await event('blocked','PermissionRequest','call-ran-stop')
 await vi.advanceTimersByTimeAsync(5_000)
 await event('working','PostToolUse','call-ran-stop')
 const { applyCodexLifecycle } = await import('./agent-state-route')
 applyCodexLifecycle('worker','idle',{event:'Stop'})
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
/** Verifier probes C/D/E (held up in r2), pinned. */
it("460 admission:no-human-action: completion in another pane leaves this pending observation without an interrupt", async () => {
 await event('blocked','PermissionRequest','same-id','worker')
 await event('blocked','PermissionRequest','same-id','other')
 await vi.advanceTimersByTimeAsync(5_000)
 await event('working','PostToolUse','same-id','other')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: one of two concurrent calls completes; the other remains pending without an interrupt", async () => {
 await event('blocked','PermissionRequest','call-1')
 await event('blocked','PermissionRequest','call-2')
 await vi.advanceTimersByTimeAsync(5_000)
 await event('working','PostToolUse','call-1')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(f.native).toHaveLength(0)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual(['call:call-2'])
})
it("460 admission:no-human-action: unrelated completion cannot settle the pending observation or grant interruption", async () => {
 await event('blocked','PermissionRequest','call-x')
 await vi.advanceTimersByTimeAsync(5_000)
 await event('working','PostToolUse','call-y')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: an observation still pending at 30 s never becomes a native permission", async () => {
 await event('blocked','PermissionRequest','call-stuck')
 await vi.advanceTimersByTimeAsync(29_999)
 expect(f.native).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(1)
 expect(f.native).toHaveLength(0)
 const cards = f.sent.filter(n=>!n.resolvedAttentionKey)
 expect(cards).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(120_000)
 expect(f.native).toHaveLength(0)
})
it.each(['manual','never'])("460 human:native-permission: a %s pane is unchanged: its card shows at once", async mode => {
 f.mode = mode
 await event('blocked','PermissionRequest','call-manual')
 expect(f.native).toHaveLength(1)
 expect(f.sent.filter(n=>!n.resolvedAttentionKey)).toHaveLength(1)
})

/**
 * 341 (founder, 5 Oct: "mostly Codex"): on 5 Oct every Codex founder card (7 of 7) was for a PermissionRequest whose
 * reviewer verdict was never matched (no "held", no "resolved"), while the command itself ran 8–22 s later: PRE with
 * native id N, PermissionRequest with an OBSERVATION id, POST with N. The POST retired `call:N`, never
 * `call:observation:…`, so the 30 s hold raised "Needs approval" for a command that had already run.
 */
async function observation341(obs: string, command = 'fixture-long-command') {
 const { handleAgentState } = await import('./agent-state-route')
 const { codexActionKey } = await import('./codex-approval-evidence')
 const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
 // The real 5 Oct body shape: no tool_use_id, an observation id.
 await handleAgentState({body:{paneId:'worker',state:'blocked',event:'PermissionRequest',observationId:obs,
   providerSessionId:provider,rootTurnId:'root-turn',observedAt:Date.now(),
   actionKey:codexActionKey('exec_command',{cmd:command},'/fixture')}} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500)
}
const OBS = (n: number) => `observation:2be7c6f1-2802-4071-b8c2-05464${String(n).padStart(7, '0')}`
it('460 admission:no-human-action: 341: no reviewer verdict, the command ran at 13 s (PRE/POST of its native id): no card, and the pane is not blocked', async () => {
 await observedInvocation('PreToolUse','exec-33133ace')
 await observation341(OBS(1))
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([`call:${OBS(1)}`])
 await vi.advanceTimersByTimeAsync(13_000)
 await observedInvocation('PostToolUse','exec-33133ace')
 // The run is recorded; the hold decides when it ends (a reviewer deny inside it would still raise the card).
 await vi.advanceTimersByTimeAsync(17_001)
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 await vi.advanceTimersByTimeAsync(120_000)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
})
it('341: a reviewer DENY raises its card at once, and a later POST of that command never retires it', async () => {
 await observedInvocation('PreToolUse','exec-denied-ran')
 await observedPermission('observation:denied-ran')
 f.reviewText = approvedReview('fixture-long-command', provider, 'root-turn', 'deny')
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 await observedInvocation('PostToolUse','exec-denied-ran')
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: switching settings to manual does not retroactively confirm an automatic observation", async () => {
 await observedInvocation('PreToolUse','exec-mode')
 await observation341(OBS(6))
 await observedInvocation('PostToolUse','exec-mode')
 f.mode = 'manual'
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
})
it("460 admission:no-human-action: two invocations of the same command stay ambiguous without an interrupt", async () => {
 await observedInvocation('PreToolUse','exec-first')
 await observedInvocation('PreToolUse','exec-second')
 await observation341(OBS(7))
 await observedInvocation('PostToolUse','exec-first')
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
})
it("460 admission:no-human-action: exact execution after the grace settles the observation without an interrupt", async () => {
 await observedInvocation('PreToolUse','exec-late')
 await observation341(OBS(8))
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 // The hold has asked for its rollout lookup (instant here): the run below arrives after it, as the test means.
 expect(f.readCompleted).toHaveBeenCalledWith(provider)
 await vi.advanceTimersByTimeAsync(1_000)
 await observedInvocation('PostToolUse','exec-late')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 expect(retired().length).toBeGreaterThan(0)
})
it("460 admission:no-human-action: equal requests between PRE and POST stay ambiguous without an interrupt", async () => {
 await observedInvocation('PreToolUse','exec-twice')
 await observation341(OBS(2))
 await observation341(OBS(3))
 await vi.advanceTimersByTimeAsync(5_000)
 await observedInvocation('PostToolUse','exec-twice')
 await vi.advanceTimersByTimeAsync(30_000)
 // Neither is settled by a guess: both are raised, as before 341.
 expect(cards()).toHaveLength(0)
})
it("460 admission:no-human-action: a different command cannot settle the pending observation or grant interruption", async () => {
 await observedInvocation('PreToolUse','exec-other','another-command')
 await observation341(OBS(4))
 await observedInvocation('PostToolUse','exec-other','another-command')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(cards()).toHaveLength(0)
})
it("460 admission:no-human-action: elapsed grace without execution never establishes a native prompt", async () => {
 await observedInvocation('PreToolUse','exec-waits')
 await observation341(OBS(5))
 await vi.advanceTimersByTimeAsync(30_000)
 expect(cards()).toHaveLength(0)
})

/** 341 (3), the agent 5 Oct 13:45: Needs you held Codex prompts from panes that were already closed. */
it("460 admission:no-human-action: closing a pane with an unconfirmed observation creates no human card to retire", async () => {
 await observedInvocation('PreToolUse','exec-closed')
 await observation341(OBS(9))
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 f.runtime.sessions.delete('worker')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: a disappeared unconfirmed prompt creates no human card to retire", async () => {
 await observation341(OBS(10))
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 f.runtime.codexWaitingTools.delete('worker')
 expect(f.runtime.getCodexPendingRequests('worker')).toEqual([])
 await vi.advanceTimersByTimeAsync(30_000)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: an unconfirmed live pending call remains pending without an interrupt", async () => {
 await observation341(OBS(11))
 await vi.advanceTimersByTimeAsync(30_001)
 await vi.advanceTimersByTimeAsync(180_000)
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it("460 admission:no-human-action: denial receipt stays quiet; closing its pane retires the receipt", async () => {
 await observedPermission('observation:denied-swept')
 f.reviewText = approvedReview('fixture-long-command', provider, 'root-turn', 'deny')
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 f.runtime.codexWaitingTools.delete('worker')
 await vi.advanceTimersByTimeAsync(90_000)
 expect(retired()).toHaveLength(0)
 f.runtime.sessions.delete('worker')
 await vi.advanceTimersByTimeAsync(30_000)
 expect(retired().map(n=>n.resolvedAttentionKey)).toContain(JSON.stringify(['pane:worker-pane','worker:observation:denied-swept']))
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
