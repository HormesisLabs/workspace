import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext, intendedResponder, quietAgentNotice } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'

const f = vi.hoisted(() => ({ sent: [] as any[], native: [] as any[], runs: [] as any[], receipts: [] as any[], modes: {} as Record<string,string>, relation: {} as Record<string,string>, kind: 'claude', tabId: 'worker-tab', sequence: 0, leadPresent: true, historyUnavailable: false, response: undefined as any, navigation: vi.fn() }))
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
  findPaneBySessionId: (id: string) => id === 'worker-live' ? { tabId: f.tabId, leaf: { id: 'worker-pane', sessionId: id, paneKind: f.kind } } : id === 'ancestor-live' && f.leadPresent ? {tabId:'ancestor-tab',leaf:{id:'ancestor-pane',sessionId:id,paneKind:'codex'}} : id === 'lead-live' && f.leadPresent ? { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: id, paneKind: 'codex' } } : null,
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
    ptyManager: { takeInboxForHook: (...a: unknown[]) => (f as any).hookTake?.(...a) ?? null, watchHookReply: (...a: unknown[]) => (f as any).watchReply?.(...a), setAgentHookState: vi.fn(), setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => caller === 'worker-live' ? { tabId: f.tabId, paneId: 'worker-pane' } : undefined,
    tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
  }
  new Function(...Object.keys(bindings),script)(...Object.values(bindings))
  // The route may wrap res.json (WS-027 r7 hook context), so keep the spy itself.
  const json = vi.fn().mockReturnThis()
  const res = { json, status: vi.fn().mockReturnThis() }
  f.response = res
  ;(f as any).responseJson = json
  await handle({ body, header: () => undefined },res)
  expect(json).toHaveBeenCalled()
  return f.sent.at(-1)?.payload
}
const assign = () => { f.receipts=[{ id: 'assignment-1', at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'lead-pane', sessionId: 'old-lead' }, target: { paneId: 'worker-pane', sessionId: 'old-worker' } }] }



const activeGraph = () => { f.runs=[
  {runId:'root',nodes:{owner:{paneId:'ancestor-pane',sessionId:'ancestor-live'}}},
  {runId:'middle',parentRunId:'root',parentNodeId:'owner',nodes:{lead:{paneId:'lead-pane',sessionId:'lead-live'}}},
  {runId:'child',parentRunId:'middle',parentNodeId:'lead',nodes:{worker:{paneId:'worker-pane',sessionId:'worker-old',liveSessionId:'worker-live'}}},
] }
describe.each(['claude','codex'])('%s R3 live ownership',provider=>{
  it.each(['question','permission','failure'])('460 admission:no-human-action: quiets current worker %s only to the nearest active graph lead, never a receipt shortcut',async kind=>{
    f.kind=provider;activeGraph();assign();f.receipts[0].source.paneId='historical-other-lead'
    let result=await request({title:'Which approach?',notificationKind:kind,severity:'warn'})
    if (kind === 'failure') {
      expect(result).toBeUndefined()
      const route = (await (await import('./__fixtures__/attention-policy')).recordedPolicyRoutes()).at(-1)!
      expect(route.result.decision.channel).toBe('digest')
      result = route.input
    }
    expect(result.quiet).toBe(true);expect(result.intendedResponder).toEqual({kind:'lead',sessionId:'lead-live'})
    expect(result.waitingFor).toBe('lead');expect(result.source.tabId).toBe(f.tabId)
    expect(f.native).toHaveLength(0);expect(f.navigation).not.toHaveBeenCalled()
  })
  it.each([['root','finished'],['root','interrupted'],['middle','finished'],['middle','interrupted'],['child','finished'],['child','interrupted']])("460 admission:no-human-action: keeps ownership unresolved and the notice quiet when %s becomes %s",async(runId,state)=>{
    f.kind=provider;activeGraph();assign();f.runs.find(r=>r.runId===runId)[state]=true
    const result=await request({title:'Which approach?',notificationKind:'question',severity:'warn'})
    expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown');expect(f.native).toHaveLength(0)
  })
  it("460 admission:no-human-action: native permissions reach the human but Follow does not admit unconfirmed questions",async()=>{
    f.kind=provider;activeGraph()
    const result=await request({title:'Permission',kind:'notification',notificationType:'permission_prompt',paneId:'worker-live',severity:'warn',incidentId:'human'})
    expect(result.quiet).toBe(false);expect(result.intendedResponder.kind).toBe('human')
    f.modes={'pane:worker-pane':'follow'}
    const followed=await request({title:'Which path?',notificationKind:'question',severity:'warn',incidentId:'follow'})
    expect(followed.quiet).toBe(true);expect(followed.intendedResponder.kind).toBe('lead')
  })
})
it('keeps actual Codex awaiting quiet for a live graph owner',async()=>{
  activeGraph();f.kind='codex'
  const {handleAgentState}=await import('./agent-state-route')
  const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
  await handleAgentState({body:{paneId:'worker-live',state:'awaiting',detail:'Want another change?'}} as never,res as never)
  expect(f.sent.at(-1).payload.quiet).toBe(true);expect(f.sent.at(-1).payload.intendedResponder.kind).toBe('lead')
  expect(f.native).toHaveLength(0)
})
it('keeps actual Claude Stop questions quiet without claiming lead delivery',async()=>{
  activeGraph()
  const result=await request({title:'Done',kind:'stop',paneId:'worker-live',lastMessage:'Want me to also update it?',agent:'claude'})
  expect(result.agentNotice.kind).toBe('question');expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('lead')
  expect(f.native).toHaveLength(0)
})
it('WS-027 r7: a Claude Stop hands waiting messages to the agent as additionalContext in the reply; Codex stops never do',async()=>{
  const take=vi.fn(()=> ({additionalContext:'Message from Lead: rebase onto 141',systemMessage:'✉ To this agent from Lead: rebase onto 141'}))
  ;(f as any).hookTake=take
  try {
    await request({title:'Done',kind:'stop',paneId:'worker-live',lastMessage:'All done.',agent:'claude',stopHookActive:true,claudeSessionId:'S1',claudePid:4242})
    expect(take).toHaveBeenCalledWith('worker-live','Stop',{stopHookActive:true,caller:{sessionId:'S1',claudePid:4242}})
    expect((f as any).responseJson).toHaveBeenCalledWith(expect.objectContaining({ok:true,additionalContext:'Message from Lead: rebase onto 141',systemMessage:'✉ To this agent from Lead: rebase onto 141'}))
    take.mockClear()
    await request({title:'Done',kind:'stop',paneId:'worker-live',lastMessage:'All done.',agent:'codex'})
    expect(take).not.toHaveBeenCalled()
    expect((f as any).responseJson).not.toHaveBeenCalledWith(expect.objectContaining({additionalContext:expect.anything()}))
  } finally { (f as any).hookTake=undefined }
})
it('327: a Stop handover\'s id never reaches the hook; the route watches that reply\'s fate and passes the transcript path on',async()=>{
  const take=vi.fn(()=> ({additionalContext:'ctx',systemMessage:'line',handoverId:'h-1'}))
  const watch=vi.fn()
  ;(f as any).hookTake=take;(f as any).watchReply=watch
  try {
    await request({title:'Done',kind:'stop',paneId:'worker-live',lastMessage:'All done.',agent:'claude',claudeSessionId:'S1',claudePid:4242,transcriptPath:'/u/S1.jsonl'})
    expect(take).toHaveBeenCalledWith('worker-live','Stop',expect.objectContaining({transcriptPath:'/u/S1.jsonl'}))
    expect(watch).toHaveBeenCalledWith(expect.anything(),'h-1')
    expect((f as any).responseJson).toHaveBeenCalledWith(expect.objectContaining({additionalContext:'ctx'}))
    expect((f as any).responseJson).not.toHaveBeenCalledWith(expect.objectContaining({handoverId:expect.anything()}))
  } finally { (f as any).hookTake=undefined;(f as any).watchReply=undefined }
})
it("460 default:failure digest preserves root/orphan and nested lead attribution",async()=>{
  activeGraph();const {pushToast}=await import('./toast')
  const policyRoutes = await (await import('./__fixtures__/attention-policy')).recordedPolicyRoutes()
  for (const runId of ['child','root','missing']) {
    pushToast({title:'Unresolved work',severity:'error',agentNotice:{runId,scope:'graph',kind:'failure',incidentId:runId}})
    expect(policyRoutes.at(-1)!.input.quiet).toBe(runId==='child')
    expect(policyRoutes.at(-1)!.input.intendedResponder?.kind).toBe(runId==='child'?'lead':'unknown')
  }
  f.runs[0].finished=true
  pushToast({title:'Still unresolved',severity:'error',agentNotice:{runId:'child',scope:'graph',kind:'failure',incidentId:'after-parent-finished'}})
  expect(policyRoutes.at(-1)!.input.quiet).toBe(false);expect(policyRoutes.at(-1)!.input.intendedResponder?.kind).toBe('unknown')
  expect(policyRoutes.slice(-4).every(r => r.result.decision.channel === 'digest')).toBe(true)
  expect(f.sent).toEqual([]); expect(f.native).toEqual([])
})
it("460 admission:no-human-action: keeps a current graph orphan on the board when the lead disappears",async()=>{
  activeGraph();f.leadPresent=false
  const result=await request({title:'Blocked',notificationKind:'permission',severity:'warn'})
  expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown');expect(f.native).toHaveLength(0)
})
it('does not let earlier finished membership obscure a current graph edge',async()=>{
  activeGraph();f.runs.unshift({runId:'old',finished:true,nodes:{worker:{paneId:'worker-pane',liveSessionId:'worker-live'}}})
  const result=await request({title:'Which path?',notificationKind:'question',severity:'warn'})
  expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('lead')
})
it('requires every ancestor lead to resolve, not only the nearest lead',()=>{
  activeGraph();const notice={sessionId:'worker-live',kind:'question' as const}
  for (const absent of ['ancestor-live','lead-live']) {
    const context=notificationContext(notice,f.runs,id=>id!==absent)
    expect(quietAgentNotice(notice,context)).toBe(false);expect(intendedResponder(notice,context).kind).toBe('unknown')
  }
  const context=notificationContext(notice,f.runs,()=>true)
  expect(quietAgentNotice(notice,context)).toBe(true);expect(intendedResponder(notice,context)).toEqual({kind:'lead',sessionId:'lead-live'})
})
it('requires active launcher ancestry and rejects cycles, missing parent nodes and resolver failures',()=>{
  activeGraph();const notice={runId:'launched',kind:'failure' as const,scope:'graph' as const}
  f.runs.push({runId:'launched',launchedBy:{sessionId:'worker-live'},nodes:{}})
  expect(quietAgentNotice(notice,notificationContext(notice,f.runs,()=>true))).toBe(true)
  f.runs[0].interrupted=true
  expect(quietAgentNotice(notice,notificationContext(notice,f.runs,()=>true))).toBe(false)
  activeGraph();f.runs[0].parentRunId='child';f.runs[0].parentNodeId='worker'
  expect(quietAgentNotice({sessionId:'worker-live',kind:'failure'},notificationContext({sessionId:'worker-live',kind:'failure'},f.runs,()=>true))).toBe(false)
  activeGraph();delete f.runs[1].nodes.lead
  expect(intendedResponder({runId:'child',kind:'failure'},notificationContext({runId:'child',kind:'failure'},f.runs,()=>true)).kind).toBe('unknown')
  activeGraph()
  expect(intendedResponder({runId:'child',kind:'failure'},notificationContext({runId:'child',kind:'failure'},f.runs,()=>{throw new Error('Lookup unavailable')})).kind).toBe('unknown')
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
