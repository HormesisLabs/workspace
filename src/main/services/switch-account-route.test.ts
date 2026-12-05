import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'

/**
 * The REAL `/api/agents/switch-account` routes (transpiled from api-server.ts,
 * same harness as agents-routes.test.ts) over stubs: every caller of this
 * route is an agent — its pane when the header resolves, unknown otherwise —
 * never the human (only the renderer's IPC is). Review M1 / M1b (founder.148
 * move-when-idle). 652 (card 47ecd39f, PM ruling): `now` and `idle` both go to
 * `requestAgentMove` with the caller and whether its pane token proved it; the
 * host decides card or no card (move-own-agent.652.test.ts).
 */

function mountRoutes() {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/switch-account'")
  const end = source.indexOf('  /** The account a claude pane spawned by this request runs on. */', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  const handlers: Record<string, (req: unknown, res: unknown) => unknown> = {}
  const calls: Array<{ fn: string; args: unknown }> = []
  const pending = new Map<string, { requestedBy: 'human' | 'agent' }>()
  const host = {
    requestAgentMove: async (input: unknown) => { calls.push({ fn: 'request', args: input }); return { ok: true, queued: true, paneId: 'p', pending: { status: 'awaiting-confirm' }, notice: '' } },
    cancelPendingMove: (paneId: string) => { calls.push({ fn: 'cancel', args: paneId }); return { ok: true, paneId } },
    moveWhenIdle: () => ({ get: (paneId: string) => pending.get(paneId) ?? null, list: () => [] }),
  }
  const bindings = {
    app: { post: (path: string, _auth: unknown, handler: (req: unknown, res: unknown) => unknown) => { handlers[`POST ${path}`] = handler }, get: (path: string, _auth: unknown, handler: (req: unknown, res: unknown) => unknown) => { handlers[`GET ${path}`] = handler } },
    requireAuth: () => {},
    resolveAgentPane: (req: { agentPane?: string }) => (req.agentPane ? { tabId: 't', paneId: req.agentPane } : null),
    // 652: a pane token names a PTY session; the leaf of that session is the pane it proves.
    tabStore: { findPaneBySessionId: () => null, findLeafBySession: (sid: string) => (sid.startsWith('pty-') ? { tabId: 't', paneId: sid.slice(4) } : null) },
    // The route imports the hosts lazily; the transpiled `import()` resolves through this.
    __import: (mod: string) => (mod.endsWith('move-when-idle-host') ? host
      : mod.endsWith('pane-token') ? { sessionForPaneToken: (t: unknown) => (typeof t === 'string' && t.startsWith('tok-') ? `pty-${t.slice(4)}` : null) }
      : { moveAgentToAccount: async (input: unknown) => { calls.push({ fn: 'move', args: input }); return { ok: false, error: 'stub' } } }),
  }
  const patched = script.replace(/await import\(([^)]+)\)/g, 'await __import($1)')
  new Function(...Object.keys(bindings), patched)(...Object.values(bindings))
  const call = async (key: string, req: Record<string, unknown>) => {
    let out: unknown, status = 200
    const res = { json: (b: unknown) => { out = b }, status: (s: number) => { status = s; return res } }
    const headers = (req.headers ?? {}) as Record<string, string>
    await handlers[key]({ ...req, header: (name: string) => headers[name] }, res)
    return { status, out }
  }
  return { call, calls, pending }
}

describe('/api/agents/switch-account', () => {
  it('when:idle from an AGENT caller goes to the host as that agent; with NO pane header it is still an agent (unknown), never the human (M1b, fail closed)', async () => {
    const { call, calls } = mountRoutes()
    const agent = await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2', when: 'idle' }, agentPane: 'p-orch' })
    expect(agent.out).toMatchObject({ ok: true, queued: true, pending: { status: 'awaiting-confirm' } })
    expect(calls[0]).toMatchObject({ fn: 'request', args: { paneId: 'p1', account: 'MAX2', when: 'idle', caller: { paneId: 'p-orch', proven: false } } })
    // curl with the API key, or a Codex MCP whose env dropped HORMESIS_PANE_ID: no resolvable pane.
    const unknown = await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2', when: 'idle', timeoutHours: 2 } })
    expect(unknown.out).toMatchObject({ pending: { status: 'awaiting-confirm' } })
    expect(calls[1]).toMatchObject({ fn: 'request', args: { caller: { paneId: null, proven: false }, timeoutHours: 2 } })
    expect(calls.every((c) => (c.args as { caller?: unknown }).caller !== null)).toBe(true)
  })

  it('forwards model-only changes and refuses queued models rather than dropping them', async () => {
    const { call, calls } = mountRoutes()
    await call('POST /api/agents/switch-account', { body: { paneId: 'p1', model: 'claude-fable-5-1' } })
    expect(calls[0]).toMatchObject({ fn: 'request', args: { paneId: 'p1', model: 'claude-fable-5-1' } })
    const queued = await call('POST /api/agents/switch-account', { body: { paneId: 'p1', model: 'claude-fable-5-1', when: 'idle' } })
    expect(queued.status).toBe(400)
    expect(calls).toHaveLength(1)
  })

  it('652: without when:idle the move follows the same rule: the host gets the caller, proven only by ITS OWN pane token', async () => {
    const { call, calls } = mountRoutes()
    // The lead's own token: proven.
    await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2' }, agentPane: 'p-orch', headers: { 'x-hormesis-pane-token': 'tok-p-orch' } })
    expect(calls[0]).toMatchObject({ fn: 'request', args: { paneId: 'p1', account: 'MAX2', caller: { paneId: 'p-orch', proven: true } } })
    expect((calls[0].args as { when?: unknown }).when).toBeUndefined()
    // Spoof: a worker sends the lead's pane in the header with its OWN token, or no token at all: not proven.
    await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2' }, agentPane: 'p-orch', headers: { 'x-hormesis-pane-token': 'tok-p-worker' } })
    expect(calls[1]).toMatchObject({ fn: 'request', args: { caller: { paneId: 'p-orch', proven: false } } })
    await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2' }, agentPane: 'p-orch', headers: { 'x-hormesis-pane-token': 'forged' } })
    expect(calls[2]).toMatchObject({ fn: 'request', args: { caller: { paneId: 'p-orch', proven: false } } })
    // A valid token with no pane header: still no proven caller (the header names whom it proves).
    await call('POST /api/agents/switch-account', { body: { paneId: 'p1', account: 'MAX2' }, headers: { 'x-hormesis-pane-token': 'tok-p-orch' } })
    expect(calls[3]).toMatchObject({ fn: 'request', args: { caller: { paneId: null, proven: false } } })
    expect(calls.some((c) => c.fn === 'move')).toBe(false)
  })

  it("cancel: any API caller — with or without a pane — may withdraw an agent's request but never a human's queued move", async () => {
    const { call, calls, pending } = mountRoutes()
    pending.set('p1', { requestedBy: 'human' })
    expect((await call('POST /api/agents/switch-account/cancel', { body: { paneId: 'p1' }, agentPane: 'p-orch' })).status).toBe(403)
    expect((await call('POST /api/agents/switch-account/cancel', { body: { paneId: 'p1' } })).status).toBe(403)
    expect(calls.filter((c) => c.fn === 'cancel')).toEqual([])
    pending.set('p1', { requestedBy: 'agent' })
    expect((await call('POST /api/agents/switch-account/cancel', { body: { paneId: 'p1' }, agentPane: 'p-orch' })).out).toEqual({ ok: true, paneId: 'p1' })
    expect((await call('POST /api/agents/switch-account/cancel', { body: { paneId: 'p1' } })).out).toEqual({ ok: true, paneId: 'p1' })
    expect((await call('POST /api/agents/switch-account/cancel', { body: {} })).status).toBe(400)
  })
})
