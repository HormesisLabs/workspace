import { readFileSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { beforeEach, afterEach, it, expect, vi, describe } from 'vitest'

/**
 * 221 A · the founder, 26 Sep 07:15: "I still get this which won't go away."
 *
 * The PM pane asked an AskUserQuestion at 06:56:46. Measured in the live log and the PM's transcript:
 *   06:56:46  the PermissionRequest hook opened an APPROVAL for tool AskUserQuestion (an approve/reject card);
 *             its Notification ("Claude needs your permission…", no tool name on 2.1.283) was held back as a permission;
 *   07:06:46  the card deadline (10 min) closed the approval and replayed the held notice: kind 'permission',
 *             "Needs approval · Only you can approve this request · why: a native permission prompt";
 *   07:10:01  the founder answered in the pane (tool_result in the transcript).
 * Nothing retired the item: the approval was already closed, so nobody watched the transcript any more, and a
 * pane-wide PERMISSION item has no resolver by design (a sibling tool finishing does not answer a permission).
 *
 * Through the REAL /api/toast route (sliced out of api-server.ts), the real agent-toast-routing, toast and the
 * REAL approvals host over a real transcript file.
 */

const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], native: [] as any[], cards: [] as any[], panes: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() { f.native.push(this) } close() {} },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no db') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'pm-live': 'blocked' }), queueInput: () => ({ delivery: Promise.resolve() }) } }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }),
  getApprovalPrefsSync: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
}))
vi.mock('./approval-allowlist', async (orig) => ({ ...(await orig<object>()), readFounderAllowRules: () => [] }))
vi.mock('./question-coordinator', async (orig) => ({ ...(await orig<object>()), resolveQuestionOwner: async () => null }))
vi.mock('./judge-service', () => ({
  postJudgeCard: async (card: any) => { f.cards.push(card); return { ok: true, card: { id: `card-${f.cards.length}` } } },
  withdrawJudge: () => {},
}))
const PM = { tabId: 'pm-tab', leaf: { id: 'pm-pane', sessionId: 'pm-live', paneKind: 'claude', agentIdentity: { name: 'Hormesis Workpace PM', role: 'Lead' } } }
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => (f.panes.includes(id) ? PM : undefined),
  findPaneById: () => undefined,
  listActiveAgentPanes: () => f.panes.map((sessionId: string) => ({ sessionId, paneId: 'pm-pane', tabId: 'pm-tab', domainId: 'project', kind: 'claude', displayName: 'Hormesis Workpace PM', title: 'Hormesis Workpace PM', tabTitle: 'PM', agentIdentity: { name: 'Hormesis Workpace PM' } })),
  get: () => ({ domainId: 'project' }),
  getTabDisplayName: () => 'Hormesis Workpace PM',
} }))

let dir = ''
let transcript = ''
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'needs-you-221-')); f.sent = []; f.native = []; f.cards = []; f.panes = ['pm-live']
  dir = f.userData; transcript = join(dir, 'pm.jsonl'); writeFileSync(transcript, '')
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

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
  expect(res.status).not.toHaveBeenCalled() // the route delivered (a 500 here hides every assertion below)
}

const QUESTION = { questions: [{ question: 'Should the regulators appear under their real names?', header: 'Regulators', multiSelect: false, options: [{ label: 'Real names', description: 'a' }, { label: 'Invented', description: 'b' }] }] }
const line = (o: unknown) => appendFileSync(transcript, JSON.stringify(o) + '\n')
const toolUse = (id: string, name: string, input: unknown) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const toolResult = (id: string, isError = false) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'The user answered', is_error: isError }] } })

/** The Notification hook Claude Code fires ~6 s after the dialog shows. */
const notification = (detail: string) => toastRoute({
  paneId: 'pm-live', agent: 'claude', kind: 'notification', title: 'Claude needs you', detail,
  notificationType: 'permission_prompt', severity: 'warn', ttlMs: 0,
})
/** Items on the founder's needs-you list (sticky, not quiet, not routine), still open. */
function openItems() {
  // Open unless a resolve for its key came AFTER it.
  return f.sent.filter((n, i) => !n.resolvedAttentionKey && !n.quiet && n.agentNotice && n.agentNotice.kind !== 'routine'
    && !f.sent.slice(i + 1).some((r) => r.resolvedAttentionKey && r.resolvedAttentionKey === n.attentionKey))
}
async function hostRequest(tool: string, input: unknown) {
  const { approvals } = await import('./permission-approvals-host')
  return approvals().request({ paneId: 'pm-live', tool, input, cwd: '/w', transcriptPath: transcript })
}

// Both wordings: 2.1.283's (no tool name, measured) and the older one that names the tool.
describe.each([
  ['Claude needs your permission'],
  ['Claude needs your permission to use AskUserQuestion'],
])('R1–R3 · an AskUserQuestion (Notification: %j)', (detail) => {
  it("460 human:native-permission: R1 · is a QUESTION for the founder: no approve/reject card, never \"Only you can approve this request\"", async () => {
    toolUse('toolu_q', 'AskUserQuestion', QUESTION)
    await hostRequest('AskUserQuestion', QUESTION)
    await notification(detail)
    expect(f.cards).toHaveLength(0)
    const items = openItems()
    expect(items).toHaveLength(1)
    expect(items[0].agentNotice.kind).toBe('question')
    expect(JSON.stringify(items[0])).not.toContain('Only you can approve this request')
    expect(items[0].title).not.toMatch(/approval/i)
  })

  it("460 human:native-permission: R2 · answered in the pane at 13 min: the item clears within one detector tick, and nothing re-raises at the 10-min deadline", async () => {
    toolUse('toolu_q', 'AskUserQuestion', QUESTION)
    await hostRequest('AskUserQuestion', QUESTION)
    await notification(detail)
    expect(openItems()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000) // past the card deadline
    expect(f.sent.filter((n) => !n.resolvedAttentionKey && n.agentNotice && n.agentNotice.kind !== 'routine')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    toolResult('toolu_q')
    await vi.advanceTimersByTimeAsync(2_000) // one tick
    expect(openItems()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(f.sent.filter((n) => !n.resolvedAttentionKey && n.agentNotice && n.agentNotice.kind !== 'routine')).toHaveLength(1)
  })

  it('R3 · dismissed in the pane (Esc: an is_error result) clears it too', async () => {
    toolUse('toolu_q', 'AskUserQuestion', QUESTION)
    await hostRequest('AskUserQuestion', QUESTION)
    await notification(detail)
    toolResult('toolu_q', true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(openItems()).toHaveLength(0)
  })
})

describe('r2 · P5 · end to end', () => {
  it("460 human:native-permission: a second Notification for the same question adds no second item, and the answer clears the one there is", async () => {
    toolUse('toolu_q', 'AskUserQuestion', QUESTION)
    await hostRequest('AskUserQuestion', QUESTION)
    await notification('Claude needs your permission')
    await notification('Claude needs your permission')
    expect(openItems()).toHaveLength(1)
    expect(openItems()[0].agentNotice.kind).toBe('question')
    toolResult('toolu_q')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(openItems()).toHaveLength(0)
    await notification('Claude needs your permission') // moments after the answer
    expect(openItems()).toHaveLength(0)
  })
})

describe('r2 · P2 (verifier E): answered BEFORE its Notification arrives', () => {
  it('answer at 3 s, Notification at 6 s: no item (the answer ended the question moments before)', async () => {
    toolUse('toolu_q', 'AskUserQuestion', QUESTION)
    await hostRequest('AskUserQuestion', QUESTION)
    await vi.advanceTimersByTimeAsync(3_000)
    toolResult('toolu_q')
    await vi.advanceTimersByTimeAsync(1_000) // the next transcript tick sees it (≤ 2 s)
    await notification('Claude needs your permission') // ~6 s after the dialog; the helper itself waits 2 s
    expect(openItems()).toHaveLength(0)
  })
})

describe('R4–R6 · a real permission prompt handed back to the pane', () => {
  const BASH = { command: 'git push origin main', description: 'x' }
  it("460 human:native-permission: R4 · the 10-min fallback raises it once; answered in the pane later, it clears within one tick", async () => {
    toolUse('toolu_b', 'Bash', BASH)
    await hostRequest('Bash', BASH)
    await notification('Claude needs your permission to use Bash')
    expect(openItems()).toHaveLength(0) // held while the card owns it
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000)
    expect(openItems()).toHaveLength(1)
    expect(openItems()[0].agentNotice.kind).toBe('permission')
    toolResult('toolu_b')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(openItems()).toHaveLength(0)
  })

  it("460 human:native-permission: R5 · a SIBLING tool finishing does not clear a permission (R2-C unchanged)", async () => {
    toolUse('toolu_b', 'Bash', BASH)
    await hostRequest('Bash', BASH)
    await notification('Claude needs your permission to use Bash')
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000)
    toolUse('toolu_other', 'Read', { file_path: '/x' }); toolResult('toolu_other')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(openItems()).toHaveLength(1)
  })

  it("460 human:native-permission: R6 · the pane closing clears it (its prompt went with it)", async () => {
    toolUse('toolu_b', 'Bash', BASH)
    await hostRequest('Bash', BASH)
    await notification('Claude needs your permission to use Bash')
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000)
    expect(openItems()).toHaveLength(1)
    f.panes = []
    await vi.advanceTimersByTimeAsync(2_000)
    expect(openItems()).toHaveLength(0)
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
