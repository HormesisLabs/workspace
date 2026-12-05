import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { hookCaller } from './hook-inbox-routes'

/**
 * 701 (release348 scenario T): the app logged nothing that proved it had accepted a particular Stop, so a soak could not tie its injected Stop
 * to the calm route that followed. One info line now names the terminal, the Claude conversation and the Claude process of each accepted Stop.
 * The delivery soak's scenario T reads exactly this line: change both together.
 */
const f = vi.hoisted(() => ({ lines: [] as string[] }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => '/tmp', getName: () => 'Workspace' } }))
vi.mock('./logger', () => ({ getLogger: (scope: string) => ({ info: (m: unknown) => f.lines.push(`(${scope}) ${String(m)}`), warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => null, findPaneById: () => null, findLeafBySession: () => null, get: () => ({}), getTabDomainId: () => undefined, getTabDisplayName: () => undefined } }))
vi.mock('./settings', () => ({ getAgentApprovalSync: () => 'manual', getNotificationPrefsSync: () => ({ nativeEnabled: false, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: {} }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./database', () => ({ getDb: vi.fn(), domains: {} }))

const CONV = '62879dcb-69df-4bac-a156-e1243ec22699'
const accepted = () => f.lines.filter((l) => l.includes('Stop accepted'))

beforeEach(() => { f.lines.length = 0 })

describe('the line itself', () => {
  async function manager(kind: 'claude' | 'codex' | 'shell' = 'claude') {
    const { ptyManager } = await import('./pty-manager')
    ;(ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.set('pty-1', { kind })
    return ptyManager
  }

  it('names the terminal, the conversation and the Claude process, and nothing else', async () => {
    ;(await manager()).logAcceptedStop('pty-1', CONV, 24088)
    expect(accepted()).toEqual([`(pty) [hook] pty-1: Stop accepted conversation=${CONV} claudePid=24088`])
  })

  it('never copies free text into the log: an id or pid of the wrong shape reads "-"', async () => {
    const m = await manager()
    for (const [conv, pid] of [['abc\n[hook] pty-9: Stop accepted conversation=x claudePid=1', '24088 sk-secret'], ['Shall I go ahead with the next step?', -1], ['a'.repeat(101), 1.5], [{ token: 'x' }, '24088'], [undefined, undefined]] as const) {
      f.lines.length = 0
      m.logAcceptedStop('pty-1', conv, pid)
      expect(accepted()).toEqual(['(pty) [hook] pty-1: Stop accepted conversation=- claudePid=-'])
    }
  })

  it('says nothing for a pane this app did not spawn, or one that is not Claude\'s', async () => {
    ;(await manager()).logAcceptedStop('someone-elses', CONV, 24088)
    for (const kind of ['codex', 'shell'] as const) (await manager(kind)).logAcceptedStop('pty-1', CONV, 24088)
    expect(accepted()).toEqual([])
  })
})

/** The real /api/toast callback from api-server.ts; only its dependencies are stubs. */
async function post(body: Record<string, unknown>, foreign = false) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const script = ts.transpileModule(source.slice(start, source.indexOf('  // ── Projects', start)), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let handle: (req: unknown, res: unknown) => Promise<void> | void = () => {}
  const order: string[] = []
  const states: unknown[][] = []
  const logAcceptedStop = vi.fn(() => { order.push('accepted-line') })
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof handle) => { handle = h } }, requireAuth: () => {},
    settleCoordinatorPermission: () => {}, clearNativePermissionSlot: () => {}, resolvePaneQuestion: () => {}, pushToast: () => {},
    pushAttributedAgentToast: async () => { order.push('route') },
    applyCodexLifecycle: () => {}, callerSession: () => 'worker-live', finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: () => {}, graphStopSuppressed: () => {}, isResumeIdleNudge: () => false,
    delegationCloses: () => ({ assigneeSaid: async () => {}, assigneeToasted: async () => {} }),
    ptyManager: { logAcceptedStop, takeInboxForHook: () => null, setAgentHookState: (...args: unknown[]) => { order.push('state'); states.push(args) }, setCodexLifecycle: () => {}, getSpawnedAt: () => 1, hookIsForeign: () => foreign, getSession: () => ({}) },
    resolveAgentPane: () => ({ tabId: 't', paneId: 'p' }), tabStore: (await import('./tab-store')).tabStore, hookCaller,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  await handle({ body, header: () => undefined }, { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() })
  return { logAcceptedStop, order, states }
}

const stop = { title: 'Claude done', kind: 'stop', paneId: 'worker-live', claudeSessionId: CONV, claudePid: 24088, lastMessage: 'Shall I go ahead with the next step?' }

describe('where /api/toast accepts a Stop', () => {
  it('logs it once, after the pane state takes it and before its notice is routed', async () => {
    const r = await post(stop)
    expect(r.logAcceptedStop.mock.calls).toEqual([['worker-live', CONV, 24088]])
    expect(r.order).toEqual(['state', 'accepted-line', 'route'])
  })

  it('logs nothing for a refused (foreign) Stop, a Notification, a Codex Stop or a toast that is no hook', async () => {
    for (const r of [await post(stop, true), await post({ ...stop, kind: 'notification', detail: 'Claude needs your permission to use Bash' }), await post({ ...stop, agent: 'codex' }), await post({ title: 'hello' })]) expect(r.logAcceptedStop).not.toHaveBeenCalled()
  })
})

describe('701b: which Stop asks outlast a done report', () => {
  const asked = async (extra: Record<string, unknown>) => (await post({ ...stop, ...extra })).states.at(-1)?.slice(3)

  it('a question read from the last words does not; one in a turn with a refused permission does', async () => {
    expect(await asked({})).toEqual([true, false])
    expect(await asked({ turnDenial: 'Permission to use Bash has been denied by the Claude Code auto mode classifier. Reason: [Production Deploy] x', lastMessage: 'I could not deploy. Shall I try another way?' })).toEqual([true, true])
  })

  it('a Stop that asks nothing marks nothing, whatever the transcript refused earlier in the turn', async () => {
    expect(await asked({ lastMessage: 'All done.' })).toEqual([false, false])
  })
})
