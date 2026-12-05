import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi, describe } from 'vitest'

/**
 * 296 · a worker's prompt routed to its lead that expires all the way to the founder: the founder's card names the
 * worker, the lead and the exact command — through the REAL /api/toast callback (sliced out of api-server.ts), the real
 * agent-toast-routing and toast presentation (harness from approval-notice-hold.test.ts). Before 296 the handed-back
 * notice said only "Requested: use Bash · Open the agent to see the exact command", with no lead. No new notification:
 * the lead stage and the judge card add no founder item; the hand-back is the one there was.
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
const h = vi.hoisted(() => ({ instance: null as any, absorbCalls: [] as string[], fallback: [] as string[], cards: [] as any[], wakes: [] as string[], reset: null as null | (() => void) }))
vi.mock('./permission-approvals-host', async () => {
  const { PermissionApprovals } = await import('./permission-approvals')
  const { parseAllowRules, tmpRoots } = await import('./approval-allowlist')
  const { FOUNDER_ALLOW_FIXTURE } = await import('./approval-allowlist.fixture')
  const rules = parseAllowRules(FOUNDER_ALLOW_FIXTURE)
  h.reset = () => {
  const pane = { sessionId: 'worker-live', leafId: 'worker-pane', tabId: 'worker-tab', name: 'Maya A.', paneTitle: 'Frontend 2', projectId: 'project', projectName: 'Roboshop', kind: 'claude' }
  h.instance = new PermissionApprovals({
    now: () => Date.now(), prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s: string) => (s === 'worker-live' ? pane : null), relationship: () => null, owner: async () => ({ paneId: 'lead-pane', sessionId: 'lead-live', name: 'Lena T.' }), blocked: () => false,
    leadPolicy: () => ({ rules, roots: ['/w', ...tmpRoots(rules)], cwd: '/w' }),
    wakeLead: (_e: unknown, text: string) => { h.wakes.push(text); return true }, postCard: async (_e: unknown, text: any) => { h.cards.push(text); return 'card-1' }, withdrawCard: () => {}, record: () => {}, clearRecord: () => {},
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
  f.userData = mkdtempSync(join(tmpdir(), 'notif-hold-')); f.sent = []; f.native = []; h.absorbCalls = []; h.fallback = []; h.cards = []; h.wakes = []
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

const permissionPrompt = (paneId: string) => toastRoute({
  paneId, agent: 'claude', kind: 'notification', title: 'Claude needs you', detail: 'Claude needs your permission to use Bash',
  notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0,
})
const founderItems = () => f.sent.filter((n) => !n.resolvedAttentionKey && !n.quiet && n.agentNotice)
const CHAIN = 'cd web && npm run typecheck && npm test'

describe('a lead-routed prompt that expires to the founder', () => {
  it("460 human:native-permission: goes to the lead first (pushed), then the card, then the hand-back — which names worker, lead and command", async () => {
    const r = await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: { command: CHAIN }, cwd: '/w' })
    expect(r.ok && r.ep.stage).toBe('lead')
    expect(h.wakes).toHaveLength(1)
    await permissionPrompt('worker-live')
    expect(founderItems()).toHaveLength(0) // held while the lead has it
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(h.cards).toHaveLength(1)
    expect(h.cards[0].body).toContain('Lena T.')
    expect(h.cards[0].body).toContain(CHAIN)
    expect(founderItems()).toHaveLength(0) // the judge card is the founder's item at this stage
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const items = founderItems()
    expect(items).toHaveLength(1)
    const card = items[0]
    expect(card.title).toContain('Maya A.')
    expect(card.title).toContain(CHAIN)
    expect(card.detail).toContain(CHAIN)
    expect(card.detail).toContain('Lena T.')
    expect(card.detail).not.toContain('Open the agent to see')
    expect(card.presentation).toMatchObject({ kind: 'approval', coordinator: 'Lena T.', action: CHAIN })
    expect(card.agentNotice.humanRequest.basis).toBe('native-permission')
  })

  it("460 human:native-permission: a founder-only prompt (never had a lead) still hands back its command, with no lead named", async () => {
    const r = await h.instance.request({ paneId: 'worker-live', tool: 'Bash', input: { command: 'git push origin main' }, cwd: '/w' })
    expect(r.ok && r.ep.stage).toBe('founder')
    await permissionPrompt('worker-live')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const items = founderItems()
    expect(items).toHaveLength(1)
    expect(items[0].detail).toContain('git push origin main')
    expect(items[0].presentation.coordinator).toBeUndefined()
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
