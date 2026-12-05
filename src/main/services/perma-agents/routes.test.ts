import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, beforeEach, vi } from 'vitest'
// G1 A2: perma agents run in the founder build only; this suite pins that build's behaviour.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Express, Request } from 'express'
import { installPermaAgentApi } from './routes'
import type { PermaSupervisor } from './supervisor'

/** The three routes against a stub express app and a recording supervisor. */

type Handler = (req: unknown, res: unknown) => unknown
const routes: Record<string, Handler> = {}
const app = {
  get: (path: string, _auth: unknown, h: Handler) => { routes[`GET ${path}`] = h },
  post: (path: string, _auth: unknown, h: Handler) => { routes[`POST ${path}`] = h },
} as unknown as Express

async function call(key: string, o: { query?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  let status = 200
  let body: unknown
  const res = {
    status: (s: number) => { status = s; return res },
    json: (b: unknown) => { body = b },
  }
  await routes[key]({ query: o.query ?? {}, body: o.body, header: () => undefined } as unknown as Request, res)
  return { status, body }
}

const ROOT = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-perma-routes-')))
const runs: string[] = []
const supervisor = {
  list: ({ domainId }: { domainId?: string } = {}) => (domainId && domainId !== 'dom-1' ? [] : [{ id: 'prod-lead', valid: true, errors: [], warnings: ['w'] }]),
  runNow: async (_root: string, _dom: string, id: string) => { runs.push(id); return id === 'prod-lead' ? { ok: true, sessionId: 's-1', paneId: 'p-1', detail: 'typed' } : { ok: false, detail: `no perma agent "${id}"` } },
} as unknown as PermaSupervisor

beforeEach(() => { runs.length = 0 })

installPermaAgentApi(app, (() => {}) as never, {
  supervisor: () => supervisor,
  resolveProject: (_req, explicit) => (explicit === 'nope' ? { ok: false, error: 'project not found' } : { ok: true, projectId: explicit ?? 'dom-1' }),
  rootOf: (id) => (id === 'dom-1' ? ROOT : null),
})

describe('GET /api/perma-agents', () => {
  it('lists every project by default and scopes by projectId', async () => {
    expect((await call('GET /api/perma-agents')).body).toMatchObject({ total: 1, agents: [{ id: 'prod-lead' }] })
    expect((await call('GET /api/perma-agents', { query: { projectId: 'dom-2' } })).body.total).toBe(0)
    expect((await call('GET /api/perma-agents', { query: { projectId: 'nope' } })).status).toBe(400)
  })
})

describe('POST /api/perma-agents/validate', () => {
  it('checks a draft definition without touching the disk', async () => {
    const r = await call('POST /api/perma-agents/validate', { body: { definition: { id: 'x', displayName: 'X', role: 'lead', lifecycle: 'always-on', brief: 'b' } } })
    expect(r.body).toMatchObject({ valid: true, errors: [] })
    const bad = await call('POST /api/perma-agents/validate', { body: { definition: '{"id":"x"}', id: 'y' } })
    expect(bad.body.valid).toBe(false)
    expect(bad.body.errors.join()).toMatch(/must match the file name "y.json"/)
  })

  it('validates a file by id, 404 when missing, 400 without id', async () => {
    expect((await call('POST /api/perma-agents/validate', { body: {} })).status).toBe(400)
    expect((await call('POST /api/perma-agents/validate', { body: { id: 'prod-lead' } })).status).toBe(404)
    mkdirSync(join(ROOT, '.hormesis', 'agents'), { recursive: true })
    writeFileSync(join(ROOT, '.hormesis', 'agents', 'prod-lead.json'), JSON.stringify({ id: 'prod-lead', displayName: 'PROD Lead', role: 'lead', lifecycle: 'always-on', brief: 'b' }))
    const r = await call('POST /api/perma-agents/validate', { body: { id: 'prod-lead' } })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ valid: true, warnings: ['w'], agent: { id: 'prod-lead' } })
    expect((await call('POST /api/perma-agents/validate', { body: { id: 'prod-lead', projectId: 'dom-2' } })).status).toBe(400)
  })
})

describe('POST /api/perma-agents/run-now', () => {
  it('runs by id in the resolved project; refusals are 409 with the reason', async () => {
    expect((await call('POST /api/perma-agents/run-now', { body: {} })).status).toBe(400)
    const ok = await call('POST /api/perma-agents/run-now', { body: { id: 'prod-lead' } })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, sessionId: 's-1', paneId: 'p-1', projectId: 'dom-1' })
    const no = await call('POST /api/perma-agents/run-now', { body: { id: 'ghost' } })
    expect(no.status).toBe(409)
    expect(no.body.detail).toMatch(/no perma agent "ghost"/)
    expect(runs).toEqual(['prod-lead', 'ghost'])
  })
})

describe('POST /api/perma-agents/template', () => {
  it('writes the train lead into the resolved project; a second write is 409; bad input 400', async () => {
    const r = await call('POST /api/perma-agents/template', { body: { template: 'train-lead', id: 'train-lead-156', release: 156, integrator: 'Sam' } })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, projectId: 'dom-1', id: 'train-lead-156', agent: { role: 'lead', lifecycle: 'scheduled' } })
    expect(r.body.definitionPath).toBe(join(ROOT, '.hormesis', 'agents', 'train-lead-156.json'))
    expect(r.body.next).toContain('runNow')
    expect((await call('POST /api/perma-agents/template', { body: { template: 'train-lead', id: 'train-lead-156' } })).status).toBe(409)
    expect((await call('POST /api/perma-agents/template', { body: { template: 'nope' } })).status).toBe(400)
    expect((await call('POST /api/perma-agents/template', { body: { template: 'train-lead', id: 'x', projectId: 'nope' } })).status).toBe(400)
  })
})
