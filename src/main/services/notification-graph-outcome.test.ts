import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'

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


/** Execute actual runner/engine function bodies, not copied producer statements.
 * Only external action/persistence IO is replaced. Main toast/native stay real. */
function functionText(file: string, name: string) {
  const source=ts.createSourceFile(file,readFileSync(resolve(file),'utf8'),ts.ScriptTarget.Latest,true)
  const node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name)
  if (!node) throw new Error(`Missing actual function ${name}`)
  return node.getText(source)
}
function compileFunction(source: string, name: string, bindings: Record<string,unknown>) {
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  return new Function(...Object.keys(bindings),`${js}\nreturn ${name}`)(...Object.values(bindings))
}
async function emitActualFailure(producer:'action-error'|'terminal', parentState:string) {
  const {initialRunState,step}=await import('./agent-graph/engine')
  const {pushToast}=await import('./toast')
  const graph={name:'Child',nodes:{worker:{agent:'claude',brief:'Work'}}} as any
  const run:any={graph,state:initialRunState(graph,'child'),parentRunId:'parent',parentNodeId:'lead'}
  const parent:any={runId:'parent',nodes:{lead:{sessionId:'lead-live',paneId:'lead-pane'}}}
  if(parentState==='finished') parent.finished={ok:false,at:1}
  if(parentState==='interrupted') parent.interrupted=true
  if(parentState==='missing-lead') f.leadPresent=false
  const snapshots=()=>[...(parentState==='orphan'?[]:[parent]),{...run.state,parentRunId:run.parentRunId,parentNodeId:run.parentNodeId}]
  const send=(payload:any)=>{
    // Pin production order: both actual producers have failed the origin first.
    expect(run.state.finished).toMatchObject({ok:false})
    f.runs=snapshots();pushToast(payload)
  }
  const bindings={record:vi.fn(),persist:vi.fn(),publishSupervisorOutcome:vi.fn(),settleLedger:vi.fn(),pushToast:send,logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn()},summarize:()=> 'failed',runs:new Map([['parent',{state:parent}]])}
  if(producer==='action-error') {
    // 518: advance's failure producer is the actual stopOnFailedAction (shared with a parked brief's late failure).
    const stopOnFailedAction=compileFunction(functionText('src/main/services/agent-graph/runner.ts','stopOnFailedAction'),'stopOnFailedAction',bindings)
    const advance=compileFunction(functionText('src/main/services/agent-graph/runner.ts','advance'),'advance',{
      ...bindings,step,stopOnFailedAction,perform:vi.fn(async()=>{throw new Error('Fixture action failed')}),
    })
    await advance(run,{kind:'start'})
  } else {
    run.state.nodes.worker.state='failed'
    const terminalCheck=compileFunction(functionText('src/main/services/agent-graph/engine.ts','terminalCheck'),'terminalCheck',{readyNodes:()=>[]})
    const actions=terminalCheck(graph,run.state)
    expect(actions).toEqual([{type:'finished',ok:false}])
    const file='src/main/services/agent-graph/runner.ts'
    const source=ts.createSourceFile(file,readFileSync(resolve(file),'utf8'),ts.ScriptTarget.Latest,true)
    const perform=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='perform') as ts.FunctionDeclaration
    const selection=perform.body!.statements.find(ts.isSwitchStatement)!
    const clause=selection.caseBlock.clauses.find(n=>ts.isCaseClause(n)&&ts.isStringLiteral(n.expression)&&n.expression.text==='finished')!
    const finish=compileFunction(`function finish(run,action){switch(action.type){${clause.getText(source)}}}`,'finish',bindings)
    finish(run,actions[0])
  }
  const policyRoutes = await (await import('./__fixtures__/attention-policy')).recordedPolicyRoutes()
  const route = policyRoutes.at(-1)!
  expect(route.result.decision.channel).toBe('digest')
  expect(f.sent).toEqual([])
  expect(f.native).toEqual([])
  return route.input
}
describe.each(['action-error','terminal'] as const)('R4 actual %s producer',producer=>{
  it.each(['active','finished','interrupted','orphan','missing-lead'])("460 default:failure digest preserves failed child / %s parent attribution",async state=>{
    const result=await emitActualFailure(producer,state)
    expect(result.agentNotice).toMatchObject({scope:'graph',kind:'failure',runId:'child'})
    expect(result.quiet).toBe(state==='active')
    expect(result.intendedResponder).toEqual(state==='active'?{kind:'lead',sessionId:'lead-live'}:{kind:'unknown'})
    expect(f.native).toHaveLength(0)
    expect(f.navigation).not.toHaveBeenCalled()
  })
})
it.each(['question','permission','failure'] as const)("460 default:question / admission:no-human-action / default:failure: finished worker %s has no interrupt authority",async kind=>{
  await emitActualFailure('terminal','active')
  const {pushToast}=await import('./toast')
  // 341: a declared request (an unstamped question or permission is never an ask).
  pushToast({title:'Worker request',severity:'warn',agentNotice:{runId:'child',sessionId:'worker-live',kind,...(kind==='failure'?{}:{needsYou:{ask:kind}})}})
  const policyRoutes = await (await import('./__fixtures__/attention-policy')).recordedPolicyRoutes()
  const route = policyRoutes.at(-1)!
  expect(route.input.intendedResponder?.kind).toBe('unknown')
  expect(route.result.decision.channel).toBe(kind === 'failure' ? 'digest' : 'board')
  expect(f.sent.every(e => e.payload.quiet)).toBe(true)
  expect(f.native).toHaveLength(0)
})
it("460 default:failure ignores Follow; human:declared-decision retains an explicit human action",async()=>{
  f.modes={'run:child':'follow'}
  expect((await emitActualFailure('terminal','active')).quiet).toBe(false)
  const {pushToast}=await import('./toast')
  f.modes={}
  pushToast({title:'Human decision',severity:'warn',agentNotice:{scope:'graph',runId:'child',kind:'question',needsYou:{ask:'escalation',need:'decision'},humanRequest:{basis:'explicit-escalation',reason:'Recorded human escalation'}}})
  expect(f.sent.at(-1).payload.quiet).toBe(false);expect(f.sent.at(-1).payload.intendedResponder.kind).toBe('human')
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
