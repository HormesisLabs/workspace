import { describe, expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

/** Q2 (358): a lane carries a live-slot level for its owner's and reviewers' wakes and spawns (`lanes.create` /
 *  `lanes.repoint` `priority`). urgent records who set it and why; a level alone is not a re-point. */
const NOW = 1_796_400_000_000

function rig() {
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string }> = []
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id === 'p-pm' ? 'Lena T.' : id, projectId: 'hw', lastOutputAt: null }),
    brief: async (t, _text, kind) => { briefs.push({ to: t.paneId, kind }); return { status: 'delivered', detail: '' } },
    runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {},
    now: () => NOW, log: { info() {}, warn() {} },
    branchExists: async (_lane, name) => name !== 'no-such-branch',
  }
  const svc = new LaneService(ports)
  const create = (extra: Record<string, unknown> = {}) => svc.create({ id: '358/privacy', title: 'privacy fix', owner: 'p-oscar', reviewer: 'p-codex', base: '/wt/site', brief: '/BRIEF.md', ...extra }, 'p-pm')
  return { svc, store, briefs, create }
}
/** r2 (review 1): the pane the call PROVES it comes from (routes.ts reads its pane token). */
const PM = { paneId: 'p-pm', name: 'Lena T.' }

describe('Q2: lanes.create priority', () => {
  it('records the level, who set it (the caller, by its pane) and why; the lane names its owner and reviewer as covered', async () => {
    const r = rig()
    const res = await r.create({ priority: 'urgent', priorityReason: 'deadline 14:00Z', prioritySetter: PM })
    expect(res).toMatchObject({ ok: true, lane: { priority: { level: 'urgent', by: 'Lena T., lane 358/privacy', why: 'deadline 14:00Z', at: NOW } } })
    expect(r.svc.slotLevels()).toEqual([{ paneIds: ['p-oscar', 'p-codex'], priority: { level: 'urgent', by: 'Lena T., lane 358/privacy', why: 'deadline 14:00Z', at: NOW } }])
  })

  it('urgent without a reason is refused and nothing is created; a bad level is refused', async () => {
    const r = rig()
    expect(await r.create({ priority: 'urgent', prioritySetter: PM })).toMatchObject({ ok: false, code: 'bad-input', error: expect.stringContaining('priorityReason') })
    expect(await r.create({ priority: 'asap', prioritySetter: PM })).toMatchObject({ ok: false, code: 'bad-input' })
    // r2 (review 1): a priority from a caller Workspace cannot prove is refused, never credited to anyone.
    expect(await r.create({ priority: 'normal' })).toMatchObject({ ok: false, code: 'priority-unproven' })
    expect(await r.create({ priority: 'normal', prioritySetter: null })).toMatchObject({ ok: false, code: 'priority-unproven' })
    expect(r.store.list()).toEqual([])
  })

  it('no priority: no level, and the lane gives its parties none', async () => {
    const r = rig()
    const res = await r.create()
    expect(res.ok && res.lane.priority).toBeFalsy()
    expect(r.svc.slotLevels()).toEqual([])
  })
})

describe('Q2: lanes.repoint priority', () => {
  it('a level alone changes only the level, in any open state, records a note, and briefs nobody', async () => {
    const r = rig()
    await r.create()
    const before = r.briefs.length, repoints = r.store.get('358/privacy')!.repoints
    const res = await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: "the founder's ask", prioritySetter: PM }, 'p-pm')
    expect(res).toMatchObject({ ok: true, lane: { priority: { level: 'urgent', why: "the founder's ask", by: 'Lena T., lane 358/privacy' } } })
    expect(r.store.get('358/privacy')!.repoints, 'not a re-point: no brief withdrawn, no round').toBe(repoints)
    expect(r.briefs.length).toBe(before)
    expect(r.store.get('358/privacy')!.events.at(-1)).toMatchObject({ kind: 'note', detail: "slot priority urgent: the founder's ask (by Lena T.)" })
  })

  it('only its proven lead or integrator may set it; an unproven or unknown caller is refused; a closed lane refuses', async () => {
    const r = rig()
    await r.create()
    expect(await r.svc.repoint('358/privacy', { priority: 'normal', prioritySetter: { paneId: 'p-oscar', name: 'Oscar B.' } }, 'p-oscar')).toMatchObject({ ok: false, code: 'not-lead' })
    // r2 (review 1): an unresolved caller (null) passed the steward check in round 1 as "the human"; a claimed lead
    // header without its pane token too.
    expect(await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: 'mine first' }, null)).toMatchObject({ ok: false, code: 'priority-unproven' })
    expect(await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: 'mine first', prioritySetter: { paneId: 'p-oscar', name: 'Oscar B.' } }, 'p-pm')).toMatchObject({ ok: false, code: 'not-lead' })
    expect(r.svc.slotLevels()).toEqual([])
    await r.svc.drop('358/privacy', 'p-pm', 'moved elsewhere')
    expect(await r.svc.repoint('358/privacy', { priority: 'normal', prioritySetter: PM }, 'p-pm')).toMatchObject({ ok: false })
    expect(r.svc.slotLevels()).toEqual([])
  })

  it('r2 (review 5): a mixed repoint writes nothing unless the whole of it applies; then the level is on the record', async () => {
    const r = rig()
    await r.create()
    const events = () => r.store.get('358/privacy')!.events.length
    const n = events()
    expect(await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: 'deadline 14:00Z', tier: 9, prioritySetter: PM }, 'p-pm')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: 'deadline 14:00Z', target: 'no-such-branch', prioritySetter: PM }, 'p-pm')).toMatchObject({ ok: false, error: expect.stringContaining('nothing was changed') })
    expect(r.store.get('358/privacy')!.priority ?? null).toBeNull()
    expect(events(), 'no note event for a level that was never set').toBe(n)
    expect(r.svc.slotLevels()).toEqual([])
    const ok = await r.svc.repoint('358/privacy', { priority: 'urgent', priorityReason: 'deadline 14:00Z', target: 'main', prioritySetter: PM }, 'p-pm')
    expect(ok).toMatchObject({ ok: true, lane: { target: 'main', priority: { level: 'urgent', why: 'deadline 14:00Z' } } })
    expect(r.store.get('358/privacy')!.events.at(-1)).toMatchObject({ kind: 'note', detail: 'slot priority urgent: deadline 14:00Z (by Lena T.)' })
  })
})
