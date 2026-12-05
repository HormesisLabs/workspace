import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { modelRole, DEFAULT_ROLE_MODELS } from '../../shared/agent-model'
import * as visible from '../../shared/agent-visible-status'
import { spawnTargetFor } from './worktree-project'
import { setupNeedOf } from './agent-setup-need'
import { isolationBriefLine, sharedIsolation } from './worker-trees/plan'
import type { WorkerTreeOutcome } from './worker-trees/host'

/** 435 S1: the spawn route runs the worker-tree step before the PTY, so the agent's first cwd is its tree; the leaf,
 *  the reply and the first brief all carry it. The REAL route callback, sliced from api-server.ts (the 308 harness). */
const slice = (from: string, to: string) => {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf(from)
  return ts.transpileModule(source.slice(start, source.indexOf(to, start)), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
}
const response = () => ({ statusCode: 200, body: undefined as any,
  status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } })
const TREE: WorkerTreeOutcome = {
  cwd: '/ud/worker-trees/p1/ava-v-u1', asked: true,
  isolation: { mode: 'tree', tree: '/ud/worker-trees/p1/ava-v-u1', branch: 'hw/ava-v-u1', baseBranch: 'main', baseSha: 'b'.repeat(40), main: '/proj', at: 1 },
}

function mount(opts: { tree?: (i: Record<string, unknown>) => Promise<WorkerTreeOutcome>; bind?: boolean; resume?: boolean; caller?: string; startup?: () => Promise<void>; extra?: Record<string, unknown> } = {}) {
  let route!: (req: unknown, res: unknown) => Promise<void>
  const create = vi.fn((_o: Record<string, unknown>) => 'pty-new')
  const addTab = vi.fn((_p: Record<string, unknown>) => ({ id: 'tab-new', activePaneId: 'pane-new' }))
  const arm = vi.fn()
  const workerTreeFor = vi.fn(opts.tree ?? (async () => TREE))
  const bindings: Record<string, unknown> = {
    paneModelFor: (b: { model?: string; role?: string; lead?: boolean; kind?: string }) => ({ model: b.kind === 'claude' ? b.model ?? DEFAULT_ROLE_MODELS[modelRole(b.role, b.lead)] : undefined }),
    spawnTargetFor, ownerForCwd: () => null,
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    fleetRequestError: () => null, FEATURES: { fleet: false },
    resolveSpawnLead: (b: { lead?: unknown }) => ({ lead: !!b.lead, group: b.lead ? 'Lead' : undefined, agentRole: undefined, source: undefined }),
    requestedResume: () => null,
    canonicalResumeRequest: () => (opts.resume ? { intent: { provider: 'claude', root: 'conv-1' }, command: 'claude --resume conv-1' } : {}),
    ResumeConflict: class extends Error {},
    getDb: () => ({}), domains: {}, eq: () => null,
    spawnAccountFor: () => ({ ok: true, id: 'acct' }),
    hostGovernor: () => ({ admit: () => ({ ok: true }) }),
    ptyManager: { create, kill: vi.fn(), budgetHold: () => null, waitForCodexStartupScreen: opts.startup },
    setupNeedFor: (_id: string, pane: { cwd: string; kind: string }) => drawn ? setupNeedOf({ kind: 'trust' }, pane) : null,
    logger: { error: vi.fn(), info: vi.fn() },
    callerSession: () => opts.caller ?? null,
    tabStore: {
      findPaneBySessionId: (s: string) => (s === 'pty-lead' ? { leaf: { id: 'pane-lead', paneKind: 'claude' } } : undefined),
      addTab, findPaneById: () => undefined, setTabGroup: vi.fn(),
    },
    firstBriefs: { arm }, roleForSpawn: () => ({ role: 'worker' }),
    budgetQueuedText: visible.budgetQueuedText,
    isolationBriefLine,
  }
  if (opts.bind !== false) bindings.workerTreeFor = workerTreeFor
  Object.assign(bindings, opts.extra ?? {})
  new Function(...Object.keys(bindings), slice("app.post('/api/panes'", "app.post('/api/fleet/"))(...Object.values(bindings))
  let drawn = false
  const call = async (body: Record<string, unknown>) => { const res = response(); await route({ body, headers: {}, header: () => undefined }, res); return res }
  return { call, create, addTab, arm, workerTreeFor, drawTrustScreen: () => { drawn = true } }
}

it('697: the Codex spawn reply includes a trust screen first drawn after registration', async () => {
  const m = mount({ bind: false, startup: async () => { m.drawTrustScreen() } })
  const res = await m.call({ kind: 'codex', cwd: '/proj', autoCommand: 'codex' })
  expect(res.body).toMatchObject({ queued: false, needs: 'trust-folder', folder: '/proj' })
})

describe('435 S1: openClaudePane({ isolate })', () => {
  it('passes the lead default or explicit model to the CLI and persists it on the pane', async () => {
    for (const model of [undefined, 'claude-custom']) {
      const m = mount()
      await m.call({ kind: 'claude', cwd: '/proj', lead: true, model })
      expect(m.create.mock.calls[0][0]).toMatchObject({ autoCommand: `claude --model ${model ?? 'opus'}` })
      expect(m.addTab.mock.calls[0][0]).toMatchObject({ model: model ?? 'opus' })
    }
  })

  it('the PTY starts in the tree, the leaf and the reply record it, and the first brief says it', async () => {
    const m = mount({ caller: 'pty-lead' })
    const res = await m.call({ kind: 'claude', cwd: '/proj', isolate: true, title: 'Ava V.' })
    expect(m.workerTreeFor).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/proj', kind: 'claude', isolate: true, lead: false, spawnedByAgent: true, label: 'Ava V.' }))
    expect(m.create.mock.calls[0][0]).toMatchObject({ cwd: TREE.cwd })
    expect(m.addTab.mock.calls[0][0]).toMatchObject({ cwd: TREE.cwd, isolation: TREE.isolation })
    expect(res.body).toMatchObject({ ok: true, cwd: TREE.cwd, isolation: TREE.isolation })
    expect(m.arm.mock.calls[0][2]).toBe(isolationBriefLine(TREE.isolation!, true))
    expect(m.arm.mock.calls[0][2]).toContain('hw/ava-v-u1')
  })

  it('a fallback that was asked for: the shared checkout, its reason on the leaf, the reply and the brief', async () => {
    const shared: WorkerTreeOutcome = { cwd: '/proj', asked: true, isolation: sharedIsolation('not-a-repo', 1) }
    const m = mount({ tree: async () => shared })
    const res = await m.call({ kind: 'codex', cwd: '/proj', isolate: true })
    expect(m.create.mock.calls[0][0]).toMatchObject({ cwd: '/proj' })
    expect(res.body.isolation).toMatchObject({ mode: 'shared', reason: 'not-a-repo', why: 'shared: the project is not a git repository' })
    expect(m.arm.mock.calls[0][2]).toMatch(/^You work in the shared checkout \(shared: the project is not a git repository\)/)
  })

  it('not asked for: nothing on the leaf, the reply or the brief (every pane before 435)', async () => {
    const m = mount({ tree: async () => ({ cwd: '/proj', isolation: null, asked: false }) })
    const res = await m.call({ kind: 'claude', cwd: '/proj' })
    expect(m.addTab.mock.calls[0][0]).not.toHaveProperty('isolation')
    expect(res.body).not.toHaveProperty('isolation')
    expect(m.arm.mock.calls[0][2]).toBeNull()
  })

  it('a shell, and a resumed conversation, never reach the tree step', async () => {
    const m = mount()
    await m.call({ kind: 'shell', cwd: '/proj' })
    expect(m.workerTreeFor).not.toHaveBeenCalled()
    const r = mount({ resume: true })
    await r.call({ kind: 'claude', cwd: '/proj' })
    expect(r.workerTreeFor).not.toHaveBeenCalled()
    expect(r.create.mock.calls[0][0]).toMatchObject({ cwd: '/proj' })
  })

  it.each([
    ['a shell', { kind: 'shell' }, 'isolate is for agent panes (claude or codex)'],
    ['a resumed conversation', { kind: 'claude', resumeSessionId: '11111111-2222-4333-8444-555555555555' }, 'isolate cannot be used with resumeSessionId: a resumed conversation keeps its own folder'],
    ['a custom command', { kind: 'claude', autoCommand: 'claude --model sonnet' }, 'isolate cannot be used with a custom autoCommand: no first brief could tell the agent it works in its own tree. Spawn without autoCommand and brief it with queueInput'],
  ])('r2 (F3): isolate:true with %s is refused before anything spawns, never a silent shared pane', async (_l, body, error) => {
    const m = mount()
    const res = await m.call({ cwd: '/proj', isolate: true, ...body })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error, code: 'isolate-unsupported' })
    expect(m.create).not.toHaveBeenCalled()
    expect(m.workerTreeFor).not.toHaveBeenCalled()
  })

  it('r2 (F3): with a custom command and no explicit isolate, the default rule is told so (never isolated)', async () => {
    const m = mount({ tree: async () => ({ cwd: '/proj', isolation: null, asked: false }) })
    await m.call({ kind: 'claude', cwd: '/proj', autoCommand: 'claude --model sonnet' })
    expect(m.workerTreeFor).toHaveBeenCalledWith(expect.objectContaining({ customCommand: true }))
  })

  // r2: Quill Z.'s route probes (s1/reviewer-evidence/quill-route.test.ts). Both accept the refusal his review allows
  // ("or reject an unsupported combination before spawning"); the custom-command one adds "nothing spawned" to it.
  it('custom-command fallback must reach the worker first brief (or be refused before spawning)', async () => {
    const m = mount({ tree: async () => ({ cwd: '/proj', asked: true, isolation: sharedIsolation('disk-low', 1) }) })
    const res = await m.call({ kind: 'claude', cwd: '/proj', isolate: true, autoCommand: 'claude --model sonnet' })
    const refused = res.statusCode === 400 && m.create.mock.calls.length === 0
    const told = res.body?.isolation?.mode === 'shared' && m.arm.mock.calls.some((c: unknown[]) => typeof c[2] === 'string' && (c[2] as string).includes('shared:'))
    expect(refused || told, 'custom command suppressed the shared-checkout warning entirely').toBe(true)
  })
  it('explicit isolation on resume must return an honest shared reason or reject', async () => {
    const m = mount({ resume: true }); const res = await m.call({ kind: 'claude', cwd: '/proj', isolate: true })
    expect(res.statusCode === 400 || res.body.isolation?.mode === 'shared', 'isolate:true silently returned shared cwd without any isolation record').toBe(true)
  })
  it('r2: a resume the route finds itself is refused too, in words, and nothing spawns', async () => {
    const m = mount({ resume: true }); const res = await m.call({ kind: 'claude', cwd: '/proj', isolate: true })
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'isolate cannot be used to resume a conversation: a resumed conversation keeps its own folder', code: 'isolate-unsupported' })
    expect(m.create).not.toHaveBeenCalled()
  })

  it('a lead spawn is passed as a lead (the default rule keeps it shared)', async () => {
    const m = mount()
    await m.call({ kind: 'claude', cwd: '/proj', lead: true })
    expect(m.workerTreeFor).toHaveBeenCalledWith(expect.objectContaining({ lead: true, spawnedByAgent: false }))
  })

  it('isolate must be a boolean', async () => {
    const res = await mount().call({ kind: 'claude', cwd: '/proj', isolate: 'yes' })
    expect(res.statusCode).toBe(400)
    expect(res.body.error).toBe('isolate must be true or false')
  })

  it('a route probe that does not bind the step runs the route unchanged', async () => {
    const m = mount({ bind: false })
    const res = await m.call({ kind: 'claude', cwd: '/proj', isolate: true })
    expect(m.create.mock.calls[0][0]).toMatchObject({ cwd: '/proj' })
    expect(res.body).toMatchObject({ ok: true, cwd: '/proj' })
    expect(res.body).not.toHaveProperty('isolation')
  })

  it('the MCP tool passes isolate through and says what it does', () => {
    const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
    expect(server).toContain("isolate: name === 'workspace.openClaudePane' && typeof args.isolate === 'boolean' ? args.isolate : undefined")
    expect(server).toMatch(/isolate: \{\s*type: 'boolean',\s*description: "true: the new agent works in its OWN git worktree/)
  })
})

// 727 r2 (review F1): a fresh Codex spawn records the branch its linked worktree has checked out, before its agent runs;
// that leaf field is the only branch the pane's later starts may write (codex-worktree-roots.ts `trustedCodexBranch`).
describe('727: the spawn records the trusted branch', () => {
  const pin = { tree: '/trees/paywall', branch: 'hw/paywall-v2-copy', at: 5 }
  const extra = { codexSpawnBranch: vi.fn(() => pin), codexScratchBriefLine: () => 'Put scratch files in /tmp/x' }
  it('a fresh Codex pane: on its leaf, and the first brief names the scratch folder', async () => {
    const m = mount({ bind: false, extra })
    await m.call({ kind: 'codex', cwd: '/trees/paywall' })
    expect(m.addTab.mock.calls[0][0]).toMatchObject({ codexTrustedBranch: pin })
    expect(m.arm.mock.calls[0][2]).toContain('Put scratch files in /tmp/x')
  })
  it('a resumed conversation or a Claude pane: never', async () => {
    const resumed = mount({ bind: false, resume: true, extra })
    await resumed.call({ kind: 'codex', cwd: '/trees/paywall' })
    expect(resumed.addTab.mock.calls[0][0]).not.toHaveProperty('codexTrustedBranch')
    const claude = mount({ bind: false, extra })
    await claude.call({ kind: 'claude', cwd: '/trees/paywall' })
    expect(claude.addTab.mock.calls[0][0]).not.toHaveProperty('codexTrustedBranch')
  })
})
