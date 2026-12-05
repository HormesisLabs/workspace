import { describe, expect, it } from 'vitest'
import type { Express, Request } from 'express'
import { installLaneCopyApi } from './routes'
import type { LaneCopyInput, LaneCopyResult } from './host'

/**
 * The lane-copy route (BRIEF-janitor.md item 1). What is pinned here is the
 * ownership rule: a copy with no calling pane is refused rather than made,
 * because an unregistered directory is one the janitor may only ever REPORT —
 * and 361 of those is the problem this lane exists to end.
 */

type Handler = (req: unknown, res: unknown) => unknown

function mount(copy?: (input: LaneCopyInput) => Promise<LaneCopyResult>) {
  const routes = new Map<string, Handler>()
  const app = {
    get: (p: string, _a: unknown, h: Handler) => { routes.set(`GET ${p}`, h) },
    post: (p: string, _a: unknown, h: Handler) => { routes.set(`POST ${p}`, h) },
    put: (p: string, _a: unknown, h: Handler) => { routes.set(`PUT ${p}`, h) },
    delete: (p: string, _a: unknown, h: Handler) => { routes.set(`DELETE ${p}`, h) },
  } as unknown as Express
  const seen: LaneCopyInput[] = []
  installLaneCopyApi(app, (() => {}) as never, {
    copy: async (input) => { seen.push(input); return copy ? copy(input) : result(input) },
    callerSessionId: (req) => (req as { headers?: Record<string, string> }).headers?.pane ?? null,
    callerPaneId: (req) => (req as { headers?: Record<string, string> }).headers?.paneId ?? null,
  })
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    let status = 200
    let json: Record<string, unknown> = {}
    const res = { status: (n: number) => { status = n; return res }, json: (b: Record<string, unknown>) => { json = b; return res } }
    await routes.get(`POST ${path}`)!({ body, headers } as unknown as Request, res)
    return { status, json }
  }
  return { routes, call, seen }
}

const result = (input: LaneCopyInput): LaneCopyResult => ({
  path: '/private/tmp/hw-janitor-181430', lane: input.lane, laneClass: input.laneClass, base: input.base,
  copied: ['src', 'package.json'], skipped: [{ name: 'node_modules', why: 'handled separately (store link or its own clone)' }],
  nodeModules: { mode: 'store', path: `/private/tmp/hw-nm/${'a'.repeat(64)}/node_modules`, sha: 'a'.repeat(64), materialised: true },
  registered: true, bytes: 17 * 1024 ** 2, notes: [],
})

const PANE = { pane: 'pty-7', paneId: 'pane-7' }

describe('POST /api/lane-copy', () => {
  it('makes a test-class copy by default and registers it to the calling pane and lane', async () => {
    const { call, seen } = mount()
    const r = await call('/api/lane-copy', { base: '/private/tmp/hormesis-founder-177-x2n7nyb7', lane: '177/janitor' }, PANE)
    expect(r.status).toBe(200)
    expect(seen[0]).toEqual({ base: '/private/tmp/hormesis-founder-177-x2n7nyb7', lane: '177/janitor', laneClass: 'test', label: undefined, ownerSessionId: 'pty-7', ownerPaneId: 'pane-7' })
    expect(r.json).toMatchObject({ ok: true, path: '/private/tmp/hw-janitor-181430', registered: true })
    expect(String(r.json.note)).toMatch(/STAGED/)
  })

  it('passes the build class through, and refuses any other', async () => {
    const { call, seen } = mount()
    expect((await call('/api/lane-copy', { base: '/b', lane: 'x', class: 'build' }, PANE)).status).toBe(200)
    expect(seen[0].laneClass).toBe('build')
    const bad = await call('/api/lane-copy', { base: '/b', lane: 'x', class: 'quick' }, PANE)
    expect(bad.status).toBe(400)
    expect(String(bad.json.error)).toMatch(/"test".*"build"/)
  })

  it('refuses a caller that is not a workspace pane: an ownerless copy could never be proven dead', async () => {
    const { call, seen } = mount()
    const r = await call('/api/lane-copy', { base: '/b', lane: 'x' }, {})
    expect(r.status).toBe(400)
    expect(String(r.json.error)).toMatch(/workspace pane/)
    expect(seen).toEqual([])
  })

  it('needs a base and a lane', async () => {
    const { call } = mount()
    expect((await call('/api/lane-copy', { lane: 'x' }, PANE)).status).toBe(400)
    expect((await call('/api/lane-copy', { base: '/b' }, PANE)).status).toBe(400)
    expect((await call('/api/lane-copy', { base: '/b', lane: '  ' }, PANE)).status).toBe(400)
  })

  it('hands the planner refusal back as the error, rather than half-making a copy', async () => {
    const { call } = mount(async () => { throw new Error('refusing to symlink node_modules out of a release candidate') })
    const r = await call('/api/lane-copy', { base: '/private/tmp/hormesis-founder-177-x2n7nyb7', lane: 'x' }, PANE)
    expect(r.status).toBe(400)
    expect(r.json.error).toBe('refusing to symlink node_modules out of a release candidate')
  })

  it('exposes no delete route: an agent never removes another agent’s copy', () => {
    const { routes } = mount()
    expect([...routes.keys()]).toEqual(['POST /api/lane-copy'])
  })
})
