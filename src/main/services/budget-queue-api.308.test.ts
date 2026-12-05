import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import * as agentTarget from './agent-target'
import type { TargetPane } from './agent-target'
import * as visible from '../../shared/agent-visible-status'
import { spawnTargetFor } from './worktree-project'

/**
 * 308: the API half. openClaudePane at a full budget says so (queued:true + the reason) instead of handing back a pane
 * that sits in "starting"; 571: queueInput to a pane the budget holds parks the message for its start, never a 60 s
 * wait ending in 504 "agent never became ready". The REAL route callbacks, sliced from api-server.ts
 * (the 222/239/241 harness).
 */
const slice = (from: string, to: string) => {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
}
const response = () => ({ statusCode: 200, body: undefined as any, writableEnded: false,
  status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } })
const HOLD = { live: 60, budget: 60, tier: 'spawn' as const, position: 1 }

const pane = (over: Partial<TargetPane>): TargetPane => ({
  sessionId: 'pty-a', paneId: 'pane-a', claudeSessionId: 'conv-a', codexSessionId: null, kind: 'claude',
  displayName: 'Ada F.', title: 'Ada F.', tabTitle: 'Ada', group: 'Backend', domainId: 'hw', ...over,
})
const PANES = [pane({}), pane({ sessionId: 'pty-q', paneId: 'pane-q', claudeSessionId: null, displayName: 'Quill R.', title: 'Quill R.' })]
class AgentExitedError extends Error {}
class AgentNotReadyError extends Error {}
class AgentQueuedError extends AgentNotReadyError {}

function mountQueueInput(opts: { held?: (id: string) => typeof HOLD | null; failWith?: Error; decided?: { parked: boolean; reason?: string; waiting?: number } } = {}) {
  let route!: (req: unknown, res: unknown) => Promise<void>
  const begin = vi.fn(async () => ({ id: 'ix-1' }))
  const finish = vi.fn(async () => {})
  const queueInput = vi.fn(() => ({
    itemId: 'i', decided: Promise.resolve(opts.decided ?? { parked: false }),
    delivery: opts.failWith ? Promise.reject(opts.failWith) : opts.decided?.parked ? new Promise(() => {}) : Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }),
  }))
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    tabStore: { listActiveAgentPanes: () => PANES, listArchivedAgentPanes: () => [], wakeArchivedSession: () => null, get: () => ({}) },
    interactions: () => ({ begin, finish }),
    callerSession: () => 'pty-a',
    ptyManager: {
      queueInput, getAssignedClaudeSessionId: () => null, getSession: () => ({}), agentExitedNow: async () => false,
      budgetHold: opts.held ?? ((id: string) => (id === 'pty-q' ? HOLD : null)),
    },
    transcriptTargetForPane: () => null,
    watchAgentTranscript: vi.fn(), sanitizePasteBody: (s: string) => s, queueInputOutcome, parkedResponse, hookSender,
    AgentNotReadyError, AgentExitedError, AgentQueuedError, pushToast: vi.fn(), budgetQueuedText: visible.budgetQueuedText,
    ...agentTarget,
  }
  new Function(...Object.keys(bindings), slice("app.post('/api/agents/queue-input'", "app.get('/api/agents/interactions'"))(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => { const res = response(); await route({ body, headers: {}, header: () => undefined }, res); return res }
  return { call, queueInput, begin, finish }
}

describe('308: queueInput to a queued pane', () => {
  // 571: it used to answer 503 and leave the sender to poll and resend. The message now parks and goes at start.
  it.each([['its session id', 'pty-q'], ['its pane id', 'pane-q']])('by %s → 202 parked, queued for a slot, recorded and left to the inbox', async (_l, id) => {
    const m = mountQueueInput({ decided: { parked: true, reason: 'queued for a slot', waiting: 1 } })
    const res = await m.call({ sessionId: id, prompt: 'your brief' })
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ parked: true, willDeliver: true, reason: 'queued for a slot', typed: false })
    expect(res.body.code).toBeUndefined()
    expect(m.queueInput).toHaveBeenCalledTimes(1)
    expect(m.begin).toHaveBeenCalledTimes(1)
  })

  it('a live, unheld agent is untouched', async () => {
    const m = mountQueueInput()
    const res = await m.call({ sessionId: 'pane-a', prompt: 'hi' })
    expect(m.queueInput.mock.calls.map((c: unknown[]) => c[0])).toEqual(['pty-a'])
    expect(res.statusCode).toBe(200)
  })
})

function mountPanes(hold: typeof HOLD | null) {
  const afterQueuedSpawn = vi.fn(async () => ({ briefParked: true }))
  let route!: (req: unknown, res: unknown) => Promise<void>
  const create = vi.fn((_o: Record<string, unknown>) => 'pty-new')
  const bindings = {
    // 383: the route resolves a worktree caller's project and cwd; no worktree here, so nothing changes.
    spawnTargetFor, ownerForCwd: () => null,
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    fleetRequestError: () => null, FEATURES: { fleet: false },
    resolveSpawnLead: () => ({ lead: false, group: undefined, agentRole: undefined, source: undefined }),
    requestedResume: () => null, canonicalResumeRequest: () => ({}), ResumeConflict: class extends Error {},
    getDb: () => ({}), domains: {}, eq: () => null,
    spawnAccountFor: () => ({ ok: true, id: 'acct' }),
    hostGovernor: () => ({ admit: () => ({ ok: true }) }),
    ptyManager: { create, kill: vi.fn(), budgetHold: () => hold },
    logger: { error: vi.fn(), info: vi.fn() },
    callerSession: () => null,
    tabStore: { findPaneBySessionId: () => undefined, addTab: () => ({ id: 'tab-new', activePaneId: 'pane-new' }), findPaneById: () => undefined, setTabGroup: vi.fn() },
    firstBriefs: { arm: vi.fn() }, roleForSpawn: () => null,
    budgetQueuedText: visible.budgetQueuedText,
    afterQueuedSpawn,
  }
  new Function(...Object.keys(bindings), slice("app.post('/api/panes'", "app.post('/api/fleet/"))(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => { const res = response(); await route({ body, headers: {}, header: () => undefined }, res); return res }
  return { call, create, afterQueuedSpawn }
}

describe('571: openClaudePane({ brief }) at a full budget', () => {
  it('the brief is handed on with no lane and no worker tree (the shared checkout that lost it on 5 Nov)', async () => {
    const m = mountPanes(HOLD)
    const res = await m.call({ kind: 'claude', cwd: '/tmp/x', title: 'Norah Z. (2)', brief: '/tmp/x/BRIEF.md' })
    expect(m.afterQueuedSpawn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'pty-new', title: 'Norah Z. (2)', brief: '/tmp/x/BRIEF.md', laneId: null }))
    expect(res.body).toMatchObject({ queued: true, briefParked: true })
  })

  it('a pane that starts at once keeps its old contract: the spawner sends the first brief', async () => {
    const m = mountPanes(null)
    const res = await m.call({ kind: 'claude', cwd: '/tmp/x', brief: '/tmp/x/BRIEF.md' })
    expect(m.afterQueuedSpawn).not.toHaveBeenCalled()
    expect(res.body.briefParked).toBeUndefined()
  })
})

describe('308: openClaudePane at a full budget', () => {
  it('creates the agent as an explicit spawn (foreground demand)', async () => {
    const m = mountPanes(null)
    await m.call({ kind: 'claude', cwd: '/tmp/x' })
    await m.call({ kind: 'codex', cwd: '/tmp/x' })
    await m.call({ kind: 'shell', cwd: '/tmp/x' })
    expect(m.create.mock.calls.map(c => c[0].demand)).toEqual(['spawn', 'spawn', undefined])
  })

  it('returns queued:true with the reason, and state queued', async () => {
    const res = await mountPanes(HOLD).call({ kind: 'claude', cwd: '/tmp/x' })
    expect(res.body).toMatchObject({ ok: true, sessionId: 'pty-new', queued: true, state: 'queued',
      queuedReason: 'live-agent budget full (60 of 60): it starts by itself when a slot frees', budget: { live: 60, budget: 60 } })
  })

  it('a pane that starts at once says queued:false', async () => {
    const res = await mountPanes(null).call({ kind: 'claude', cwd: '/tmp/x' })
    expect(res.body).toMatchObject({ ok: true, queued: false })
    expect(res.body.queuedReason).toBeUndefined()
  })
})

it('308: the MCP descriptions say so (openClaudePane queued:true, queueInput queued for a slot, agents.list state queued)', () => {
  const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
  const desc = (name: string) => { const s = server.indexOf(`name: '${name}'`); return server.slice(s, server.indexOf('inputSchema', s)) }
  expect(desc('workspace.openClaudePane')).toMatch(/queued: ?true/)
  expect(desc('workspace.agents.queueInput')).toMatch(/queued for a slot/)
  expect(desc('workspace.agents.list')).toMatch(/\| queued \|/)
})
