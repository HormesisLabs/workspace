import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { beforeEach, expect, it, vi } from 'vitest'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'

/**
 * 282, measured in the founder's main.log on 1 Oct 09:13–10:30: 33 founder "Needs approval" alerts from
 * claude-hook:notification with paneId=null, each a DIFFERENT HORMESIS_PANE_ID that this app never spawned
 * (no spawn line anywhere in the log). Real-claude test harnesses (278's verifier, 283, 266c) run a test
 * PtyManager whose claude fires the global hook, which posts to the app's baked port. The route then
 * best-guessed a tab from the cwd (naming 278's verifier, then 283's author) and every case arrived under a
 * fresh key: one Needs-you row each. The actual Express callback runs here; only transport/state IO is stubbed.
 */
const f = vi.hoisted(() => ({ sent: [] as Array<Record<string, any>> }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, webContents: { send: (_: string, p: Record<string, any>) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => '/tmp' },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'live-pty' ? { tabId: 'tab-zoe', leaf: { id: 'pane-zoe', sessionId: id, paneKind: 'codex', agentIdentity: { name: 'Zoe F.' } } } : null,
  findLeafBySession: (id: string) => id === 'live-pty' ? { tabId: 'tab-zoe', paneId: 'pane-zoe' } : null,
  findPaneById: () => null, getTabDisplayName: (id: string) => id === 'tab-zoe' ? 'Zoe F.' : undefined, getTabDomainId: () => undefined, get: () => undefined,
  findClaudeTabByCwd: () => 'tab-somebody-else',
} }))

beforeEach(() => { f.sent.length = 0; vi.resetModules() })

async function hook(paneId: string | undefined, spawned: string[] = []) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const end = source.indexOf('  // ── Projects', start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const toast = await import('./toast')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot: toast.clearNativePermissionSlot, resolvePaneQuestion: toast.resolvePaneQuestion, settleCoordinatorPermission: () => {},
    pushToast: toast.pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: () => {}, getSpawnedAt: () => 1, getSession: (id: string) => spawned.includes(id) ? {} : undefined },
    resolveAgentPane: () => undefined, callerSession: () => undefined, tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ all: () => [{ id: 'hw', name: 'HormesisWorkspace', projectPath: '/Users/x/HW' }] }) }) }), domains: {}, basename: (p: string) => p.split('/').pop(),
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body: { paneId, claudeSessionId: 'c0ffee12-3456', cwd: '/Users/x/HW', agent: 'claude', kind: 'notification', title: 'Claude needs you',
    detail: 'Claude needs your permission to use Bash', notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0 }, header: () => undefined }, res)
  return res
}

it('a hook from a pane this app never spawned reaches nobody (no toast, no Needs you)', async () => {
  for (const id of ['a7dacd54-8059', '6213dd49-b733', 'abb1d743-9228']) {
    const res = await hook(id)
    expect(res.json).toHaveBeenCalledWith({ ok: true, suppressed: 'unknown-pane' })
  }
  expect(f.sent).toEqual([])
})

it('a pane this app spawned whose leaf is not mapped yet still notifies (the PTY session proves it is ours)', async () => {
  await hook('fresh-pty', ['fresh-pty'])
  expect(f.sent).toHaveLength(1)
})

it('a hook from a mapped pane names that agent', async () => {
  await hook('live-pty')
  expect(f.sent.at(-1)?.presentation?.agent?.name).toBe('Zoe F.')
})

it('a hook with no pane id (an agent started outside Workspace) keeps the project but is never pinned on a guessed tab; its conversation names it', async () => {
  await hook(undefined)
  const sent = f.sent.at(-1)!
  expect(sent.source?.tabId).toBeUndefined()
  expect(sent.source?.domainId).toBe('hw')
  expect(sent.presentation?.agent?.name).toBe('Session c0ffee12')
})
