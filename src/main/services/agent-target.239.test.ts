import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import * as agentTarget from './agent-target'
import { resolveAgentTarget, type TargetPane } from './agent-target'

/**
 * 239 (QA-27): "queueInput with a pane id gives a bare HTTP 500 … no PTY session".
 * The REAL queue-input callback (same harness as agent-target.222.test.ts), with a
 * pty-manager stub that behaves like the real one: getSession answers only live
 * PTYs, and queueInput THROWS "no PTY session <id>" for anything else.
 */

const pane = (over: Partial<TargetPane>): TargetPane => ({
  sessionId: 'pty-pm', paneId: 'pane-pm', claudeSessionId: 'conv-pm', codexSessionId: null, kind: 'claude',
  displayName: 'PM', title: 'PM', tabTitle: 'PM', group: 'Lead', domainId: 'hw', ...over,
})
// pane-restoring: listed as active (tab-store keeps `restoring` leaves) but its PTY is not up yet.
// pane-rot: archived, retired by a context rotation; its successor is pane-succ.
const PANES = [
  pane({}),
  pane({ sessionId: 'pty-restoring', paneId: 'pane-restoring', claudeSessionId: 'conv-r', displayName: 'Worker', title: 'Worker' }),
  pane({ sessionId: 'pty-rot-dead', paneId: 'pane-rot', claudeSessionId: 'conv-old', displayName: 'PM (rotated)', archived: true }),
  pane({ sessionId: 'pty-succ', paneId: 'pane-succ', claudeSessionId: 'conv-new', displayName: 'PM (successor)' }),
]
const LIVE = ['pty-pm', 'pty-succ']
const ROTATED_TO: Record<string, string> = { 'pty-rot-dead': 'pty-succ' }

function mount() {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const end = source.indexOf("app.get('/api/agents/interactions'", start)
  expect(start).toBeGreaterThan(0)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let route!: (req: unknown, res: unknown) => Promise<void>
  const begin = vi.fn(async () => ({ id: 'ix-1' }))
  const queueInput = vi.fn((id: string, _text: string, _meta: unknown) => {
    if (!LIVE.includes(id)) throw new Error(`no PTY session ${id}`) // what pty-manager.queueInput does
    return { itemId: 'i', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery: new Promise(() => {}) }
  })
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: {
      listActiveAgentPanes: () => PANES.filter(p => !p.archived),
      listArchivedAgentPanes: () => PANES.filter(p => p.archived),
      // tab-store's wake: an archived pane's (dead) session → the live one; a rotated pane → its successor.
      wakeArchivedSession: (id: string) => ROTATED_TO[id] ?? null,
      get: () => ({}),
    },
    interactions: () => ({ begin, finish: vi.fn(async () => {}) }),
    callerSession: () => 'pty-pm',
    ptyManager: { queueInput, getAssignedClaudeSessionId: () => null, getSession: (id: string) => (LIVE.includes(id) ? {} : undefined) },
    transcriptTargetForPane: () => null,
    watchAgentTranscript: vi.fn(), sanitizePasteBody: (s: string) => s, queueInputOutcome, parkedResponse, hookSender,
    AgentNotReadyError: class extends Error {}, pushToast: vi.fn(),
    // Every export of agent-target the route may use (resolveAgentTarget, and any message helpers).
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

describe('239 QA-27: queueInput with a pane id', () => {
  it.each([
    ['paneId passed as sessionId (what the MCP tool sends)', { sessionId: 'pane-pm' }],
    ['paneId field', { paneId: 'pane-pm' }],
  ])('%s → typed into that pane\'s live PTY', async (_label, target) => {
    const m = mount()
    await m.call({ ...target, prompt: 'status?' })
    expect(m.queueInput.mock.calls.map(c => c[0])).toEqual(['pty-pm'])
  })

  it('a ROTATED pane\'s id reaches its successor, never the retired pane', async () => {
    const m = mount()
    await m.call({ sessionId: 'pane-rot', prompt: 'status?' })
    expect(m.queueInput.mock.calls.map(c => c[0])).toEqual(['pty-succ'])
  })

  it('a pane whose terminal is not running (restoring) is never a bare 500: it says which pane, that nothing was typed, and what to do', async () => {
    const m = mount()
    const res = await m.call({ sessionId: 'pane-restoring', prompt: 'status?' })
    expect(res.statusCode).not.toBe(500)
    expect(res.statusCode).toBe(503)
    expect(res.body.error).toContain('pane-restoring')
    expect(res.body.error).toMatch(/nothing was typed/)
    expect(res.body.error).toContain('workspace.agents.list')
    expect(res.body).toMatchObject({ paneId: 'pane-restoring', retry: true })
    expect(m.queueInput).not.toHaveBeenCalled()
    expect(m.begin).not.toHaveBeenCalled() // no ledger row for a message that went nowhere
  })

  it('an id that is neither a PTY session, a pane nor a conversation: 404 naming the expected id and where to get it', async () => {
    const m = mount()
    const res = await m.call({ sessionId: '68780288-eb58-4237-8869-099f7df9ce56', prompt: 'x' })
    expect(res.statusCode).toBe(404)
    expect(res.body.error).toContain('68780288-eb58-4237-8869-099f7df9ce56')
    expect(res.body.error).toMatch(/`sessionId`.*`paneId`/)
    expect(res.body.error).toContain('workspace.agents.list')
    expect(res.body.error).toContain('workspace.agents.find') // 222's pointer stays
    expect(m.queueInput).not.toHaveBeenCalled()
  })
})

describe('239: the MCP tool says a pane id works', () => {
  it('queueInput\'s description names paneId and the rotated → successor rule in one clause', () => {
    const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
    const start = server.indexOf("name: 'workspace.agents.queueInput'")
    const desc = server.slice(start, server.indexOf('inputSchema', start))
    expect(desc).toMatch(/[Ii]ts `paneId` also works[^.]*rotated pane[^.]*successor/)
  })
})

it('resolveAgentTarget: a pane id is exact (never a prefix)', () => {
  expect(resolveAgentTarget('pane-rot', PANES)).toMatchObject({ sessionId: 'pty-rot-dead', via: 'paneId', paneId: 'pane-rot' })
  expect(resolveAgentTarget('pane-', PANES)).toBeUndefined()
})
