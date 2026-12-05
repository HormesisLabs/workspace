import { describe, expect, it, vi } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { reviewerRoleBrief, reviewerRoleOf, standingReviewerFor, type StandingReviewerPorts } from './standing-reviewer'
import { PENDING_REVIEWER } from '../../../shared/lanes'

/** 435 S5b (the agent's rulings): the automatic lane at spawn is SILENT; its reviewer comes LAZILY at the first delivery
 *  (the project's standing reviewer, reused or spawned); a lead's own lane replaces it only while nothing is delivered. */
const panes = new Map<string, { paneId: string; sessionId: string; name: string; projectId: string; lastOutputAt: null }>()
for (const id of ['p-worker', 'p-lead', 'p-rev', 'p-other']) panes.set(id, { paneId: id, sessionId: 's-' + id, name: id, projectId: 'p', lastOutputAt: null })

function svc(over: Partial<LaneServicePorts> = {}) {
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; text: string }> = []
  const standingReviewer = vi.fn(async () => ({ ok: true as const, party: { paneId: 'p-rev', sessionId: 's-p-rev', name: 'Quill' }, spawned: true }))
  const s = new LaneService({
    store, pane: (id) => panes.get(id) ?? null,
    brief: async (target, text) => { briefs.push({ to: target.paneId, text }); return { status: 'delivered', detail: '' } },
    runGate: async () => ({ ok: true, summary: 'merges clean', durationMs: 1 }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 10, log: { info() {}, warn() {} },
    resolveBranch: async () => ({ ok: true, branch: { name: 'hw/w-1', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' } }),
    standingReviewer, ...over,
  })
  return { s, store, briefs, standingReviewer }
}
const auto = (s: LaneService) => s.createAuto({ id: 'auto/w-1', title: 'Fix the parser', owner: 'p-worker', lead: 'p-lead', base: '/repo', brief: '/ud/lanes/auto/w-1.md', project: 'p' })

describe('435 S5b: the automatic lane', () => {
  it('is opened silently: no brief to the worker or anyone; the reviewer is pending; the lead integrates', async () => {
    const { s, briefs, standingReviewer } = svc()
    const r = await auto(s)
    expect(r).toMatchObject({ ok: true, lane: { id: 'auto/w-1', auto: true, state: 'assigned', owner: { paneId: 'p-worker' }, reviewer: { paneId: PENDING_REVIEWER }, integrator: { paneId: 'p-lead' }, lead: { paneId: 'p-lead' } } })
    expect(briefs).toEqual([])
    expect(standingReviewer).not.toHaveBeenCalled()
  })

  it('gets its reviewer LAZILY at the first delivery (the standing reviewer), and only then briefs it', async () => {
    const { s, store, briefs, standingReviewer } = svc()
    await auto(s)
    const d = await s.deliver('auto/w-1', { branch: 'hw/w-1', report: '/r.md' }, 'p-worker')
    expect(d.ok).toBe(true)
    expect(standingReviewer).toHaveBeenCalledTimes(1)
    expect(store.get('auto/w-1')!.reviewer).toMatchObject({ paneId: 'p-rev', name: 'Quill' })
    expect(store.get('auto/w-1')!.events.some((e) => e.kind === 'note' && /reviewer: Quill \(project standing reviewer created\)/.test(e.detail ?? ''))).toBe(true)
    expect(briefs.some((b) => b.to === 'p-rev')).toBe(true)
    // A second delivery (a fix round) reuses it: no second lookup.
    await s.deliver('auto/w-1', { branch: 'hw/w-1', report: '/r.md' }, 'p-worker').catch(() => undefined)
    expect(standingReviewer).toHaveBeenCalledTimes(1)
  })

  it('an unavailable reviewer allows delivery to await assignment', async () => {
    const { s, store } = svc({ standingReviewer: async () => ({ ok: false, error: 'the live-agent budget is full' }) })
    await auto(s)
    expect(await s.deliver('auto/w-1', { branch: 'hw/w-1', report: '/r.md' }, 'p-worker')).toMatchObject({ ok: true })
    expect(store.get('auto/w-1')!.reviewWaivers?.join(' ')).toContain('live-agent budget is full')
    const none = svc({ standingReviewer: undefined })
    await auto(none.s)
    expect(await none.s.deliver('auto/w-1', { branch: 'hw/w-1', report: '/r.md' }, 'p-worker')).toMatchObject({ ok: true })
  })

  it('a lead\'s own lane for that worker REPLACES it while nothing is delivered', async () => {
    const { s, store } = svc()
    await auto(s)
    const r = await s.create({ id: '435/own', title: 'Own lane', owner: 'p-worker', reviewer: 'p-other', base: '/repo', brief: '/b.md' }, 'p-lead')
    expect(r).toMatchObject({ ok: true, lane: { id: '435/own' } })
    expect(store.get('auto/w-1')).toMatchObject({ state: 'dropped' })
    expect(store.get('auto/w-1')!.events.at(-1)?.detail).toBe('p-lead: replaced by 435/own')
  })

  it('once something is delivered on it, the lead\'s create is refused and points to the automatic lane', async () => {
    const { s, store } = svc()
    await auto(s)
    await s.deliver('auto/w-1', { branch: 'hw/w-1', report: '/r.md' }, 'p-worker')
    expect(await s.create({ id: '435/own', title: 'Own lane', owner: 'p-worker', reviewer: 'p-other', base: '/repo', brief: '/b.md' }, 'p-lead')).toMatchObject({ ok: false, code: 'auto-lane-delivered' })
    expect(store.get('435/own')).toBeUndefined()
    expect(store.get('auto/w-1')!.state).not.toBe('dropped')
  })
})

describe('435 S5b: the standing reviewer (lazy, reused, the other model)', () => {
  const lane = { id: 'auto/w-1', project: 'p', base: '/repo', owner: { paneId: 'p-worker' } } as never
  function ports(over: Partial<StandingReviewerPorts> = {}) {
    const calls: string[] = []
    const p: StandingReviewerPorts = {
      holderOf: () => null, live: () => null, codexAvailable: () => true,
      spawn: vi.fn(async ({ kind }) => { calls.push(`spawn ${kind}`); return { paneId: 'p-new', sessionId: 's-new', name: 'Ivo' } }),
      claim: vi.fn((role: string) => { calls.push(`claim ${role}`) }),
      brief: vi.fn(async () => { calls.push('brief') }),
      ...over,
    }
    return { p, calls }
  }
  it('a live holder of the project\'s reviewer role is reused: nothing is spawned', async () => {
    const { p } = ports({ holderOf: () => 'p-rev', live: (id) => ({ paneId: id, sessionId: 's-' + id, name: 'Quill' }) })
    expect(await standingReviewerFor(lane, p)).toEqual({ ok: true, party: { paneId: 'p-rev', sessionId: 's-p-rev', name: 'Quill' }, spawned: false })
    expect(p.spawn).not.toHaveBeenCalled()
  })
  it('none live: one is spawned (Codex when reachable, else Claude), claims the role, and gets one role brief', async () => {
    const a = ports()
    expect(await standingReviewerFor(lane, a.p)).toMatchObject({ ok: true, party: { paneId: 'p-new' }, spawned: true })
    expect(a.calls).toEqual(['spawn codex', `claim ${reviewerRoleOf('p')}`, 'brief'])
    const b = ports({ codexAvailable: () => false })
    await standingReviewerFor(lane, b.p)
    expect(b.calls[0]).toBe('spawn claude')
    expect(reviewerRoleBrief(lane, reviewerRoleOf('p'))).toContain('never merge')
  })
  it('the holder is the worker itself, or gone: a new reviewer is spawned; a failed spawn is said', async () => {
    const self = ports({ holderOf: () => 'p-worker', live: (id) => ({ paneId: id, sessionId: 's', name: 'W' }) })
    expect(await standingReviewerFor(lane, self.p)).toMatchObject({ ok: true, party: { paneId: 'p-new' } })
    const fail = ports({ spawn: async () => null })
    expect(await standingReviewerFor(lane, fail.p)).toMatchObject({ ok: false })
    expect(fail.p.claim).not.toHaveBeenCalled()
  })
})

describe('571: an empty automatic lane wakes nobody', () => {
  it('the idle pull passes over it (569-561b-review: 7 re-briefs in 3.5 h, each waking a read-only pane)', async () => {
    const { s, briefs } = svc()
    await auto(s)
    expect(await s.idleTick([{ paneId: 'p-worker', idleForMs: 60 * 60_000 }])).toEqual([])
    expect(briefs).toEqual([])
  })

  it('a lead\'s own assigned lane is still pulled', async () => {
    const { s, briefs } = svc()
    await s.create({ id: '571/own', title: 'Own lane', owner: 'p-worker', reviewer: 'p-rev', base: '/repo', brief: '/brief.md' }, 'p-lead')
    briefs.length = 0
    expect(await s.idleTick([{ paneId: 'p-worker', idleForMs: 60 * 60_000 }], { repeatMs: 0 })).toHaveLength(1)
  })

  it('the spawn brief a queued pane got counts on its lane: delivered marks the owner briefed, and the brief at start types nothing', async () => {
    const { s, briefs, store } = svc()
    await s.createAuto({ id: 'auto/w-2', title: 'Fix', owner: 'p-worker', lead: 'p-lead', base: '/repo', brief: '/t.md', taskBrief: '/t.md', project: 'p' })
    s.noteSpawnBrief('auto/w-2', 'parked')
    expect(await s.startTick()).toEqual([])
    expect(briefs).toEqual([])
    s.noteSpawnBrief('auto/w-2', 'delivered')
    expect(store.get('auto/w-2')?.events.at(-1)?.detail).toMatch(/task brief → owner p-worker: delivered \(at spawn\)/)
  })
})
