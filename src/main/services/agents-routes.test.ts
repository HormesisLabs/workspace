import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'

// Exercise the real resolver with a test-owned provider root, never ~/.codex.
const providerRoot = vi.hoisted(() => ({ path: '' }))
vi.mock('./codex-discovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./codex-discovery')>()
  return { ...actual, resolveCodexRolloutPath: (path: string | undefined, id: string) => {
    if (!providerRoot.path) throw new Error('Test provider root was not initialized')
    return actual.resolveCodexRolloutPath(path, id, providerRoot.path)
  } }
})

vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))

import { buildAgentList, parseAgentListQuery, type ActiveAgentPane } from './agent-list'
import { clampMaxChars, readAgentLastMessage } from './agent-last-message'

/**
 * Runs the REAL `/api/agents/active` and `/api/agents/last-message` callbacks
 * from api-server.ts (same harness as notification-live-ownership.test.ts):
 * the route block is transpiled and executed against stub transport, while
 * agent-list / agent-last-message stay real.
 */

const CODEX_ID = '00000000-0000-4000-8000-000000000186'

const pane = (i: number, over: Partial<ActiveAgentPane> = {}): ActiveAgentPane => ({
  tabId: `tab-${i}`, paneId: `pane-${i}`, sessionId: `pty-${i}`, claudeSessionId: null, codexSessionId: null,
  kind: 'claude', displayName: `Agent ${i}`, agentIdentity: { name: `Agent ${i}`, role: i === 1 ? 'Reviewer' : 'Agent', source: 'automatic' },
  group: 'Testing', domainId: 'proj-1', cwd: '/w', title: null, tabTitle: `Tab ${i}`, tabColorId: null, lastActivityMs: i, ...over,
})

let dir: string
let leaves: Record<string, Record<string, unknown>>
let activityOverride: Map<string, unknown> | null = null
let archivedPanes: Array<ActiveAgentPane & { archived: true; archivedAt: number; archiveReason: string }> = []
/** The liveness sweep's answers, as the routes see them. Empty by default:
 *  before the first sweep a row carries no liveness at all. */
let livenessHost: {
  livenessOf: (id: string) => unknown
  providerStatuses: () => unknown[]
  route: (prefer?: string) => unknown
}

function mountRoutes() {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.get('/api/agents/active'")
  const end = source.indexOf('  // ── Agent resumed', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const handlers: Record<string, (req: unknown, res: unknown) => unknown> = {}
  const dbRow = { get: () => ({ name: 'HormesisWorkspace' }) }
  const bindings = {
    app: { get: (path: string, _auth: unknown, handler: (req: unknown, res: unknown) => unknown) => { handlers[path] = handler } },
    requireAuth: () => {},
    parseAgentListQuery, buildAgentList, readAgentLastMessage, clampMaxChars,
    agentLivenessHost: () => livenessHost,
    getDb: () => ({ select: () => ({ from: () => ({ where: () => dbRow }) }) }),
    domains: { id: 'id', name: 'name' },
    eq: () => undefined,
    callerSession: (req: { self?: string }) => req.self ?? null,
    // account-truth: no reconcile has run; the record's pin is reported as pinned.
    accountFactsOf: (_paneId: string, pinned: string | null | undefined) => ({ accountProfileId: pinned ?? 'acct_default_claude', accountSource: 'pinned' }),
    accountStore: () => ({ get: (id: string) => (id === 'acct_default_claude' ? { label: 'Default' } : null) }),
    tabStore: {
      listActiveAgentPanes: () => [pane(1), pane(2, { group: 'Frontend' }), pane(3, { kind: 'codex' })],
      listArchivedAgentPanes: () => archivedPanes,
      findPaneBySessionId: (id: string) => (leaves[id] ? { tabId: 't', leaf: leaves[id] } : null),
      // 318: addressing routes resolve any id the pane has had; this stub knows current PTY ids and pane ids.
      findPaneByAnyId: (id: string) => {
        const leaf = leaves[id] ?? Object.values(leaves).find((l) => l.id === id)
        return leaf ? { tabId: 't', leaf, via: leaves[id] ? 'sessionId' : 'paneId' } : null
      },
    },
    ptyManager: {
      getSession: () => undefined,
      getAgentActivity: () => activityOverride ?? new Map([
        ['pty-1', { state: 'working', lastHumanInputAt: 100, lastAgentOutputAt: 200 }],
        ['pty-2', { state: 'idle', lastHumanInputAt: null, lastAgentOutputAt: 50 }],
        ['pty-3', { state: 'blocked', lastHumanInputAt: null, lastAgentOutputAt: null }],
      ]),
    },
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  return handlers
}

async function call(path: string, query: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const handlers = mountRoutes()
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  await handlers[path]({ query, header: () => undefined, ...extra }, res)
  const status = res.status.mock.calls.at(-1)?.[0] ?? 200
  return { status, body: res.json.mock.calls.at(-1)?.[0] }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw-agents-routes-'))
  providerRoot.path = join(dir, 'provider-sessions')
  leaves = {}
  archivedPanes = []
  livenessHost = { livenessOf: () => undefined, providerStatuses: () => [], route: () => ({ provider: null, reason: 'nothing swept' }) }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('GET /api/agents/active', () => {
  it('carries each pane\'s liveness, so a coordinator can see a pane that is not a real target', async () => {
    livenessHost.livenessOf = (id) =>
      id === 'pty-3'
        ? { liveness: 'stuck', cause: 'launch-rejected', detail: 'the CLI rejected this pane\'s launch arguments' }
        : { liveness: 'live', cause: null, detail: 'has a session and a live agent process' }
    const { body } = await call('/api/agents/active', {})
    const rows = body.agents as Array<{ sessionId: string; state: string; liveness?: string; livenessDetail?: string }>
    const stuck = rows.find((r) => r.sessionId === 'pty-3')!
    expect(stuck.liveness).toBe('stuck')
    expect(stuck.livenessDetail).toContain('rejected')
    // The point of the field: `state` still reads as something ordinary.
    expect(stuck.state).toBe('blocked')
    // A live row costs no extra line in a fleet-sized listing.
    expect(rows.find((r) => r.sessionId === 'pty-1')).toMatchObject({ liveness: 'live' })
    expect(rows.find((r) => r.sessionId === 'pty-1')).not.toHaveProperty('livenessDetail')
  })

  it('carries no liveness at all before the first sweep', async () => {
    const { body } = await call('/api/agents/active', {})
    expect(body.agents[0]).not.toHaveProperty('liveness')
  })

  it('includes archived panes with archived: true (founder.139), filterable', async () => {
    archivedPanes = [{ ...pane(9), archived: true, archivedAt: 5, archiveReason: 'budget' }]
    const { body } = await call('/api/agents/active', {})
    expect(body.total).toBe(4)
    expect(body.agents.find((a: { sessionId: string }) => a.sessionId === 'pty-9')).toMatchObject({ archived: true, archiveReason: 'budget', state: 'idle' })
    expect((await call('/api/agents/active', { archived: 'exclude' })).body.total).toBe(4)
    expect((await call('/api/agents/active', { archived: 'exclude' })).body.matched).toBe(3)
  })

  it('every Claude row carries the account it runs on and its source (account-truth); a Codex row none', async () => {
    const res = await call('/api/agents/active', {})
    const rows = (res.body as { agents: Array<{ paneId: string; kind: string; accountProfileId?: string; accountSource?: string; accountLabel?: string | null }> }).agents
    for (const r of rows.filter((x) => x.kind === 'claude' && !('archived' in x))) expect(r).toMatchObject({ accountProfileId: 'acct_default_claude', accountSource: 'pinned', accountLabel: 'Default' })
    expect(rows.find((x) => x.kind === 'codex')).not.toHaveProperty('accountProfileId')
  })

  it('returns state, activity stamps and role on every row, with counts', async () => {
    const { status, body } = await call('/api/agents/active', {}, { self: 'pty-2' })
    expect(status).toBe(200)
    expect(body.total).toBe(3)
    expect(body.agents.map((a: { sessionId: string }) => a.sessionId)).toEqual(['pty-3', 'pty-2', 'pty-1'])
    expect(body.agents[2]).toMatchObject({ state: 'working', lastHumanInputAt: 100, lastAgentOutputAt: 200, role: 'Reviewer', project: 'HormesisWorkspace' })
    expect(body.agents[1].isSelf).toBe(true)
  })

  it('applies filters and compact from the query string', async () => {
    const { body } = await call('/api/agents/active', { state: 'working,blocked', compact: 'true' })
    expect(body.matched).toBe(2)
    expect(body.columns).toMatch(/^sessionId \| state/)
    expect(typeof body.now).toBe('number')
    expect(body.agents).toHaveLength(2)
    expect(body.agents[0]).toMatch(/^pty-3 \| blocked \| codex \| HormesisWorkspace\/Testing \| Agent 3 \| - \| - \| -$/)
    expect(body.agents[1]).toMatch(/^pty-1 \| working \| claude \| HormesisWorkspace\/Testing \| Agent 1 \(Reviewer\) \| \S+ \| \S+ \| Default\(pin\)$/)
    expect((await call('/api/agents/active', { group: 'frontend' })).body.agents.map((a: { sessionId: string }) => a.sessionId)).toEqual(['pty-2'])
  })

  it("a listed pane whose PTY isn't an agent session reads 'gone', like the status bar", async () => {
    const handlers = mountRoutes()
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
    activityOverride = new Map()
    await handlers['/api/agents/active']({ query: { state: 'gone' }, header: () => undefined }, res)
    activityOverride = null
    expect(res.json.mock.calls[0][0].matched).toBe(3)
  })

  it('400s an unknown state', async () => {
    const { status, body } = await call('/api/agents/active', { state: 'busy' })
    expect(status).toBe(400)
    expect(body.error).toMatch(/busy/)
  })
})

describe('GET /api/agents/last-message', () => {
  it('reads the pane transcript by PTY sessionId', async () => {
    const rollout = join(dir, `rollout-2026-09-14T10-00-00-${CODEX_ID}.jsonl`)
    writeFileSync(rollout, [
      { type: 'session_meta', payload: { id: CODEX_ID, source: 'cli', cwd: '/fixture' } },
      { timestamp: '2026-09-14T10:00:01.000Z', type: 'event_msg', payload: { type: 'task_started' } },
      { timestamp: '2026-09-14T10:00:09.000Z', type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Report written. VERDICT: PASS' } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    leaves['pty-3'] = { id: 'pane-3', paneKind: 'codex', codexSessionId: CODEX_ID, codexRolloutPath: rollout }
    const { status, body } = await call('/api/agents/last-message', { sessionId: 'pty-3', maxChars: '13' })
    expect(status).toBe(200)
    expect(body).toMatchObject({
      sessionId: 'pty-3', paneId: 'pane-3', kind: 'codex', found: true, conversationId: CODEX_ID,
      text: 'VERDICT: PASS', truncated: true, totalChars: 29, turnEnded: true,
      timestamp: Date.parse('2026-09-14T10:00:09.000Z'), turnStartedAt: Date.parse('2026-09-14T10:00:01.000Z'), fromCurrentTurn: true,
    })
  })

  it('reports found:false for an agent pane with no conversation yet', async () => {
    leaves['pty-1'] = { id: 'pane-1', paneKind: 'claude' }
    const { status, body } = await call('/api/agents/last-message', { sessionId: 'pty-1' })
    expect(status).toBe(200)
    expect(body).toMatchObject({ sessionId: 'pty-1', found: false, conversationId: null })
  })

  it('400 without sessionId or for a shell pane, 404 for an unknown pane', async () => {
    expect((await call('/api/agents/last-message', {})).status).toBe(400)
    leaves['pty-sh'] = { id: 'pane-sh', paneKind: 'shell' }
    expect((await call('/api/agents/last-message', { sessionId: 'pty-sh' })).status).toBe(400)
    expect((await call('/api/agents/last-message', { sessionId: 'nope' })).status).toBe(404)
  })
})

describe('GET /api/providers', () => {
  it('reports each provider and where the next review should go', async () => {
    livenessHost.providerStatuses = () => [
      { provider: 'claude', panes: 3, deliverable: 3, available: true, reason: '3 of 3 pane(s) can take work', byLiveness: { live: 3, exited: 0, stuck: 0, unknown: 0 } },
      { provider: 'codex', panes: 29, deliverable: 0, available: false, reason: 'all 29 pane(s) are unreachable (29 stuck, 0 exited)', byLiveness: { live: 0, exited: 0, stuck: 29, unknown: 0 } },
    ]
    livenessHost.route = (prefer) => ({ provider: 'claude', reason: `${prefer} skipped (all 29 pane(s) are unreachable); claude: 3 of 3 pane(s) can take work` })
    const { status, body } = await call('/api/providers', { prefer: 'codex' })
    expect(status).toBe(200)
    expect(body.providers.find((p: { provider: string }) => p.provider === 'codex')).toMatchObject({ available: false, deliverable: 0 })
    expect(body.route).toMatchObject({ provider: 'claude' })
    expect(body.route.reason).toContain('codex skipped')
  })

  it('ignores a prefer value that is not a provider', async () => {
    let asked: string | undefined = 'unset'
    livenessHost.route = (prefer) => { asked = prefer; return { provider: 'claude', reason: 'ok' } }
    await call('/api/providers', { prefer: 'gpt' })
    expect(asked).toBeUndefined()
  })
})
