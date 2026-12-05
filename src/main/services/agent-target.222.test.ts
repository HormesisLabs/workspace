import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import { findAgents, resolveAgentTarget, unknownTargetError, type TargetPane } from './agent-target'

/**
 * 222: "queueInput by paneId/claudeSessionId → no PTY session" — only the PTY id
 * worked, and the only way to learn it was agents.list (~600 KB). The REAL
 * queue-input callback (same harness as queue-input-draft-route.test.ts).
 */

const pane = (over: Partial<TargetPane>): TargetPane => ({
  sessionId: 'pty-9', paneId: 'pane-9', claudeSessionId: 'conv-9', codexSessionId: null, kind: 'claude',
  displayName: 'BirdBite BigLead', title: 'BirdBite BigLead', tabTitle: 'BigLead', group: 'Lead', domainId: 'birdbite', ...over,
})
const PANES = [
  pane({}),
  pane({ sessionId: 'pty-3', paneId: 'pane-3', claudeSessionId: 'conv-3', displayName: 'Jules D.', title: '◐ v41 release integration', tabTitle: 'Jules', group: 'Testing' }),
  pane({ sessionId: 'pty-old', paneId: 'pane-old', claudeSessionId: 'conv-9', displayName: 'BirdBite BigLead (old)', archived: true }),
]

function mount(live?: string[]) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/agents/queue-input'")
  const end = source.indexOf("app.get('/api/agents/interactions'", start)
  expect(start).toBeGreaterThan(0)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  let route!: (req: unknown, res: unknown) => Promise<void>
  const queueInput = vi.fn((_id: string, _text: string, _meta: unknown) => ({ itemId: 'i', decided: Promise.resolve({ parked: true, reason: 'typing', waiting: 1 }), delivery: new Promise(() => {}) }))
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: { listActiveAgentPanes: () => PANES.filter(p => !p.archived), listArchivedAgentPanes: () => PANES.filter(p => p.archived), get: () => ({}) },
    interactions: () => ({ begin: vi.fn(async () => ({ id: 'ix-1' })), finish: vi.fn(async () => {}) }),
    callerSession: () => 'pty-3',
    ptyManager: { queueInput, getAssignedClaudeSessionId: () => null, ...(live ? { getSession: (id: string) => live.includes(id) ? {} : undefined } : {}) },
    transcriptTargetForPane: () => null,
    watchAgentTranscript: vi.fn(), sanitizePasteBody: (s: string) => s, queueInputOutcome, parkedResponse, hookSender,
    AgentNotReadyError: class extends Error {}, pushToast: vi.fn(),
    resolveAgentTarget, unknownTargetError,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => {
    const res = { statusCode: 0, body: undefined as any, writableEnded: false,
      status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
    await route({ body, headers: {} }, res)
    return res
  }
  return { call, queueInput }
}

describe('queueInput addresses a pane by any of its ids (222)', () => {
  it.each([
    ['paneId field', { paneId: 'pane-9' }],
    ['paneId passed as sessionId', { sessionId: 'pane-9' }],
    ['Claude conversation id', { claudeSessionId: 'conv-9' }],
    ['Claude conversation id passed as sessionId', { sessionId: 'conv-9' }],
    ['the PTY id itself', { sessionId: 'pty-9' }],
  ])('%s → the live PTY', async (_label, target) => {
    const m = mount()
    await m.call({ ...target, prompt: 'approve?' })
    expect(m.queueInput).toHaveBeenCalledTimes(1)
    expect(m.queueInput.mock.calls[0][0]).toBe('pty-9')
  })

  it('an id no pane has is a 404 naming agents.find, not a silent "no PTY session"', async () => {
    const m = mount()
    const res = await m.call({ paneId: 'nope', prompt: 'x' })
    expect(res.statusCode).toBe(404)
    expect(res.body.error).toContain('workspace.agents.find')
    expect(m.queueInput).not.toHaveBeenCalled()
  })
})

describe('agents.find (222)', () => {
  it('by title: compact rows, live first', () => {
    const out = findAgents(PANES, { title: 'bigLEAD' })
    expect(out.matched).toBe(2)
    expect(out.agents.map(a => a.sessionId)).toEqual(['pty-9', 'pty-old'])
    expect(Object.keys(out.agents[0]).sort()).toEqual(['archived', 'group', 'kind', 'name', 'paneId', 'projectId', 'sessionId', 'title'])
  })
  it('by any exact id', () => {
    expect(findAgents(PANES, { id: 'conv-3' }).agents.map(a => a.name)).toEqual(['Jules D.'])
    expect(findAgents(PANES, { paneId: 'pane-3' }).agents.map(a => a.sessionId)).toEqual(['pty-3'])
    expect(findAgents(PANES, { paneId: 'pane' }).matched).toBe(0) // never a prefix: it could name two panes
  })
  it('no query finds nothing (it is not agents.list)', () => {
    expect(findAgents(PANES, {}).matched).toBe(0)
  })
  it('caps the reply', () => {
    const many = Array.from({ length: 40 }, (_, i) => pane({ sessionId: `s${i}`, paneId: `p${i}` }))
    const out = findAgents(many, { title: 'lead' })
    expect(out.matched).toBe(40)
    expect(out.agents).toHaveLength(10)
  })
  it('resolveAgentTarget prefers the live pane over an archived one holding the same conversation', () => {
    expect(resolveAgentTarget('conv-9', PANES)).toMatchObject({ sessionId: 'pty-9', via: 'claudeSessionId' })
  })
})

describe('222 r2 F2: through the MCP tool (every id arrives as sessionId), an unknown id is a 404 the caller sees', () => {
  it('{sessionId: "nope-session"}: 404 naming agents.find; nothing recorded, nothing typed', async () => {
    const m = mount(['pty-9', 'pty-3'])
    const res = await m.call({ sessionId: 'nope-session', prompt: 'x' })
    expect(res.statusCode).toBe(404)
    expect(res.body.error).toContain('workspace.agents.find')
    expect(m.queueInput).not.toHaveBeenCalled()
  })
  it('a live PTY no agent row lists (a shell pane) is still typed into', async () => {
    const m = mount(['pty-9', 'shell-pty'])
    await m.call({ sessionId: 'shell-pty', prompt: 'ls' })
    expect(m.queueInput).toHaveBeenCalledTimes(1)
    expect(m.queueInput.mock.calls[0][0]).toBe('shell-pty')
  })
})
