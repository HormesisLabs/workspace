import { describe, expect, it } from 'vitest'
import { LaneService } from './service'
import { MemoryLaneStore } from './store'

/** 449 s3, items 10+11 (449 s2 itself, 20 Oct): once a worker's automatic lane PASSED, the worker had no lane route left.
 *  `lanes.deliver` on it answered 409 "cannot deliver from passed", and the lead's `lanes.create` for the next slice
 *  answered "auto-lane-delivered: use that lane". A new lane per slice is now allowed once the automatic lane's delivery
 *  has passed (or is merged/staged): nothing under review or awaiting a fix is orphaned. */
const panes = new Map(['p-alex', 'p-pm', 'p-ben'].map((id) => [id, { paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }]))

function rig() {
  const store = new MemoryLaneStore()
  const gates: Array<{ ok: boolean; summary: string; durationMs: number }> = []
  let head = 'a'.repeat(40)
  const s = new LaneService({
    store, pane: (id) => panes.get(id) ?? null,
    brief: async () => ({ status: 'delivered', detail: '' }),
    runGate: async () => gates.shift() ?? { ok: true, summary: 'merges clean', durationMs: 1 },
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 1_792_520_000_000, log: { info() {}, warn() {} },
    resolveBranch: async (_lane, _owner, branch) => ({ ok: true, branch: { name: branch, head, main: '/HW', baseBranch: 'main' } }),
    standingReviewer: async () => ({ ok: true, party: { paneId: 'p-ben', sessionId: 's-p-ben', name: 'Ben F. (2)' }, spawned: false }),
  })
  const settle = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)) }
  const AUTO = 'auto/449-lanes-friction-fixes-22ec5297'
  const deliver = async (id: string, branch: string, h: string) => { head = h; const r = await s.deliver(id, { branch, report: '/DELIVERY.md' }, 'p-alex'); await settle(); return r }
  const open = async () => {
    await s.createAuto({ id: AUTO, title: '449 lanes friction fixes', owner: 'p-alex', lead: 'p-pm', base: '/HW', brief: '/auto.md', project: 'hw' })
    await deliver(AUTO, 'hw/449-lanes-friction-fixes-22ec5297', 'b'.repeat(40))
  }
  const s2 = () => s.create({ id: '449/s2-lanes-friction', title: '449 s2', owner: 'p-alex', reviewer: '', base: '/HW', brief: '/BRIEF.md', release: 309 }, 'p-pm')
  return { s, store, gates, settle, deliver, open, s2, AUTO }
}

describe('449 s3: a follow-up slice gets its own lane once the automatic lane passed', () => {
  it('the s2 case: the auto lane PASSED, the lead opens a lane for s2, the worker delivers its s2 branch there; the auto lane keeps its PASS for the merge', async () => {
    const r = rig()
    await r.open()
    expect(await r.s.review(r.AUTO, { verdict: 'PASS', reviewPath: '/REVIEW-r2.md' }, 'p-ben')).toMatchObject({ ok: true, lane: { state: 'passed' } })
    const lane = await r.s2()
    expect(lane).toMatchObject({ ok: true, lane: { id: '449/s2-lanes-friction', owner: { paneId: 'p-alex' } } })
    expect(r.store.get(r.AUTO)).toMatchObject({ state: 'passed', artifacts: { reviewVerdict: { verdict: 'PASS' } } })
    expect(await r.deliver('449/s2-lanes-friction', 'hw/449-s2', 'd'.repeat(40))).toMatchObject({ ok: true })
    expect(r.store.get('449/s2-lanes-friction')).toMatchObject({ state: 'reviewing', artifacts: { branch: { name: 'hw/449-s2' } } })
  })

  it('also once the auto lane is merged (staged)', async () => {
    const r = rig()
    await r.open()
    await r.s.review(r.AUTO, { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-ben')
    r.store.put({ ...r.store.get(r.AUTO)!, state: 'staged' })
    expect(await r.s2()).toMatchObject({ ok: true })
  })

  it('still refused while that delivery is under review, back for a fix, or escalated: those stay on the automatic lane', async () => {
    const r = rig()
    await r.open()
    expect(r.store.get(r.AUTO)!.state).toBe('reviewing')
    expect(await r.s2()).toMatchObject({ ok: false, code: 'auto-lane-delivered' })
    await r.s.review(r.AUTO, { verdict: 'FAIL', reviewPath: '/REVIEW.md', required: ['fix it'] }, 'p-ben')
    expect(r.store.get(r.AUTO)!.state).toBe('failed')
    expect(await r.s2()).toMatchObject({ ok: false, code: 'auto-lane-delivered' })
    r.store.put({ ...r.store.get(r.AUTO)!, state: 'escalated' })
    expect(await r.s2()).toMatchObject({ ok: false, code: 'auto-lane-delivered' })
  })

  it('delivering a follow-up slice on a passed lane is refused in words that name the way out', async () => {
    const r = rig()
    await r.open()
    await r.s.review(r.AUTO, { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-ben')
    const res = await r.deliver(r.AUTO, 'hw/449-s2', 'd'.repeat(40))
    expect(res).toMatchObject({ ok: false, code: 'illegal-transition' })
    if (!res.ok) expect(res.error).toBe("cannot deliver from passed: this lane's delivery passed its review and waits for its merge; a follow-up slice goes on a new lane (your lead opens it with workspace.lanes.create)")
  })
})
