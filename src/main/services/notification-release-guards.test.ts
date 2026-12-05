import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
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
  }
  new Function(...Object.keys(bindings),script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  f.response = res
  await handle({ body, header: () => undefined },res)
  expect(res.json).toHaveBeenCalled()
  return f.sent.at(-1)?.payload
}
const assign = () => { f.receipts=[{ id: 'assignment-1', at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'lead-pane', sessionId: 'old-lead' }, target: { paneId: 'worker-pane', sessionId: 'old-worker' } }] }


describe.each(['claude','codex'])('%s R2 release guards', provider => {
  it.each(['question','permission','failure'])("460 admission:no-human-action: old delivered delegation cannot silently own a later %s",async kind=>{
    f.kind=provider;assign()
    let result=await request({title:'Unresolved request',notificationKind:kind,severity:'warn',incidentId:`old-${kind}`})
    if (kind === 'failure') {
      expect(result).toBeUndefined()
      const route = (await (await import('./__fixtures__/attention-policy')).recordedPolicyRoutes()).at(-1)!
      expect(route.result.decision.channel).toBe('digest')
      result = route.input
    }
    expect(result.quiet).toBe(kind !== 'failure')
    expect(result.intendedResponder).toEqual({kind:'unknown'})
    expect(result.coordinatorSessionId).toBe('lead-live')
    expect(f.native).toHaveLength(0)
    expect(f.navigation).not.toHaveBeenCalled()
  })
  it("460 admission:no-human-action: preserves unstructured hook permission attribution without a human interrupt",async()=>{
    f.kind=provider;assign()
    const result=await request({title:'Permission required',detail:'Permission needed to continue',kind:'notification',paneId:'worker-live',severity:'warn'})
    expect(result.quiet).toBe(true);expect(result.intendedResponder.kind).toBe('unknown')
    expect(f.native).toHaveLength(0)
  })
})
it("460 admission:no-human-action: origin-scopes authored incident collisions and waiting entries while deduplicating the same origin",async()=>{
  const body={title:'Urgent approval',notificationKind:'permission',severity:'warn',incidentId:'approval-1'}
  const first=await request(body)
  const second=await request(body,'lead-live')
  expect(first.quiet).toBe(true);expect(second.quiet).toBe(true)
  expect(first.attentionKey).not.toBe(second.attentionKey)
  expect((await request(body,'lead-live')).quiet).toBe(true)
  expect(f.native).toHaveLength(0)
})
it("460 admission:no-human-action: preserves routine and unconfirmed permission identities without interrupting",async()=>{
  const body={title:'Same operation',severity:'info',incidentId:'operation-1'}
  expect((await request(body)).quiet).toBe(true)
  expect((await request({...body,severity:'warn',notificationKind:'permission'})).quiet).toBe(true)
})
it('catches actual API callback asynchronous delivery rejection',async()=>{
  const routing=await import('./agent-toast-routing')
  vi.spyOn(routing,'pushAttributedAgentToast').mockRejectedValueOnce(new Error('Private failure detail'))
  await expect(request({title:'Request',severity:'warn'})).resolves.toBeUndefined()
  expect(f.response.status).toHaveBeenCalledWith(500)
  expect(f.response.json).toHaveBeenCalledWith({error:'Unable to deliver notification'})
})
it('catches actual Codex observer asynchronous delivery rejection',async()=>{
  const routing=await import('./agent-toast-routing')
  vi.spyOn(routing,'pushAttributedAgentToast').mockRejectedValueOnce(new Error('Private failure detail'))
  const {handleAgentState}=await import('./agent-state-route')
  const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
  await expect(handleAgentState({body:{paneId:'worker-live',state:'awaiting'}} as never,res as never)).resolves.toBe(res)
  expect(res.status).toHaveBeenCalledWith(500)
  expect(res.json).toHaveBeenCalledWith({error:'Unable to process agent notification'})
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})

it.each(['claude', 'codex'])('460 human:native-permission: %s founder prompts survive historical delegation', async provider => {
  f.kind = provider; assign()
  const result = await request({ title: 'Native approval', kind: 'notification', notificationType: 'permission_prompt', paneId: 'worker-live', severity: 'warn' })
  expect(result.quiet).toBe(false)
  expect(result.intendedResponder.kind).toBe('human')
  expect(result.attention.admission).toBe('human:native-permission')
  expect(f.native).toHaveLength(1)
})
