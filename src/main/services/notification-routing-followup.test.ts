import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'

const f = vi.hoisted(() => ({ sent: [] as any[], native: [] as any[], runs: [] as any[], receipts: [] as any[], modes: {} as Record<string,string>, relation: {} as Record<string,string>, kind: 'claude', tabId: 'worker-tab', sequence: 0, leadPresent: true, historyUnavailable: false, navigation: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (channel: string, payload: unknown) => f.sent.push({channel,payload}) } }] },
  Notification: class { static isSupported() { return true } constructor(private options: unknown) {} on() {} show() { f.native.push(this.options) } },
  app: { getName: () => 'Workspace', focus: () => f.navigation() },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { setCodexLifecycle: vi.fn(() => true) } }))
vi.mock('./settings', () => ({ getAgentApprovalSync: () => 'manual', getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: f.modes, agentRelationships: f.relation }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => f.runs }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => { if(f.historyUnavailable) throw new Error('History unavailable'); return f.receipts } }) }))
vi.mock('./database', () => ({ getDb: vi.fn(), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'worker-live' ? { tabId: f.tabId, leaf: { id: 'worker-pane', sessionId: id, paneKind: f.kind } } : id === 'lead-live' && f.leadPresent ? { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: id, paneKind: 'codex' } } : null,
  findPaneById: (id: string) => id === 'lead-pane' && f.leadPresent ? { tabId: 'lead-tab', leaf: { id, sessionId: 'lead-live' } } : null,
  findLeafBySession: (id: string) => id === 'worker-live' ? { tabId: f.tabId, paneId: 'worker-pane' } : null,
  get: () => ({}), getTabDomainId: () => undefined, getTabDisplayName: () => undefined,
} }))

beforeEach(() => {
  vi.resetModules(); f.tabId=`worker-tab-${++f.sequence}`; f.sent=[];f.native=[];f.runs=[];f.receipts=[];f.modes={};f.relation={};f.kind='claude';f.leadPresent=true;f.historyUnavailable=false;f.navigation.mockClear()
})

/** Execute the actual authenticated /api/toast callback, with transport and
 * side-effect dependencies mocked. Both frozen baseline and candidate use this
 * same harness; no copied classifier substitutes for production routing. */
async function request(body: Record<string, unknown>, caller: string | undefined = 'worker-live') {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const end = source.indexOf('  // ── Projects', start)
  const script = ts.transpileModule(source.slice(start,end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  let attributed: any = undefined
  if (existsSync(resolve('src/main/services/agent-toast-routing.ts'))) {
    const modulePath = './agent-toast-routing' + '.ts'
    attributed = (await import(modulePath)).pushAttributedAgentToast
  }
  let handle: any
  const { tabStore } = await import('./tab-store')
  const bindings = {
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    app: { post: (_path: string, _auth: unknown, handler: unknown) => { handle=handler } }, requireAuth: () => {},
    applyCodexLifecycle: (await import('./agent-state-route')).applyCodexLifecycle, clearNativePermissionSlot, resolvePaneQuestion, pushToast, pushAttributedAgentToast: attributed, callerSession: () => caller,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => f.runs, graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: vi.fn(), setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => caller === 'worker-live' ? { tabId: f.tabId, paneId: 'worker-pane' } : undefined,
    tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
  }
  new Function(...Object.keys(bindings),script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body, header: () => undefined },res)
  expect(res.json).toHaveBeenCalled()
  return f.sent.at(-1)?.payload
}
const assign = () => { f.receipts=[{ id: 'assignment-1', at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'lead-pane', sessionId: 'old-lead' }, target: { paneId: 'worker-pane', sessionId: 'old-worker' } }] }
const finishedGraph = () => { f.runs=[{ runId:'finished-child', finished:{ok:false}, nodes:{worker:{paneId:'worker-pane',sessionId:'worker-old',liveSessionId:'worker-live'}} }] }

describe.each(['claude','codex'])('%s attributable authored/hook pipeline', provider => {
  it('quiets a real legacy authored info/TTL-zero status using recorded assignment', async () => {
    f.kind=provider;assign()
    const result=await request({title:'Candidate ready for review',severity:'info',ttlMs:0})
    expect(result.quiet).toBe(true);expect(result.coordinatorSessionId).toBe('lead-live');expect(f.native).toEqual([])
  })
  it('quiets completion from a restored worker in a finished graph, using exact live stable-pane evidence', async () => {
    f.kind=provider;finishedGraph()
    const result=await request({title:'Done',severity:'info',kind:'stop',paneId:'worker-live',agent:provider})
    // 294: a Claude turn-done Stop is card state only; it is never emitted at all. Codex's stays a quiet record.
    if(provider==='claude') expect(f.sent).toEqual([]); else expect(result.quiet).toBe(true)
    expect(f.native).toEqual([])
  })
})
it('keeps unknown human-authored info outside policy',async()=>{
  const result=await request({title:'User note',severity:'info',ttlMs:0},'missing')
  expect(result.title).toBe('User note')
})
it("460 admission:no-human-action: keeps unattributed question and permission labels on the board",async()=>{
  for(const kind of ['question','permission']) {
    const result=await request({title:`Unknown ${kind}`,severity:'warn',ttlMs:0,notificationKind:kind},'missing')
    expect(result.quiet).toBe(true)
  }
  expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: does not derive delegation from an ordinary message or a receipt with unknown sender",async()=>{
  assign();f.receipts[0].kind='message'
  expect((await request({title:'Direct question',severity:'warn',notificationKind:'question'})).quiet).toBe(true)
  f.receipts[0].kind='delegation';f.receipts[0].source={title:'Unidentified caller'}
  expect((await request({title:'Another direct question',severity:'warn',notificationKind:'question'})).quiet).toBe(true)
})
it("460 admission:no-human-action: honors Follow and direct-user relationship without changing ownership through inspection",async()=>{
  assign();f.modes={'pane:worker-pane':'follow'}
  expect((await request({title:'Followed question',severity:'warn',notificationKind:'question'})).quiet).toBe(true)
  f.modes={};f.relation={'pane:worker-pane':'user'}
  expect((await request({title:'Direct question',severity:'warn',notificationKind:'question'})).quiet).toBe(false)
  expect(f.navigation).not.toHaveBeenCalled()
})
it("460 admission:no-human-action: keeps unconfirmed authored asks on the board regardless of historical lead presence",async()=>{
  assign()
  expect((await request({title:'Question',detail:'Which option should I use?',notificationKind:'question',severity:'warn'})).quiet).toBe(true)
  f.leadPresent=false
  const result=await request({title:'Orphan approval',notificationKind:'permission',severity:'warn'})
  expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown');expect(f.native).toHaveLength(0)
})
it("460 human:native-permission: preserves structured native permission and suppresses duplicate explicit incidents",async()=>{
  assign()
  const body={title:'Native approval',severity:'warn',ttlMs:0,kind:'notification',paneId:'worker-live',notificationType:'permission_prompt'}
  expect((await request(body)).quiet).toBe(false)
  expect((await request(body)).quiet).toBe(true)
  expect(f.native).toHaveLength(1)
})


it("460 admission:no-human-action: coalesces a followed authored burst on the board without native delivery",async()=>{
  assign();f.modes={'pane:worker-pane':'follow'}
  const body={title:'Candidate question',severity:'warn',notificationKind:'question',ttlMs:5000,incidentId:'same-status'}
  const first=await request(body);expect(first.quiet).toBe(true)
  for(let i=0;i<5;i++) expect((await request(body)).quiet).toBe(true)
  expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: uses the same incident identity across authored and lifecycle transport",async()=>{
  assign();f.modes={'pane:worker-pane':'follow'}
  expect((await request({title:'Question from tool',severity:'warn',notificationKind:'question',incidentId:'same-turn'})).quiet).toBe(true)
  expect((await request({title:'Provider question',severity:'warn',kind:'stop',lastMessage:'Which option should I choose?',paneId:'worker-live',incidentId:'same-turn'})).quiet).toBe(true)
  expect(f.native).toHaveLength(0)
})
it('does not overwrite a recorded coordinator with a later sibling review request',async()=>{
  assign();f.receipts.push({...f.receipts[0],id:'review-other',at:20,kind:'review',source:{paneId:'missing-sibling'}})
  const result=await request({title:'Progress',severity:'info'})
  expect(result.quiet).toBe(true);expect(result.coordinatorSessionId).toBe('lead-live')
})
it("460 admission:no-human-action: does not match old graph session IDs or a different stable pane",async()=>{
  finishedGraph();f.runs[0].nodes.worker.liveSessionId='old-session';f.runs[0].nodes.worker.paneId='different-pane'
  expect((await request({title:'Direct question',notificationKind:'question',severity:'warn'})).quiet).toBe(true)
})
// 341: an agent's own toast that reads like a question is an outcome line (asks are declared: AskUserQuestion,
// escalate, or notificationKind), so it is quiet history, never Needs you.
it('341: a question in an undeclared toast title is an outcome line, not an ask',async()=>{
  const result=await request({title:'Which option should I choose?',detail:'Results are ready.',severity:'info'})
  expect(result.agentNotice.kind).toBe('routine');expect(result.quiet).toBe(true)
  expect(result.intendedResponder?.kind).not.toBe('human');expect(f.native).toHaveLength(0)
})


it("460 admission:no-human-action: keeps unstamped permission notices quiet when assignment history is unavailable",async()=>{
  f.historyUnavailable=true
  const result=await request({title:'Permission requested',severity:'warn',kind:'notification',paneId:'worker-live'})
  expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown')
  expect(f.native).toHaveLength(0)
})


// 341: Codex asks the human through request_user_input (direct-user) or a PermissionRequest; an awaiting PreToolUse
// that is neither carries no ask, so it is the card's state and quiet history.
it('341: an actual Codex awaiting observer with no request_user_input is not an ask',async()=>{
  assign();f.kind='codex'
  const { handleAgentState }=await import('./agent-state-route')
  const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
  await handleAgentState({body:{paneId:'worker-live',state:'awaiting',detail:'Which approach should I use?',event:'PreToolUse'}} as never,res as never)
  expect(f.sent.at(-1).payload.quiet).toBe(true)
  expect(f.sent.at(-1).payload.intendedResponder?.kind).not.toBe('human')
  expect(f.native).toHaveLength(0)
})


it.each(['permission_prompt', undefined])("460 admission:no-human-action: holds a Claude native permission (%s) across minute repeats, resets on Stop and on changed prompt", async (notificationType) => {
 const clock=vi.spyOn(Date,'now');let now=1000000;clock.mockImplementation(()=>now)
 const body={title:'Claude needs you',kind:'notification',paneId:'worker-live',notificationType,severity:'warn',detail:'Claude needs your permission to use Bash',ttlMs:0}
 try {
  expect((await request(body)).quiet).toBe(notificationType !== 'permission_prompt')
  for(let i=0;i<3;i++){now+=60000;expect((await request(body)).quiet).toBe(true)}
  expect(f.native).toHaveLength(notificationType === 'permission_prompt' ? 1 : 0)
  await request({title:'Done',kind:'stop',paneId:'worker-live'})
  now+=60000;expect((await request(body)).quiet).toBe(notificationType !== 'permission_prompt')
  now+=60000;expect((await request({...body,detail:'Claude needs your permission to edit a file'})).quiet).toBe(notificationType !== 'permission_prompt')
  expect(f.native).toHaveLength(notificationType === 'permission_prompt' ? 3 : 0)
 } finally {clock.mockRestore()}
})
it("460 human:native-permission: actual PostToolUse endpoint reopens only its own legacy permission slot", async () => {
 const body={title:'Claude needs you',kind:'notification',paneId:'worker-live',notificationType:'permission_prompt',severity:'warn',detail:'Claude needs your permission to use Bash',ttlMs:0}
 await request(body);expect((await request(body)).quiet).toBe(true)
 const source=readFileSync(resolve('src/main/services/api-server.ts'),'utf8')
 const start=source.indexOf("app.post('/api/agent-tool-done'")
 const end=source.indexOf('  // ── Toast',start)
 const script=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 const {clearNativePermissionSlot,resolvePaneQuestion}=await import('./toast');let callback:any
 const app={post:(_p:string,_a:unknown,handler:any)=>{callback=handler}}
 new Function('app','requireAuth','ptyManager','clearNativePermissionSlot','resolvePaneQuestion','settleCoordinatorPermission','hookCaller',script)(app,()=>{},{clearAgentBlockedOnToolUse:vi.fn(),takeInboxForHook:()=>null},clearNativePermissionSlot,resolvePaneQuestion,(await import('./permission-coordinator')).settleCoordinatorPermission,(await import('./hook-inbox-routes')).hookCaller)
 const res={json:vi.fn(),status:vi.fn().mockReturnThis()}
 callback({body:{paneId:'other-session'}},res)
 expect((await request(body)).quiet).toBe(true)
 callback({body:{paneId:'worker-live'}},res)
 expect((await request(body)).quiet).toBe(false)
})
it("460 admission:no-human-action: default:routine keeps Followed completion notices on the board without changing ownership",async()=>{
 f.modes={'pane:worker-pane':'follow'}
 const result=await request({title:'Direct completion',severity:'info'})
 expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown')
 expect(f.navigation).not.toHaveBeenCalled()
})

// 341 (3): a Codex turn end is never an ask, even when its last line is a question: the card's state says it waits.
it('actual Codex Stop callback uses lifecycle reconciliation, and its final question is not an ask',async()=>{
 const lifecycle=await import('./agent-state-route')
 const apply=vi.spyOn(lifecycle,'applyCodexLifecycle')
 await request({title:'Done',kind:'stop',paneId:'worker-live',agent:'codex',lastMessage:'Which option should I choose?'})
 expect(apply).toHaveBeenCalledWith('worker-live','idle')
 expect(f.sent.at(-1).payload.agentNotice.kind).toBe('routine')
 expect(f.sent.at(-1).payload.quiet).toBe(true)
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
