/**
 * 648 (BirdBite, 17 Nov; measured on release334's log, then on 339's code): a reviewer brief that waits for a reviewer
 * on its way (asleep and being woken, queued at a full live budget, starting, finishing a turn) is not a failed start.
 * The lane waits for it; "reviewer unavailable" is said only when the reviewer cannot take it by itself.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { reviewerStartBudget } from './review-policy'
import { standingReviewerFor, type ReviewerCandidate, type StandingReviewerPorts } from './standing-reviewer'
import type { LaneRecord } from './schema'

const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
type Brief = { status: 'delivered' | 'parked' | 'failed'; detail: string }
function rig(extra: Partial<LaneServicePorts> = {}, tier: 1 | 2 = 1) {
  const store = new MemoryLaneStore()
  const emit = vi.fn()
  let land!: (v: Brief) => void
  const ports = { store, now: () => Date.now(), pane: (id: string) => ({ ...party(id), projectId: 'p', lastOutputAt: null }),
    // The reviewer's brief waits in its inbox (parked behind a wake / a slot / a turn) until `land` is called.
    brief: vi.fn((p, _text, kind) => kind === 'delivered' && p.paneId === 'mila' ? new Promise<Brief>(resolve => { land = resolve }) : Promise.resolve({ status: 'delivered', detail: '' })),
    standingReviewer: vi.fn(async () => ({ ok: true, party: party('replacement'), spawned: false })),
    fileExists: () => true, sha256: async () => 'a'.repeat(64),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    escalate: vi.fn(), inbox: vi.fn(), log: { info() {}, warn() {} }, leadBus: { emit }, ...extra } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  return { svc, store, ports, emit, land: (v: Brief) => land(v), lane: () => store.get('648/test')!,
    unavailable: () => emit.mock.calls.filter(c => c[1] === 'review-unavailable').length,
    async deliver() {
      await svc.create({ id: '648/test', title: 'test', owner: 'author', reviewer: 'mila', integrator: 'lead', base: '/base', brief: '/brief', gate: 'npm test', tier }, 'lead')
      await svc.deliver('648/test', { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'author')
    } }
}
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
afterEach(() => vi.useRealTimers())

it('a reviewer queued at a full live budget: the lane waits past the start budget, never "unavailable", and the late brief counts', async () => {
  vi.useFakeTimers()
  let waiting: string | null = 'queued for a live slot'
  const r = rig({ reviewerWaiting: () => waiting })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  // 16 minutes in the founder's log (21:40:29 → 21:56:54): every tick keeps waiting.
  for (let i = 0; i < 32; i++) { await vi.advanceTimersByTimeAsync(30_000); r.svc.tick(); await flush() }
  expect(r.unavailable()).toBe(0)
  expect(r.ports.standingReviewer).not.toHaveBeenCalled()
  expect(r.lane().reviewer.paneId).toBe('mila')
  expect(r.lane().reviewStart?.notified).toBeFalsy()
  expect(r.lane().state).toBe('reviewing')
  expect(r.lane().events.some(e => /waiting \(queued for a live slot\); the review waits for it/.test(e.detail ?? ''))).toBe(true)
  waiting = null
  r.land({ status: 'delivered', detail: 'typed (bracketed-paste)' }); await flush()
  expect(r.lane().reviewStart?.reached).toEqual(['mila'])
  r.svc.tick(); await flush()
  expect(r.unavailable()).toBe(0)
  expect(await r.svc.review('648/test', { verdict: 'PASS', reviewPath: '/review' }, 'mila')).toMatchObject({ ok: true, lane: { state: 'passed' } })
})

it('a reviewer that stops being on its way (it woke into a sign-in prompt) is declared once it stayed off for a start budget', async () => {
  vi.useFakeTimers()
  let waiting: string | null = 'asleep'
  const r = rig({ reviewerWaiting: () => waiting })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  expect(r.ports.standingReviewer).not.toHaveBeenCalled()
  waiting = null
  r.svc.tick(); await flush()
  expect(r.ports.standingReviewer).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1)); r.svc.tick(); await flush()
  expect(r.ports.standingReviewer).toHaveBeenCalledTimes(1)
  expect(r.lane().reviewer.paneId).toBe('replacement')
})

it('a woken reviewer\'s brief blip off its way (a 2 s dialog the human answers, measured in the rig) keeps the reviewer and its brief', async () => {
  vi.useFakeTimers()
  let waiting: string | null = 'queued for a live slot'
  const r = rig({ reviewerWaiting: () => waiting })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  waiting = null // Codex's "Open restricted" on the wake: a blocking dialog for 2 s
  r.svc.tick(); await flush()
  await vi.advanceTimersByTimeAsync(2_000)
  waiting = 'starting' // answered: Codex starts
  await vi.advanceTimersByTimeAsync(28_000); r.svc.tick(); await flush()
  waiting = null // up and idle: the inbox types the brief
  r.land({ status: 'delivered', detail: 'typed (bracketed-paste)' }); await flush()
  await vi.advanceTimersByTimeAsync(30_000); r.svc.tick(); await flush()
  expect(r.ports.standingReviewer).not.toHaveBeenCalled()
  expect(r.unavailable()).toBe(0)
  expect(r.lane().reviewer.paneId).toBe('mila')
  expect(r.lane().reviewStart?.reached).toEqual(['mila'])
})

it('a brief the lane waited for that fails later (the woken terminal was replaced) takes the failed-start path then', async () => {
  vi.useFakeTimers()
  const r = rig({ reviewerWaiting: () => 'starting' })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  expect(r.ports.standingReviewer).not.toHaveBeenCalled()
  r.land({ status: 'failed', detail: 'the pane\'s terminal closed or was replaced before delivery' }); await flush()
  expect(r.ports.standingReviewer).toHaveBeenCalledTimes(1)
  expect(r.lane().reviewer.paneId).toBe('replacement')
  expect(r.lane().events.some(e => /failed after waiting/.test(e.detail ?? ''))).toBe(true)
})

it('a lead-assigned reviewer still starting (spawned into a full budget) is waited for; the lead is not told "unavailable"', async () => {
  vi.useFakeTimers()
  const r = rig({ reviewerWaiting: (id) => id === 'mila-2' ? 'queued for a live slot' : null,
    brief: vi.fn((p, _t, kind) => kind === 'delivered' && p.paneId === 'mila-2' ? new Promise(() => {}) : Promise.resolve({ status: kind === 'delivered' ? 'failed' : 'delivered', detail: 'not typed' })) as never,
    pane: (id: string) => ({ ...party(id), projectId: 'p', lastOutputAt: null }),
    standingReviewer: vi.fn(async () => ({ ok: false as const, error: 'no eligible reviewer' })) })
  const delivery = r.deliver(); await flush(); await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  const before = r.unavailable()
  const assigned = r.svc.assignReviewer('648/test', { paneId: 'mila-2', slot: 'primary' }, 'lead'); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await flush()
  expect(await assigned).toMatchObject({ ok: true })
  for (let i = 0; i < 10; i++) { await vi.advanceTimersByTimeAsync(30_000); r.svc.tick(); await flush() }
  expect(r.unavailable()).toBe(before)
  expect(r.lane().reviewer.paneId).toBe('mila-2')
  expect(r.lane().reviewStart?.notified).toBeFalsy()
})

it('without the port (or a reviewer that is not on its way) the 562/626 start budget is unchanged', async () => {
  vi.useFakeTimers()
  const r = rig({ reviewerWaiting: () => null })
  const delivery = r.deliver(); await flush()
  await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1); await delivery; await flush()
  expect(r.ports.standingReviewer).toHaveBeenCalledTimes(1)
  expect(r.lane().reviewer.paneId).toBe('replacement')
})

// ── selection: who is picked (standing-reviewer.ts selectAvailable) ─────────────────────────────────────────────
const lane = { id: '648/sel', project: 'p', owner: { paneId: 'author' }, reviewer: { paneId: 'mila' } } as LaneRecord
function select(cands: ReviewerCandidate[], canSpawn = false, l: LaneRecord = lane) {
  const spawn = vi.fn(async () => ({ ...party('fresh'), sessionId: 'fresh' }))
  const ports: StandingReviewerPorts = { candidates: () => cands, canSpawn: () => canSpawn, kindOf: () => 'claude', codexAvailable: () => true,
    holderOf: () => null, live: () => null, spawn, claim: () => {}, brief: async () => {}, reserve: () => true }
  return { spawn, result: standingReviewerFor(l, ports) }
}
const codex = (paneId: string, extra: Partial<ReviewerCandidate> = {}): ReviewerCandidate => ({ ...party(paneId), kind: 'codex', ...extra })

it('picks a live idle reviewer first, the lane\'s own reviewer among them', async () => {
  expect((await select([codex('quill'), codex('mila')]).result)).toMatchObject({ ok: true, party: { paneId: 'mila' } })
  expect((await select([codex('mila', { waiting: 'asleep' }), codex('quill')]).result)).toMatchObject({ ok: true, party: { paneId: 'quill' } })
})

it('with no live idle reviewer, keeps the lane\'s own reviewer while it is on its way (working, queued, asleep)', async () => {
  for (const waiting of ['working', 'queued for a live slot', 'asleep']) {
    expect((await select([codex('quill', { blocked: 'reviewer has a draft' }), codex('mila', { waiting })]).result)).toMatchObject({ ok: true, party: { paneId: 'mila' } })
  }
})

it('wakes an asleep standing reviewer before spawning a new one, and never picks another pane that is busy', async () => {
  const s = select([codex('quill', { waiting: 'asleep' })], true, { ...lane, reviewer: { paneId: 'pending' } } as LaneRecord)
  expect(await s.result).toMatchObject({ ok: true, party: { paneId: 'quill' }, spawned: false })
  expect(s.spawn).not.toHaveBeenCalled()
  const busy = select([codex('quill', { waiting: 'working' })], false, { ...lane, reviewer: { paneId: 'pending' } } as LaneRecord)
  expect(await busy.result).toMatchObject({ ok: false })
})

it('never picks a blocked pane (stopped at a limit or sign-in, asleep at its limit), even the lane\'s own', async () => {
  const s = select([codex('mila', { blocked: 'reviewer stopped at its usage limit' }), codex('quill', { blocked: 'reviewer asleep at its limit or sign-in' })])
  expect(await s.result).toMatchObject({ ok: false })
  expect((await s.result as { error: string }).error).toContain('usage limit')
})
