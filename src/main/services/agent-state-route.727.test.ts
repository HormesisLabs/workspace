vi.mock('./attention-metrics', () => ({ attentionMetrics: () => ({ record() {}, stats: () => ({ channels: {} }) }) }))
vi.mock('./codex-command-completion', () => ({ readCompletedCodexCommands: async () => [] }))
import { settleAgentState } from '../../shared/agent-busy'

import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import ts from 'typescript'
const f=vi.hoisted(()=>({runtime:null as any,sent:[] as any[],native:[] as any[],mode:'auto',report:new Map<string,any>(),title:new Map<string,string>(),newer:new Map<string,boolean>(),
 owner:null as null|{paneId:string;sessionId:string;name:string},toOwner:[] as any[]}))
vi.mock('./codex-approval-evidence', async importOriginal => {
 const actual = await importOriginal<typeof import('./codex-approval-evidence')>()
 return { ...actual, readCodexGuardianReviews: async () => [] }
})
// The live owner lookup (BirdBite BigLead owned both builders on 30 Nov). routeQuestionToOwner takes whatever it is given,
// as it did at 11:20:42Z ("question 8dc516df → BirdBite BigLead: parked").
vi.mock('./question-coordinator', async importOriginal => {
 const actual = await importOriginal<typeof import('./question-coordinator')>()
 return { ...actual, resolveQuestionOwner: async () => f.owner, routeQuestionToOwner: async (...args: any[]) => { f.toOwner.push(args); return true } }
})
vi.mock('electron',()=>({BrowserWindow:{getAllWindows:()=>[{isFocused:()=>false,isMinimized:()=>false,webContents:{send:(_channel:string,payload:any)=>f.sent.push(payload)}}]},Notification:class {
 static isSupported(){return true};on(){};show(){f.native.push(this)};close=vi.fn()
},app:{getName:()=> 'Workspace',focus:()=>{}}}))
vi.mock('./settings',()=>({getAttentionPolicySync:()=>({mode:'normal',rules:[],offHours:{enabled:false,start:'22:00',end:'08:00'},digestTimes:[]}), getAgentApprovalSync:()=>f.mode,getNotificationPrefsSync:()=>({nativeEnabled:true,minSeverity:'info',muteAll:false})}))
vi.mock('./logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('./agent-graph/runner',()=>({getRunStatus:()=>[]}))
vi.mock('./agent-interactions',()=>({interactions:()=>({list:async()=>[{id:'old',at:1,status:'delivered',kind:'delegation',source:{paneId:'lead-pane'},target:{paneId:'worker-pane'}}]})}))
vi.mock('./database',()=>({getDb:vi.fn(),domains:{}}))
vi.mock('./tab-store',()=>({tabStore:{findPaneBySessionId:(id:string)=>f.runtime.sessions.has(id)?{tabId:id,leaf:{id:id==='worker'?'worker-pane':'other-pane',sessionId:id,paneKind:'codex',title:f.title.get(id)}}:null,
 findPaneById:()=>({tabId:'lead-tab',leaf:{id:'lead-pane',sessionId:'lead'}}),findLeafBySession:(id:string)=>({tabId:id,paneId:id==='worker'?'worker-pane':'other-pane'}),get:()=>({}),getTabDisplayName:()=>undefined,getTabDomainId:()=>undefined}}))
vi.mock('./pty-manager',()=>({ptyManager:{setCodexLifecycle:(...args:any[])=>f.runtime.setCodexLifecycle(...args),getCodexPendingRequests:(id:string)=>f.runtime.getCodexPendingRequests?.(id),
 programStatusOf:(id:string)=>f.report.get(id),codexTerminalTitle:(id:string)=>f.title.get(id),codexTitleNewer:(id:string)=>f.newer.get(id)}}))
/** The real PTY lifecycle methods (as agent-state-route.384.test.ts). */
function runtime(){
 const text=readFileSync('src/main/services/pty-manager.ts','utf8'),file=ts.createSourceFile('pty.ts',text,ts.ScriptTarget.Latest,true)
 const cls=file.statements.find(n=>ts.isClassDeclaration(n)&&n.members.some(m=>m.name?.getText(file)==='setCodexLifecycle')) as ts.ClassDeclaration
 const names=['setCodexLifecycle','getCodexPendingRequests','getAgentStates','agentStateOf','codexStateOf']
 const methods=cls.members.filter(m=>m.name&&names.includes(m.name.getText(file))).map(m=>m.getText(file)).join('\n')
 const source=`class Probe { sessions=new Map([['worker',{id:'worker',kind:'codex'}],['other',{id:'other',kind:'codex'}],['lead',{id:'lead',kind:'claude'}]]);codexLifecycle=new Map([['worker','working'],['other','working']]);codexWaitingTools=new Map();codexCompletedCalls=new Map();monitoring={get:()=>null};kickStateProbes(){};noteHookSeen(){};confirmSubmit(){};${methods}}`
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 return new Function('isAgentSession','settleAgentState',js+';return new Probe()')(()=>true,settleAgentState)
}
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.runtime=runtime();f.sent=[];f.native=[];f.mode='auto';f.report=new Map();f.title=new Map();f.newer=new Map();f.owner=null;f.toOwner=[]})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()})

/**
 * 727 (BirdBite's lead, 30 Nov; measured in tmp/next191/727-codex-friction/DELIVERY.md §1). A Codex request its own
 * reviewer could not settle reached the lead as `codex-unconfirmed` ("Codex's own reviewer decides … nothing to allow or
 * deny") while the pane itself said "Action Required": waiting for a HUMAN click. The lead marked two `not-blocked` and the
 * builders sat about an hour; the lead's own `to-human` went back to the same lead as a question. These pin the fix: what
 * the pane says decides who is asked.
 */
const provider = '01a22b9e-b07a-7950-8aff-05e87222dfd5'
const SESSION_CWD = '/Volumes/HormesisSSD0/hormesis-worktrees/paywall-v2-copy-20261130'
const GIT_ADD = 'git add frontend/src/i18n/{en,de,fr,it,ro}.ts frontend/src/lib/paywall.ts frontend/tests/notices/paywallBanner.test.tsx'
const OBS = (n: number) => `observation:1af7b2be-797c-4cf4-9eb9-7a77${String(n).padStart(8, '0')}`
async function hook(body: Record<string, unknown>, command: string) {
 const { handleAgentState } = await import('./agent-state-route')
 const { codexActionKey } = await import('./codex-approval-evidence')
 const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
 await handleAgentState({body:{paneId:'worker',providerSessionId:provider,rootTurnId:'root-turn',observedAt:Date.now(),
   actionKey:codexActionKey('exec_command',{cmd:command},SESSION_CWD),...body}} as never,res as never)
 expect(res.status).not.toHaveBeenCalledWith(500)
}
const started = (nativeId: string, command = GIT_ADD) => hook({state:'working',event:'PreToolUse',toolUseId:nativeId}, command)
const finished = (nativeId: string, command = GIT_ADD) => hook({state:'working',event:'PostToolUse',toolUseId:nativeId}, command)
const asked = (obs: string, command = GIT_ADD) => hook({state:'blocked',event:'PermissionRequest',observationId:obs,detail:command}, command)
const cards = () => f.sent.filter(n=>!n.resolvedAttentionKey && n.title && !n.quiet)
const retired = () => f.sent.filter(n=>n.resolvedAttentionKey)
const pending = () => f.runtime.getCodexPendingRequests('worker')
/** What Codex 0.172.0 shows while it waits on a human (Kip Y.'s pane, 30 Nov 04:39Z). */
const actionRequired = (how: 'osc7501' | 'title' = 'osc7501') => {
 if (how === 'osc7501') f.report.set('worker', { state: 'blocked', kind: 'permission', app: 'codex', at: Date.now() })
 f.title.set('worker', '[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130')
}
/** What it shows while its own reviewer decides ("Reviewing approval request"; pane 577d9815). */
const reviewing = () => { f.report.set('worker', { state: 'working', app: 'codex', at: Date.now() }); f.title.set('worker', '⠋ Read paywall copy brief | paywall-v2-copy-20261130') }

const lf = { lines: [] as string[], handed: [] as string[] }
/** The real CodexLeadReview over the test's PTY runtime, wired as codex-lead-review-host wires it. */
async function withLeadFirst() {
 lf.lines = []; lf.handed = []
 const route = await import('./agent-state-route') as any
 const { CodexLeadReview } = await import('./codex-lead-review')
 const { codexPaneWord } = await import('../../shared/codex-human-wait')
 const review = new CodexLeadReview({
  now: () => Date.now(), windowMin: () => 3,
  pane: (id) => f.runtime.sessions.has(id) ? { sessionId: id, leafId: `${id}-pane`, name: 'Kip Y.', paneTitle: 'Builder', projectName: 'BirdBite' } : null,
  relationship: () => null,
  owner: async () => ({ paneId: 'lead-pane', sessionId: 'lead', name: 'BirdBite BigLead' }),
  state: (id) => f.runtime.codexLifecycle.get(id),
  pending: (id, key) => f.runtime.getCodexPendingRequests(id).includes(key),
  founderOnly: () => null,
  paneWord: (id) => codexPaneWord({ report: f.report.get(id), title: f.title.get(id), titleNewer: f.newer.get(id) }),
  wakeLead: (_ep, text) => { lf.lines.push(text); return true },
  record: () => {}, clearRecord: () => {}, log: () => {},
 } as any)
 route.setCodexLeadFirst?.({ route: (p: string, k: string, c: string, h: (note?: string) => void) => review.route(p, k, c, h), sweep: (p: string) => review.sweep(p),
  withdraw: (p: string, k: string) => review.withdraw(p, k) })
 return review
}

it('"Action Required" (its OSC 7501 blocked/permission) inside the hold: the human\'s permission card with the exact command at once, never the lead', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(1))
 reviewing()
 await vi.advanceTimersByTimeAsync(4_000)
 expect(cards()).toHaveLength(0)
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
 // "Session worker … needs approval: git add …", the exact command, for the human alone.
 expect(cards()[0].title).toMatch(/needs approval: git add/)
 expect(cards()[0].detail).toContain(GIT_ADD)
 expect(cards()[0].agentNotice).toMatchObject({ kind: 'permission', sourceEvent: 'codex-action-required', humanRequest: { basis: 'native-permission' } })
 expect(cards()[0].intendedResponder).toMatchObject({ kind: 'human' })
 // Never the lead's to triage, and never "not-blocked": there is no row to settle.
 await vi.advanceTimersByTimeAsync(600_000)
 expect(lf.lines).toEqual([])
 expect(review.forLead('lead')).toEqual([])
 expect(cards()).toHaveLength(1)
 // The request is still Codex's: only its exact completion ends it, and that retires the card.
 expect(pending()).toEqual([`call:${OBS(1)}`])
 await finished('exec-a')
 expect(retired()).toHaveLength(1)
})
it('"Action Required" by its title alone (a run that never reported 7501): the same card at the end of the hold at the latest', async () => {
 await withLeadFirst()
 await started('exec-a')
 await asked(OBS(2))
 actionRequired('title')
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(1)
 expect(lf.lines).toEqual([])
})
it('a title saying "Action Required" never outvotes a newer 7501 report of `working` (the reviewer still decides): the lead\'s row, no card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(3))
 f.title.set('worker', '[ ! ] Action Required | stale')
 f.report.set('worker', { state: 'working', app: 'codex', at: Date.now() })
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 expect(review.forLead('lead')).toHaveLength(1)
})
it('its reviewer still deciding at the end of the hold: the lead gets a row that says so; when the pane turns "Action Required" the row leaves the lead and the human gets the card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(4))
 reviewing()
 await vi.advanceTimersByTimeAsync(30_001)
 expect(cards()).toHaveLength(0)
 expect(lf.lines).toHaveLength(1)
 expect(lf.lines[0]).toMatch(/still deciding/)
 expect(lf.lines[0]).toMatch(/Action Required/)
 const [row] = review.forLead('lead')
 expect(row).toBeTruthy()
 actionRequired()
 // The lead acts on its row before the watch's next look: not-blocked is refused, the human has it.
 expect(review.decide(row.id, 'lead', 'not-blocked', 'it is running')).toMatchObject({ ok: false, status: 409 })
 await vi.advanceTimersByTimeAsync(2_500)
 expect(review.forLead('lead')).toEqual([])
 expect(cards()).toHaveLength(1)
 expect(cards()[0].detail).toContain(GIT_ADD)
 await vi.advanceTimersByTimeAsync(600_000)
 expect(cards()).toHaveLength(1)
})
it('the watch hands it up before the lead looks: a late not-blocked hears why (409), never "no open approval"', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(10))
 reviewing()
 await vi.advanceTimersByTimeAsync(30_001)
 const [row] = review.list()
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
 const late = review.decide(row.id, 'lead', 'not-blocked', 'it is moving')
 expect(late).toMatchObject({ ok: false, status: 409 })
 expect((late as { error: string }).error).toMatch(/Action Required/)
})
it('the measured stall: the lead marked it not-blocked while the reviewer decided, then Codex asked the human: the human still gets the card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(5))
 reviewing()
 await vi.advanceTimersByTimeAsync(30_001)
 const [row] = review.forLead('lead')
 expect(review.decide(row.id, 'lead', 'not-blocked', 'it is moving')).toEqual({ ok: true, outcome: 'not-blocked' })
 await vi.advanceTimersByTimeAsync(60_000)
 expect(cards()).toHaveLength(0)
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
})
/**
 * 727b (Norah Y., BirdBite pane 64eca35c, 30 Nov): the case the brief read as "no title and no report". Her pane's own
 * bytes (scrollback/64eca35c-….log, around the initdb justification) carry both: the "Action Required" title, then
 * `7501 blocked/permission`, then the blinking title, for 6 h. It stalled because founder.344 ran (727 merged 24 min
 * later): the lead got a row and marked it not-blocked at 13:31:43.95Z. Replayed here through the stream decoder.
 */
it('727b, the measured sequence (title → 7501 blocked/permission → the lead\'s not-blocked): the human\'s card, and no row for the lead', async () => {
 const { noteCodexWords, codexAwaitsHuman } = await import('../../shared/codex-human-wait')
 const { parseProgramStatus } = await import('./program-status')
 /** What Codex's own word says now, from the decoded stream alone (the route reads the same three facts). */
 const word = () => codexAwaitsHuman({ report: f.report.get('worker'), title: f.title.get('worker'), titleNewer: f.newer.get('worker') })
 let words: ReturnType<typeof noteCodexWords> | undefined
 /** One chunk of the pane's output, read as pty-manager reads it (`noteCodexWords`, the 7501 parser's verdict). */
 const stream = (chunk: string) => {
  words = noteCodexWords(chunk, words, (b) => parseProgramStatus(b) !== null)
  for (const [, body] of chunk.matchAll(/\x1b\]7501;([^\x07\x1b]*)\x1b\\/g)) { const r = parseProgramStatus(body); if (r) f.report.set('worker', { ...r, at: Date.now() }) }
  if (words.title !== undefined) { f.title.set('worker', words.title); f.newer.set('worker', words.titleSeq > words.reportSeq) }
 }
 const INITDB = '/opt/homebrew/opt/postgresql@16/bin/initdb -D pg -U guardtest -A trust --encoding=UTF8 --locale=C'
 const review = await withLeadFirst()
 // Before the request: a working report and a spinner title (the journal's last 7501 and title before the prompt).
 stream('\x1b]7501;state=working:app=codex\x1b\\\x1b]0;⠙ Review secret-leak brief | BirdBite\x07')
 await started('exec-initdb', INITDB)
 await asked(OBS(20), INITDB)
 // 13:30:06Z, in the journal's byte order: the title (−902 bytes from the justification), then the report (−838).
 stream('\x1b]0;[ . ] Action Required | Review secret-leak brief | BirdBite\x07')
 stream('\x1b]7501;state=blocked:app=codex:kind=permission\x1b\\')
 expect(word()).toBe('osc7501')
 await vi.advanceTimersByTimeAsync(1_000)
 stream('\x1b]0;[ ! ] Action Required | Review secret-leak brief | BirdBite\x07')
 expect(word()).toBe('title')
 await vi.advanceTimersByTimeAsync(1_500)
 expect(cards()).toHaveLength(1)
 expect(cards()[0].agentNotice).toMatchObject({ kind: 'permission', sourceEvent: 'codex-action-required', humanRequest: { basis: 'native-permission' } })
 expect(cards()[0].detail).toBe(`Requested: ${INITDB}`)
 // 13:31:43.95Z (+97.5 s): the lead marked every row it had not-blocked. Here it has none, and was never sent a line.
 await vi.advanceTimersByTimeAsync(95_000)
 const rows = review.forLead('lead')
 for (const row of rows) review.decide(row.id, 'lead', 'not-blocked', 'it is moving')
 expect(rows).toEqual([])
 expect(lf.lines).toEqual([])
 // Six hours on, the blinking title still up: the same one card, still the human's; the request is still Codex's.
 for (let h = 0; h < 6; h++) { stream(`\x1b]0;[ ${h % 2 ? '!' : '.'} ] Action Required | Review secret-leak brief | BirdBite\x07`); vi.advanceTimersByTime(3_600_000) }
 await vi.advanceTimersByTimeAsync(1)
 expect(cards()).toHaveLength(1)
 expect(retired()).toHaveLength(0)
 expect(lf.lines).toEqual([])
 expect(pending()).toEqual([`call:${OBS(20)}`])
})
it('the lead\'s own to-human reaches the human, never back to that lead (30 Nov 11:20:42Z: "question → BirdBite BigLead: parked")', async () => {
 f.owner = { paneId: 'lead-pane', sessionId: 'lead', name: 'BirdBite BigLead' }
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(6))
 reviewing()
 await vi.advanceTimersByTimeAsync(30_001)
 const [row] = review.forLead('lead')
 expect(review.decide(row.id, 'lead', 'to-human', 'it has sat on this for ten minutes')).toEqual({ ok: true, outcome: 'to-human' })
 await vi.advanceTimersByTimeAsync(1)
 expect(f.toOwner).toHaveLength(0)
 expect(cards()).toHaveLength(1)
 expect(cards()[0].detail).toContain('it has sat on this for ten minutes')
})
it('a stale card clears when the pane moves: the human answered in the pane (7501 back to working) but no completion came; the request itself is kept', async () => {
 await withLeadFirst()
 await started('exec-a')
 await asked(OBS(7))
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
 reviewing()
 await vi.advanceTimersByTimeAsync(5_000)
 expect(retired()).toHaveLength(1)
 expect(pending()).toEqual([`call:${OBS(7)}`])
 // A second ask in the same pane is its own card.
 await started('exec-b', 'git commit -m "Paywall copy"')
 await asked(OBS(8), 'git commit -m "Paywall copy"')
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards().filter(c => /git commit/.test(c.detail ?? ''))).toHaveLength(1)
})
// r2 (review F3, the reviewer's own probe): an earlier `working` report, then a later "Action Required" title only.
it('a later "Action Required" title after an earlier `working` report: the human\'s card', async () => {
 const review = await withLeadFirst()
 await started('exec-a')
 await asked(OBS(11))
 reviewing()
 f.newer.set('worker', false)
 await vi.advanceTimersByTimeAsync(4_000)
 expect(cards()).toHaveLength(0)
 f.title.set('worker', '[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130')
 f.newer.set('worker', true)
 await vi.advanceTimersByTimeAsync(30_000)
 expect(cards()).toHaveLength(1)
 expect(review.forLead('lead')).toEqual([])
})
// r2 (review F4, the reviewer's own probe): a long git add whose last file is past character 2,000.
it('the card carries the whole command, however long', async () => {
 const long = `git add ${Array.from({ length: 120 }, (_, i) => `frontend/src/components/paywall/variant-${i}.tsx`).join(' ')} final-file.txt`
 expect(long.length).toBeGreaterThan(2_000)
 await withLeadFirst()
 await started('exec-a', long)
 await asked(OBS(12), long)
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
 expect(cards()[0].detail).toContain('final-file.txt')
 expect(cards()[0].detail).toBe(`Requested: ${long}`)
})
// r3 (review r2 F2, the reviewer's own probe): a quoted filename with two spaces, then `git status` on its own line.
it('the card keeps the command exactly as the agent sent it: quoted double spaces and the newline between commands', async () => {
 const cmd = 'git add "docs/Paywall  copy.md"\ngit status --short'
 await withLeadFirst()
 await started('exec-a', cmd)
 await asked(OBS(13), cmd)
 actionRequired()
 await vi.advanceTimersByTimeAsync(2_500)
 expect(cards()).toHaveLength(1)
 expect(cards()[0].detail).toBe(`Requested: ${cmd}`)
})
it('manual approvals are unchanged: the card at once, no watch needed', async () => {
 f.mode = 'manual'
 await started('exec-a')
 await asked(OBS(9))
 expect(cards()).toHaveLength(1)
})
