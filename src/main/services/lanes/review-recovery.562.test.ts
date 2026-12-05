import { describe, expect, it, vi } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { standingReviewerFor } from './standing-reviewer'
import { installLanesApi } from './routes'
import type { Express } from 'express'

const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
function rig(primaryKind: 'claude' | 'codex' = 'codex', authorKind: 'claude' | 'codex' = 'codex') {
  const store = new MemoryLaneStore(), emit = vi.fn(), brief = vi.fn(async () => ({ status: 'delivered' as const, detail: '' }))
  const kinds: Record<string, 'claude' | 'codex'> = { owner: authorKind, primary: primaryKind, cross: authorKind === 'codex' ? 'claude' : 'codex', replacement: 'claude', lead: 'claude' }
  const crossModelReviewer = vi.fn(async (): Promise<{ ok: true; party: ReturnType<typeof party>; spawned: boolean } | { ok: false; error: string }> => ({ ok: false, error: 'cross-model start budget expired' }))
  let now = 100
  const ports = { store, brief, crossModelReviewer, reviewerKind: (id: string) => kinds[id] ?? null,
    pane: (id: string) => kinds[id] ? ({ ...party(id), projectId: 'p', lastOutputAt: null }) : null,
    now: () => now, fileExists: () => true, sha256: async () => 'a'.repeat(64),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    leadBus: { emit }, escalate() {}, inbox: vi.fn(), log: { info() {}, warn() {} },
  } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  const review = (by = 'primary') => svc.review('562/recovery', { verdict: 'PASS', reviewPath: `/${by}.md` }, by)
  return { svc, ports, store, emit, brief, kinds, crossModelReviewer, review,
    lane: () => store.get('562/recovery')!, advance: () => { now += 120_000 },
    async deliver() {
      await svc.create({ id: '562/recovery', title: 'Recovery', owner: 'owner', reviewer: 'primary', integrator: 'lead', base: '/base', brief: '/brief', tier: 2, gate: 'test' }, 'lead')
      await svc.deliver('562/recovery', { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'owner')
      await new Promise(resolve => setTimeout(resolve, 0))
    },
  }
}

describe('562 r2: recover a cross-model review', () => {
  it('Opus probe: records the primary PASS and tells the lead once when cross-model resolution still fails', async () => {
    const r = rig(); await r.deliver(); const res = await r.review()
    r.advance(); r.svc.tick(); r.advance(); r.svc.tick()
    expect(res).toMatchObject({ ok: true, lane: { state: 'reviewing', reviews: [{ paneId: 'primary', verdict: 'PASS' }] } })
    expect(r.crossModelReviewer).toHaveBeenCalledTimes(2)
    const notices = r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')
    expect(notices).toHaveLength(1)
    expect(notices[0][2].reason).toContain('workspace.lanes.assignReviewer')
    expect(notices[0][2].reason).toContain('crossModel')
  })
  it('re-resolves on the primary PASS and briefs the recovered cross-model reviewer', async () => {
    const r = rig(); await r.deliver()
    r.crossModelReviewer.mockResolvedValue({ ok: true, party: party('cross'), spawned: false })
    expect(await r.review()).toMatchObject({ ok: true, lane: { state: 'reviewing', additionalReviewer: { paneId: 'cross' } } })
    expect(r.brief.mock.calls.some(c => (c as unknown as [any, any, string])[0].paneId === 'cross')).toBe(true)
    expect(await r.review('cross')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it.each([['claude', 'codex'], ['codex', 'claude']] as const)('one %s primary review covers a %s author', async (primary, author) => {
    const r = rig(primary, author); await r.deliver()
    expect(r.crossModelReviewer).not.toHaveBeenCalled()
    expect(r.lane().additionalReviewer).toBeNull()
    expect(await r.review()).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it('a lead can assign the missing cross-model slot after the primary PASS, without replaying that PASS', async () => {
    const r = rig(); await r.deliver(); await r.review()
    expect(await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'crossModel' }, 'lead')).toMatchObject({ ok: true, lane: { state: 'reviewing', additionalReviewer: { paneId: 'cross' } } })
    expect(await r.review('cross')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it('only the lead assigns; author/self, absent panes, duplicate slots and invalid slots are refused', async () => {
    const r = rig(); await r.deliver()
    for (const caller of ['owner', 'primary', 'cross', null]) {
      expect(await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'crossModel' }, caller)).toMatchObject({ ok: false, code: 'not-lead' })
    }
    for (const paneId of ['owner', 'primary', 'missing']) {
      expect(await r.svc.assignReviewer('562/recovery', { paneId, slot: 'crossModel' }, 'lead')).toMatchObject({ ok: false })
    }
    expect(await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'invalid' }, 'lead')).toMatchObject({ ok: false, code: 'bad-input' })
  })
  it('replacement invalidates the old verdict and brief, and cannot change a closed review', async () => {
    const r = rig(); await r.deliver()
    const pending = r.brief.mock.calls.find(c => (c as unknown as [any, any, string])[2] === 'delivered') as unknown as [any, any, any, any, () => boolean]
    await r.review()
    expect(await r.svc.assignReviewer('562/recovery', { paneId: 'replacement', slot: 'primary' }, 'lead')).toMatchObject({ ok: true })
    expect(pending[4]()).toBe(false)
    expect(await r.review()).toMatchObject({ ok: false, code: 'not-reviewer' })
    expect(await r.review('replacement')).toMatchObject({ ok: true, lane: { state: 'passed' } })
    expect(await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'primary' }, 'lead')).toMatchObject({ ok: false, code: 'illegal-transition' })
  })
  it('an older delivery without a coverage flag accepts its opposite-model primary PASS', async () => {
    const r = rig('claude', 'codex'); await r.deliver()
    const legacy = { ...r.lane() }; delete legacy.crossModelRequired
    r.store.put(legacy)
    expect(await r.review()).toMatchObject({ ok: true, lane: { state: 'passed' } })
    expect(r.crossModelReviewer).not.toHaveBeenCalled()
  })
  it('a failed explicit recovery assignment gets one fresh lead notice', async () => {
    const r = rig(); await r.deliver(); await r.review()
    r.brief.mockResolvedValue({ status: 'failed' as never, detail: 'unreachable' })
    await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'crossModel' }, 'lead')
    r.advance(); r.svc.tick()
    r.advance(); r.svc.tick()
    // 626: the lead's explicit recovery is a new notification episode, not a silent dead end.
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(2)
  })
  it('notifies about the missing cross-model slot even before the reached primary submits its verdict', async () => {
    const r = rig(); await r.deliver(); r.advance(); r.svc.tick()
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toEqual([
      [expect.anything(), 'review-unavailable', { reason: expect.stringContaining('crossModel') }],
    ])
  })
  it('a late cross-model lookup cannot attach to a dropped delivery', async () => {
    const r = rig(); await r.deliver()
    let finish!: (v: Awaited<ReturnType<typeof r.crossModelReviewer>>) => void
    r.crossModelReviewer.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = r.review()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await r.svc.drop('562/recovery', 'lead', 'superseded')).toMatchObject({ ok: true })
    finish({ ok: true, party: party('cross'), spawned: false }); await pending
    expect(r.lane()).toMatchObject({ state: 'dropped', additionalReviewer: null })
    expect(r.brief.mock.calls.some(c => (c as unknown as [any])[0].paneId === 'cross')).toBe(false)
  })
  it.each(['unknown provider', 'closed owner'])('the lead recovers cross-model review for an author with %s', async scenario => {
    const r = rig(); await r.deliver()
    if (scenario === 'closed owner') delete r.kinds.owner
    const kindOf = r.ports.reviewerKind!
    r.ports.reviewerKind = id => id === 'owner' ? null : kindOf(id)
    await r.review()
    expect(await r.svc.assignReviewer('562/recovery', { paneId: 'cross', slot: 'crossModel' }, 'lead')).toMatchObject({ ok: true })
    expect(await r.review('cross')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it('automatically recovers against the primary model when the author model is unknown', async () => {
    const r = rig(); await r.deliver(); delete r.kinds.owner
    r.crossModelReviewer.mockResolvedValue({ ok: true, party: party('cross'), spawned: false })
    expect(await r.review()).toMatchObject({ ok: true, lane: { additionalReviewer: { paneId: 'cross' } } })
    expect(await r.review('cross')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it('the authenticated HTTP route preserves the caller and validates the slot through the service', async () => {
    const r = rig(); await r.deliver()
    const routes = new Map<string, (...args: any[]) => unknown>()
    const app = { get() {}, post: (path: string, _auth: unknown, fn: (...args: any[]) => unknown) => routes.set(path, fn) } as unknown as Express
    installLanesApi(app, (() => {}) as never, { service: () => r.svc, callerPaneId: req => req.header('caller') ?? null })
    const route = routes.get('/api/lanes/:id/assignReviewer')
    expect(route).toBeTypeOf('function')
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    await route!({ params: { id: '562/recovery' }, body: { paneId: 'cross', slot: 'crossModel' }, header: () => 'owner' }, res)
    expect(res.status).toHaveBeenLastCalledWith(403)
    await route!({ params: { id: '562/recovery' }, body: { paneId: 'cross', slot: 'crossModel' }, header: () => 'lead' }, res)
    expect(res.status).toHaveBeenLastCalledWith(200)
    expect(r.lane().additionalReviewer?.paneId).toBe('cross')
  })
})

it.each(['claude', 'codex'] as const)('selects one opposite-model standing reviewer for a %s author', async author => {
  const other = author === 'claude' ? 'codex' : 'claude', spawn = vi.fn(async () => ({ ...party('new'), sessionId: 'new' }))
  const r = rig(author, author); await r.deliver()
  const found = await standingReviewerFor(r.lane(), { holderOf: () => 'same-model', live: id => party(id),
    kindOf: () => author, codexAvailable: () => true, spawn, claim() {}, brief: async () => {} })
  expect(found).toMatchObject({ ok: true, party: { paneId: 'new' } })
  expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ kind: other }))
})
