import { trackTempDir } from '../test-support/temp-dirs'
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Express, Request } from 'express'
import { installRolesApi, vacancyStatus, type RolesApiHost } from './agent-roles-api'
import { RoleRegistry } from './agent-roles'
import { newLane } from './lanes/machine'
import type { LaneRecord } from './lanes/schema'

/**
 * The HTTP surface: list, resolve, claim, release — and the one behaviour that
 * matters most, that a role nobody holds answers an ERROR and not a success.
 */

type Handler = (req: unknown, res: unknown) => unknown

const NOW = 1_800_000_000_000

function harness() {
  const registry = new RoleRegistry(join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-roles-api-'))), 'roles.json'), () => NOW)
  const panes = new Map<string, { sessionId: string | null; name: string; projectId: string | null }>([
    ['p-owner', { sessionId: 's-owner', name: 'Leo H.', projectId: 'hw' }],
    ['p-rev', { sessionId: 's-rev', name: 'Daniel Z.', projectId: 'hw' }],
    ['p-int', { sessionId: 's-int', name: 'Yara C.', projectId: 'hw' }],
  ])
  const lane: LaneRecord = newLane({
    id: '180/fleet-continuity', title: 'Fleet continuity', project: 'hw', release: 180,
    owner: { paneId: 'p-owner', sessionId: 's-owner', name: 'Leo H.' },
    reviewer: { paneId: 'p-rev', sessionId: 's-rev', name: 'Daniel Z.' },
    integrator: { paneId: 'p-int', sessionId: 's-int', name: 'Yara C.' },
    base: '/base', baseSha: null, brief: 'tmp/next177/BRIEF-fleet-continuity.md', gate: '', maxRounds: 3,
  }, NOW)
  let lanes: LaneRecord[] = [lane]

  const host: RolesApiHost = {
    roster: (callerPaneId) => ({
      lanes,
      claims: registry.list(),
      panes: [...panes.entries()].map(([paneId, p]) => ({ paneId, sessionId: p.sessionId, name: p.name })),
      callerPaneId,
    }),
    claim: (input) => registry.claim(input, (paneId) => panes.has(paneId)),
    release: (role, paneId) => registry.release(role, paneId),
    callerPaneId: (req) => (req as Request).header('x-hormesis-source-pane') ?? null,
    paneOf: (paneId) => panes.get(paneId) ?? null,
  }

  const routes = new Map<string, Handler>()
  const app = {
    get: (path: string, _a: unknown, h: Handler) => routes.set(`GET ${path}`, h),
    post: (path: string, _a: unknown, h: Handler) => routes.set(`POST ${path}`, h),
  } as unknown as Express
  installRolesApi(app, (() => {}) as never, host)

  const call = async (key: string, body: unknown = {}, pane?: string, query: Record<string, string> = {}) => {
    let status = 200, out: unknown
    const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
    await routes.get(key)!({ body, params: {}, query, header: (n: string) => (n.toLowerCase() === 'x-hormesis-source-pane' ? pane : undefined) } as unknown as Request, res)
    return { status, body: out as any }
  }
  return { call, registry, panes, host, setLanes: (l: LaneRecord[]) => { lanes = l }, lane }
}

describe('roles API', () => {
  it('lists every lane role and workspace claim with its liveness', async () => {
    const h = harness()
    h.registry.claim({ role: 'Release Integrator', paneId: 'p-int', sessionId: 's-int', holder: 'Yara C.', handoff: 'tmp/train/H.md' }, () => false)
    const { status, body } = await h.call('GET /api/agents/roles', {}, 'p-owner')
    expect(status).toBe(200)
    expect(body.roles.map((r: any) => r.role)).toEqual([
      'lane:180/fleet-continuity#owner', 'lane:180/fleet-continuity#reviewer', 'lane:180/fleet-continuity#integrator', 'release-integrator',
    ])
    expect(body.roles.every((r: any) => r.live)).toBe(true)
  })

  it('resolves an address to the pane holding it now', async () => {
    const h = harness()
    const { status, body } = await h.call('GET /api/agents/roles/resolve', {}, 'p-owner', { role: 'the reviewer' })
    expect(status).toBe(200)
    expect(body).toMatchObject({ ok: true, paneId: 'p-rev', sessionId: 's-rev', via: 'lane' })
  })

  it('a vacancy is a 409 naming the last holder and its handoff — never a silent success', async () => {
    const h = harness()
    h.panes.delete('p-int')
    const { status, body } = await h.call('GET /api/agents/roles/resolve', {}, 'p-owner', { role: 'integrator of 180/fleet-continuity' })
    expect(status).toBe(409)
    expect(body).toMatchObject({ ok: false, code: 'vacant', lastHolder: { paneId: 'p-int', name: 'Yara C.' }, handoff: 'tmp/next177/BRIEF-fleet-continuity.md' })
  })

  it('an address nobody could ever hold is a 404, not a 409', async () => {
    const h = harness()
    const { status, body } = await h.call('GET /api/agents/roles/resolve', {}, 'p-owner', { role: 'Release Integrator' })
    expect(status).toBe(404)
    expect(body).toMatchObject({ code: 'unknown-role' })
  })

  it('claims a role for the calling pane, keeps the handoff, and lists it', async () => {
    const h = harness()
    const claimed = await h.call('POST /api/agents/roles', { role: 'Release Integrator', handoff: 'tmp/train/H.md', announce: 'tmp/orchestrator-inbox/INBOX.md' }, 'p-int')
    expect(claimed.status).toBe(200)
    expect(claimed.body).toMatchObject({ ok: true, claim: { role: 'release-integrator', paneId: 'p-int', holder: 'Yara C.', handoff: 'tmp/train/H.md' } })
    const resolved = await h.call('GET /api/agents/roles/resolve', {}, 'p-owner', { role: 'release integrator' })
    expect(resolved.body).toMatchObject({ ok: true, paneId: 'p-int', via: 'claim' })
  })

  it('refuses to seize a role from a pane that is still live, and allows the succession when it is gone', async () => {
    const h = harness()
    await h.call('POST /api/agents/roles', { role: 'Release Integrator', handoff: 'tmp/train/H.md' }, 'p-int')
    const seize = await h.call('POST /api/agents/roles', { role: 'Release Integrator' }, 'p-rev')
    expect(seize.status).toBe(409)
    expect(seize.body).toMatchObject({ code: 'held' })

    h.panes.delete('p-int')
    const succeed = await h.call('POST /api/agents/roles', { role: 'Release Integrator' }, 'p-rev')
    expect(succeed.status).toBe(200)
    // The successor inherits the pointer its predecessor registered.
    expect(succeed.body).toMatchObject({ ok: true, took: { paneId: 'p-int', holder: 'Yara C.' }, claim: { paneId: 'p-rev', handoff: 'tmp/train/H.md' } })
  })

  it('only the holder releases; a released role is vacant, not forgotten', async () => {
    const h = harness()
    await h.call('POST /api/agents/roles', { role: 'Release Integrator', handoff: 'tmp/train/H.md' }, 'p-int')
    expect((await h.call('POST /api/agents/roles', { role: 'Release Integrator', release: true }, 'p-rev')).status).toBe(403)
    expect((await h.call('POST /api/agents/roles', { role: 'Release Integrator', release: true }, 'p-int')).status).toBe(200)
    const after = await h.call('GET /api/agents/roles/resolve', {}, 'p-owner', { role: 'Release Integrator' })
    expect(after.status).toBe(409)
    expect(after.body).toMatchObject({ code: 'vacant', handoff: 'tmp/train/H.md', lastHolder: { paneId: 'p-int' } })
  })

  it('a claim from outside a pane needs a paneId, and an unknown pane is a 404', async () => {
    const h = harness()
    expect((await h.call('POST /api/agents/roles', { role: 'X' })).status).toBe(400)
    expect((await h.call('POST /api/agents/roles', { role: 'X', paneId: 'p-nobody' })).status).toBe(404)
    expect((await h.call('POST /api/agents/roles', {}, 'p-int')).status).toBe(400)
  })

  it('maps every vacancy code to a status an agent can act on', () => {
    expect(vacancyStatus({ ok: false, code: 'unknown-role', error: '', role: '' })).toBe(404)
    expect(vacancyStatus({ ok: false, code: 'vacant', error: '', role: '' })).toBe(409)
    expect(vacancyStatus({ ok: false, code: 'no-session', error: '', role: '' })).toBe(409)
    expect(vacancyStatus({ ok: false, code: 'ambiguous', error: '', role: '' })).toBe(400)
    expect(vacancyStatus({ ok: false, code: 'no-lane', error: '', role: '' })).toBe(400)
    expect(vacancyStatus({ ok: false, code: 'unassigned', error: '', role: '' })).toBe(400)
  })
})
