import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import * as agentTarget from './agent-target'
import type { TargetPane } from './agent-target'
import { AgentLivenessHost, type LivenessHostPorts } from './agent-liveness-host'
import { exitedOnEvidence } from './agent-exit-evidence'

/**
 * 241: queueInput to a pane whose agent has EXITED answered "agent never became ready" after a 60 s wait. The REAL
 * queue-input callback (the 222/239 harness): the route asks pty-manager's agentExited() (the liveness sweep's
 * verdict) before recording or typing, and an exit DURING the wait (AgentExitedError) gets the same answer.
 */

const pane = (over: Partial<TargetPane>): TargetPane => ({
  sessionId: 'pty-a', paneId: 'pane-a', claudeSessionId: 'conv-a', codexSessionId: null, kind: 'claude',
  displayName: 'Ada F.', title: 'Ada F.', tabTitle: 'Ada', group: 'Backend', domainId: 'hw', ...over,
})
const PANES = [pane({}), pane({ sessionId: 'pty-x', paneId: 'pane-x', claudeSessionId: 'conv-x', displayName: 'Jonas A.', title: 'Jonas A.' }),
  pane({ sessionId: 'pty-cx', paneId: 'pane-cx', claudeSessionId: null, codexSessionId: 'cx-1', kind: 'codex', displayName: 'Cody', title: 'Cody' })]
const LIVE = ['pty-a', 'pty-x', 'pty-cx']
const EXITED = new Set(['pty-x'])
class AgentExitedError extends Error {}
class AgentNotReadyError extends Error {}

function mount(opts: { exitDuringWait?: boolean; exitedNow?: (id: string) => Promise<boolean> } = {}) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const end = source.indexOf("app.get('/api/agents/interactions'", start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let route!: (req: unknown, res: unknown) => Promise<void>
  const begin = vi.fn(async () => ({ id: 'ix-1' }))
  const queueInput = vi.fn((_id: string, _text: string, _meta: unknown) => ({
    itemId: 'i', decided: Promise.resolve({ parked: false }),
    delivery: opts.exitDuringWait ? Promise.reject(new AgentExitedError('agent has exited — nothing was typed')) : Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }),
  }))
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: { listActiveAgentPanes: () => PANES, listArchivedAgentPanes: () => [], wakeArchivedSession: () => null, get: () => ({}) },
    interactions: () => ({ begin, finish: vi.fn(async () => {}) }),
    callerSession: () => 'pty-a',
    ptyManager: {
      queueInput, getAssignedClaudeSessionId: () => null,
      getSession: (id: string) => (LIVE.includes(id) ? {} : undefined),
      agentExitedNow: opts.exitedNow ?? (async (id: string) => !opts.exitDuringWait && EXITED.has(id)),
    },
    transcriptTargetForPane: () => null,
    watchAgentTranscript: vi.fn(), sanitizePasteBody: (s: string) => s, queueInputOutcome, parkedResponse, hookSender,
    AgentNotReadyError, AgentExitedError, pushToast: vi.fn(),
    ...agentTarget,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => {
    const res = { statusCode: 0, body: undefined as any, writableEnded: false,
      status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
    await route({ body, headers: {} }, res)
    return res
  }
  return { call, queueInput, begin }
}

const SAYS = "Jonas A.'s agent has exited; nothing was typed. Restart it (open its pane) or pick another agent."

describe('241: queueInput to an exited agent', () => {
  it.each([['its session id', 'pty-x'], ['its pane id', 'pane-x']])('by %s → 409 agent-exited at once, in plain words; nothing recorded or typed', async (_l, id) => {
    const m = mount()
    const res = await m.call({ sessionId: id, prompt: 'status?' })
    expect(res.statusCode).toBe(409)
    expect(res.body).toMatchObject({ code: 'agent-exited', error: SAYS, paneId: 'pane-x', sessionId: 'pty-x', retry: false })
    expect(res.body.error).not.toMatch(/never became ready/)
    expect(m.queueInput).not.toHaveBeenCalled()
    expect(m.begin).not.toHaveBeenCalled()
  })

  it('an agent that exits while the brief waits: the same 409, not a 504 "never became ready"', async () => {
    const m = mount({ exitDuringWait: true })
    const res = await m.call({ sessionId: 'pty-x', prompt: 'status?' })
    expect(res.statusCode).toBe(409)
    expect(res.body).toMatchObject({ code: 'agent-exited', error: SAYS })
  })

  it('a live agent is untouched by the check', async () => {
    const m = mount()
    await m.call({ sessionId: 'pane-a', prompt: 'hi' })
    expect(m.queueInput.mock.calls.map(c => c[0])).toEqual(['pty-a'])
  })
})

describe('241: every queueInput refusal carries its own code (consistent with 239)', () => {
  it('unknown id → 404 unknown-target; resolved pane with no terminal → 503 no-terminal', async () => {
    const m = mount()
    expect((await m.call({ sessionId: 'nope', prompt: 'x' })).body).toMatchObject({ code: 'unknown-target' })
    LIVE.splice(LIVE.indexOf('pty-a'), 1)
    try {
      const res = await m.call({ sessionId: 'pane-a', prompt: 'x' })
      expect(res.statusCode).toBe(503)
      expect(res.body).toMatchObject({ code: 'no-terminal', retry: true })
    } finally { LIVE.push('pty-a') }
  })
})

it('241: the MCP description says an exited agent is refused at once with agent-exited (no "parks" claim)', () => {
  const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
  const start = server.indexOf("name: 'workspace.agents.queueInput'")
  const desc = server.slice(start, server.indexOf('inputSchema', start))
  expect(desc).toMatch(/has EXITED[^.]*409 `agent-exited`/)
  expect(desc).not.toMatch(/has EXITED \(pane dropped back to a shell\): the text parks/)
})

/**
 * Verifier F's probe (241 r1 FAIL), folded in: the REAL AgentLivenessHost, the verdict wired as agent-liveness-wiring
 * wires it (with its observedAt), and pty-manager's decision (exitedOnEvidence) with a fresh process walk. An agent
 * restarted in the SAME PTY before the next sweep must be briefed, not refused.
 */
describe('241 r2: a stale "exited" verdict never refuses a live agent (verifier F probe)', () => {
  const panesFor = PANES
  function liveness(alive: Record<string, boolean>) {
    const ports: LivenessHostPorts = {
      panes: () => panesFor.map(p => ({ sessionId: p.sessionId, paneId: p.paneId, kind: p.kind, claudeSessionId: null, codexSessionId: null, cwd: '/w', displayName: p.displayName })),
      ptyFacts: async (id) => ({ kind: panesFor.find(p => p.sessionId === id)!.kind, startedAt: Date.now() - 3_600_000, lastAgentOutputAt: 0, deferred: false, agentProcessAlive: alive[id] ?? true }),
      conversationPath: async () => '/t.jsonl', scrollbackTail: async () => '', interactions: async () => [],
      markAcknowledgement: vi.fn(async () => {}), tellAgent: vi.fn(async () => {}), notify: vi.fn(), now: () => Date.now(),
    }
    const host = new AgentLivenessHost(ports)
    const verdict = (id: string) => { const v = host.livenessOf(id); return v?.liveness === 'exited' ? (v.observedAt ?? true) : false }
    // pty-manager.agentExitedNow's decision, with the fresh walk answering from the same truth as the sweep.
    const exitedNow = (id: string) => exitedOnEvidence({ verdict: verdict(id), lastAgentOutputAt: 0 }, async () => alive[id] ?? true)
    return { host, exitedNow }
  }

  it.each([['Claude', 'pty-x', 'pty-x'], ['Codex', 'pty-cx', 'pane-cx']])('%s restarted in the same PTY, no sweep since: the brief is TYPED (was 409 in r1)', async (_k, sid, addressed) => {
    const alive: Record<string, boolean> = { [sid]: false }
    const L = liveness(alive)
    await L.host.sweep()
    expect(L.host.livenessOf(sid)?.liveness).toBe('exited')
    alive[sid] = true // `claude --resume` / `codex` typed at the shell prompt it dropped to
    const m = mount({ exitedNow: L.exitedNow })
    const res = await m.call({ sessionId: addressed, prompt: 'the brief' })
    expect(res.statusCode).not.toBe(409)
    expect(m.queueInput.mock.calls.map(c => c[0])).toEqual([sid])
  })

  it('really exited (the walk agrees with the sweep): 409 agent-exited, nothing recorded or typed', async () => {
    const L = liveness({ 'pty-x': false })
    await L.host.sweep()
    const m = mount({ exitedNow: L.exitedNow })
    const res = await m.call({ sessionId: 'pty-x', prompt: 'x' })
    expect(res.statusCode).toBe(409)
    expect(res.body).toMatchObject({ code: 'agent-exited', error: SAYS })
    expect(m.queueInput).not.toHaveBeenCalled()
  })

  it('never swept (no verdict): never refused', async () => {
    const L = liveness({ 'pty-x': false })
    const m = mount({ exitedNow: L.exitedNow })
    await m.call({ sessionId: 'pty-x', prompt: 'x' })
    expect(m.queueInput).toHaveBeenCalledTimes(1)
  })
})

describe('exitedOnEvidence (241 r2)', () => {
  const walkNone = async () => false, walkAgent = async () => true
  it('exited only when the verdict stands AND the fresh walk finds no agent', async () => {
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 500 }, walkNone)).toBe(true)
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 500 }, walkAgent)).toBe(false)
  })
  it('newer agent evidence outranks the verdict: output, a foreground re-take, owning the foreground now', async () => {
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 1001 }, walkNone)).toBe(false)
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 0, agentFgFirstOwnedAt: 1200 }, walkNone)).toBe(false)
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 0, agentFgOwned: true }, walkNone)).toBe(false)
  })
  it('doubt never refuses: no verdict, or a walk that throws', async () => {
    for (const verdict of [null, undefined, false]) expect(await exitedOnEvidence({ verdict, lastAgentOutputAt: 0 }, walkNone)).toBe(false)
    expect(await exitedOnEvidence({ verdict: 1000, lastAgentOutputAt: 0 }, async () => { throw new Error('ps failed') })).toBe(false)
  })
  it('a verdict with no time (true) still needs the walk to agree', async () => {
    expect(await exitedOnEvidence({ verdict: true, lastAgentOutputAt: 99_999 }, walkNone)).toBe(true)
    expect(await exitedOnEvidence({ verdict: true, lastAgentOutputAt: 0 }, walkAgent)).toBe(false)
  })
})
