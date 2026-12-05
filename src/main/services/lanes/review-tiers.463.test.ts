import { describe, expect, it, vi } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { newLane, transition } from './machine'
import { defaultLaneTier } from '../../../shared/lanes'

const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
const input = { id: '463/test', title: 'Test', owner: 'owner', reviewer: '', integrator: 'lead', base: '/base', brief: '/brief' }
function rig(tier: 0 | 1 | 2, extra: Partial<LaneServicePorts> = {}) {
  const store = new MemoryLaneStore()
  const brief = vi.fn(async () => ({ status: 'delivered' as const, detail: '' }))
  const standingReviewer = vi.fn(async () => ({ ok: true as const, party: party('reviewer'), spawned: false }))
  const archiveReviewer = vi.fn(async () => {})
  const runGate = vi.fn(async () => ({ ok: true, summary: 'green', durationMs: 1 }))
  const svc = new LaneService({ store, brief, standingReviewer, archiveReviewer,
    crossModelReviewer: async () => ({ ok: true, party: party('cross'), spawned: false }),
    pane: id => ({ ...party(id), projectId: 'p', lastOutputAt: null }), runGate,
    fileExists: () => true, sha256: async () => 'a'.repeat(64), now: () => 100,
    escalate() {}, inbox() {}, log: { info() {}, warn() {} }, ...extra } as LaneServicePorts)
  const create = () => svc.create({ ...input, tier }, 'lead')
  const deliver = () => svc.deliver(input.id, { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'owner')
  const review = (by: string) => svc.review(input.id, { verdict: 'PASS', reviewPath: '/review' }, by)
  return { svc, store, brief, standingReviewer, archiveReviewer, runGate, create, deliver, review }
}

describe('463 proportional review dispatch', () => {
  it('ordinary code defaults to T1', () => expect(defaultLaneTier('/repo')).toBe(1))
  it('T0 delivers as passed without a reviewer or gate', async () => {
    const r = rig(0); await r.create(); await r.deliver()
    expect(r.store.get(input.id)?.state).toBe('passed')
    expect(r.standingReviewer).not.toHaveBeenCalled(); expect(r.runGate).not.toHaveBeenCalled()
  })
  it('T1 uses one reviewer and archives after its verdict', async () => {
    const r = rig(1); await r.create(); await r.deliver(); await r.review('reviewer')
    expect(r.store.get(input.id)?.state).toBe('passed')
    expect(r.standingReviewer).toHaveBeenCalledTimes(1)
    expect(r.archiveReviewer).toHaveBeenCalledWith('reviewer')
  })
  it('T2 needs both separate verdicts and rejects unrelated panes', async () => {
    const r = rig(2); await r.create(); await r.deliver()
    expect(await r.review('outsider')).toMatchObject({ ok: false, code: 'not-reviewer' })
    await r.review('reviewer'); expect(r.store.get(input.id)?.state).not.toBe('passed')
    await r.review('cross'); expect(r.store.get(input.id)?.state).toBe('passed')
    expect(r.archiveReviewer).toHaveBeenCalledWith('reviewer'); expect(r.archiveReviewer).toHaveBeenCalledWith('cross')
  })
  it('capacity failure keeps the delivery open for review', async () => {
    const r = rig(1, { standingReviewer: async () => ({ ok: false, error: 'capacity full' }) })
    await r.create(); expect(await r.deliver()).toMatchObject({ ok: true })
    expect(r.store.get(input.id)?.state).toBe('reviewing')
    expect(r.store.get(input.id)?.artifacts.reviewVerdict).toBeNull()
    expect(r.store.get(input.id)?.reviewWaivers?.join(' ')).toMatch(/capacity full/)
  })
  it('third round needs the lead written reason, even for legacy maxRounds=9', () => {
    const r = newLane({ id: 'x', title: 'x', project: null, release: null, owner: party('owner'), reviewer: party('reviewer'), integrator: null, base: '/b', baseSha: null, brief: '/b', gate: '', maxRounds: 9 }, 0)
    expect(transition({ ...r, round: 2, state: 'failed' }, { type: 'start', by: 'owner' }, 1)).toMatchObject({ ok: false })
  })
})

import { suggestedReviewTier, withinStartBudget } from './review-policy'
import { standingReviewerFor } from './standing-reviewer'

it.each([
  [['docs/guide.md', 'src/foo.test.ts'], 0],
  [['src/main/services/editor.ts'], 1],
  [['src/main/services/lanes/service.ts'], 2],
  [['scripts/public-build.mjs'], 3],
  [['src/migrations/001.sql'], 3],
  [['src/security/auth.ts'], 2],
  [['src/concurrency/lock.ts'], 2],
] as const)('suggests tier from %s', (paths, tier) => expect(suggestedReviewTier([...paths])).toBe(tier))

it('a hanging reviewer start expires within budget', async () => {
  vi.useFakeTimers()
  try {
    const work = withinStartBudget(new Promise(() => {}), 30_000, 'expired')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await work).toBe('expired')
  } finally { vi.useRealTimers() }
})

it('T2 resolves the opposite model and reuses its archived role holder', async () => {
  const spawn = vi.fn()
  const r = { project: 'p', owner: party('owner'), reviewer: party('primary') } as any
  const result = await standingReviewerFor(r, {
    holderOf: role => role === 'Reviewer · p · cross-claude' ? 'archived' : null,
    live: id => party(id), kindOf: id => ['owner', 'primary'].includes(id) ? 'codex' : 'claude',
    codexAvailable: () => true, spawn, claim() {}, brief: async () => {},
  }, true)
  expect(result).toMatchObject({ ok: true, spawned: false, party: { paneId: 'archived' } })
  expect(spawn).not.toHaveBeenCalled()
})

it('a failed gate cannot be passed via a reviewer availability exception', async () => {
  const r = rig(1, { standingReviewer: async () => ({ ok: false, error: 'full' }), runGate: async () => ({ ok: false, summary: 'test red', durationMs: 1 }) })
  await r.create()
  r.store.put({ ...r.store.get(input.id)!, gate: 'test' })
  await r.deliver()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(r.store.get(input.id)?.state).toBe('failed')
})

it('only the lead can authorize the third round, with a durable reason', async () => {
  const r = rig(1); await r.create()
  r.store.put({ ...r.store.get(input.id)!, state: 'escalated', round: 2 })
  expect(await r.svc.repoint(input.id, { extraRoundReason: 'Fix the reproduced crash' }, 'owner')).toMatchObject({ ok: false })
  expect(await r.svc.repoint(input.id, { extraRoundReason: 'Fix the reproduced crash' }, 'lead')).toMatchObject({ ok: true, lane: { state: 'failed', extraRoundReason: 'Fix the reproduced crash' } })
  expect(await r.svc.start(input.id, 'owner')).toMatchObject({ ok: true, lane: { round: 3 } })
})

it('path suggestion becomes the default, but an explicit lead tier wins', async () => {
  const r = rig(1, { diffPaths: async () => ['src/security/auth.ts'] }); await r.create(); await r.deliver()
  expect(r.store.get(input.id)).toMatchObject({ tier: 1, suggestedTier: 2, tierOverride: true })
})

it('T2 FAIL closes the round, invalidates the other brief, and reuses both reviewers on the next delivery', async () => {
  const r = rig(2); await r.create(); await r.deliver()
  expect(await r.svc.review(input.id, { verdict: 'FAIL', reviewPath: '/review', required: ['Fix crash'] }, 'cross')).toMatchObject({ ok: true, lane: { state: 'failed' } })
  expect(await r.review('reviewer')).toMatchObject({ ok: false })
  await r.deliver(); await r.review('cross')
  expect(r.store.get(input.id)?.state).not.toBe('passed')
  await r.review('reviewer')
  expect(r.store.get(input.id)).toMatchObject({ state: 'passed', round: 2 })
  expect(r.standingReviewer).toHaveBeenCalledTimes(1)
})

it('an old reviewer-start timeout cannot waive a new delivery', async () => {
  const r = rig(1); await r.create(); await r.deliver()
  const lane = r.store.get(input.id)!
  expect(transition(lane, { type: 'review-unavailable', paneId: 'reviewer', reason: 'timeout', generation: 'old' }, 101)).toMatchObject({ ok: false, code: 'stale-gate' })
})

it('T0 branch delivery bypasses the merge gate and T3 still requires its card', () => {
  const r = newLane({ id: 'x', title: 'x', project: null, release: null, owner: party('owner'), reviewer: party('reviewer'), integrator: party('lead'), base: '/b', baseSha: null, brief: '/b', gate: 'test', tier: 0 }, 0)
  const t = transition(r, { type: 'deliver', by: 'owner', branch: { name: 'hw/x', head: 'abc', main: '/repo', baseBranch: 'main' }, report: '/r' }, 1)
  expect(t).toMatchObject({ ok: true, record: { state: 'passed' }, effects: [{ kind: 'brief-integrator-passed' }] })
  expect(transition({ ...r, tier: 3, state: 'passed' }, { type: 'stage', by: 'lead' }, 2)).toMatchObject({ ok: false, code: 'judge-pending' })
})

it('a rejected concurrent delivery cannot downgrade an accepted T2 review', async () => {
  let firstPaths!: (paths: string[]) => void
  let secondPaths!: (paths: string[]) => void
  const first = new Promise<string[]>(resolve => { firstPaths = resolve })
  const second = new Promise<string[]>(resolve => { secondPaths = resolve })
  const diffPaths = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
  const r = rig(1, { diffPaths }); await r.create()
  r.store.put({ ...r.store.get(input.id)!, tierOverride: false })
  const accepted = r.deliver()
  const duplicate = r.deliver()
  await vi.waitFor(() => expect(diffPaths).toHaveBeenCalled())
  firstPaths(['src/security/auth.ts'])
  expect(await accepted).toMatchObject({ ok: true })
  const before = r.store.get(input.id)!
  expect(before).toMatchObject({ tier: 2, additionalReviewer: { paneId: 'cross' } })
  secondPaths(['src/main/services/editor.ts'])
  expect(await duplicate).toMatchObject({ ok: false, code: 'illegal-transition' })
  expect(r.store.get(input.id)).toMatchObject({ tier: before.tier, reviewer: before.reviewer,
    additionalReviewer: before.additionalReviewer, reviewWaivers: before.reviewWaivers })
  await r.review('reviewer')
  expect(r.store.get(input.id)?.state).not.toBe('passed')
  await r.review('cross')
  expect(r.store.get(input.id)?.state).toBe('passed')
})
