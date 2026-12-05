import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'

/**
 * 375 r2: explicit supersession through the REAL escalate route (sliced out of api-server.ts, as escalate-reach.222
 * does) and the real pushAttributedAgentToast / pushToast. A scheduled report's node names the item its last run
 * carried over (`supersedes`): that one item closes. A later ask that names nothing closes nothing, and an agent
 * that is neither the asker nor the same graph node cannot close someone else's ask.
 */
type P = { tabId: string; leaf: { id: string; sessionId: string; paneKind: string; agentIdentity: { name: string } }; graph?: { name: string; nodeId: string } }
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], logs: [] as string[], panes: [] as any[], caller: '' }))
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
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), listSessions: () => [], humanKeyAt: () => undefined, humanSubmitAt: () => undefined } }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionMutesSync: () => [] }))
const pane = (id: string, name: string, graph?: P['graph']): P => ({ tabId: `${id}-tab`, leaf: { id, sessionId: `${id}-s`, paneKind: 'claude', agentIdentity: { name } }, graph })
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => f.panes.find((p: P) => p.leaf.sessionId === s),
  findPaneById: (id: string) => f.panes.find((p: P) => p.leaf.id === id),
  listActiveAgentPanes: () => f.panes.map((p: P) => ({ paneId: p.leaf.id, sessionId: p.leaf.sessionId, domainId: 'birdbite', title: p.leaf.agentIdentity.name, group: null, tabTitle: p.leaf.agentIdentity.name, lastActivityMs: 1 })),
  get: (tabId: string) => { const p = f.panes.find((x: P) => x.tabId === tabId); return p ? { domainId: 'birdbite', ...(p.graph ? { graphRun: { id: `run-${p.leaf.id}`, ...p.graph } } : {}) } : undefined },
  getTabDomainId: () => 'birdbite',
  getTabDisplayName: (tabId: string) => f.panes.find((p: P) => p.tabId === tabId)?.leaf.agentIdentity.name,
} }))

const REPORT = { name: 'prod-daily-report', nodeId: 'report' }
const NORAH = pane('norah', 'Norah F.', REPORT), FELIX = pane('felix', 'Felix D.', REPORT), MILA = pane('mila', 'Mila G.')

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(1_791_432_000_000)
  f.userData = mkdtempSync(join(tmpdir(), 'escalate-375-')); f.sent = []; f.logs = []; f.panes = [NORAH, FELIX, MILA]; f.caller = 'norah'
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

const SOURCE = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
function slice(from: string, to: string): string {
  const start = SOURCE.indexOf(from), end = SOURCE.indexOf(to, start)
  expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
  return ts.transpileModule(SOURCE.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
}

async function escalate(caller: P, body: Record<string, unknown>) {
  const toast = await import('./toast')
  let handler: any
  const b = {
    app: { post: (_p: string, _a: unknown, h: any) => { handler = h } }, requireAuth: () => {},
    pushToast: toast.pushToast, escalationOpen: toast.escalationOpen, supersedeEscalation: toast.supersedeEscalation,
    pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }),
    domains: {}, tasks: {}, eq: () => undefined, FEATURES: { tasks: false }, broadcastTasksUpdated: vi.fn(),
    resolveProjectForRequest: () => ({ ok: true, projectId: 'birdbite' }),
    resolveCallerContext: () => ({ paneId: caller.leaf.id, tabId: caller.tabId }),
    resolveAgentPane: () => ({ tabId: caller.tabId }),
    uuid: () => 'edcd75c1-0000-4000-8000-000000000375',
    logger: { info: (m: string) => f.logs.push(String(m)), warn: (m: string) => f.logs.push(String(m)) },
  }
  new Function(...Object.keys(b), slice("app.post('/api/tasks/escalate'", "app.patch('/api/tasks/:id'"))(...Object.values(b))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handler({ body: { need: 'decision', ...body }, header: (h: string) => h === 'x-hormesis-source-pane' ? caller.leaf.sessionId : undefined }, res)
  await vi.advanceTimersByTimeAsync(0)
  return res.json.mock.calls[0][0]
}
const cardOf = (incident: string) => f.sent.find(n => !n.resolvedAttentionKey && n.attentionKey?.includes(incident))
const resolvedKeys = () => f.sent.filter(n => n.resolvedAttentionKey).map(n => n.resolvedAttentionKey)

it("460 human:declared-decision: today's report names the item yesterday's run carried over: that item closes; an unrelated ask from yesterday stays", async () => {
  await escalate(NORAH, { incidentId: 'report-10-07-vanja', title: 'Vanja (922) exported unsorted: write to them?' })
  await escalate(NORAH, { incidentId: 'report-10-07-invoice', title: 'Should we contact customer A about their unpaid invoice?' })
  const vanja = cardOf('report-10-07-vanja'), invoice = cardOf('report-10-07-invoice')
  expect(vanja).toBeTruthy(); expect(invoice).toBeTruthy()
  f.panes = [FELIX, MILA] // yesterday's run completed; the scheduled cleanup closed its pane
  const body = await escalate(FELIX, { incidentId: 'report-10-08-vanja', title: 'Vanja (922) exported 22 months unsorted: write to them?', supersedes: ['report-10-07-vanja'] })
  expect(body).toMatchObject({ ok: true, surfaced: 'needs-you', superseded: [{ id: 'report-10-07-vanja', ok: true }] })
  expect(resolvedKeys()).toEqual([vanja.attentionKey])
  expect(resolvedKeys()).not.toContain(invoice.attentionKey)
  expect(f.logs.some(l => l.includes('[escalate] report-10-07-vanja closed: superseded by report-10-08-vanja'))).toBe(true)
})

it('a later ask from the same node that names nothing closes nothing (review P1)', async () => {
  await escalate(NORAH, { incidentId: 'report-10-07-invoice', title: 'Should we contact customer A about their unpaid invoice?' })
  f.panes = [FELIX, MILA]
  const body = await escalate(FELIX, { incidentId: 'report-10-08-outage', title: 'Should we restart the failing production service?' })
  expect(body).not.toHaveProperty('superseded')
  expect(resolvedKeys()).toEqual([])
})

it("460 human:declared-decision: an agent that is neither the asker nor the same graph node cannot close the ask: reported per id, the ask stays", async () => {
  await escalate(NORAH, { incidentId: 'report-10-07-invoice', title: 'Should we contact customer A about their unpaid invoice?' })
  const body = await escalate(MILA, { incidentId: 'mila-1', title: 'May I publish the release?', supersedes: ['report-10-07-invoice', 'no-such-ask'] })
  expect(body.superseded).toEqual([
    { id: 'report-10-07-invoice', ok: false, reason: expect.stringContaining('only the asker') },
    { id: 'no-such-ask', ok: false, reason: 'no open ask has that id' },
  ])
  expect(resolvedKeys()).toEqual([])
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
