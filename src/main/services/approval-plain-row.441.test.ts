import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi, describe } from 'vitest'

/**
 * 441 · end to end through the REAL /api/toast callback (sliced out of api-server.ts), the real agent-toast-routing and
 * toast: a Claude prompt on the founder's own pane (relationship 'user') gets no episode, so its Notification is a
 * plain, pane-wide founder row. Answered in the pane, that call's tool_result retires exactly that row (the renderer
 * hears `resolvedAttentionKey`) within one poll, while the agent works on; a sibling's result retires nothing.
 * (Harness: 193's approval-notice-hold.test.ts.)
 */

const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], native: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() { f.native.push(this) } },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'worker-live': 'working', 'codex-live': 'blocked' }) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: { 'pane:worker-pane': 'user' } }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'worker-live'
    ? { tabId: 'worker-tab', leaf: { id: 'worker-pane', sessionId: id, paneKind: 'claude', agentIdentity: { name: 'Maya A.', role: 'Frontend' } } }
    : id === 'codex-live'
    ? { tabId: 'codex-tab', leaf: { id: 'codex-pane', sessionId: id, paneKind: 'codex', agentIdentity: { name: 'Vic', role: 'Verify' } } }
    : undefined,
  findPaneById: () => undefined,
  get: () => ({ domainId: 'project' }),
  getTabDisplayName: () => 'Maya A.',
} }))

// The approvals host: a REAL PermissionApprovals over fake deps.
const h = vi.hoisted(() => ({ instance: null as any, absorbCalls: [] as string[], fallback: [] as string[], transcript: [] as string[], reset: null as null | (() => void) }))
vi.mock('./permission-approvals-host', async () => {
  const { PermissionApprovals } = await import('./permission-approvals')
  h.reset = () => {
  const pane = { sessionId: 'worker-live', leafId: 'worker-pane', tabId: 'worker-tab', name: 'Maya A.', paneTitle: 'Frontend 2', projectId: 'project', projectName: 'Roboshop', kind: 'claude' }
  h.instance = new PermissionApprovals({
    now: () => Date.now(), prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s: string) => (s === 'worker-live' ? pane : null), relationship: () => 'user', owner: async () => null, blocked: () => false,
    wakeLead: () => true, postCard: async () => 'card-1', withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_e: unknown, why: string) => { h.fallback.push(why) }, readTranscript: () => h.transcript, log: () => {},
    retirePlain: async (key: string) => { (await import('./toast')).resolveAttentionNotice(key) },
  })
  const spy = h.instance.absorbNotice.bind(h.instance)
  h.instance.absorbNotice = (s: string, d: () => void) => { h.absorbCalls.push(s); return spy(s, d) }
  }
  return { approvals: () => h.instance }
})

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'notif-hold-')); f.sent = []; f.native = []; h.absorbCalls = []; h.fallback = []; h.transcript = []
  await import('./permission-approvals-host')
  h.reset!()
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

async function toastRoute(body: Record<string, unknown>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const end = source.indexOf('  // ── Projects', start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const bindings = {
    app: { post: (_p: string, _a: unknown, fn: any) => { handle = fn } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion,
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, clearAgentBlockedOnToolUse: () => {}, setAgentHookState: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => undefined,
    tabStore: (await import('./tab-store')).tabStore,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  const done = handle({ body, header: () => undefined }, res)
  await vi.advanceTimersByTimeAsync(2000) // past the hold grace
  await done
  return res
}

const permissionPrompt = () => toastRoute({
  paneId: 'worker-live', agent: 'claude', kind: 'notification', title: 'Claude needs you', detail: 'Claude needs your permission to use Bash',
  notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0,
})
const founderCards = () => f.sent.filter((n) => !n.resolvedAttentionKey && !n.quiet && n.agentNotice?.kind === 'permission')
const retired = () => f.sent.filter((n) => n.resolvedAttentionKey).map((n) => n.resolvedAttentionKey)
const use = (id: string, input: unknown) => { h.transcript = [...h.transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } })] }
const result = (id: string) => { h.transcript = [...h.transcript, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })] }
const NPM = { command: 'npm test' }

describe("441: a prompt on the founder's own pane", () => {
  it("460 human:native-permission: its plain row is retired by its own call's result, within one poll, while the agent is working; never by a sibling's", async () => {
    use('toolu_ls', { command: 'ls' })
    use('toolu_1', NPM)
    expect(await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: NPM, transcriptPath: '/t/w.jsonl' })).toEqual({ ok: false, skip: 'human-pane' })
    await permissionPrompt()
    const cards = founderCards()
    expect(cards).toHaveLength(1) // today's plain row: no episode, no card
    const key = cards[0].attentionKey
    expect(key).toBeTruthy()
    result('toolu_ls') // a sibling finishes: R2-C
    await vi.advanceTimersByTimeAsync(4_000)
    expect(retired()).not.toContain(key)
    result('toolu_1') // Yes in the pane
    await vi.advanceTimersByTimeAsync(2_000)
    expect(retired()).toContain(key)
  })

  it("460 human:native-permission: a newer prompt re-binds the row: the first answer leaves it up, the newer one retires it", async () => {
    use('toolu_1', NPM)
    await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: NPM, transcriptPath: '/t/w.jsonl' })
    await permissionPrompt()
    use('toolu_2', { command: 'npm run build' })
    await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: { command: 'npm run build' }, transcriptPath: '/t/w.jsonl' })
    await permissionPrompt()
    const key = founderCards().at(-1).attentionKey
    result('toolu_1')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(retired()).not.toContain(key)
    result('toolu_2')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(retired()).toContain(key)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
