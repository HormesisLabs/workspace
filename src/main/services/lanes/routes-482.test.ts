import { describe, expect, it } from 'vitest'
import type { Express } from 'express'
import { installLanesApi } from './routes'
import type { LaneService } from './service'

/** 482: the HTTP doors pass `docs` / `skill` to deliver and `keepWork` to drop, answer 409 `unreleased-work`, and serve
 *  the project's Open-work rows. */
type Handler = (req: unknown, res: unknown) => unknown
function harness() {
  const calls: unknown[][] = []
  const svc = {
    deliver: async (...a: unknown[]) => { calls.push(['deliver', ...a]); return { ok: true, lane: {} } },
    drop: async (...a: unknown[]) => { calls.push(['drop', ...a]); return { ok: false, code: 'unreleased-work', error: 'not dropped' } },
    openWorkFor: (p: unknown) => { calls.push(['open', p]); return [{ id: '472/prune' }] },
  } as unknown as LaneService
  const routes = new Map<string, Handler>()
  const app = { get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h), post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h) } as unknown as Express
  installLanesApi(app, (() => {}) as never, { service: () => svc, callerPaneId: () => 'p-lead' })
  const call = async (key: string, req: Record<string, unknown>) => {
    let status = 200, body: unknown
    const res = { status: (n: number) => { status = n; return res }, json: (b: unknown) => { body = b } }
    await routes.get(key)!({ params: {}, query: {}, body: {}, ...req }, res)
    return { status, body }
  }
  return { calls, call }
}

describe('482 routes', () => {
  it('deliver carries docs and skill; drop carries keepWork and answers 409 unreleased-work; open work by project', async () => {
    const h = harness()
    await h.call('POST /api/lanes/:id/deliver', { params: { id: 'a/1' }, body: { branch: 'hw/w', report: '/R.md', docs: 'STATUS.md', skill: 'none — x' } })
    expect(h.calls[0]).toEqual(['deliver', 'a/1', { branch: 'hw/w', report: '/R.md', docs: 'STATUS.md', skill: 'none — x' }, 'p-lead'])
    const dropped = await h.call('POST /api/lanes/:id/drop', { params: { id: 'a/1' }, body: { reason: 'r', keepWork: true } })
    expect(h.calls[1]).toEqual(['drop', 'a/1', 'p-lead', 'r', { keepWork: true }])
    expect(dropped).toMatchObject({ status: 409, body: { ok: false, code: 'unreleased-work' } })
    expect(await h.call('GET /api/lanes-open-work', { query: { project: 'hw' } })).toMatchObject({ status: 200, body: { ok: true, total: 1, rows: [{ id: '472/prune' }] } })
    expect(h.calls[2]).toEqual(['open', 'hw'])
  })
})
