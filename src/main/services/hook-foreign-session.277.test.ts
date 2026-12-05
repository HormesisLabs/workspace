import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { hookCaller } from './hook-inbox-routes'
import type { HookCaller } from './hook-wake'

// 277 r3 G2 (verifier r2): a nested `claude -p` that an agent runs with its Bash tool inherits the pane id and runs
// every Workspace hook. Its Stop, Notification and PostToolUse reach the REAL /api/toast and /api/agent-tool-done
// callbacks (evaluated from api-server.ts below) with the parent's pane id and its own Claude session. None of them may
// move the parent: no busy/idle state, graph node, delegation, permission or question slot, inbox take, toast.
// The decision itself (PtyManager.hookIsForeign) is tested against the real HookWake in pty-manager-hook-wake.277.test.ts.

const f = vi.hoisted(() => ({ sent: [] as unknown[], native: [] as unknown[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_c: string, payload: unknown) => f.sent.push(payload) } }] },
  Notification: class { static isSupported() { return true } constructor(private options: unknown) {} on() {} show() { f.native.push(this.options) } },
  app: { getName: () => 'Workspace', focus: () => {} },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { setCodexLifecycle: vi.fn(() => true) } }))
vi.mock('./settings', () => ({ getAgentApprovalSync: () => 'manual', getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./database', () => ({ getDb: vi.fn(), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'worker-live' ? { tabId: 'worker-tab', leaf: { id: 'worker-pane', sessionId: id, paneKind: 'claude' } } : null,
  findPaneById: () => null,
  findLeafBySession: (id: string) => id === 'worker-live' ? { tabId: 'worker-tab', paneId: 'worker-pane' } : null,
  get: () => ({}), getTabDomainId: () => undefined, getTabDisplayName: () => undefined,
} }))

const OWN: HookCaller = { sessionId: 'S-own', claudePid: 4242 }
const NESTED: HookCaller = { sessionId: 'S-nested', claudePid: 5001 }

function spies() {
  return {
    setAgentHookState: vi.fn(), takeInboxForHook: vi.fn(() => null), clearAgentBlockedOnToolUse: vi.fn(),
    graphAgentStopped: vi.fn(), graphStopSuppressed: vi.fn(), assigneeSaid: vi.fn(async () => {}), assigneeToasted: vi.fn(async () => {}),
    clearNativePermissionSlot: vi.fn(), resolvePaneQuestion: vi.fn(), settleCoordinatorPermission: vi.fn(), pushToast: vi.fn(),
    hookIsForeign: vi.fn((_pane: string, _event: string, caller: HookCaller | undefined) => caller?.sessionId === NESTED.sessionId),
  }
}
type Spies = ReturnType<typeof spies>

/** The real route callback from api-server.ts, its dependencies replaced by the spies. */
async function mount(path: '/api/toast' | '/api/agent-tool-done', s: Spies) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf(`app.post('${path}'`)
  const end = source.indexOf(path === '/api/toast' ? '  // ── Projects' : '  // ── Toast', start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let handle: (req: unknown, res: unknown) => Promise<void> | void = () => {}
  const bindings = {
    app: { post: (_p: string, _auth: unknown, handler: typeof handle) => { handle = handler } }, requireAuth: () => {},
    settleCoordinatorPermission: s.settleCoordinatorPermission, clearNativePermissionSlot: s.clearNativePermissionSlot, resolvePaneQuestion: s.resolvePaneQuestion,
    pushToast: s.pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    applyCodexLifecycle: vi.fn(), callerSession: () => 'worker-live',
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: s.graphAgentStopped, graphStopSuppressed: s.graphStopSuppressed, isResumeIdleNudge: () => false,
    delegationCloses: () => ({ assigneeSaid: s.assigneeSaid, assigneeToasted: s.assigneeToasted }),
    ptyManager: { takeInboxForHook: s.takeInboxForHook, setAgentHookState: s.setAgentHookState, setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1, clearAgentBlockedOnToolUse: s.clearAgentBlockedOnToolUse, hookIsForeign: s.hookIsForeign, getSession: () => ({}) },
    resolveAgentPane: () => ({ tabId: 'worker-tab', paneId: 'worker-pane' }),
    tabStore: (await import('./tab-store')).tabStore,
    hookCaller,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return async (body: Record<string, unknown>) => {
    const json = vi.fn().mockReturnThis()
    await handle({ body, header: () => undefined }, { json, status: vi.fn().mockReturnThis() })
    return json.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined
  }
}

const stopBody = (who: HookCaller) => ({ title: 'Claude finished', kind: 'stop', paneId: 'worker-live', agent: 'claude', lastMessage: 'DONE: summary written', claudeSessionId: who.sessionId, claudePid: who.claudePid })
const notificationBody = (who: HookCaller) => ({ title: 'Claude needs your permission', detail: 'Claude needs your permission to use Bash', kind: 'notification', paneId: 'worker-live', agent: 'claude', claudeSessionId: who.sessionId, claudePid: who.claudePid })

describe('277 r3 G2: a nested Claude session\'s hooks move nothing of the pane they run in', () => {
  beforeEach(() => { vi.resetModules(); f.sent = []; f.native = [] })

  it('Stop: the nested one closes no delegation, advances no graph node, sets no hook state, clears no slot, takes no message, raises no toast', async () => {
    const s = spies()
    const post = await mount('/api/toast', s)
    expect(await post(stopBody(NESTED))).toEqual({ ok: true, suppressed: 'foreign-session' })
    expect(s.hookIsForeign).toHaveBeenCalledWith('worker-live', 'Stop', { sessionId: 'S-nested', claudePid: 5001 })
    for (const spy of [s.assigneeSaid, s.graphAgentStopped, s.setAgentHookState, s.clearNativePermissionSlot, s.settleCoordinatorPermission, s.resolvePaneQuestion, s.takeInboxForHook, s.pushToast]) expect(spy).not.toHaveBeenCalled()
    expect(f.sent).toEqual([])
    expect(f.native).toEqual([])
    // 446 (1b): the suppressed Stop is recorded on the pane's graph node, if it is one (the runner decides that).
    expect(s.graphStopSuppressed).toHaveBeenCalledWith('worker-live', expect.stringContaining('S-nested'))
  })

  it('Stop: the pane\'s own session still does all of it', async () => {
    const s = spies()
    const post = await mount('/api/toast', s)
    expect(await post(stopBody(OWN))).toMatchObject({ ok: true })
    expect(s.assigneeSaid).toHaveBeenCalledWith(expect.objectContaining({ text: 'DONE: summary written', via: 'turn' }))
    expect(s.graphAgentStopped).toHaveBeenCalledWith('worker-live', 'DONE: summary written')
    expect(s.graphStopSuppressed).not.toHaveBeenCalled()
    expect(s.setAgentHookState).toHaveBeenCalledWith('worker-live', 'stop', undefined, false, false)
    expect(s.clearNativePermissionSlot).toHaveBeenCalledWith('worker-live')
    expect(s.takeInboxForHook).toHaveBeenCalledWith('worker-live', 'Stop', { stopHookActive: false, caller: OWN })
  })

  it('Notification: the nested one does not mark the pane blocked and raises nothing; the own one does', async () => {
    const s = spies()
    const post = await mount('/api/toast', s)
    expect(await post(notificationBody(NESTED))).toEqual({ ok: true, suppressed: 'foreign-session' })
    expect(s.setAgentHookState).not.toHaveBeenCalled()
    expect(f.sent).toEqual([])
    await post(notificationBody(OWN))
    expect(s.setAgentHookState).toHaveBeenCalledWith('worker-live', 'notification', 'Claude needs your permission to use Bash', false, false)
  })

  it('PostToolUse: the nested one answers no permission or question of the pane\'s and takes none of its messages', async () => {
    const s = spies()
    const post = await mount('/api/agent-tool-done', s)
    expect(await post({ paneId: 'worker-live', sessionId: NESTED.sessionId, claudePid: NESTED.claudePid })).toEqual({ ok: true, suppressed: 'foreign-session' })
    for (const spy of [s.clearNativePermissionSlot, s.settleCoordinatorPermission, s.resolvePaneQuestion, s.clearAgentBlockedOnToolUse, s.takeInboxForHook]) expect(spy).not.toHaveBeenCalled()
    expect(await post({ paneId: 'worker-live', sessionId: OWN.sessionId, claudePid: OWN.claudePid })).toEqual({ ok: true })
    for (const spy of [s.clearNativePermissionSlot, s.settleCoordinatorPermission, s.resolvePaneQuestion, s.clearAgentBlockedOnToolUse]) expect(spy).toHaveBeenCalledWith('worker-live')
  })

  it('Codex and hooks without a Claude session are untouched by the check (as before 277)', async () => {
    const s = spies()
    const post = await mount('/api/toast', s)
    await post({ ...stopBody(NESTED), agent: 'codex' })
    expect(s.hookIsForeign).not.toHaveBeenCalled()
    expect(s.setAgentHookState).toHaveBeenCalled()
    const s2 = spies()
    const post2 = await mount('/api/toast', s2)
    await post2({ title: 'Build done', severity: 'info' }) // an agent's own toast: no kind
    expect(s2.hookIsForeign).not.toHaveBeenCalled()
  })
})
