import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'

/**
 * 222, the founder on 26 Sep: the BirdBite lead called workspace.tasks.escalate,
 * got {ok:true}, and "i don't see it". main.log shows both escalations routed to
 * him (`decision: 'alert'`, `recipient: 'human'`) and sent to the renderer.
 *
 * What erased them: an escalation travels as a `question` notice, so pushToast
 * remembered it as the pane's open QUESTION, and the pane's next tool boundary
 * — the PostToolUse of the tasks.escalate call itself — "answered" it and sent
 * `resolvedAttentionKey`, which removes the card, the bell entry and the Home
 * Needs-you row within a second of it being raised.
 *
 * Pinned through the REAL escalate and agent-tool-done routes, sliced out of
 * api-server.ts, and the real pushAttributedAgentToast / pushToast.
 */

const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], logs: [] as string[], keyAt: undefined as number | undefined, lead: false }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => f.logs.push(String(m)), warn: (m: string) => f.logs.push(String(m)), debug: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 'lead-live': 'working' }), listSessions: () => [], humanKeyAt: () => f.keyAt,
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionMutesSync: () => [] }))
const PANE = { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: 'lead-live', paneKind: 'claude', agentIdentity: { name: 'BirdBite BigLead', role: 'Lead' } } }
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'lead-live' ? PANE : undefined,
  findPaneById: (id: string) => id === 'lead-pane' ? PANE : undefined,
  listActiveAgentPanes: () => [{ paneId: 'lead-pane', sessionId: 'lead-live', domainId: 'birdbite', title: 'BirdBite BigLead', group: f.lead ? 'Lead' : null, tabTitle: 'BirdBite BigLead', lastActivityMs: 1 }],
  get: () => ({ domainId: 'birdbite' }),
  getTabDomainId: () => 'birdbite',
  getTabDisplayName: () => 'BirdBite BigLead',
} }))

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(1_790_397_032_000)
  f.userData = mkdtempSync(join(tmpdir(), 'escalate-222-')); f.sent = []; f.logs = []; f.keyAt = undefined; f.lead = false
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

const SOURCE = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
function slice(from: string, to: string): string {
  const start = SOURCE.indexOf(from)
  const end = SOURCE.indexOf(to, start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  return ts.transpileModule(SOURCE.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
}

async function bindings(handle: (h: any) => void) {
  const toast = await import('./toast')
  return {
    app: { post: (_p: string, _a: unknown, h: any) => handle(h) }, requireAuth: () => {},
    clearNativePermissionSlot: toast.clearNativePermissionSlot, resolvePaneQuestion: toast.resolvePaneQuestion, pushToast: toast.pushToast,
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    ptyManager: { takeInboxForHook: () => null, clearAgentBlockedOnToolUse: () => {} },
    tabStore: (await import('./tab-store')).tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
    // escalate
    getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }),
    domains: {}, tasks: {}, eq: () => undefined, FEATURES: { tasks: false }, broadcastTasksUpdated: vi.fn(),
    resolveProjectForRequest: () => ({ ok: true, projectId: 'birdbite' }),
    resolveCallerContext: () => ({ paneId: 'lead-pane', tabId: 'lead-tab' }),
    resolveAgentPane: () => ({ tabId: 'lead-tab' }),
    uuid: () => 'edcd75c1-0000-4000-8000-000000000222',
    logger: { info: (m: string) => f.logs.push(String(m)), warn: (m: string) => f.logs.push(String(m)) },
  }
}

/** Run one production route callback. The base's `await import('./toast')` is bound to the same module. */
async function route(which: 'escalate' | 'tool-done', body: Record<string, unknown>) {
  const script = which === 'escalate'
    ? slice("app.post('/api/tasks/escalate'", "app.patch('/api/tasks/:id'").replace("await import('./toast')", '__toast')
    : slice("app.post('/api/agent-tool-done'", '  // ── Toast')
  let handler: any
  const b = { ...await bindings(h => { handler = h }), __toast: await import('./toast') }
  new Function(...Object.keys(b), script)(...Object.values(b))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handler({ body: which === 'escalate' ? { need: 'review', ...body } : body, header: () => undefined }, res)
  await vi.advanceTimersByTimeAsync(0)
  return res
}

const cards = () => f.sent.filter(n => !n.resolvedAttentionKey && n.title)
const resolvedKeys = () => f.sent.filter(n => n.resolvedAttentionKey).map(n => n.resolvedAttentionKey)

it.each([false, true])("460 human:declared-review: an escalation (lead pane: %s) reaches the founder as a sticky Needs-you card and survives its own PostToolUse", async (lead) => {
  f.lead = lead
  await route('escalate', { title: 'Approve the v41 UI: 21 row cards + 2 wording questions' })
  const card = cards().at(-1)
  expect(card).toBeTruthy()
  expect(card.quiet).toBeFalsy()
  expect(card.ttlMs).toBe(0)
  expect(card.intendedResponder).toMatchObject({ kind: 'human', basis: 'explicit-escalation' })
  // The tasks.escalate MCP call returns, and Claude's PostToolUse for it fires.
  await route('tool-done', { paneId: 'lead-live' })
  // …and the agent keeps working: more tools, then the end of its turn.
  await route('tool-done', { paneId: 'lead-live' })
  expect(resolvedKeys()).not.toContain(card.attentionKey)
})

it('460 human:declared-review: returns the id the founder sees: the card is keyed by it', async () => {
  const res = await route('escalate', { title: 'Approve the v41 UI' })
  const body = res.json.mock.calls[0][0]
  expect(body.ok).toBe(true)
  expect(body.id).toContain('edcd75c1-0000-4000-8000-000000000222')
  expect(cards().at(-1).attentionKey).toContain(body.id)
  // No false promise: with the tasks feature off there is no task row, and the reply says where the item is.
  expect(body.task).toBeNull()
  expect(body.surfaced).toBe('needs-you')
})

it("460 human:declared-review: closes once the founder has typed in that pane, at its next boundary — not before", async () => {
  await route('escalate', { title: 'Approve the v41 UI' })
  const card = cards().at(-1)
  f.keyAt = Date.now() - 1 // a key press BEFORE the escalation is not an answer to it
  await route('tool-done', { paneId: 'lead-live' })
  expect(resolvedKeys()).not.toContain(card.attentionKey)
  vi.setSystemTime(Date.now() + 60_000)
  f.keyAt = Date.now()
  await route('tool-done', { paneId: 'lead-live' })
  expect(resolvedKeys()).toContain(card.attentionKey)
})

it("460 human:declared-review: traces every step in main.log: received, route, emitted", async () => {
  await route('escalate', { title: 'Approve the v41 UI' })
  const trace = f.logs.filter(l => l.includes('[escalate]'))
  expect(trace.some(l => /received/.test(l) && l.includes('edcd75c1'))).toBe(true)
  expect(trace.some(l => /route/.test(l) && l.includes('founder'))).toBe(true)
  expect(trace.some(l => /emitted/.test(l) && l.includes('edcd75c1'))).toBe(true)
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
