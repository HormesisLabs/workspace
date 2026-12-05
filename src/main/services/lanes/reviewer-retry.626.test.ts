import { expect, it, vi, afterEach } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { reviewerStartBudget } from './review-policy'
const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
function rig(extra: Partial<LaneServicePorts> = {}, tier: 1 | 2 = 1) {
  const store = new MemoryLaneStore()
  const emit = vi.fn()
  const ports = { store, now: () => Date.now(), pane: (id: string) => ({ ...party(id), projectId: 'p', lastOutputAt: null }),
    brief: vi.fn(async (_p, _text, kind) => ({ status: kind === 'delivered' ? 'failed' : 'delivered', detail: 'failed start' })),
    standingReviewer: vi.fn(async () => ({ ok: true, party: party('replacement'), spawned: false })),
    fileExists: () => true, sha256: async () => 'a'.repeat(64),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    escalate: vi.fn(), inbox: vi.fn(), log: { info() {}, warn() {} }, leadBus: { emit }, ...extra } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  return { svc, store, ports, emit, lane: () => store.get('626/test')!, async deliver() {
    await svc.create({ id: '626/test', title: 'test', owner: 'author', reviewer: 'original', integrator: 'lead', base: '/base', brief: '/brief', tier }, 'lead')
    await svc.deliver('626/test', { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'author')
  } }
}
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
afterEach(() => vi.useRealTimers())
it('reassigns a failed start once, then tells lead and keeps the review open', async () => {
  const r = rig(); await r.deliver(); await flush()
  expect(r.ports.standingReviewer).toHaveBeenCalledTimes(1)
  expect(r.lane().reviewer.paneId).toBe('replacement')
  expect(r.lane().reviewStart?.reassigned).toEqual(['primary'])
  expect(r.lane().state).toBe('reviewing')
  expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(1)
  expect(await r.svc.review('626/test', { verdict: 'PASS', reviewPath: '/review' }, 'original')).toMatchObject({ ok: false })
})
it('retires a timed-out delivery; late receipt cannot revive original reviewer', async () => {
  vi.useFakeTimers()
  let oldWanted: (() => boolean) | undefined, finish!: (v: any) => void
  const r = rig({ brief: async (p, _t, kind, _id, wanted) => {
    if (kind === 'delivered' && p.paneId === 'original') { oldWanted = wanted; return new Promise(resolve => { finish = resolve }) }
    return { status: 'delivered', detail: '' }
  } })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  expect(r.lane().reviewer.paneId).toBe('replacement')
  expect(oldWanted?.()).toBe(false)
  finish({ status: 'delivered', detail: '' }); await flush()
  expect(r.lane().reviewStart?.reached).toEqual(['replacement'])
  expect(await r.svc.review('626/test', { verdict: 'PASS', reviewPath: '/review' }, 'original')).toMatchObject({ ok: false })
})
it('rechecks eligibility before dispatch and sends only the replacement', async () => {
  const sent: string[] = []
  const r = rig({ reviewerReady: async (_r, id) => id !== 'original', brief: async (p, _t, kind) => {
    if (kind === 'delivered') sent.push(p.paneId)
    return { status: 'delivered', detail: '' }
  } })
  await r.deliver(); await flush()
  expect(sent).toEqual(['replacement'])
})
it('fallback waiver needs an independent PASS but no extra cross-model review', async () => {
  const r = rig({ selectReviewerAtDelivery: true, reviewerKind: () => 'claude',
    standingReviewer: async () => ({ ok: true, party: party('replacement'), spawned: false, waiver: 'same-provider review waiver: Codex quota exhausted; resets 1234; using claude' }),
    brief: async () => ({ status: 'delivered', detail: '' }) }, 2)
  await r.deliver(); await flush()
  expect(r.lane().state).not.toBe('passed')
  expect(r.lane().crossModelRequired).toBe(false)
  expect(r.lane().reviewWaivers?.[0]).toContain('resets 1234')
  expect(await r.svc.review('626/test', { verdict: 'PASS', reviewPath: '/review' }, 'author')).toMatchObject({ ok: false })
  expect(await r.svc.review('626/test', { verdict: 'PASS', reviewPath: '/review' }, 'replacement')).toMatchObject({ ok: true, lane: { state: 'passed' } })
})
it('reassigns the cross-model slot without replacing the primary', async () => {
  let n = 0
  const r = rig({ reviewerKind: id => id.startsWith('cross') ? 'codex' : 'claude',
    crossModelReviewer: async () => ({ ok: true, party: party(++n === 1 ? 'cross-old' : 'cross-new'), spawned: false }),
    brief: async (p, _t, kind) => ({ status: kind === 'delivered' && p.paneId === 'cross-old' ? 'failed' : 'delivered', detail: 'failed start' }) }, 2)
  await r.deliver(); await flush()
  expect(r.lane().reviewer.paneId).toBe('original')
  expect(r.lane().additionalReviewer?.paneId).toBe('cross-new')
  expect(r.lane().reviewStart?.reassigned).toEqual(['crossModel'])
  expect(await r.svc.review('626/test', { verdict: 'PASS', reviewPath: '/review' }, 'cross-old')).toMatchObject({ ok: false })
})
it('a late selection after the lane drops cannot assign or dispatch', async () => {
  let finish!: (v: any) => void
  const r = rig({ standingReviewer: () => new Promise(resolve => { finish = resolve }) })
  const delivery = r.deliver(); await flush()
  expect(await r.svc.drop('626/test', 'lead', 'cancelled', { keepWork: true })).toMatchObject({ ok: true })
  finish({ ok: true, party: party('replacement'), spawned: false })
  await delivery; await flush()
  expect(r.lane().state).toBe('dropped')
  expect(r.lane().reviewer.paneId).not.toBe('replacement')
})
it('honors a lead assignment after automatic recovery is spent, even when not idle', async () => {
  const sent: string[] = []
  const r = rig({ reviewerReady: async (_r, id) => id !== 'manual',
    standingReviewer: async () => ({ ok: false, error: 'no capacity' }),
    brief: async (p, _t, kind) => {
      if (kind === 'delivered') sent.push(p.paneId)
      return { status: kind === 'delivered' && p.paneId === 'original' ? 'failed' : 'delivered', detail: '' }
    } })
  await r.deliver(); await flush()
  expect(r.lane().reviewStart?.notified).toBe(true)
  expect(await r.svc.assignReviewer('626/test', { paneId: 'manual', slot: 'primary' }, 'lead')).toMatchObject({ ok: true })
  expect(sent).toContain('manual')
  expect(r.lane().reviewer.paneId).toBe('manual')
  expect(r.lane().reviewStart?.reached).toContain('manual')
})
it('a failed manual start keeps the lead choice and raises a new notice', async () => {
  const r = rig({ standingReviewer: vi.fn(async () => ({ ok: false as const, error: 'no capacity' })), reviewerReady: async () => false })
  await r.deliver(); await flush()
  const calls = vi.mocked(r.ports.standingReviewer!).mock.calls.length
  const notices = r.emit.mock.calls.filter(c => c[1] === 'review-unavailable').length
  expect(await r.svc.assignReviewer('626/test', { paneId: 'manual', slot: 'primary' }, 'lead')).toMatchObject({ ok: true })
  expect(r.lane().reviewer.paneId).toBe('manual')
  expect(vi.mocked(r.ports.standingReviewer!).mock.calls).toHaveLength(calls)
  expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(notices + 1)
})
