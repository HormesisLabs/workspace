import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { beforeEach, expect, it, vi } from 'vitest'
import { isCardOnlyHookNotice, notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification, isResumeIdleNudge } from '../../shared/agent-busy'

/**
 * 294, measured in the founder's main.log on 2 Oct 07:45–07:59 (release260, restarted 07:46): 40 agent notices
 * were routed, 30 of them raw Claude hooks: 16 `claude-hook:stop` "Claude done" and 14 `claude-hook:notification`
 * "Claude needs you" (Claude's ~60 s idle-input notice), all kind 'routine', unnamed, from ~10 panes. Each was
 * still pushed to the renderer as a notice (attention audit: class routine → board), i.e. recorded as a founder
 * notification. The rule: Claude's idle notice and its turn-done Stop are card state only (setAgentHookState),
 * never a founder notification; a real permission prompt still reaches the founder, named with agent and project.
 * The actual Express callback runs here; only transport/state IO is stubbed.
 */
const f = vi.hoisted(() => ({ sent: [] as Array<Record<string, any>>, hookStates: [] as Array<[string, string]> }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: Record<string, any>) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => '/tmp' },
  nativeImage: { createFromDataURL: () => ({}) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'HormesisWorkspace', icon: null, iconDataUrl: null }) }), all: () => [] }) }) }),
  domains: {},
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (payload: unknown) => ({ payload }) }) }))
vi.mock('./permission-approvals-host', () => ({ approvals: () => ({ absorbNotice: async () => false }) }))
vi.mock('./pending-tool-call', () => ({ UNNAMEABLE: Symbol('unnameable'), lookupPendingToolCall: async () => undefined }))

const NAMES = ['Nora E.', 'Elena U.', 'Felix B.', 'Uma I.', 'BirdBite BigLead', 'PM Roboshop', 'Timo Q.', 'Zoe Z.', 'Will J.', 'Lena T.']
const PANES = NAMES.map((name, i) => ({ sessionId: `pty-${i}`, paneId: `pane-${i}`, tabId: `tab-${i}`, name }))
const byPty = (id: string) => PANES.find(p => p.sessionId === id)
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => { const p = byPty(id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: id, paneKind: 'claude', agentIdentity: { name: p.name } } } : null },
  findLeafBySession: (id: string) => { const p = byPty(id); return p ? { tabId: p.tabId, paneId: p.paneId } : null },
  findPaneById: () => null, getTabDisplayName: (id: string) => PANES.find(p => p.tabId === id)?.name, getTabDomainId: () => 'proj-hw', get: () => undefined,
  findClaudeTabByCwd: () => undefined,
} }))

beforeEach(() => { f.sent.length = 0; f.hookStates.length = 0; vi.resetModules() })

type Hook = Record<string, unknown>
async function handler() {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const end = source.indexOf('  // ── Projects', start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const toast = await import('./toast')
  const spawnedAt = Date.now() - 5 * 60_000 // past the 180 s resume-nudge window: the burst on 2 Oct ran for ten minutes
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot: toast.clearNativePermissionSlot, resolvePaneQuestion: toast.resolvePaneQuestion, settleCoordinatorPermission: () => {},
    pushToast: toast.pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge,
    // 277 (release263 integration): the Stop path names the hook's Claude session for takeInboxForHook.
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: (pane: string, kind: string) => { f.hookStates.push([pane, kind]) }, getSpawnedAt: () => spawnedAt, getSession: (id: string) => byPty(id) ? {} : undefined },
    resolveAgentPane: () => undefined, callerSession: () => undefined, tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ all: () => [] }) }) }), domains: {}, basename: (p: string) => p.split('/').pop(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return async (body: Hook) => {
    const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
    await handle({ body: { cwd: '/Users/x/HW', agent: 'claude', ...body }, header: () => undefined }, res)
    return res
  }
}

// What hook-toast.js posts (hook-toast-script.ts `post`), for the two raw events.
const idle = (pane: string): Hook => ({ paneId: pane, claudeSessionId: `conv-${pane}`, kind: 'notification', notificationType: 'idle_prompt',
  title: 'Claude needs you', detail: 'Claude is waiting for your input', severity: 'warn', ttlMs: 0 })
const done = (pane: string, lastMessage = 'Patch applied and the gate is green. DELIVERED.'): Hook => ({ paneId: pane, claudeSessionId: `conv-${pane}`,
  kind: 'stop', title: 'Claude done', severity: 'info', ttlMs: 5000, lastMessage })
const permission = (pane: string): Hook => ({ paneId: pane, claudeSessionId: `conv-${pane}`, kind: 'notification', notificationType: 'permission_prompt',
  title: 'Claude needs you', detail: 'Claude needs your permission to use Bash', severity: 'warn', ttlMs: 0 })

/** The 2 Oct burst's shape: 26 raw hooks over 10 panes, freshly launched agents and leads finishing turns. */
function burst(): Hook[] {
  const hooks: Hook[] = []
  for (let i = 0; i < 26; i++) {
    const pane = PANES[i % PANES.length].sessionId
    hooks.push(i % 2 ? idle(pane) : done(pane, i % 4 === 0 ? 'Resumed; nothing pending.' : 'Lane 273 r2 verified, ACCEPT-WITH-FIXES.'))
  }
  return hooks
}

const founderToasts = () => f.sent.filter(p => p.title)

it('a replayed burst of 26 idle-input and turn-done hooks yields zero founder toasts, and each still updates its agent card', async () => {
  const post = await handler()
  for (const hook of burst()) {
    const res = await post(hook)
    expect(res.json).toHaveBeenCalledWith({ ok: true })
  }
  expect(founderToasts()).toEqual([])
  // Card state is the only effect: every hook still reached setAgentHookState for its own pane.
  expect(f.hookStates).toHaveLength(26)
  expect(new Set(f.hookStates.map(([pane]) => pane)).size).toBe(10)
})

it('a real permission prompt after the burst still yields exactly one founder toast, named with agent and project', async () => {
  const post = await handler()
  for (const hook of burst()) await post(hook)
  await post(permission('pty-1'))
  const shown = founderToasts()
  expect(shown).toHaveLength(1)
  expect(shown[0].quiet).toBeFalsy()
  expect(shown[0].intendedResponder?.kind).toBe('human')
  expect(shown[0].presentation?.agent?.name).toBe('Elena U.')
  expect(shown[0].presentation?.agent?.project).toBe('HormesisWorkspace')
  expect(shown[0].title).toContain('Elena U.')
})

it('a turn that ends on a question still reaches a human, named (Stop is card-only only when it is routine)', async () => {
  const post = await handler()
  await post(done('pty-4', 'Should I merge the live hotfix before pushing, or wait for the PM?'))
  const shown = founderToasts()
  expect(shown).toHaveLength(1)
  expect(shown[0].agentNotice?.kind).toBe('question')
  expect(shown[0].presentation?.agent?.name).toBe('BirdBite BigLead')
})

it('an AskUserQuestion on the Notification hook is a question, never card-only', async () => {
  const post = await handler()
  await post({ ...permission('pty-2'), detail: 'Claude needs your permission to use AskUserQuestion' })
  const shown = founderToasts()
  expect(shown).toHaveLength(1)
  expect(shown[0].agentNotice?.kind).toBe('question')
  expect(shown[0].presentation?.agent?.name).toBe('Felix B.')
})

it('pushToast refuses a routine raw Claude hook from any producer (the rule holds at the one emission point)', async () => {
  const { pushToast } = await import('./toast')
  pushToast({ severity: 'info', title: 'Claude done', ttlMs: 5000, agentNotice: { kind: 'routine', sourceEvent: 'claude-hook:stop', sessionId: 'pty-3' } })
  pushToast({ severity: 'warn', title: 'Claude needs you', ttlMs: 0, agentNotice: { kind: 'routine', sourceEvent: 'claude-hook:notification', sessionId: 'pty-3' } })
  expect(founderToasts()).toEqual([])
  // A routine notice an agent authored itself is not a raw hook: it keeps today's path.
  pushToast({ severity: 'info', title: 'Lena T.: BirdBite status is ready', agentNotice: { kind: 'routine', sourceEvent: 'authored-toast', sessionId: 'pty-9' } })
  expect(founderToasts()).toHaveLength(1)
})

it('isCardOnlyHookNotice: only routine Claude Stop/idle hooks, never a request, question, failure or Codex hook', () => {
  expect(isCardOnlyHookNotice({ kind: 'routine', sourceEvent: 'claude-hook:stop' })).toBe(true)
  expect(isCardOnlyHookNotice({ kind: 'routine', sourceEvent: 'claude-hook:notification' })).toBe(true)
  expect(isCardOnlyHookNotice({ kind: 'permission', sourceEvent: 'claude-hook:notification' })).toBe(false)
  expect(isCardOnlyHookNotice({ kind: 'question', sourceEvent: 'claude-hook:stop' })).toBe(false)
  expect(isCardOnlyHookNotice({ kind: 'failure', sourceEvent: 'claude-hook:stop' })).toBe(false)
  expect(isCardOnlyHookNotice({ kind: 'routine', sourceEvent: 'claude-hook:notification', humanRequest: { basis: 'native-permission', reason: 'x' } })).toBe(false)
  expect(isCardOnlyHookNotice({ kind: 'routine', sourceEvent: 'codex-hook:stop' })).toBe(false)
  expect(isCardOnlyHookNotice({ kind: 'routine', sourceEvent: 'authored-toast' })).toBe(false)
  expect(isCardOnlyHookNotice(undefined)).toBe(false)
})
