import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import * as visible from '../../shared/agent-visible-status'
import { buildAntigravityCommand } from './antigravity'
import { spawnTargetFor } from './worktree-project'

/**
 * 451 (PM ruling A): POST /api/panes with a heavy command. Before, amber or red answered 503 `host-amber|red` and no
 * pane existed; an agent read that as "the run failed". Now the spawn takes a heavy-slot ticket: queued, the pane is
 * created at once with its command held, the answer is 202 + the ticket, and the ticket names the new pane. The REAL
 * route callback, sliced from api-server.ts (the 222/239/241/308 harness).
 */
const slice = (from: string, to: string) => {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
}
const response = () => ({ statusCode: 200, body: undefined as any, writableEnded: false,
  status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } })

function mountPanes(opts: { kind?: string; held?: boolean; createThrows?: boolean; addTabThrows?: boolean }) {
  let route!: (req: unknown, res: unknown) => Promise<void>
  const create = vi.fn((_o: Record<string, unknown>) => { if (opts.createThrows) throw new Error('spawn failed'); return 'pty-new' })
  const spawn = { ticketId: 'vitest-7', held: !!opts.held, fields: opts.held
    ? { heavy: { ticket: 'vitest-7', state: 'queued', position: 2 }, queued: true, state: 'queued', code: 'heavy-queued', queuedReason: 'queued for the heavy slot (position 2, start time unknown): not a failure, the command starts by itself' }
    : { heavy: { ticket: 'vitest-7', state: 'granted' } } }
  const heavySpawn = { take: vi.fn(() => spawn), attach: vi.fn(), cancel: vi.fn() }
  const kill = vi.fn()
  const queueInput = vi.fn(() => ({itemId:'brief-1',delivery:Promise.resolve({typed:true,submitted:true})}))
  const take = vi.fn((_id:string, prompt:string) => ({prompt:'role guide\n'+prompt}))
  const bindings = {
    spawnTargetFor, ownerForCwd: () => null,
    app: { post: (_p: string, _a: unknown, h: typeof route) => { route = h } },
    requireAuth: () => {},
    fleetRequestError: () => null, FEATURES: { fleet: false, antigravity: true },
    resolveSpawnLead: () => ({ lead: false, group: undefined, agentRole: undefined, source: undefined }),
    requestedResume: () => null, canonicalResumeRequest: () => ({}), ResumeConflict: class extends Error {},
    getDb: () => ({}), domains: {}, eq: () => null,
    spawnAccountFor: () => ({ ok: true, id: 'acct' }),
    hostGovernor: () => ({ admit: () => (opts.kind ? { ok: true, kind: opts.kind } : { ok: true }) }),
    heavySpawn,
    require: () => ({buildAntigravityCommand}),
    ptyManager: { create, kill, queueInput, budgetHold: () => null },
    logger: { error: vi.fn(), info: vi.fn() },
    callerSession: () => 'pty-lead',
    tabStore: { findPaneBySessionId: () => undefined, addTab: () => { if (opts.addTabThrows) throw new Error('registration failed'); return { id: 'tab-new', activePaneId: 'pane-new' } }, findPaneById: () => undefined, setTabGroup: vi.fn() },
    firstBriefs: { arm: vi.fn(), take }, roleForSpawn: () => null,
    budgetQueuedText: visible.budgetQueuedText,
  }
  new Function(...Object.keys(bindings), slice("app.post('/api/panes'", "app.post('/api/fleet/"))(...Object.values(bindings))
  const call = async (body: Record<string, unknown>) => { const res = response(); await route({ body, headers: {}, header: () => undefined }, res); return res }
  return { call, create, heavySpawn, kill, queueInput, take }
}

describe('451: openShellPane({ autoCommand: "npx vitest run" }) when the heavy slot is full', () => {
  it('202 + the ticket, the pane exists with its command held, and the ticket is told the pane', async () => {
    const m = mountPanes({ kind: 'vitest', held: true })
    const res = await m.call({ kind: 'shell', cwd: '/tmp/x', autoCommand: 'npx vitest run src/x' })
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ ok: true, paneId: 'pane-new', sessionId: 'pty-new', queued: true, code: 'heavy-queued', heavy: { ticket: 'vitest-7', position: 2 } })
    expect(res.body.error).toBeUndefined()
    expect(m.heavySpawn.take).toHaveBeenCalledWith('vitest', 'npx vitest run src/x', 'pty-lead', '/tmp/x') // 528 r1: the folder the command runs in
    expect(m.create.mock.calls[0][0]).toMatchObject({ autoCommand: 'npx vitest run src/x', heavyHold: 'vitest-7' })
    expect(m.heavySpawn.attach).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 'vitest-7' }), expect.objectContaining({ paneId: 'pane-new', sessionId: 'pty-new' }))
  })

  it('granted at once: 200, no hold, the ticket rides on the answer', async () => {
    const m = mountPanes({ kind: 'vitest', held: false })
    const res = await m.call({ kind: 'shell', cwd: '/tmp/x', autoCommand: 'npx vitest run' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ ok: true, heavy: { state: 'granted' } })
    expect(m.create.mock.calls[0][0].heavyHold).toBeUndefined()
  })

  it('a command that is not heavy takes no ticket', async () => {
    const m = mountPanes({})
    const res = await m.call({ kind: 'shell', cwd: '/tmp/x', autoCommand: 'ls' })
    expect(res.statusCode).toBe(200)
    expect(m.heavySpawn.take).not.toHaveBeenCalled()
    expect(res.body.heavy).toBeUndefined()
  })

  it('a spawn that fails hands its ticket back', async () => {
    const m = mountPanes({ kind: 'vitest', held: true, createThrows: true })
    const res = await m.call({ kind: 'shell', cwd: '/tmp/x', autoCommand: 'npx vitest run' })
    expect(res.statusCode).toBe(500)
    expect(m.heavySpawn.cancel).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 'vitest-7' }))
  })

  it('451 r2: the pane could not be registered — its PTY is killed AND its ticket handed back, never attached', async () => {
    const m = mountPanes({ kind: 'release', held: false, addTabThrows: true })
    const res = await m.call({ kind: 'shell', cwd: '/tmp/hormesis-founder-309-x', autoCommand: 'npm run dist:founder' })
    expect(res.statusCode).toBe(500)
    expect(m.kill).toHaveBeenCalledWith('pty-new')
    expect(m.heavySpawn.cancel).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 'vitest-7' }))
    expect(m.heavySpawn.attach).not.toHaveBeenCalled()
  })
})

describe('544: Antigravity first brief stays out of shell launch keystrokes', () => {
  it('launches plain agy and queues the brief with its role guide after registration', async () => {
    const m = mountPanes({})
    const prompt = "col\tcode\nlog \x1b[31mred\x1b[0m stop\x03 here"
    const res = await m.call({kind:'antigravity',cwd:'/tmp/x',initialPrompt:prompt})
    expect(res.statusCode).toBe(200)
    expect(m.create.mock.calls[0][0].autoCommand).toBe('agy')
    expect(m.queueInput).toHaveBeenCalledWith('pty-new','role guide\n'+prompt,{from:{sessionId:'pty-lead'}})
    expect(res.body.initialPrompt).toEqual({queued:true,itemId:'brief-1'})
  })
  it('does not queue an absent brief, or accept a brief with a custom launch', async () => {
    const m = mountPanes({})
    expect((await m.call({kind:'antigravity',cwd:'/tmp/x'})).statusCode).toBe(200)
    expect(m.queueInput).not.toHaveBeenCalled()
    expect((await m.call({kind:'antigravity',cwd:'/tmp/x',initialPrompt:'hi',autoCommand:'agy'})).statusCode).toBe(400)
    expect(m.queueInput).not.toHaveBeenCalled()
  })
})
