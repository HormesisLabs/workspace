import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi, describe } from 'vitest'

/**
 * 193 · approve from map: the founder's "X asks" notice for a native Claude
 * permission prompt is HELD BACK while the approval-card path owns that prompt,
 * and emitted exactly as today when it does not — through the REAL /api/toast
 * callback (sliced out of api-server.ts) and the real agent-toast-routing.
 * Codex prompts are never held (PM condition: Claude only in v1, no Codex
 * regression).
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
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'worker-live': 'blocked', 'codex-live': 'blocked' }) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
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
const h = vi.hoisted(() => ({ instance: null as any, absorbCalls: [] as string[], fallback: [] as string[], reset: null as null | (() => void) }))
vi.mock('./permission-approvals-host', async () => {
  const { PermissionApprovals } = await import('./permission-approvals')
  h.reset = () => {
  const pane = { sessionId: 'worker-live', leafId: 'worker-pane', tabId: 'worker-tab', name: 'Maya A.', paneTitle: 'Frontend 2', projectId: 'project', projectName: 'Roboshop', kind: 'claude' }
  h.instance = new PermissionApprovals({
    now: () => Date.now(), prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s: string) => (s === 'worker-live' ? pane : null), relationship: () => null, owner: async () => null, blocked: () => false,
    wakeLead: () => true, postCard: async () => 'card-1', withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
    fallbackNotice: (_e: unknown, why: string) => { h.fallback.push(why) }, readTranscript: () => [], log: () => {},
  })
  const spy = h.instance.absorbNotice.bind(h.instance)
  h.instance.absorbNotice = (s: string, d: () => void) => { h.absorbCalls.push(s); return spy(s, d) }
  }
  return { approvals: () => h.instance }
})

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'notif-hold-')); f.sent = []; f.native = []; h.absorbCalls = []; h.fallback = []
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

const permissionPrompt = (paneId: string, agent: 'claude' | 'codex' = 'claude') => toastRoute({
  paneId, agent, kind: 'notification', title: 'Claude needs you', detail: 'Claude needs your permission to use Bash',
  notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0,
})
const founderCards = () => f.sent.filter((n) => !n.resolvedAttentionKey && !n.quiet && n.agentNotice?.kind === 'permission')

describe('the native notice for a Claude prompt', () => {
  it('is HELD while the approval-card path owns the prompt', async () => {
    const r = await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: { command: 'git push origin main' } })
    expect(r.ok).toBe(true)
    await permissionPrompt('worker-live')
    expect(h.absorbCalls).toEqual(['worker-live'])
    expect(founderCards()).toHaveLength(0)
  })

  it("460 human:native-permission: is emitted as TODAY when that path closes undecided (card deadline): fail open", async () => {
    const r = await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: { command: 'git push origin main' } })
    await permissionPrompt('worker-live')
    expect(founderCards()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.instance.get(r.ep.id)).toBeNull()
    expect(founderCards()).toHaveLength(1)
    expect(founderCards()[0].agentNotice.humanRequest.basis).toBe('native-permission')
  })

  it("460 human:native-permission: is emitted as today when no approval opens for it (hook missing or skipped)", async () => {
    await permissionPrompt('worker-live')
    expect(h.absorbCalls).toEqual(['worker-live'])
    expect(founderCards()).toHaveLength(1)
  })
})

describe('Codex: no regression', () => {
  it("460 human:native-permission: a Codex permission prompt is never held: the approvals path is not even consulted", async () => {
    await permissionPrompt('codex-live', 'codex')
    expect(h.absorbCalls).toEqual([])
    expect(founderCards()).toHaveLength(1)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
