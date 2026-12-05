import { describe, expect, it, vi } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { PENDING_REVIEWER } from '../../../shared/lanes'

/** 449 s2, item 3 (lanes trial, 20 Oct): `lanes.create` required a reviewer up front, so a lead had to pick (or spawn)
 *  one before any work existed. Like an automatic lane, a lead's lane may now leave it out: its reviewer is the
 *  project's standing reviewer, found or spawned at the first delivery (`standingReviewer`), never the owner. */
const panes = new Map(['p-owner', 'p-lead', 'p-rev', 'p-int'].map((id) => [id, { paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }]))

function rig(over: Partial<LaneServicePorts> = {}) {
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const inbox: string[] = []
  const standingReviewer = vi.fn(async () => ({ ok: true as const, party: { paneId: 'p-rev', sessionId: 's-p-rev', name: 'Ben F.' }, spawned: false }))
  const svc = new LaneService({
    store, pane: (id) => panes.get(id) ?? null,
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered', detail: '' } },
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    sha256: async () => 'a'.repeat(64), fileExists: () => true, escalate: () => {}, inbox: (l) => { inbox.push(l) }, now: () => 1_800_000_000_000, log: { info() {}, warn() {} },
    standingReviewer, ...over,
  })
  return { svc, store, briefs, inbox, standingReviewer }
}
const input = { id: '449/later', title: 'Reviewer later', owner: 'p-owner', integrator: 'p-int', base: '/base', brief: '/BRIEF.md' }

describe('449 s2: a lane\'s reviewer can be assigned at its first delivery', () => {
  it('create without a reviewer: the reviewer is pending, nobody is briefed as reviewer, and the owner is told who reviews', async () => {
    const r = rig()
    const res = await r.svc.create({ ...input, reviewer: '' }, 'p-lead')
    expect(res).toMatchObject({ ok: true, lane: { state: 'assigned', reviewer: { paneId: PENDING_REVIEWER } } })
    expect(r.briefs.map((b) => [b.to, b.kind])).toEqual([['p-owner', 'next']])
    expect(r.briefs[0].text).toMatch(/Reviewer: a reviewer \(at the first delivery\)/)
    expect(r.inbox, 'no "reviewer pane is gone" line').toEqual([])
    expect(r.standingReviewer).not.toHaveBeenCalled()
  })

  it('the first delivery assigns the project\'s standing reviewer, then briefs it with the delivery', async () => {
    const r = rig()
    await r.svc.create({ ...input, reviewer: '' }, 'p-lead')
    expect(await r.svc.deliver('449/later', { patch: '/p.patch', sha: 'a'.repeat(64), report: '/R.md' }, 'p-owner')).toMatchObject({ ok: true })
    await new Promise((res) => setTimeout(res, 0))
    expect(r.standingReviewer).toHaveBeenCalledTimes(1)
    expect(r.store.get('449/later')!.reviewer).toMatchObject({ paneId: 'p-rev', name: 'Ben F.' })
    expect(r.briefs.some((b) => b.to === 'p-rev' && b.kind === 'delivered')).toBe(true)
  })

  it('no standing reviewer available: delivery waits for review', async () => {
    const r = rig({ standingReviewer: async () => ({ ok: false, error: 'the live-agent budget is full' }) })
    await r.svc.create({ ...input, reviewer: '' }, 'p-lead')
    expect(await r.svc.deliver('449/later', { patch: '/p.patch', sha: 'a'.repeat(64), report: '/R.md' }, 'p-owner')).toMatchObject({ ok: true })
    expect(r.store.get('449/later')!.state).toBe('reviewing')
  })

  it('a named reviewer still works as before, and is still never the owner', async () => {
    const r = rig()
    expect(await r.svc.create({ ...input, reviewer: 'p-rev' }, 'p-lead')).toMatchObject({ ok: true, lane: { reviewer: { paneId: 'p-rev' } } })
    expect(r.briefs.map((b) => [b.to, b.kind])).toEqual([['p-owner', 'next'], ['p-rev', 'assigned']])
    expect(await r.svc.create({ ...input, id: '449/self', reviewer: 'p-owner' }, 'p-lead')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.create({ ...input, id: '449/pending-literal', reviewer: PENDING_REVIEWER }, 'p-lead')).toMatchObject({ ok: true, lane: { reviewer: { paneId: PENDING_REVIEWER } } })
  })
})
