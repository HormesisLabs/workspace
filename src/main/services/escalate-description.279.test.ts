import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'

/**
 * 279 r3 · verdict F3, split ask: a worker escalates with a neutral title and puts
 * the founder-only part in its description ("Blocked on checkout e2e" / "need the
 * Stripe secret key"). r2 classified only the title, so its lead held it for up to
 * 30 min. Through the REAL escalate route, sliced out of api-server.ts (as in
 * escalate-reach.222.test.ts), and the real routing and coordinator.
 */

const f = vi.hoisted(() => ({ userData: '', sent: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [
  { at: 10, status: 'delivered', kind: 'delegation', source: { paneId: 'lead-pane', sessionId: 'lead-live' }, target: { paneId: 'lena-pane', sessionId: 'lena-live' } },
] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }), listContextUpdatesByAuthor: async () => [] }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 'lead-live': 'working', 'lena-live': 'working' }), listSessions: () => [], humanKeyAt: () => undefined, getSpawnedAt: () => undefined,
  queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }),
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: {} }), getAttentionMutesSync: () => [] }))
const LEAD = { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: 'lead-live', paneKind: 'claude', agentIdentity: { name: 'Roboshop Lead', role: 'Lead' } } }
const LENA = { tabId: 'lena-tab', leaf: { id: 'lena-pane', sessionId: 'lena-live', paneKind: 'claude', agentIdentity: { name: 'Lena D.' } } }
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'lead-live' ? LEAD : id === 'lena-live' ? LENA : undefined,
  findPaneById: (id: string) => id === 'lead-pane' ? LEAD : id === 'lena-pane' ? LENA : undefined,
  listActiveAgentPanes: () => [
    { paneId: 'lead-pane', sessionId: 'lead-live', domainId: 'roboshop', title: 'Roboshop Lead', group: 'Lead', tabTitle: 'Roboshop Lead', lastActivityMs: 1 },
    { paneId: 'lena-pane', sessionId: 'lena-live', domainId: 'roboshop', title: 'Lena D.', group: null, tabTitle: 'Lena D.', lastActivityMs: 1 },
  ],
  get: () => ({ domainId: 'roboshop' }),
  getTabDomainId: () => 'roboshop',
  getTabDisplayName: (id: string) => id === 'lead-tab' ? 'Roboshop Lead' : 'Lena D.',
} }))

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(1_790_397_032_000)
  f.userData = mkdtempSync(join(tmpdir(), 'escalate-279-')); f.sent = []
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

/** the agent's pane calls the production escalate route. */
async function escalate(body: Record<string, unknown>) {
  const toast = await import('./toast')
  let handler: any
  const b = {
    app: { post: (_p: string, _a: unknown, h: any) => { handler = h } }, requireAuth: () => {},
    pushToast: toast.pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'Roboshop' }) }) }) }) }),
    domains: {}, tasks: {}, eq: () => undefined, FEATURES: { tasks: false }, broadcastTasksUpdated: vi.fn(),
    resolveProjectForRequest: () => ({ ok: true, projectId: 'roboshop' }),
    resolveCallerContext: () => ({ paneId: 'lena-pane', tabId: 'lena-tab' }),
    resolveAgentPane: () => ({ tabId: 'lena-tab' }),
    uuid: () => 'edcd75c1-0000-4000-8000-000000000279',
    logger: { info: vi.fn(), warn: vi.fn() },
  }
  new Function(...Object.keys(b), slice("app.post('/api/tasks/escalate'", "app.patch('/api/tasks/:id'"))(...Object.values(b))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handler({ body, header: () => undefined }, res)
  await vi.advanceTimersByTimeAsync(0)
  return res.json.mock.calls[0][0]
}
const loud = () => f.sent.filter(n => !n.resolvedAttentionKey && n.title && !n.quiet)

it("460 human:declared-secret: a neutral title with the secret in the description reaches the founder directly, saying why", async () => {
  const reply = await escalate({ need: 'secret', title: 'Blocked on checkout e2e', description: 'need the Stripe secret key' })
  expect(reply.surfaced).toBe('needs-you')
  expect(loud()).toHaveLength(1)
  // 341 (4): saying why on attention.why; the detail is the ask itself, never a routing reason.
  expect(loud()[0].attention.why).toContain('it needs a secret or credential')
  expect(loud()[0].detail ?? '').not.toMatch(/why:/)
})
it("460 owner-first declared decision: the same title with a description a lead can answer is held by the lead (owner first)", async () => {
  const reply = await escalate({ need: 'decision', title: 'Blocked on checkout e2e', description: 'which fixture should I keep, A or B?' })
  expect(reply.surfaced).toBe('owner')
  expect(reply.heldBy).toBe('Roboshop Lead')
  expect(loud()).toHaveLength(0)
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
