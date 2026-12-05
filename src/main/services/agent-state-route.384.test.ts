vi.mock('./attention-metrics', () => ({ attentionMetrics: () => ({ record() {}, stats: () => ({ channels: {} }) }) }))
vi.mock('./codex-command-completion', () => ({ readCompletedCodexCommands: async () => f.completed }))
import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import ts from 'typescript'
const f=vi.hoisted(()=>({completed:[] as any[],reviewText:'',runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto'}))
vi.mock('./codex-approval-evidence', async importOriginal => {
 const actual = await importOriginal<typeof import('./codex-approval-evidence')>()
 return { ...actual, readCodexGuardianReviews: async () => actual.parseCodexGuardianReviews(f.reviewText) }
})
vi.mock('electron',()=>({BrowserWindow:{getAllWindows:()=>[{isFocused:()=>false,isMinimized:()=>false,webContents:{send:(_channel:string,payload:any)=>f.sent.push(payload)}}]},Notification:class {
 static isSupported(){return true};on(){};show(){f.native.push(this)};close=vi.fn()
},app:{getName:()=> 'Workspace',focus:()=>{}}}))
vi.mock('./settings',()=>({getAttentionPolicySync:()=>({mode:'normal',rules:[],offHours:{enabled:false,start:'22:00',end:'08:00'},digestTimes:[]}), getAgentApprovalSync:()=>f.mode,getNotificationPrefsSync:()=>({nativeEnabled:true,minSeverity:'info',muteAll:false})}))
vi.mock('./logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('./agent-graph/runner',()=>({getRunStatus:()=>[]}))
vi.mock('./agent-interactions',()=>({interactions:()=>({list:async()=>[{id:'old',at:1,status:'delivered',kind:'delegation',source:{paneId:'lead-pane'},target:{paneId:'worker-pane'}}]})}))
vi.mock('./database',()=>({getDb:vi.fn(),domains:{}}))
vi.mock('./tab-store',()=>({tabStore:{findPaneBySessionId:(id:string)=>f.runtime.sessions.has(id)?{tabId:id,leaf:{id:id==='worker'?'worker-pane':'other-pane',sessionId:id,paneKind:'codex'}}:null,
 findPaneById:()=>({tabId:'lead-tab',leaf:{id:'lead-pane',sessionId:'lead'}}),findLeafBySession:(id:string)=>({tabId:id,paneId:id==='worker'?'worker-pane':'other-pane'}),get:()=>({}),getTabDisplayName:()=>undefined,getTabDomainId:()=>undefined}}))
vi.mock('./pty-manager',()=>({ptyManager:{setCodexLifecycle:(...args:any[])=>f.runtime.setCodexLifecycle(...args),getCodexPendingRequests:(id:string)=>f.runtime.getCodexPendingRequests?.(id)}}))
/** The real PTY lifecycle methods (as agent-state-route.279.test.ts). */
function runtime(){
 const text=readFileSync('src/main/services/pty-manager.ts','utf8'),file=ts.createSourceFile('pty.ts',text,ts.ScriptTarget.Latest,true)
 const cls=file.statements.find(n=>ts.isClassDeclaration(n)&&n.members.some(m=>m.name?.getText(file)==='setCodexLifecycle')) as ts.ClassDeclaration
 const names=['setCodexLifecycle','getCodexPendingRequests','getAgentStates','agentStateOf','codexStateOf']
 const methods=cls.members.filter(m=>m.name&&names.includes(m.name.getText(file))).map(m=>m.getText(file)).join('\n')
 const source=`class Probe { sessions=new Map([['worker',{id:'worker',kind:'codex'}],['other',{id:'other',kind:'codex'}]]);codexLifecycle=new Map([['worker','working'],['other','working']]);codexWaitingTools=new Map();codexCompletedCalls=new Map();monitoring={get:()=>null};kickStateProbes(){};noteHookSeen(){};confirmSubmit(){};${methods}}`
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 return new Function('isAgentSession','settleAgentState',js+';return new Probe()')(()=>true,settleAgentState)
}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.completed=[];f.reviewText='';f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto'})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()})

/**
 * 384 (founder, 8 Oct: "I'm still getting such needs you although not needed"). Measured: under auto-review the
 * PermissionRequest hook fires before the reviewer and all 12 founder cards of 8 Oct were reviewer ALLOWS that
 * Workspace could not tie to their request (the same command earlier in the turn; the command's directory differs
 * from the session's, which the hook cannot see). r1 and r2 tried to pair them by time and by the command alone; the
 * final review showed each such rule can clear the WRONG pending approval. Ruling (PM, 8 Oct): a verdict clears a
 * request only on an identity Codex itself provides; anything else raises the card. These tests pin that: every
 * ambiguous case ends with the card raised and the request kept. The bodies below are the installed
 * hook's, as recorded from a real Codex 0.159.2 (tmp/next191/384-codex-permission-asks/rig/out-auto-1/posts.jsonl):
 * PRE and POST carry the command's native id, the PermissionRequest an observation id and the command as `detail`,
 * and every action key is hashed with the SESSION's cwd, whatever directory the command runs in.
 */
const provider = '01a119cf-3802-7b33-af6d-1ebcad78d361'
const SESSION_CWD = '/Users/founder/Work/HormesisWorkspace'
const ASTRO = 'python3 /private/tmp/hw-codex-astro-0f3be95/run.py candidate astro tests/test_astro_reference.py'
const OBS = (n: number) => `observation:72e53405-4808-4763-bb64-21550${String(n).padStart(7, '0')}`
async function hook(body: Record<string, unknown>, command: string) {
 const { handleAgentState } = await import('./agent-state-route')
 const { codexActionKey } = await import('./codex-approval-evidence')
 const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
 await handleAgentState({body:{paneId:'worker',providerSessionId:provider,rootTurnId:'root-turn',observedAt:Date.now(),
   actionKey:codexActionKey('exec_command',{cmd:command},SESSION_CWD),...body}} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500)
}
const started = (nativeId: string, command = ASTRO) => hook({state:'working',event:'PreToolUse',toolUseId:nativeId}, command)
const finished = (nativeId: string, command = ASTRO) => hook({state:'working',event:'PostToolUse',toolUseId:nativeId}, command)
const asked = (obs: string, command = ASTRO) => hook({state:'blocked',event:'PermissionRequest',observationId:obs,detail:command}, command)
/** The reviewer's rollout: one review turn per verdict, each `afterMs` from now, with the command's REAL cwd. */
function verdicts(...list: Array<{ command?: string; cwd?: string; outcome?: string; afterMs?: number }>) {
 const now = Date.now()
 return [
  {type:'session_meta',payload:{id:'guardian',parent_thread_id:provider,source:{subagent:{other:'guardian'}},thread_source:'guardian_review'}},
  ...list.flatMap((v, i) => { const at = now + (v.afterMs ?? 100); return [
   {type:'event_msg',payload:{type:'task_started',turn_id:`review-${i}`,root_turn_id:'root-turn'}},
   {timestamp:new Date(at).toISOString(),type:'response_item',payload:{type:'message',role:'user',content:[
    {text:JSON.stringify({tool:'exec_command',command:['/bin/zsh','-lc',v.command ?? ASTRO],cwd:v.cwd ?? SESSION_CWD})},
    {text:'>>> APPROVAL REQUEST END\n'}]}},
   {type:'response_item',payload:{type:'message',role:'assistant',content:[{text:JSON.stringify({outcome:v.outcome ?? 'allow'})}]}},
   {timestamp:new Date(at+1700).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:`review-${i}`}},
  ]}),
 ].map(r=>JSON.stringify(r)).join('\n')+'\n'
}
const cards = () => f.sent.filter(n=>!n.resolvedAttentionKey && n.title && !n.quiet)
const retired = () => f.sent.filter(n=>n.resolvedAttentionKey)
const pending = () => f.runtime.getCodexPendingRequests('worker')

it('exact evidence still settles: one invocation, one request, the reviewer\'s allow for that exact action: no card', async () => {
 await started('exec-1')
 await asked(OBS(1))
 f.reviewText = verdicts({})
 await vi.advanceTimersByTimeAsync(5_000)
 expect(pending()).toEqual([])
 await vi.advanceTimersByTimeAsync(300_000)
 expect(cards()).toHaveLength(0)
})
// The founder's item, 8 Oct 15:54:54 (evidence/main-1008-1503-1557.log): PRE exec-ce3a6715 of this command at 15:52:58
// (no PostToolUse ever seen), PRE exec-64946435 + PermissionRequest at 15:54:24, reviewer allow 1.7 s later.
it('the founder\'s item: the same command started earlier in the turn, the reviewer allows the new request: a guess, no interruption', async () => {
 await started('exec-ce3a6715')
 await vi.advanceTimersByTimeAsync(31_000)
 await started('exec-0aa43d88', 'ps -axo pid,ppid,command')
 await finished('exec-0aa43d88', 'ps -axo pid,ppid,command')
 await vi.advanceTimersByTimeAsync(55_000)
 await started('exec-64946435')
 await asked(OBS(2))
 f.reviewText = verdicts({})
 await vi.advanceTimersByTimeAsync(30_001)
 expect(pending()).toEqual([`call:${OBS(2)}`])
 expect(cards()).toHaveLength(0)
})
it('the earlier run of the same command reported finishing: still two invocations of one action in the turn, no interruption', async () => {
 await started('exec-one')
 await finished('exec-one')
 await vi.advanceTimersByTimeAsync(10_000)
 await started('exec-two')
 await asked(OBS(3))
 f.reviewText = verdicts({})
 await vi.advanceTimersByTimeAsync(30_001)
 expect(pending()).toEqual([`call:${OBS(3)}`])
 expect(cards()).toHaveLength(0)
})
// the agent, 8 Oct 14:41:17: `python3 review-checks.py retry-public` in /private/tmp/hw-375-lena-v; the hook hashed it
// with the session cwd (91852135…), the review with the real one (c9aac3af…). No identity ties the two.
it('the command runs in another directory than the session: the verdict carries another action, no interruption', async () => {
 await started('exec-1147ef70', 'python3 review-checks.py retry-public')
 await asked(OBS(4), 'python3 review-checks.py retry-public')
 f.reviewText = verdicts({ command: 'python3 review-checks.py retry-public', cwd: '/private/tmp/hw-375-lena-v' })
 await vi.advanceTimersByTimeAsync(30_001)
 expect(pending()).toEqual([`call:${OBS(4)}`])
 expect(cards()).toHaveLength(0)
})
// Final review of r1 (the agent): another command's PreToolUse is no evidence about an earlier request.
it('the agent runs another command after asking: the request is kept and its no interruption', async () => {
 await started('exec-a')
 await asked(OBS(5))
 await vi.advanceTimersByTimeAsync(1_000)
 await started('exec-b', 'git status --short')
 await finished('exec-b', 'git status --short')
 await vi.advanceTimersByTimeAsync(29_001)
 expect(pending()).toEqual([`call:${OBS(5)}`])
 expect(cards()).toHaveLength(0)
})
it('two concurrent requests with no verdict: BOTH are kept and no interruptions', async () => {
 await started('exec-a')
 await asked(OBS(6))
 await vi.advanceTimersByTimeAsync(1_000)
 await started('exec-b', 'python3 other.py')
 await asked(OBS(7), 'python3 other.py')
 await vi.advanceTimersByTimeAsync(30_001)
 expect(pending()).toEqual([`call:${OBS(6)}`, `call:${OBS(7)}`])
 expect(cards()).toHaveLength(0)
})
it('a card is up and the agent starts another command: the card stays and the request is kept', async () => {
 await started('exec-a')
 await asked(OBS(8))
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 await started('exec-b', 'python3 other.py')
 await vi.advanceTimersByTimeAsync(120_000)
 expect(pending()).toEqual([`call:${OBS(8)}`])
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it('the same command twice side by side, one verdict from another directory: neither request is cleared, no interruptions', async () => {
 await started('exec-a', 'python3 verify.py')
 await asked(OBS(9), 'python3 verify.py')
 await vi.advanceTimersByTimeAsync(100)
 await started('exec-b', 'python3 verify.py')
 await asked(OBS(10), 'python3 verify.py')
 f.reviewText = verdicts({ command: 'python3 verify.py', cwd: '/private/tmp/elsewhere', afterMs: 50 })
 await vi.advanceTimersByTimeAsync(30_101)
 expect(pending()).toEqual([`call:${OBS(9)}`, `call:${OBS(10)}`])
 expect(cards()).toHaveLength(0)
})
// Final review of r2 (the agent), route case 1: ask A's PreToolUse was lost; PRE B and ask B follow for the same command.
it('an earlier request whose PreToolUse was lost, then the same command again, one verdict from another directory: both kept, both cards', async () => {
 await asked(OBS(11), 'python3 verify.py')
 await vi.advanceTimersByTimeAsync(100)
 await started('exec-second', 'python3 verify.py')
 await asked(OBS(12), 'python3 verify.py')
 f.reviewText = verdicts({ command: 'python3 verify.py', cwd: '/private/tmp/elsewhere', afterMs: 10 })
 await vi.advanceTimersByTimeAsync(31_000)
 expect(pending()).toEqual([`call:${OBS(11)}`, `call:${OBS(12)}`])
 expect(cards()).toHaveLength(0)
})
// Route case 2: the same full command observed under two different hook action keys, overlapping.
it('the same command under two different hook action keys, overlapping, one verdict from a third directory: both kept, both cards', async () => {
 const { codexActionKey } = await import('./codex-approval-evidence')
 const otherKey = codexActionKey('exec_command', { cmd: 'python3 verify.py' }, '/other-session-cwd')
 await started('exec-first', 'python3 verify.py')
 await asked(OBS(13), 'python3 verify.py')
 await vi.advanceTimersByTimeAsync(100)
 await hook({state:'working',event:'PreToolUse',toolUseId:'exec-second',actionKey:otherKey}, 'python3 verify.py')
 await hook({state:'blocked',event:'PermissionRequest',observationId:OBS(14),detail:'python3 verify.py',actionKey:otherKey}, 'python3 verify.py')
 f.reviewText = verdicts({ command: 'python3 verify.py', cwd: '/private/tmp/elsewhere', afterMs: 10 })
 await vi.advanceTimersByTimeAsync(31_000)
 expect(pending()).toEqual([`call:${OBS(13)}`, `call:${OBS(14)}`])
 expect(cards()).toHaveLength(0)
})
it('the reviewer DENIES the exact request: its card is raised at once and a later command never retires it (279 r3)', async () => {
 await started('exec-a')
 await asked(OBS(15))
 f.reviewText = verdicts({ outcome: 'deny' })
 await vi.advanceTimersByTimeAsync(5_000)
 expect(cards()).toHaveLength(0)
 await started('exec-b', 'git status --short')
 await vi.advanceTimersByTimeAsync(120_000)
 expect(retired()).toHaveLength(0)
})
it('manual approvals (a real prompt, measured: on screen 15 ms after the hook): the card shows at once and a later command never retires it', async () => {
 f.mode = 'manual'
 await started('exec-a')
 await asked(OBS(16))
 expect(cards()).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(3_000)
 await started('exec-b', 'git status --short')
 await vi.advanceTimersByTimeAsync(120_000)
 expect(cards()).toHaveLength(1)
 expect(retired()).toHaveLength(0)
})

// ── 384 Part A: an unconfirmed request goes to the pane's LEAD first (codex-lead-review), never dropped ──────────────
const lf = { lines: [] as string[], records: [] as Array<{ title: string; waiting: boolean }>, cleared: 0, lead: { paneId: 'lead-pane', sessionId: 'lead', name: 'Maya A.' } as null | { paneId: string; sessionId: string; name: string }, wake: true, rel: null as string | null }
/** The real CodexLeadReview over the test's PTY runtime, registered the way api-server registers it. */
async function withLeadFirst() {
 lf.lines = []; lf.records = []; lf.cleared = 0; lf.lead = { paneId: 'lead-pane', sessionId: 'lead', name: 'Maya A.' }; lf.wake = true; lf.rel = null
 const route = await import('./agent-state-route') as any
 const { CodexLeadReview } = await import('./codex-lead-review')
 const { founderClass } = await import('../../shared/approval-class')
 const review = new CodexLeadReview({
  now: () => Date.now(), windowMin: () => 3,
  pane: (id) => f.runtime.sessions.has(id) ? { sessionId: id, leafId: `${id}-pane`, name: 'Elina V.', paneTitle: 'Testing', projectName: 'Roboshop' } : null,
  relationship: () => lf.rel,
  owner: async () => lf.lead,
  state: (id) => f.runtime.codexLifecycle.get(id),
  pending: (id, key) => f.runtime.getCodexPendingRequests(id).includes(key),
  founderOnly: (command) => founderClass('Bash', { command })?.why ?? null,
  wakeLead: (_ep, text) => { if (lf.wake) lf.lines.push(text); return lf.wake },
  record: (_ep, title, _detail, waiting) => { lf.records.push({ title, waiting }) },
  clearRecord: () => { lf.cleared++ },
  log: () => {},
 })
 // On the base (no lead-first) this registers nothing and the assertions below fail on the founder's card.
 route.setCodexLeadFirst?.({ route: (p: string, k: string, c: string, h: (note?: string) => void) => review.route(p, k, c, h), sweep: (p: string) => review.sweep(p),
  withdraw: (p: string, k: string) => (review as any).withdraw?.(p, k) })
 return review
}
// r5 (final review of r4, P1): a reviewer DENY that lands after the hold, while the lead has the request or after the
// lead dismissed it, is the founder's card at once, as it always was inside the hold.
it('lead-first: the reviewer DENIES it after the hand-off to the lead: a quiet receipt, the lead\'s review closes, no second card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(50))
 await vi.advanceTimersByTimeAsync(31_000)
 expect(review.forLead('lead')).toHaveLength(1)
 expect(cards()).toHaveLength(0)
 f.reviewText = verdicts({ outcome: 'deny', afterMs: -30_000 })
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 expect(review.list()).toEqual([])
 // The lead's window and every later timer add nothing; a later command never retires the denied card (279 r3).
 await started('exec-b', 'git status --short')
 await vi.advanceTimersByTimeAsync(3_600_000)
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it('lead-first: the reviewer DENIES it after the lead said "not-blocked": a quiet receipt, and no second card at the 5 min recheck', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(51))
 await vi.advanceTimersByTimeAsync(31_000)
 expect(review.decide(review.forLead('lead')[0].id, 'lead', 'not-blocked', 'it is running')).toEqual({ ok: true, outcome: 'not-blocked' })
 await vi.advanceTimersByTimeAsync(10_000)
 f.reviewText = verdicts({ outcome: 'deny', afterMs: -40_000 })
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 expect(pending()).toEqual([`call:${OBS(51)}`])
 await vi.advanceTimersByTimeAsync(3_600_000)
 expect(cards()).toHaveLength(0)
 expect(retired()).toHaveLength(0)
})
it('lead-first: the reviewer DENIES it after the lead\'s window already raised the card: still one card', async () => {
 await withLeadFirst()
 await started('exec-a')
 await asked(OBS(52))
 await vi.advanceTimersByTimeAsync(30_001 + 180_001)
 expect(cards()).toHaveLength(0)
 f.reviewText = verdicts({ outcome: 'deny', afterMs: -210_000 })
 await vi.advanceTimersByTimeAsync(3_600_000)
 expect(cards()).toHaveLength(0)
})
it('lead-first: the reviewer DENIES it while the lead is still being looked up: one card, and no review is left open behind it', async () => {
 const review = await withLeadFirst()
 let found: (lead: typeof lf.lead) => void = () => {}
 ;(review as any).d.owner = () => new Promise((resolve) => { found = resolve })
 await started('exec-a')
 await asked(OBS(53))
 await vi.advanceTimersByTimeAsync(31_000)
 f.reviewText = verdicts({ outcome: 'deny', afterMs: -30_000 })
 await vi.advanceTimersByTimeAsync(2_000)
 expect(cards()).toHaveLength(0)
 found(lf.lead)
 await vi.advanceTimersByTimeAsync(1)
 expect(review.list()).toEqual([])
 await vi.advanceTimersByTimeAsync(3_600_000)
 expect(cards()).toHaveLength(0)
})
it('lead-first: the founder\'s item goes to the pane\'s lead at the end of the hold, not to the founder; the request stays pending', async () => {
 const review = await withLeadFirst()
 await started('exec-ce3a6715')
 await vi.advanceTimersByTimeAsync(86_000)
 await started('exec-64946435')
 await asked(OBS(30))
 f.reviewText = verdicts({})
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 expect(f.native).toHaveLength(0)
 expect(pending()).toEqual([`call:${OBS(30)}`])
 expect(lf.lines).toHaveLength(1)
 expect(lf.lines[0]).toContain(ASTRO)
 expect(lf.lines[0]).toContain('still marked blocked on this request')
 expect(lf.lines[0]).toContain('decision: "not-blocked"')
 expect(lf.lines[0]).toContain('decision "to-human"')
 const rows = review.forLead('lead')
 expect(rows).toHaveLength(1)
 expect(rows[0]).toMatchObject({ command: ASTRO, blocked: true, agentState: 'blocked' })
 expect(review.forLead('someone-else')).toEqual([])
})
it('lead-first: the lead does not act in its 3 min window: no interruption, and the request is still pending', async () => {
 await withLeadFirst()
 await started('exec-a')
 await asked(OBS(31))
 await vi.advanceTimersByTimeAsync(30_001 + 179_000)
 expect(cards()).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(1_001)
 expect(cards()).toHaveLength(0)
 expect(pending()).toEqual([`call:${OBS(31)}`])
})
it('lead-first: "not-blocked" cannot strand the agent: still pending and still blocked 5 min later → the founder\'s card, once, saying the lead dismissed it', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(41))
 await vi.advanceTimersByTimeAsync(31_000)
 expect(review.decide(review.forLead('lead')[0].id, 'lead', 'not-blocked', '')).toEqual({ ok: true, outcome: 'not-blocked' })
 await vi.advanceTimersByTimeAsync(299_000)
 expect(cards()).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(1_001)
 expect(cards()).toHaveLength(0)
 expect(pending()).toEqual([`call:${OBS(41)}`])
 await vi.advanceTimersByTimeAsync(3_600_000)
 expect(cards()).toHaveLength(0)
 // Its exact completion still retires the card: the request was pending, not "never to run".
 await finished('exec-a')
 expect(pending()).toEqual([])
 expect(retired()).toHaveLength(1)
})
it('lead-first: the lead settles it in one call, "not-blocked", and the command then finishes: no founder card ever, a founder-visible line', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(32))
 await vi.advanceTimersByTimeAsync(31_000)
 const id = review.forLead('lead')[0].id
 expect(review.decide(id, 'worker', 'not-blocked', '')).toMatchObject({ ok: false, status: 403 })
 expect(review.decide(id, 'lead', 'allow', '')).toMatchObject({ ok: false, status: 400 })
 expect(review.decide(id, 'lead', 'deny', 'no')).toMatchObject({ ok: false, status: 400 })
 expect(review.decide(id, 'lead', 'not-blocked', 'it is running its tests')).toEqual({ ok: true, outcome: 'not-blocked' })
 await vi.advanceTimersByTimeAsync(120_000)
 expect(pending()).toEqual([`call:${OBS(32)}`])
 await finished('exec-a')
 await vi.advanceTimersByTimeAsync(600_000)
 expect(cards()).toHaveLength(0)
 expect(pending()).toEqual([])
 expect(lf.records.map(r => r.title)).toContain('Maya A. checked Elina V.: not blocked')
 expect(review.forLead('lead')).toEqual([])
})
it('lead-first: the lead hands it up, "to-human" (reason required): the founder\'s card at once', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(33))
 await vi.advanceTimersByTimeAsync(31_000)
 const id = review.forLead('lead')[0].id
 expect(review.decide(id, 'lead', 'to-human', ' ')).toMatchObject({ ok: false, status: 400 })
 expect(cards()).toHaveLength(0)
 expect(review.decide(id, 'lead', 'to-human', 'it has not moved for a minute')).toEqual({ ok: true, outcome: 'to-human' })
 await vi.advanceTimersByTimeAsync(1)
 expect(cards()).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(600_000)
 expect(cards()).toHaveLength(1)
})
it('lead-first: the command finishes inside the lead\'s window (its exact completion): the review closes, nobody gets a card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(34))
 await vi.advanceTimersByTimeAsync(45_000)
 expect(review.forLead('lead')).toHaveLength(1)
 await finished('exec-a')
 expect(pending()).toEqual([])
 expect(review.list()).toEqual([])
 expect(lf.cleared).toBe(1)
 await vi.advanceTimersByTimeAsync(600_000)
 expect(cards()).toHaveLength(0)
})
it.each([
 ['no lead', () => { lf.lead = null }],
 ['the pane is its own lead', () => { lf.lead = { paneId: 'worker-pane', sessionId: 'worker', name: 'Elina V.' } }],
 ['the lead cannot take a message', () => { lf.wake = false }],
 ['the pane is the human\'s own', () => { lf.rel = 'user' }],
 ['the lead is itself stopped on a prompt', () => { f.runtime.codexLifecycle.set('lead', 'blocked') }],
])('lead-first never drops it: %s → no interruption', async (_name, arrange) => {
 await withLeadFirst()
 arrange()
 await started('exec-a')
 await asked(OBS(35))
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 expect(lf.lines).toHaveLength(!lf.wake || !lf.lead || lf.lead.sessionId === 'worker' ? 0 : 1)
 expect(pending()).toEqual([`call:${OBS(35)}`])
})
it('lead-first: a destructive command is the lead\'s to triage without execution authority', async () => {
 await withLeadFirst()
 await started('exec-a', 'rm -rf /Users/founder/Work/HormesisWorkspace')
 await asked(OBS(36), 'rm -rf /Users/founder/Work/HormesisWorkspace')
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 expect(lf.lines).toHaveLength(1)
})
it('lead-first: a reviewer DENY still raises a quiet receipt and never goes to the lead', async () => {
 await withLeadFirst()
 await started('exec-a')
 await asked(OBS(37))
 f.reviewText = verdicts({ outcome: 'deny' })
 await vi.advanceTimersByTimeAsync(5_000)
 expect(cards()).toHaveLength(0)
 await vi.advanceTimersByTimeAsync(600_000)
 expect(lf.lines).toHaveLength(0)
 expect(cards()).toHaveLength(0)
})
it('lead-first: two concurrent unconfirmed requests are two reviews; settling one leaves the other to reach the founder', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(38))
 await vi.advanceTimersByTimeAsync(1_000)
 await started('exec-b', 'python3 other.py')
 await asked(OBS(39), 'python3 other.py')
 await vi.advanceTimersByTimeAsync(31_000)
 const rows = review.forLead('lead')
 expect(rows.map(r => r.command).sort()).toEqual([ASTRO, 'python3 other.py'].sort())
 expect(review.decide(rows.find(r => r.command === ASTRO)!.id, 'lead', 'not-blocked', '')).toMatchObject({ ok: true })
 await vi.advanceTimersByTimeAsync(180_000)
 expect(cards()).toHaveLength(0)
 expect(pending()).toEqual([`call:${OBS(38)}`, `call:${OBS(39)}`])
})
it('lead-first: manual approvals (a real prompt) are the human\'s at once, never the lead\'s', async () => {
 await withLeadFirst()
 f.mode = 'manual'
 await started('exec-a')
 await asked(OBS(40))
 expect(cards()).toHaveLength(1)
 await vi.advanceTimersByTimeAsync(600_000)
 expect(lf.lines).toHaveLength(0)
})


it('460: exact native rollout completion settles a lost PostToolUse before lead triage', async () => {
 const review = await withLeadFirst()
 await started('exec-460')
 await asked(OBS(460))
 const { codexActionKey } = await import('./codex-approval-evidence')
 f.completed = [{ id: 'exec-460', turn: 'root-turn', actionKey: codexActionKey('exec_command', { cmd: ASTRO }, SESSION_CWD), at: Date.now() + 1000 }]
 await vi.advanceTimersByTimeAsync(31_000)
 expect(pending()).toEqual([])
 expect(review.list()).toEqual([])
 expect(lf.lines).toEqual([])
 expect(cards()).toEqual([])
})
