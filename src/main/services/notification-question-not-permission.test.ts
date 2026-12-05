import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'

/**
 * The founder, 20 Sep: an agent asked him a question, and the card said
 *
 *   "Only you can approve this request · The request did not include the
 *    command · why: a native permission prompt"
 *
 * and stayed there after he answered it.
 *
 * Neither half is about a question. Claude Code's AskUserQuestion arrives on
 * the Notification hook wearing a permission prompt's exact wording ("Claude
 * needs your permission to use AskUserQuestion"), so it was stamped
 * `kind: 'permission'` and every surface downstream spoke the language of
 * approval about it — including a "command" that never existed. And nothing
 * retired the card, because a pane-wide attention key had no resolver at all.
 *
 * Both are pinned here through the REAL /api/toast and /api/agent-tool-done
 * callbacks, sliced out of api-server.ts, not a copy of the classifier.
 */

const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], native: [] as any[], state: 'blocked' }))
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
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'worker-live': f.state }) } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'worker-live'
    ? { tabId: 'worker-tab', leaf: { id: 'worker-pane', sessionId: id, paneKind: 'claude', agentIdentity: { name: 'Uma', role: 'Infra' } } }
    : undefined,
  findPaneById: () => undefined,
  get: () => ({ domainId: 'project' }),
  getTabDisplayName: () => 'Uma',
} }))

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'notif-q-')); f.sent = []; f.native = []; f.state = 'blocked'
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

/** Run the production route callback, with transport and state IO substituted. */
async function route(kind: 'toast' | 'tool-done', body: Record<string, unknown>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const toolDone = kind === 'tool-done'
  const start = source.indexOf(toolDone ? "app.post('/api/agent-tool-done'" : "app.post('/api/toast'")
  const end = source.indexOf(toolDone ? '  // ── Toast' : '  // ── Projects', start)
  expect(start).toBeGreaterThan(0)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion,
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, clearAgentBlockedOnToolUse: () => { f.state = 'working' }, setAgentHookState: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => 'worker-live',
    tabStore: (await import('./tab-store')).tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body, header: () => undefined }, res)
  expect(res.status).not.toHaveBeenCalled()
  return res
}

const notification = (detail: string) => route('toast', {
  paneId: 'worker-live', agent: 'claude', kind: 'notification',
  title: 'Claude needs you', detail, notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0,
})
const card = () => f.sent.filter(n => !n.resolvedAttentionKey).at(-1)

it("460 human:interactive-question (with policy controls): an AskUserQuestion is recorded as a QUESTION, in the language of answering", async () => {
  await notification('Claude needs your permission to use AskUserQuestion')
  expect(card().agentNotice.kind).toBe('question')
  expect(card().presentation).toMatchObject({ kind: 'answer', label: 'Needs your answer' })
  expect(card().title).toBe('Uma (Infra) needs your answer')
  // None of the approval vocabulary survives. There is no command to name,
  // because a question is not a request to run one.
  expect(card().title).not.toMatch(/approv/i)
  expect(card().detail ?? '').not.toContain('The request did not include the command')
  expect(card().intendedResponder?.reason ?? '').not.toBe('Only you can approve this request')
  // The hook message names the TOOL, never the question, so there is nothing
  // to quote — and the card says nothing rather than inventing a command.
  // Reading the question is what "Show agent" is for.
  expect(card().detail).toBeUndefined()
  expect(card().actions).toEqual(expect.arrayContaining([{ label: 'Show agent', action: 'show-agent' }, { label: 'Not a question', action: expect.stringMatching(/^needs-you:not-ask:/) }])) // 341 (5)
})

it('the attention policy calls it a question, not "a native permission prompt"', async () => {
  const { classifyToast } = await import('./attention-policy-host')
  const { defaultChannel } = await import('../../shared/attention-policy')
  const notice = {
    kind: 'question' as const, sessionId: 'worker-live', paneId: 'worker-pane',
    sourceEvent: 'claude-hook:notification',
    humanRequest: { basis: 'native-permission' as const, reason: 'The agent asked you a question' },
  }
  const item = classifyToast({ title: 'Claude needs you', severity: 'warn', ttlMs: 0, agentNotice: notice })
  expect(item.class).toBe('question')
  expect(defaultChannel(item).why).not.toContain('native permission prompt')
  // A permission from the same hook is still a permission.
  expect(classifyToast({ title: 'Claude needs you', severity: 'warn', ttlMs: 0, agentNotice: { ...notice, kind: 'permission' } }).class).toBe('permission')
})

it('answering it clears the card', async () => {
  await notification('Claude needs your permission to use AskUserQuestion')
  const asked = card()
  expect(asked.attentionKey).toBeTruthy()
  // The answer itself emits no hook. Its next tool boundary is the signal —
  // an AskUserQuestion stops the turn, so nothing else could have run.
  await route('tool-done', { paneId: 'worker-live' })
  expect(f.sent.at(-1).resolvedAttentionKey).toBe(asked.attentionKey)
})

it('a real permission prompt is untouched, and a sibling tool-done does NOT clear it (R2-C)', async () => {
  await notification('Claude needs your permission to use Bash')
  const prompt = card()
  expect(prompt.agentNotice.kind).toBe('permission')
  expect(prompt.presentation).toMatchObject({ kind: 'approval', label: 'Needs approval' })
  // A permission prompt can sit open while other tools run, so their boundaries
  // say nothing about it. Only the permission's own resolution retires it.
  await route('tool-done', { paneId: 'worker-live' })
  expect(f.sent.some(n => n.resolvedAttentionKey === prompt.attentionKey)).toBe(false)
})

it('a subagent tool boundary never answers the main pane\'s question', async () => {
  await notification('Claude needs your permission to use AskUserQuestion')
  const asked = card()
  await route('tool-done', { paneId: 'worker-live', subagent: true })
  expect(f.sent.some(n => n.resolvedAttentionKey === asked.attentionKey)).toBe(false)
  await route('tool-done', { paneId: 'worker-live' })
  expect(f.sent.at(-1).resolvedAttentionKey).toBe(asked.attentionKey)
})

it('the end of the turn clears it too, unless the turn ENDED on a question', async () => {
  await notification('Claude needs your permission to use AskUserQuestion')
  const asked = card()
  await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: 'Done.', severity: 'info' })
  expect(f.sent.some(n => n.resolvedAttentionKey === asked.attentionKey)).toBe(true)

  f.sent = []
  await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: 'Which branch should I use?', severity: 'info' })
  // That Stop IS the request. Resolving the pane here would clear the card it
  // is in the middle of recording.
  expect(f.sent.some(n => n.resolvedAttentionKey)).toBe(false)
  expect(card().agentNotice.kind).toBe('question')
})

/**
 * 192 · the two incidents of 24 Sep, through the REAL /api/toast Stop route:
 * each ended its turn waiting on a human without a question mark, and each
 * used to be filed as "Claude done" — an idle pane nobody looked at.
 */
const AMIRA = 'Two things to confirm:\n- Should I report to session c346e5e1 as the brief says, or just to you here?\n- Is it OK to use the production credentials from Railway for the read-only queries?\n\nReply "go" (with any changes) and I\'ll start.'
const CLOSE_TAB = 'I toasted the founder that the reap is blocked, pointing to REAPED.md.\n\n**To go ahead:** the founder needs to allow `mcp__hormesis-workspace__workspace_layout_closeTab` for this pane, either in the permission settings or by approving the call when prompted. Then send me "resume" and I\'ll close the 93 one at a time, logging each close as it happens.'
const DENIAL = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Interfere With Workloads]. If you have other tasks that don\'t depend on this action, continue working on those.'

it('192: a turn that ends asking for a go-ahead is a waiting question, not "Claude done"', async () => {
  const res = await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: AMIRA, severity: 'info', ttlMs: 5000 })
  expect(res.json).toHaveBeenCalledWith({ ok: true, awaiting: true })
  expect(card().title).toMatch(/waiting for a go-ahead/)
  expect(card().agentNotice).toMatchObject({ kind: 'question', turnWait: { kind: 'go-ahead', rule: 'directive' } })
})

it('192: a turn stopped by a classifier refusal says so, with the refusal\'s reason', async () => {
  await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: CLOSE_TAB, turnDenial: DENIAL, severity: 'info', ttlMs: 5000 })
  expect(card().title).toMatch(/stopped on a refusal \(Interfere With Workloads\)/)
  expect(card().agentNotice).toMatchObject({ kind: 'question', turnWait: { kind: 'refusal', denial: 'Interfere With Workloads' } })
})

it('192: a finished turn that merely had a refusal earlier is still just done', async () => {
  const res = await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: 'DELIVERED: brief written to tmp/hourly-brief/latest.md; the prod read was blocked by a permission rule, so that section says so.', turnDenial: DENIAL, severity: 'info', ttlMs: 5000 })
  expect(res.json).toHaveBeenCalledWith({ ok: true })
})

it('192: a hand-off that only means "stopped" BECAUSE of the refusal is recognised through the route', async () => {
  const text = 'The sandbox refused the cleanup. Either run the rm yourself or grant the permission and I\'ll finish the cleanup.'
  const res = await route('toast', { paneId: 'worker-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage: text, turnDenial: DENIAL, severity: 'info', ttlMs: 5000 })
  expect(res.json).toHaveBeenCalledWith({ ok: true, awaiting: true })
  expect(card().agentNotice.turnWait).toMatchObject({ kind: 'refusal', rule: 'refusal-handoff' })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
