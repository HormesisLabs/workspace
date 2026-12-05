import { describe, it, expect } from 'vitest'
import type { Express, Request } from 'express'
import { installScratchGcApi } from './routes'
import { RegistryCore } from './registry'
import type { ScratchGcService } from './service'

/**
 * The agent API must never be a way to delete scratch: every API-key holder is
 * an agent pane, and the confirm belongs to the human (Health card, IPC).
 * the agent's r1 review: `POST /api/scratch-gc/apply {confirm:true}` was
 * reachable from any pane. Now the route does not exist.
 */

type Handler = (req: unknown, res: unknown) => unknown
function mount() {
  const routes = new Map<string, Handler>()
  const app = {
    get: (path: string, _auth: unknown, h: Handler) => { routes.set(`GET ${path}`, h) },
    post: (path: string, _auth: unknown, h: Handler) => { routes.set(`POST ${path}`, h) },
    put: (path: string, _auth: unknown, h: Handler) => { routes.set(`PUT ${path}`, h) },
    delete: (path: string, _auth: unknown, h: Handler) => { routes.set(`DELETE ${path}`, h) },
  } as unknown as Express
  let applied = 0
  const registry = new RegistryCore([], ['/private/tmp/claude-501', '/private/tmp'], () => 1)
  const service = {
    report: () => ({ scannedAt: 1, candidates: [], reclaimableBytes: 0, deletableBytes: 0, sessions: 0, unregistered: 0, disk: null, errors: [], summary: 'nothing' }),
    scan: async () => service.report(),
    apply: async () => { applied++; return { ok: true, applied: true, deleted: [], skipped: [], freedBytes: 0, summary: 'x' } },
  } as unknown as ScratchGcService
  installScratchGcApi(app, (() => {}) as never, {
      copyRoots: () => ['/private/tmp'],
    service: () => service,
    registry: () => registry as never,
    callerSessionId: (req) => ((req as Request).header('x-hormesis-source-pane') as string | undefined) ?? null,
  })
  return { routes, applied: () => applied, registry }
}

async function call(h: Handler | undefined, body: unknown, headers: Record<string, string> = {}) {
  if (!h) return { status: 404, body: undefined as unknown }
  let status = 200, out: unknown
  const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
  await h({ body, query: {}, header: (n: string) => headers[n.toLowerCase()] } as unknown as Request, res)
  return { status, body: out }
}

describe('scratch-gc agent API', () => {
  it('exposes registerScratch, the report and a rescan — and no apply/delete route at all', () => {
    const { routes } = mount()
    expect([...routes.keys()].sort()).toEqual(['GET /api/scratch-gc', 'POST /api/resources/register-scratch', 'POST /api/scratch-gc/scan'])
    expect(routes.has('POST /api/scratch-gc/apply')).toBe(false)
    expect([...routes.keys()].some((k) => /apply|delete|rm/i.test(k))).toBe(false)
  })

  it('an agent-originated apply with confirm:true reaches no handler (404) and deletes nothing', async () => {
    const { routes, applied } = mount()
    const r = await call(routes.get('POST /api/scratch-gc/apply'), { confirm: true, paths: ['/private/tmp/claude-501/p/dead'] }, { 'x-hormesis-source-pane': 'pty-agent-1' })
    expect(r.status).toBe(404)
    expect(applied()).toBe(0)
  })

  it('registerScratch attributes the calling pane and refuses calls without one', async () => {
    const { routes, registry } = mount()
    const ok = await call(routes.get('POST /api/resources/register-scratch'), { path: '/private/tmp/hw-lane-1' }, { 'x-hormesis-source-pane': 'pty-agent-1' })
    expect(ok.status).toBe(200)
    expect(registry.ownerOf('/private/tmp/hw-lane-1')?.ownerSessionId).toBe('pty-agent-1')
    const anon = await call(routes.get('POST /api/resources/register-scratch'), { path: '/private/tmp/hw-lane-2' })
    expect(anon.status).toBe(400)
    expect((anon.body as { error: string }).error).toMatch(/calling pane/)
  })

  it('the report is read-only', async () => {
    const { routes, applied } = mount()
    const r = await call(routes.get('GET /api/scratch-gc'), undefined)
    expect(r.status).toBe(200)
    expect((r.body as { summary: string }).summary).toBe('nothing')
    expect(applied()).toBe(0)
  })
})
