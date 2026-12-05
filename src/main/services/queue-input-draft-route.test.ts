import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import { hookCaller } from './hook-inbox-routes'
import type { HookCaller } from './hook-wake'

/**
 * WS-027 at the API edge: the REAL `/api/agents/queue-input` callback from
 * api-server.ts (transpiled, same harness as agents-routes.test.ts), against a
 * stub pty-manager inbox. A parked message answers 202 at once and the ledger
 * is finished only when the message is actually delivered.
 */

function mount(handle: { itemId: string; decided: Promise<unknown>; delivery: Promise<unknown> }, caller: string | null = 'pty-lead') {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const end = source.indexOf("app.get('/api/agents/interactions'", start)
  expect(start).toBeGreaterThan(0)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let route!: (req: unknown, res: unknown) => Promise<void>
  const ledger = { begin: vi.fn(async (x: object) => ({ id: 'ix-1', ...x })), finish: vi.fn(async () => {}) }
  const metas: Array<{ source?: string; beforeDeliver?: () => Promise<void>; onUndeliverable?: (reason: string) => Promise<void> }> = []
  const queueInput = vi.fn((_id: string, _text: string, meta: (typeof metas)[number]) => {
    metas.push(meta)
    return handle
  })
  const toasts: unknown[] = []
  // 282: a delivery outcome is the sender's; `told` is what reached it, `toasts` must stay empty.
  const told: Array<{ event: string; senderSessionId?: string | null; text: string }> = []
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: { listActiveAgentPanes: () => [{ sessionId: 'pty-9', kind: 'codex', tabId: 't', paneId: 'p', title: 'Orchestrator' }, { sessionId: 'pty-lead', kind: 'claude', tabId: 't2', paneId: 'p2', title: 'the user' }], get: () => ({ group: 'Orchestrator' }) },
    interactions: () => ledger,
    callerSession: () => caller,
    ptyManager: { queueInput, getAssignedClaudeSessionId: () => null },
    transcriptTargetForPane: (pane: { kind?: string; claudeSessionId?: string | null; codexSessionId?: string | null } | undefined, fallback?: string | null) =>
      pane?.kind === 'codex' ? (pane.codexSessionId ? { codexSessionId: pane.codexSessionId } : null) : (pane?.claudeSessionId ?? fallback ?? null) ? { claudeSessionId: pane?.claudeSessionId ?? fallback } : null,
    watchAgentTranscript: vi.fn(),
    sanitizePasteBody: (s: string) => s,
    queueInputOutcome,
    parkedResponse,
    hookSender,
    AgentNotReadyError: class extends Error {},
    pushToast: (t: unknown) => toasts.push(t),
    tellSender: async (t: (typeof told)[number]) => { told.push(t); return 'sender' },
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (body: Record<string, unknown> = { sessionId: 'pty-9', prompt: 'relay' }) => {
    const res = { statusCode: 0, body: undefined as unknown, writableEnded: false,
      status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
    await route({ body, headers: {} }, res)
    return res
  }
  return { call, ledger, queueInput, toasts, metas, told }
}

describe('POST /api/agents/queue-input with a human at the pane (WS-027)', () => {
  it('r8: the hook sender is built from Workspace identity (kind + pane id, title marked agent-chosen); an external caller is "unidentified caller"', async () => {
    const delivery = new Promise(() => {})
    const agent = mount({ itemId: 'inbox-s', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery })
    await agent.call()
    expect(agent.metas[0].source).toBe('claude agent in pane pty-lead (agent-chosen title: "the user")')
    const external = mount({ itemId: 'inbox-x', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery }, null)
    await external.call()
    expect(external.metas[0].source).toBe('unidentified caller')
  })

  it('answers 202 parked at once, then finishes the ledger when the message is delivered', async () => {
    let deliver!: (r: unknown) => void
    const delivery = new Promise((r) => { deliver = r })
    const { call, ledger } = mount({ itemId: 'inbox-1', decided: Promise.resolve({ parked: true, reason: "the composer holds the human's unsent draft", waiting: 1 }), delivery })
    const res = await call()
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ ok: false, parked: true, interactionId: 'ix-1', inboxItemId: 'inbox-1', typed: false, confirmation: 'parked' })
    expect((res.body as { warning: string }).warning).toMatch(/Do not resend/)
    expect(ledger.finish).not.toHaveBeenCalled()

    deliver({ typed: true, submitted: true, method: 'bracketed-paste' })
    await vi.waitFor(() => expect(ledger.finish).toHaveBeenCalledWith('ix-1', 'delivered', undefined, 'unsupported'))
  })

  it('a waiting message that can never be delivered fails the ledger and tells its SENDER, never the human (282)', async () => {
    let fail!: (e: Error) => void
    const delivery = new Promise((_r, j) => { fail = j })
    const { call, ledger, toasts, told } = mount({ itemId: 'inbox-2', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery })
    expect((await call()).statusCode).toBe(202)
    fail(new Error('pane closed before the message could be delivered — not delivered'))
    await vi.waitFor(() => expect(ledger.finish).toHaveBeenCalledWith('ix-1', 'failed', expect.stringMatching(/pane closed/)))
    expect(toasts).toHaveLength(0)
    expect(told).toEqual([expect.objectContaining({ event: 'message-not-delivered', text: expect.stringMatching(/was not delivered \(pane closed/) })])
  })

  it('a parked message whose pane closes or whose app quits is recorded failed exactly once, with the reason (review 3)', async () => {
    let fail!: (e: Error) => void
    const delivery = new Promise((_r, j) => { fail = j })
    const { call, ledger, toasts, metas, told } = mount({ itemId: 'inbox-4', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery })
    expect((await call()).statusCode).toBe(202)
    // What pty-manager does on kill / shutdown: record first (awaited), then reject.
    await metas[0].onUndeliverable!('the app quit before this message could be delivered; resend it')
    fail(new Error('the app quit before this message could be delivered; resend it — not delivered'))
    await new Promise((r) => setTimeout(r, 10))
    expect(ledger.finish).toHaveBeenCalledTimes(1)
    expect(ledger.finish).toHaveBeenCalledWith('ix-1', 'failed', expect.stringMatching(/app quit before this message could be delivered; resend it/))
    expect(toasts).toHaveLength(0)
    expect(told).toHaveLength(1)
  })

  it('r7: a parked message handed to the agent at a hook boundary is recorded delivered with the hook receipt', async () => {
    let deliver!: (r: unknown) => void
    const delivery = new Promise((r) => { deliver = r })
    const { call, ledger } = mount({ itemId: 'inbox-h', decided: Promise.resolve({ parked: true, reason: 'someone has typed in this pane', waiting: 1 }), delivery })
    expect((await call()).statusCode).toBe(202)
    deliver({ typed: false, submitted: false, method: 'hook' })
    await vi.waitFor(() => expect(ledger.finish).toHaveBeenCalledWith('ix-1', 'delivered', undefined, 'hook'))
    expect(ledger.finish).toHaveBeenCalledTimes(1)
  })

  it('an unattended pane keeps the existing synchronous answer', async () => {
    const { call, ledger } = mount({ itemId: 'inbox-3', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) })
    const res = await call()
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, submitted: true })
    expect(ledger.finish).toHaveBeenCalledWith('ix-1', 'delivered', undefined, 'unsupported')
  })
})

describe('queueInputOutcome for human-guarded deliveries', () => {
  it('an Enter withheld because the human started typing is pending, never a resend invitation', () => {
    const o = queueInputOutcome('ix', { typed: true, submitted: false, method: 'bracketed-paste', interruptedByHuman: true }, null)
    expect(o).toMatchObject({ httpStatus: 202, interaction: 'pending' })
    expect(String(o.body.warning)).toMatch(/do not resend/)
  })

  it('inserted at the human request without sending counts as delivered to them', () => {
    const o = queueInputOutcome('ix', { typed: true, submitted: false, method: 'bracketed-paste', leftInComposer: true }, null)
    expect(o).toMatchObject({ httpStatus: 200, interaction: 'delivered', body: { confirmation: 'left-in-composer' } })
  })
})

describe('POST /api/agent-tool-done — the PostToolUse hook boundary (WS-027 r7)', () => {
  function mountToolDone(take: (paneId: string, event: string, opts: { subagent?: boolean; caller?: HookCaller }) => { additionalContext?: string; systemMessage?: string } | null) {
    const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
    const start = source.indexOf("app.post('/api/agent-tool-done'")
    const end = source.indexOf('  // ── Toast', start)
    expect(start).toBeGreaterThan(0)
    const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    let route!: (req: unknown, res: unknown) => void
    const takeInboxForHook = vi.fn(take)
    const bindings = {
      app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
      requireAuth: () => {},
      clearNativePermissionSlot: vi.fn(),
      resolvePaneQuestion: vi.fn(),
      settleCoordinatorPermission: vi.fn(),
      ptyManager: { clearAgentBlockedOnToolUse: vi.fn(), takeInboxForHook },
      hookCaller,
    }
    new Function(...Object.keys(bindings), script)(...Object.values(bindings))
    const call = (body: unknown) => {
      const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
      route({ body }, res)
      return res
    }
    return { call, takeInboxForHook }
  }

  it('replies with the waiting messages as additionalContext (277: and the human\'s systemMessage line) for the hook script to print', () => {
    const { call, takeInboxForHook } = mountToolDone(() => ({ additionalContext: 'Message from Lead: rebase', systemMessage: '✉ To this agent from Lead: rebase' }))
    expect(call({ paneId: 'pty-1', sessionId: 'S1', claudePid: 4242 }).body).toEqual({ ok: true, additionalContext: 'Message from Lead: rebase', systemMessage: '✉ To this agent from Lead: rebase' })
    // 277 r2 F1: who ran the hook goes along, so another Claude session's tool takes nothing.
    expect(takeInboxForHook).toHaveBeenCalledWith('pty-1', 'PostToolUse', { subagent: false, caller: { sessionId: 'S1', claudePid: 4242 } })
  })

  it('passes the subagent flag through and replies plainly when nothing waits', () => {
    const { call, takeInboxForHook } = mountToolDone(() => null)
    expect(call({ paneId: 'pty-1', subagent: true }).body).toEqual({ ok: true })
    expect(takeInboxForHook).toHaveBeenCalledWith('pty-1', 'PostToolUse', { subagent: true, caller: { sessionId: undefined, claudePid: undefined } })
  })
})

/**
 * Fleet continuity r3. Role addressing was added to this route referencing the
 * roster unconditionally — and this harness runs the slice with STUB bindings
 * that have no roster, so the reference threw and took out 23 tests of
 * ordinary sessionId delivery. The rule these lock in: a feature this call did
 * not ask for may never cost it its delivery.
 */
describe('role addressing degrades where the roster is not bound', () => {
  const handle = { itemId: 'inbox-r', decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'typed' }) }

  it('a plain sessionId call is untouched by role addressing being unavailable', async () => {
    const r = await mount(handle).call({ sessionId: 'pty-9', prompt: 'relay' })
    expect(r.statusCode).toBe(200)
  })

  it('a role-addressed call answers 503 and says to pass a sessionId — it never throws', async () => {
    const r = await mount(handle).call({ role: 'the reviewer', prompt: 'the ruling' })
    expect(r.statusCode).toBe(503)
    expect(r.body).toMatchObject({ error: expect.stringContaining('pass sessionId') })
  })

  it('role AND sessionId together is a 400, not a silent preference', async () => {
    const r = await mount(handle).call({ role: 'the reviewer', sessionId: 'pty-9', prompt: 'x' })
    expect(r.statusCode).toBe(400)
    expect(r.body).toMatchObject({ error: expect.stringContaining('not both') })
  })

  it('neither role nor sessionId names both in the error', async () => {
    const r = await mount(handle).call({ prompt: 'x' })
    expect(r.statusCode).toBe(400)
    expect(r.body).toMatchObject({ error: 'sessionId or role required' })
  })
})
