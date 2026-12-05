import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { beforeEach, afterEach, it, expect, vi, describe } from 'vitest'

/**
 * 489 (25 Oct 03:47 and 03:49, release322): BirdBite BigLead escalated its release decision with a declared need. main.log:
 * `[escalate] birdbite-chips-release-20261025 not an ask: status [learned:not-a-question]`. The founder never saw it,
 * and `tasks.escalate` answered `{ ok: true, surfaced: "needs-you" }` both times. The rule was learned 9 Oct 10:19Z,
 * 16 days earlier, on the same pane × `escalation:tasks-escalate`. Pinned through the REAL escalate route, sliced out of
 * api-server.ts (as escalate-reach.222), and the real pushAttributedAgentToast / pushToast / attention audit.
 */
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], logs: [] as string[], learned: [] as Array<{ agent: string; kind: string; at: number }>, rules: [] as unknown[] }))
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
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({ 'lead-live': 'working' }), listSessions: () => [], humanKeyAt: () => undefined } }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }), getAttentionMutesSync: () => [],
  getNeedsYouLearnedSync: () => f.learned, addNeedsYouLearned: async () => {},
}))
// The real attention policy at noon with its defaults (as founder-alerts.297): the off-hours path is not under test.
vi.mock('./attention-policy-host', async (orig) => {
  const m = await orig<typeof import('./attention-policy-host')>()
  const { ATTENTION_DEFAULTS } = await import('../../shared/attention-policy')
  const host = new m.AttentionPolicyHost({ policy: () => ({ ...structuredClone(ATTENTION_DEFAULTS), rules: f.rules as never }), save: async () => undefined, audit: () => {}, now: () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() }, emitDigest: () => {} })
  return { ...m, attentionPolicyHost: () => host }
})
const SHELL = { tabId: 'shell-tab', leaf: { id: 'shell-pane', sessionId: 'shell-s', paneKind: 'shell' } }
const PANE = { tabId: 'lead-tab', leaf: { id: 'lead-pane', sessionId: 'lead-live', paneKind: 'claude', agentIdentity: { name: 'BirdBite BigLead', role: 'Lead' } } }
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'lead-live' ? PANE : id === 'shell-s' ? SHELL : undefined,
  // A pane whose recorded session is gone (stale): findPaneBySessionId no longer resolves it.
  findPaneById: (id: string) => id === 'lead-pane' ? PANE : id === 'shell-pane' ? SHELL : id === 'stale-pane' ? { tabId: 'stale-tab', leaf: { id: 'stale-pane', sessionId: 'gone-s', paneKind: 'claude' } } : undefined,
  listActiveAgentPanes: () => [{ paneId: 'lead-pane', sessionId: 'lead-live', domainId: 'birdbite', title: 'BirdBite BigLead', group: 'Lead', tabTitle: 'BirdBite BigLead', lastActivityMs: 1 }],
  get: () => ({ domainId: 'birdbite' }),
  getTabDomainId: () => 'birdbite',
  getTabDisplayName: () => 'BirdBite BigLead',
} }))

const LEARNED_9_OCT = Date.parse('2026-10-09T10:19:23.304Z')
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-10-25T01:47:31.636Z'))
  f.userData = mkdtempSync(join(tmpdir(), 'escalate-489-')); f.sent = []; f.logs = []; f.rules = []
  f.learned = [{ agent: 'pane:lead-pane', kind: 'escalation:tasks-escalate', at: LEARNED_9_OCT }, { agent: 'pane:lead-pane', kind: 'question:claude-hook:stop', at: LEARNED_9_OCT }]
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

async function escalate(body: Record<string, unknown>, caller: { paneId?: string; tabId?: string } = { paneId: 'lead-pane', tabId: 'lead-tab' }) {
  const script = slice("app.post('/api/tasks/escalate'", "app.patch('/api/tasks/:id'").replace("await import('./toast')", '__toast')
  let handler: any
  const b = {
    app: { post: (_p: string, _a: unknown, h: any) => { handler = h } }, requireAuth: () => {},
    pushToast: (await import('./toast')).pushToast, __toast: await import('./toast'),
    pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    tabStore: (await import('./tab-store')).tabStore,
    getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'BirdBite' }) }) }) }) }),
    domains: {}, tasks: {}, eq: () => undefined, FEATURES: { tasks: false }, broadcastTasksUpdated: vi.fn(),
    resolveProjectForRequest: () => ({ ok: true, projectId: 'birdbite' }),
    resolveCallerContext: () => caller,
    resolveAgentPane: () => caller.tabId ? { tabId: caller.tabId } : undefined,
    uuid: () => 'edcd75c1-0000-4000-8000-000000000489',
    logger: { info: (m: string) => f.logs.push(String(m)), warn: (m: string) => f.logs.push(String(m)) },
  }
  new Function(...Object.keys(b), script)(...Object.values(b))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handler({ body, header: () => undefined }, res)
  await vi.advanceTimersByTimeAsync(0)
  return res.json.mock.calls[0][0]
}
const cards = () => f.sent.filter(n => !n.resolvedAttentionKey && n.title && !n.quiet)
const RELEASE = { title: 'Approve the chips release + two Review hotfixes (A chips / B keyboard / C bill floor)', incidentId: 'birdbite-chips-release-20261025' }

describe('489 (a): a learned rule never hides a declared escalation', () => {
  it("today's case: BigLead's declared release escalation, under the 9 Oct rule, reaches Needs you", async () => {
    const reply = await escalate({ ...RELEASE, need: 'decision' })
    const card = cards().at(-1)
    expect(card).toBeTruthy()
    expect(card.ttlMs).toBe(0)
    expect(card.needsYou).not.toBe('status')
    expect(f.logs.join('\n')).not.toContain('learned:not-a-question')
    expect(reply).toMatchObject({ ok: true, surfaced: 'needs-you' })
  })
})

describe('489 (b): tasks.escalate says what really happened', () => {
  it('an escalation kept off Needs you answers surfaced "suppressed" with the rule and a way out, never "needs-you"', async () => {
    const reply = await escalate({ ...RELEASE })
    expect(cards()).toEqual([])
    expect(reply.ok).toBe(true)
    expect(reply.surfaced).toBe('suppressed')
    expect(reply.rule).toBe('undeclared-escalation')
    expect(reply.note).toMatch(/need/)
  })
})

describe('489 (b), review r1 (Elena J. (2)): no false success when the caller has no live pane', () => {
  it.each([
    ['no agent pane at all', {}],
    ['a pane whose session is stale', { paneId: 'stale-pane', tabId: 'stale-tab' }],
    ['a non-agent (shell) pane', { paneId: 'shell-pane', tabId: 'shell-tab' }],
  ])('%s: an undeclared escalation answers "suppressed", not "needs-you"', async (_label, caller) => {
    const reply = await escalate({ ...RELEASE }, caller)
    expect(cards()).toEqual([])
    expect(reply).toMatchObject({ ok: true, surfaced: 'suppressed', rule: 'undeclared-escalation' })
  })

  it('a declared escalation with no agent pane still reaches Needs you and says so', async () => {
    const reply = await escalate({ ...RELEASE, need: 'decision' }, {})
    expect(cards().at(-1)).toBeTruthy()
    expect(reply).toMatchObject({ ok: true, surfaced: 'needs-you' })
  })
})

describe("489 s2 (Lena T.): an escalation the founder's attention policy holds says where it went", () => {
  const rule = (channel: string) => ({ id: `r-${channel}`, match: { class: 'escalation', projectId: 'birdbite' }, channel, createdAt: 1, hits: 0, by: 'human:settings' })
  it.each([['mute', 'muted', /mute/], ['board', 'board', /boards only/]])('a founder rule %s: surfaced "%s", with the rule and where it is', async (channel, surfaced, where) => {
    f.rules = [rule(channel)]
    const reply = await escalate({ ...RELEASE, need: 'decision' })
    expect(cards()).toEqual([])
    expect(reply).toMatchObject({ ok: true, surfaced, rule: `attention:r-${channel}`, cls: 'attention' })
    expect(reply.note).toMatch(where)
  })

  // Review s2 (the agent (2)): a retry with the same incidentId is a duplicate (updateOnly), so the policy does not run
  // again; it must still answer where the first one went, not "needs-you" with no card.
  it.each([['mute', 'muted'], ['board', 'board']])('a retry of an escalation held by %s answers "%s" again', async (channel, surfaced) => {
    f.rules = [rule(channel)]
    await escalate({ ...RELEASE, need: 'decision' })
    const retry = await escalate({ ...RELEASE, need: 'decision' })
    expect(cards()).toEqual([])
    expect(retry).toMatchObject({ ok: true, surfaced, rule: `attention:r-${channel}` })
  })

  it('rule lifted: a new incident answers needs-you, and so does a retry once the policy decides it again', async () => {
    f.rules = [rule('mute')]
    await escalate({ ...RELEASE, need: 'decision' })
    f.rules = []
    expect(await escalate({ ...RELEASE, incidentId: 'birdbite-chips-release-20261025-b', need: 'decision' })).toMatchObject({ ok: true, surfaced: 'needs-you' })
    // Past the 24 h dedup window the retry is new: the policy runs again and its card reaches Needs you.
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1)
    f.sent = []
    expect(await escalate({ ...RELEASE, need: 'decision' })).toMatchObject({ ok: true, surfaced: 'needs-you' })
    expect(cards().at(-1)).toBeTruthy()
  })
})

describe('489 (f): every demotion by a learned rule is in the attention audit', () => {
  it('an inferred turn-end ask hidden by a learned rule is recorded with agent, kind and rule', async () => {
    const { pushToast } = await import('./toast')
    pushToast({ severity: 'info', title: 'Which layout ships?', detail: 'A or B?', agentNotice: { kind: 'question', paneId: 'lead-pane', sessionId: 'lead-live', sourceEvent: 'claude-hook:stop', incidentId: 'turn:lead-live:1', turnWait: { kind: 'question', summary: 'Which layout ships?', rule: 'asks-reader' } as never } })
    expect(cards()).toEqual([])
    const dir = join(f.userData, 'attention')
    const events = readdirSync(dir).flatMap(n => readFileSync(join(dir, n), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)))
    expect(events).toContainEqual(expect.objectContaining({ kind: 'suppressed', rule: 'learned:not-a-question', source: 'question:claude-hook:stop', agent: 'pane:lead-pane', key: 'turn:lead-live:1', learnedAt: LEARNED_9_OCT }))
  })
})
