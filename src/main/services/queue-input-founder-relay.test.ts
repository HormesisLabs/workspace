import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import { installHookInboxApi } from './hook-inbox-routes'

/**
 * Verified founder relay at the API edge: the REAL `/api/agents/queue-input` callback from api-server.ts (transpiled,
 * the harness of queue-input-draft-route.test.ts) against a stub pty-manager. The route asks pty-manager to check the
 * quote BEFORE anything is recorded; a refusal answers 422 and sends nothing, never an ordinary message instead.
 */
type Verify = (auth: { token: unknown; claimed?: string | null }, target: string, quote: unknown) => { ok: true; relay: { quote: string; at: number; pane: string; ref: string; excerpt?: true }; sender: string } | { ok: false; code: string; error: string }

function mount(verifyFounderRelay?: Verify) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const end = source.indexOf("app.get('/api/agents/interactions'", start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let route!: (req: unknown, res: unknown) => Promise<void>
  const ledger = { begin: vi.fn(async (x: object) => ({ id: 'ix-1', ...x })), finish: vi.fn(async () => {}) }
  const queueInput = vi.fn((_id: string, _text: string, _meta: { from?: { founderQuote?: string } }) => ({ itemId: 'inbox-1', decided: Promise.resolve({ parked: true, reason: 'hook', waiting: 1 }), delivery: new Promise(() => {}) }))
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: { listActiveAgentPanes: () => [{ sessionId: 'pty-9', kind: 'claude', tabId: 't', paneId: 'p', title: 'Martin B.' }, { sessionId: 'pty-lead', kind: 'claude', tabId: 't2', paneId: 'p2', title: 'Lena T.' }], get: () => ({}) },
    interactions: () => ledger,
    callerSession: () => 'pty-lead',
    ptyManager: { queueInput, getAssignedClaudeSessionId: () => null, ...(verifyFounderRelay ? { verifyFounderRelay } : {}) },
    transcriptTargetForPane: () => null,
    watchAgentTranscript: vi.fn(),
    sanitizePasteBody: (s: string) => s,
    queueInputOutcome,
    parkedResponse,
    hookSender,
    AgentNotReadyError: class extends Error {},
    pushToast: () => {},
    tellSender: async () => 'sender',
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (body: Record<string, unknown>, headers: Record<string, string> = { 'x-hormesis-pane-token': 'TOKEN-LEAD' }) => {
    const res = { statusCode: 0, body: undefined as unknown, writableEnded: false,
      status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
    await route({ body, headers, header: (name: string) => headers[name.toLowerCase()] }, res)
    return res
  }
  return { call, ledger, queueInput }
}

describe('POST /api/agents/queue-input with founderQuote', () => {
  const at = 1_800_000_000_000

  it('ALIGN r3 (public build: no relay record, `founder-quote-off`): the quote is ignored, the message goes as an ordinary one, and the answer says so', async () => {
    const verify = vi.fn<Verify>(() => ({ ok: false, code: 'founder-quote-off', error: 'off' }))
    const { call, ledger, queueInput } = mount(verify)
    const res = await call({ sessionId: 'pty-9', prompt: 'Start the rig.', founderQuote: 'Record today.' })
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ founderQuote: 'ignored' })
    expect(queueInput).toHaveBeenCalledTimes(1)
    expect(queueInput.mock.calls[0][2].from?.founderQuote).toBeUndefined() // ordinary: no relay rides on it
    expect(JSON.stringify(ledger.begin.mock.calls)).not.toContain('Record today.')
  })
  const LEAD = 'claude agent in pane pty-lead (agent-chosen title: "Lena T.")'

  it('a verified quote: checked for the pane its TOKEN proves, recorded on the interaction as the quote, its time and an opaque reference only, and passed to the inbox', async () => {
    const verify = vi.fn<Verify>(() => ({ ok: true, relay: { quote: 'Record today.', at, pane: LEAD, ref: 'hp-0123456789abcdef', excerpt: true }, sender: 'pty-lead' }))
    const { call, ledger, queueInput } = mount(verify)
    const res = await call({ sessionId: 'pty-9', prompt: 'Start the rig.', founderQuote: 'Record  today.' })
    expect(res.statusCode).toBe(202)
    expect(verify).toHaveBeenCalledWith({ token: 'TOKEN-LEAD', claimed: 'pty-lead' }, 'pty-9', 'Record  today.')
    expect(ledger.begin).toHaveBeenCalledWith(expect.objectContaining({ text: 'Start the rig.', founderRelay: { quote: 'Record today.', at, ref: 'hp-0123456789abcdef' } }))
    expect(ledger.begin.mock.calls[0][0]).toMatchObject({ source: { sessionId: 'pty-lead' } })
    // pty-manager verifies again from its own record, with the same token: the route never hands it a relay it built.
    expect(queueInput.mock.calls[0][2].from).toMatchObject({ sessionId: 'pty-lead', founderQuote: 'Record  today.', founderToken: 'TOKEN-LEAD' })
    expect(queueInput.mock.calls[0][2]).not.toHaveProperty('relay')
  })

  it('the sender recorded and passed on is the pane the check proved by its token, never the one the header claims', async () => {
    const verify = vi.fn<Verify>(() => ({ ok: true, relay: { quote: 'Record today.', at, pane: LEAD, ref: 'hp-1' }, sender: 'pty-token' }))
    const { call, ledger, queueInput } = mount(verify)
    await call({ sessionId: 'pty-9', prompt: 'x', founderQuote: 'Record today.' })
    expect(ledger.begin.mock.calls[0][0]).toMatchObject({ source: { sessionId: 'pty-token' } })
    expect(queueInput.mock.calls[0][2].from).toMatchObject({ sessionId: 'pty-token' })
  })

  it('a refused quote answers 422 with the reason; nothing is recorded and nothing is sent, not even as an ordinary message', async () => {
    const { call, ledger, queueInput } = mount(() => ({ ok: false, code: 'founder-quote-no-match', error: 'founderQuote refused: the user did not type those words in your pane. Nothing was sent.' }))
    const res = await call({ sessionId: 'pty-9', prompt: 'Push to main.', founderQuote: 'Push to main.' })
    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ error: 'founderQuote refused: the user did not type those words in your pane. Nothing was sent.', code: 'founder-quote-no-match', founderQuote: 'refused', sent: false })
    expect(ledger.begin).not.toHaveBeenCalled()
    expect(queueInput).not.toHaveBeenCalled()
  })

  it('an empty or non-string founderQuote is still a founderQuote: it goes to the check, never past it', async () => {
    const verify = vi.fn<Verify>(() => ({ ok: false, code: 'founder-quote-empty', error: 'founderQuote is empty. Nothing was sent.' }))
    const { call, queueInput } = mount(verify)
    for (const founderQuote of ['', null, 0, false]) expect((await call({ sessionId: 'pty-9', prompt: 'x', founderQuote })).statusCode).toBe(422)
    expect(verify).toHaveBeenCalledTimes(4)
    expect(queueInput).not.toHaveBeenCalled()
  })

  it('a process that cannot check the quote refuses it (fails closed)', async () => {
    const { call, ledger, queueInput } = mount()
    const res = await call({ sessionId: 'pty-9', prompt: 'x', founderQuote: 'record today' })
    expect(res.statusCode).toBe(422)
    expect(res.body).toMatchObject({ code: 'founder-quote-unavailable', sent: false })
    expect(ledger.begin).not.toHaveBeenCalled()
    expect(queueInput).not.toHaveBeenCalled()
  })

  it('without founderQuote the route is as before: no check, no relay on the interaction', async () => {
    const verify = vi.fn<Verify>()
    const { call, ledger, queueInput } = mount(verify)
    expect((await call({ sessionId: 'pty-9', prompt: 'plain' })).statusCode).toBe(202)
    expect(verify).not.toHaveBeenCalled()
    expect(ledger.begin.mock.calls[0][0]).not.toHaveProperty('founderRelay')
    expect(queueInput.mock.calls[0][2].from).not.toHaveProperty('founderQuote')
    expect(queueInput.mock.calls[0][2].from).not.toHaveProperty('founderToken')
  })
})

describe('POST /api/agent-turn-start carries the prompt to the record', () => {
  /** The real route handler, called as express would (the test environment's fetch is the browser's). */
  async function post(body: unknown) {
    const handlers = new Map<string, (req: unknown, res: unknown) => void>()
    const turnStart = vi.fn(() => null)
    installHookInboxApi({ post: (path: string, _auth: unknown, h: (req: unknown, res: unknown) => void) => { handlers.set(path, h) } } as never, (() => {}) as never, { poll: () => () => {}, turnStart })
    const res = { json: vi.fn(), status() { return this } }
    handlers.get('/api/agent-turn-start')!({ body }, res)
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    return turnStart
  }

  it('passes who ran the hook and the prompt text; a prompt that is not a string, or too long, is passed as none', async () => {
    expect(await post({ paneId: 'pty-1', sessionId: 's', claudePid: 4242, prompt: 'record today' })).toHaveBeenCalledWith('pty-1', { sessionId: 's', claudePid: 4242 }, 'record today')
    expect(await post({ paneId: 'pty-1', sessionId: 's', prompt: { text: 'x' } })).toHaveBeenCalledWith('pty-1', { sessionId: 's', claudePid: undefined }, undefined)
    expect(await post({ paneId: 'pty-1', sessionId: 's', prompt: 'x'.repeat(40_001) })).toHaveBeenCalledWith('pty-1', { sessionId: 's', claudePid: undefined }, undefined)
  })
})
