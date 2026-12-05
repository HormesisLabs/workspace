import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, beforeEach, vi } from 'vitest'
// G1 A3 r2: a lane's gate command is kept and run in the founder build only (a public build drops it at create,
// gate-public.g1.test.ts); this suite pins the founder build's gate flow over HTTP.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import type { Express, Request } from 'express'
import { installLanesApi } from './routes'
import { LaneService, type LanePaneInfo, type LaneServicePorts } from './service'
import { FileLaneStore } from './store'
import { approxTokens } from './schema'
import { isPointerOnly } from './events'

/**
 * The plan's flow through the HTTP handlers: create → deliver → review(FAIL)
 * → deliver → review(PASS) → stage, with a fake queueInput port recording every
 * brief (≤ 400 tokens, pointers only), a fake gate, real files on disk (SHA
 * verified) and a real file store (temp + rename).
 */

type Handler = (req: unknown, res: unknown) => unknown

function harness() {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-lanes-http-')))
  const file = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p }
  const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
  const patch1 = file('r1.patch', 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n')
  const patch2 = file('r2.patch', 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+c\n')
  const report = file('REPORT.md', '# report'), review = file('REVIEW.md', '# review\nVERDICT: FAIL'), brief = file('BRIEF.md', '# brief')
  const base = join(dir, 'base'); mkdirSync(base)

  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const panes = new Map<string, LanePaneInfo>()
  for (const [id, name] of [['p-owner', 'Nils Y.'], ['p-rev', 'Priya Z.'], ['p-int', 'Sam']]) panes.set(id, { paneId: id, sessionId: `s-${id}`, name, projectId: 'hw', lastOutputAt: null })
  let gateOk = true
  const ports: LaneServicePorts = {
    store: new FileLaneStore(join(dir, 'lanes')),
    pane: (id) => panes.get(id) ?? null,
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered', detail: 'typed' } },
    runGate: async () => ({ ok: gateOk, summary: gateOk ? 'green' : 'vitest: 1 failed', durationMs: 1_000 }),
    sha256: async (p) => { try { return sha(p) } catch { return null } },
    fileExists: (p) => existsSync(p),
    escalate: () => {}, inbox: () => {}, now: () => Date.now(), log: { info: () => {}, warn: () => {} },
  }
  const service = new LaneService(ports)
  const routes = new Map<string, Handler>()
  const app = {
    get: (path: string, _a: unknown, h: Handler) => routes.set(`GET ${path}`, h),
    post: (path: string, _a: unknown, h: Handler) => routes.set(`POST ${path}`, h),
  } as unknown as Express
  installLanesApi(app, (() => {}) as never, { service: () => service, callerPaneId: (req) => (req as Request).header('x-hormesis-source-pane') ?? null })

  async function call(key: string, body: unknown, pane?: string, params: Record<string, string> = {}, query: Record<string, string> = {}) {
    let status = 200, out: unknown
    const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
    await routes.get(key)!({ body, params, query, header: (n: string) => (n.toLowerCase() === 'x-hormesis-source-pane' ? pane : undefined) } as unknown as Request, res)
    return { status, body: out as any }
  }
  const flush = () => new Promise((r) => setTimeout(r, 5))
  return { dir, patch1, patch2, report, review, brief, base, sha, briefs, call, flush, setGate: (ok: boolean) => { gateOk = ok }, service, panes }
}

describe('lanes over HTTP', () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => { h = harness() })

  it('create → deliver → review(FAIL) → deliver → review(PASS) → stage', async () => {
    const ID = '153/lanes-v1'
    const c = await h.call('POST /api/lanes', { id: ID, title: 'Lanes v1', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: h.base, brief: `${h.brief}#scope`, gate: 'npx tsc --noEmit', release: 153, maxRounds: 3, tier: 1 }, 'p-lead')
    expect(c.status).toBe(200); expect(c.body.lane).toMatchObject({ state: 'assigned', tier: 1, maxRounds: 2 })
    expect(h.briefs.map((b) => b.kind)).toEqual(['next', 'assigned'])

    // wrong sha → 400, wrong caller → 403
    expect((await h.call('POST /api/lanes/:id/deliver', { patch: h.patch1, sha: 'f'.repeat(64), report: h.report }, 'p-owner', { id: ID })).status).toBe(400)
    expect((await h.call('POST /api/lanes/:id/deliver', { patch: h.patch1, sha: h.sha(h.patch1), report: h.report }, 'p-rev', { id: ID })).status).toBe(403)

    const d = await h.call('POST /api/lanes/:id/deliver', { patch: h.patch1, sha: h.sha(h.patch1), report: `${h.report}#r1` }, 'p-owner', { id: ID })
    expect(d.status).toBe(200)
    await h.flush()
    expect(h.service.get(ID)!.state).toBe('reviewing')
    expect(h.briefs.at(-1)).toMatchObject({ to: 'p-rev', kind: 'delivered' })
    expect(h.briefs.at(-1)!.text).toMatch(/Gate: GREEN/)

    // the owner cannot close its own review; a human cannot either
    expect((await h.call('POST /api/lanes/:id/review', { verdict: 'PASS', reviewPath: h.review }, 'p-owner', { id: ID })).status).toBe(403)
    expect((await h.call('POST /api/lanes/:id/review', { verdict: 'PASS', reviewPath: h.review }, undefined, { id: ID })).status).toBe(403)
    // a second deliver while the review is open → 409
    expect((await h.call('POST /api/lanes/:id/deliver', { patch: h.patch2, sha: h.sha(h.patch2), report: h.report }, 'p-owner', { id: ID })).status).toBe(409)

    const f = await h.call('POST /api/lanes/:id/review', { verdict: 'FAIL', reviewPath: h.review, required: ['toast 5 s', 'Esc restores'] }, 'p-rev', { id: ID })
    expect(f.status).toBe(200); expect(f.body.lane).toMatchObject({ state: 'failed', round: 1, required: ['toast 5 s', 'Esc restores'] })
    expect(h.briefs.at(-1)).toMatchObject({ to: 'p-owner', kind: 'failed' })

    h.setGate(false)
    const d2 = await h.call('POST /api/lanes/:id/deliver', { patch: h.patch2, sha: h.sha(h.patch2).toUpperCase(), report: `${h.report}#r2` }, 'p-owner', { id: ID })
    expect(d2.status).toBe(200); expect(d2.body.lane.round).toBe(2)
    await h.flush()
    expect(h.briefs.at(-1)!.text).toMatch(/Gate: RED/)
    const pRed = await h.call('POST /api/lanes/:id/review', { verdict: 'PASS', reviewPath: h.review }, 'p-rev', { id: ID })
    expect(pRed.body.lane).toMatchObject({ state: 'escalated', required: ['gate: vitest: 1 failed'] })

    expect((await h.call('POST /api/lanes/:id/repoint', { extraRoundReason: 'One focused gate fix' }, 'p-int', { id: ID })).status).toBe(200)
    h.setGate(true)
    await h.call('POST /api/lanes/:id/deliver', { patch: h.patch1, sha: h.sha(h.patch1), report: `${h.report}#r3` }, 'p-owner', { id: ID })
    await h.flush()
    const p = await h.call('POST /api/lanes/:id/review', { verdict: 'PASS', reviewPath: h.review }, 'p-rev', { id: ID })
    expect(p.body.lane.state).toBe('passed')
    expect(h.briefs.at(-1)).toMatchObject({ to: 'p-int', kind: 'passed' })
    expect((await h.call('POST /api/lanes/:id/stage', {}, 'p-owner', { id: ID })).status).toBe(403)
    expect((await h.call('POST /api/lanes/:id/stage', {}, 'p-int', { id: ID })).body.lane.state).toBe('staged')

    // list / status
    const list = await h.call('GET /api/lanes', undefined, undefined, {}, { release: '153' })
    expect(list.body.total).toBe(1)
    expect((await h.call('GET /api/lanes/:id', undefined, undefined, { id: ID })).body.lane.state).toBe('staged')
    expect((await h.call('GET /api/lanes/:id', undefined, undefined, { id: 'nope' })).status).toBe(404)

    // every brief the harness typed: ≤ 400 tokens, pointers only, no content
    for (const b of h.briefs) {
      expect(approxTokens(b.text)).toBeLessThanOrEqual(400)
      expect(isPointerOnly(b.text)).toBe(true)
      expect(b.text).not.toMatch(/# report|# review|diff --git/)
    }
    expect(h.briefs.map((b) => `${b.kind}→${b.to}`)).toEqual(['next→p-owner', 'assigned→p-rev', 'delivered→p-rev', 'failed→p-owner', 'delivered→p-rev', 'failed→p-owner', 'next→p-owner', 'delivered→p-rev', 'passed→p-int'])

    // the record survives a reload of the store
    const reloaded = new FileLaneStore(join(h.dir, 'lanes'))
    expect(reloaded.get(ID)).toMatchObject({ state: 'staged', tier: 1 })
    rmSync(h.dir, { recursive: true, force: true })
  })

  it('create refuses pasted content and missing files with 400; a duplicate id with 409', async () => {
    const base = { id: '153/x', title: 'x', owner: 'p-owner', reviewer: 'p-rev', base: h.base, brief: h.brief }
    expect((await h.call('POST /api/lanes', { ...base, brief: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@' }, 'p-lead')).status).toBe(400)
    expect((await h.call('POST /api/lanes', { ...base, brief: '/nope/BRIEF.md' }, 'p-lead')).status).toBe(400)
    expect((await h.call('POST /api/lanes', base, 'p-lead')).status).toBe(200)
    expect((await h.call('POST /api/lanes', base, 'p-lead')).status).toBe(409)
    rmSync(h.dir, { recursive: true, force: true })
  })

  it('449: drop and repoint over HTTP: the lead only (403 not-lead otherwise), a reason for a drop, a target at create, repoint refused once dropped', async () => {
    const ID = '449/http'
    h.panes.set('p-lead', { paneId: 'p-lead', sessionId: 's-p-lead', name: 'Lena T.', projectId: 'hw', lastOutputAt: null })
    const c = await h.call('POST /api/lanes', { id: ID, title: 'Drop me', owner: 'p-owner', reviewer: 'p-rev', base: h.base, brief: h.brief, target: 'origin/main' }, 'p-lead')
    expect(c.body.lane).toMatchObject({ target: 'origin/main' })
    expect((await h.call('POST /api/lanes', { id: '449/bad', title: 'x', owner: 'p-owner', reviewer: 'p-rev', base: h.base, brief: h.brief, target: '-x' }, 'p-lead')).status).toBe(400)
    const owner = await h.call('POST /api/lanes/:id/repoint', { brief: h.report }, 'p-owner', { id: ID })
    expect(owner.status).toBe(403); expect(owner.body.code).toBe('not-lead')
    const re = await h.call('POST /api/lanes/:id/repoint', { brief: h.report, target: null }, 'p-lead', { id: ID })
    expect(re.status).toBe(200); expect(re.body.lane).toMatchObject({ brief: h.report, target: null, repoints: 1 })
    expect((await h.call('POST /api/lanes/:id/drop', {}, 'p-lead', { id: ID })).status).toBe(400)
    expect((await h.call('POST /api/lanes/:id/drop', { reason: 'x' }, 'p-rev', { id: ID })).status).toBe(403)
    const dropped = await h.call('POST /api/lanes/:id/drop', { reason: 'opened by mistake' }, 'p-lead', { id: ID })
    expect(dropped.status).toBe(200); expect(dropped.body.lane).toMatchObject({ state: 'dropped', dropped: { by: 'p-lead', reason: 'opened by mistake' } })
    expect(h.briefs.at(-1)).toMatchObject({ to: 'p-owner', kind: 'dropped' })
    expect((await h.call('POST /api/lanes/:id/repoint', { brief: h.brief }, 'p-lead', { id: ID })).status).toBe(409)
    expect(new FileLaneStore(join(h.dir, 'lanes')).get(ID)).toMatchObject({ state: 'dropped', repoints: 1 })
    rmSync(h.dir, { recursive: true, force: true })
  })

  it('visible lanes: create takes `visible`, an agent stage before the founder approves is 409 judge-pending, and the flag survives a reload', async () => {
    const ID = '156/visible'
    const c = await h.call('POST /api/lanes', { id: ID, title: 'Visible', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: h.base, brief: h.brief, visible: true }, 'p-lead')
    expect(c.body.lane).toMatchObject({ visible: true, judge: null })
    await h.call('POST /api/lanes/:id/deliver', { patch: h.patch1, sha: h.sha(h.patch1), report: h.report }, 'p-owner', { id: ID })
    await h.flush()
    expect((await h.call('POST /api/lanes/:id/review', { verdict: 'PASS', reviewPath: h.review }, 'p-rev', { id: ID })).body.lane.state).toBe('passed')
    expect(h.briefs.at(-1)).toMatchObject({ to: 'p-owner', kind: 'judge' })
    const refused = await h.call('POST /api/lanes/:id/stage', {}, 'p-int', { id: ID })
    expect(refused.status).toBe(409); expect(refused.body.code).toBe('judge-pending')
    expect(new FileLaneStore(join(h.dir, 'lanes')).get(ID)).toMatchObject({ visible: true, state: 'passed' })
    rmSync(h.dir, { recursive: true, force: true })
  })
})
