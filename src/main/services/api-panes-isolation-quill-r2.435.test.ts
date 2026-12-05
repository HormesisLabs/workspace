import { expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import * as visible from '../../shared/agent-visible-status'
import { spawnTargetFor } from './worktree-project'
import { isolationBriefLine } from './worker-trees/plan'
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

function mount(opts: { tree?: (i: Record<string, unknown>) => Promise<WorkerTreeOutcome>; bind?: boolean; resume?: boolean; caller?: string } = {}) {
  let route!: (req: unknown, res: unknown) => Promise<void>
  const create = vi.fn((_o: Record<string, unknown>) => 'pty-new')
  const addTab = vi.fn((_p: Record<string, unknown>) => ({ id: 'tab-new', activePaneId: 'pane-new' }))
  const arm = vi.fn()
  const workerTreeFor = vi.fn(opts.tree ?? (async () => TREE))
  const bindings: Record<string, unknown> = {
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
    ptyManager: { create, kill: vi.fn(), budgetHold: () => null },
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
  new Function(...Object.keys(bindings), slice("app.post('/api/panes'", "app.post('/api/fleet/"))(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => { const res = response(); await route({ body, headers: {}, header: () => undefined }, res); return res }
  return { call, create, addTab, arm, workerTreeFor }
}

it.each([{kind:'shell'},{kind:'ssh'},{kind:'claude',autoCommand:'claude --model sonnet'},{kind:'codex',autoCommand:'codex exec hello'},{kind:'claude',resumeSessionId:'11111111-1111-4111-8111-111111111111'}])('unsupported isolation refuses before any git, PTY, tab or brief side effect: %j',async extra=>{
 const m=mount();const res=await m.call({cwd:'/proj',isolate:true,...extra})
 expect(res.statusCode).toBe(400);expect(res.body.code).toBe('isolate-unsupported');expect(res.body.error).toBeTruthy()
 expect(m.workerTreeFor).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.addTab).not.toHaveBeenCalled();expect(m.arm).not.toHaveBeenCalled()
})
it.each([undefined,false])('existing custom spawns remain accepted with isolate %s',async isolate=>{
 const m=mount({tree:async()=>({cwd:'/proj',asked:false,isolation:null})});const res=await m.call({kind:'claude',cwd:'/proj',autoCommand:'claude --model sonnet',isolate})
 expect(res.statusCode).toBe(200);expect(m.create).toHaveBeenCalledOnce();expect(m.create.mock.calls[0][0]).toMatchObject({cwd:'/proj',autoCommand:'claude --model sonnet'})
})
