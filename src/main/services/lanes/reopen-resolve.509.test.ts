import { describe, expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneRecord } from './schema'

/**
 * 509 item 5 (26 Oct): after a PASS a follow-up delivery is refused (409: "a follow-up slice goes on a new lane"), and a
 * lane in `escalated` cannot be merged or staged even after the missing approval arrives. Leads worked around both in
 * notes. Now the lane's lead (or the human) has two commands, each recorded ON the lane (`decisions`, an event):
 *  - reopen(reason): passed or escalated → working. The owner is told why; an approval of the old content no longer
 *    counts, so the follow-up is reviewed (and judged, for a visible lane) like any delivery.
 *  - resolve(reason): escalated → passed on the current green delivery, e.g. once the missing approval arrived; the
 *    integrator is briefed as on any PASS and the escalation's Needs-you item is retired. Never by the lane's author.
 */
const NOW = 1_793_040_000_000
const SHA = 'a'.repeat(64)

function rig() {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const escalated: string[] = [], retired: string[] = []
  const exists = new Set(['/base', '/BRIEF.md', '/p.patch', '/R.md', '/REVIEW.md'])
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered' as const, detail: '' } },
    runGate: async () => ({ ok: true, summary: 'tests passed', durationMs: 1 }),
    sha256: async () => SHA, fileExists: (p) => exists.has(p), inbox: () => {},
    escalate: (r) => { escalated.push(r.id) },
    escalationSettled: (r: LaneRecord) => { retired.push(r.id) },
    now: () => clock.now, log: { info() {}, warn() {} },
  }
  const svc = new LaneService(ports)
  const lane = (visible = false) => svc.create({ id: '509/follow', title: 'fleet plumbing', owner: 'p-leo', reviewer: 'p-rev', integrator: 'p-lena', base: '/base', brief: '/BRIEF.md', ...(visible ? { visible: true } : {}) }, 'p-lena')
  const deliver = () => svc.deliver('509/follow', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-leo')
  const review = (verdict: 'PASS' | 'FAIL') => svc.review('509/follow', { verdict, reviewPath: '/REVIEW.md', ...(verdict === 'FAIL' ? { required: ['the founder has not approved the card yet'] } : {}) }, 'p-rev')
  const get = () => store.get('509/follow')!
  return { svc, store, briefs, escalated, retired, lane, deliver, review, get, clock }
}

describe('509 item 5 · lanes.reopen: a follow-up after a PASS', () => {
  it('the lead reopens a passed lane with a reason; the owner is told; the follow-up is delivered and reviewed again', async () => {
    const r = rig()
    await r.lane(); await r.deliver(); await r.review('PASS')
    expect(r.get().state).toBe('passed')
    expect(await r.deliver()).toMatchObject({ ok: false, code: 'illegal-transition' }) // still: a PASS is not silently replaced
    const res = await r.svc.reopen('509/follow', 'p-lena', 'item 6 (monitor interpreter) added to this lane by the PM')
    expect(res).toMatchObject({ ok: true, lane: { state: 'working', round: 1 } })
    expect(r.get().decisions).toEqual([expect.objectContaining({ kind: 'reopen', by: 'p-lena', reason: 'item 6 (monitor interpreter) added to this lane by the PM', from: 'passed', round: 1 })])
    expect(r.get().events.find((e) => e.kind === 'working' && /reopened by p-lena: item 6/.test(e.detail ?? ''))).toBeTruthy()
    const told = r.briefs.filter((b) => b.to === 'p-leo').at(-1)!
    expect(told.text).toMatch(/Lane 509\/follow was reopened by p-lena: item 6 \(monitor interpreter\) added to this lane by the PM\..*workspace\.lanes\.deliver/)
    expect(await r.deliver()).toMatchObject({ ok: true, lane: { state: 'delivered', round: 1 } })
    expect(await r.review('PASS')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })

  it('a visible lane\'s approval was for the old content: after a reopen the follow-up needs its own card', async () => {
    const r = rig()
    await r.lane(true); await r.deliver(); await r.review('PASS')
    r.store.put({ ...r.get(), judge: { cardId: 'card-1', title: 'interpreter card', choice: 'Approve', verdict: 'approve', comment: null, round: 1, at: NOW } })
    expect(await r.svc.stage('509/follow', 'p-lena')).toMatchObject({ ok: true }) // approved: the integrator may stage it
    const s = rig()
    await s.lane(true); await s.deliver(); await s.review('PASS')
    s.store.put({ ...s.get(), judge: { cardId: 'card-1', title: 'interpreter card', choice: 'Approve', verdict: 'approve', comment: null, round: 1, at: NOW } })
    await s.svc.reopen('509/follow', 'p-lena', 'one more fix on the same card')
    await s.deliver(); await s.review('PASS')
    expect(await s.svc.stage('509/follow', 'p-lena')).toMatchObject({ ok: false, code: 'judge-pending' })
    expect(s.briefs.at(-1)).toMatchObject({ to: 'p-leo', kind: 'judge' })
  })

  it('who: the lead or the human, with a reason; never the owner, the reviewer or another pane; not from an open state', async () => {
    const r = rig()
    await r.lane(); await r.deliver(); await r.review('PASS')
    for (const who of ['p-leo', 'p-rev', 'p-stranger']) expect(await r.svc.reopen('509/follow', who, 'x'), who).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.reopen('509/follow', 'p-lena', '  ')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.reopen('509/follow', null, 'the founder asked for one more change')).toMatchObject({ ok: true, lane: { state: 'working' } })
    expect(await r.svc.reopen('509/follow', 'p-lena', 'again')).toMatchObject({ ok: false, code: 'illegal-transition' })
  })
})

describe('509 item 5 · lanes.resolve: an escalated lane the lead rules on', () => {
  async function escalatedLane() {
    const r = rig()
    await r.lane(); await r.deliver(); await r.review('FAIL')
    await r.deliver(); await r.review('FAIL')
    expect(r.get().state).toBe('escalated')
    expect(r.escalated).toEqual(['509/follow'])
    return r
  }

  it('the missing approval arrived: the lead resolves it as passed; recorded; the integrator is briefed; the Needs-you is retired; it stages', async () => {
    const r = await escalatedLane()
    expect(await r.svc.stage('509/follow', 'p-lena')).toMatchObject({ ok: false, code: 'illegal-transition' })
    const res = await r.svc.resolve('509/follow', 'p-lena', 'the founder approved card 1d6c932d; both FAILs were only the missing approval')
    expect(res).toMatchObject({ ok: true, lane: { state: 'passed' } })
    expect(r.get().decisions).toEqual([expect.objectContaining({ kind: 'resolve', by: 'p-lena', from: 'escalated', round: 2 })])
    expect(r.get().required).toEqual([])
    expect(r.retired).toEqual(['509/follow'])
    expect(r.briefs.at(-1)).toMatchObject({ to: 'p-lena', kind: 'passed' })
    expect(await r.svc.stage('509/follow', 'p-lena')).toMatchObject({ ok: true, lane: { state: 'staged' } })
  })

  it('reopen from escalated is another round: the next FAIL escalates again; the old escalation item is retired', async () => {
    const r = await escalatedLane()
    expect(await r.svc.reopen('509/follow', 'p-lena', 'one more round with a different approach')).toMatchObject({ ok: true, lane: { state: 'working', round: 3 } })
    expect(r.retired).toEqual(['509/follow'])
    await r.deliver(); await r.review('FAIL')
    expect(r.get().state).toBe('escalated')
  })

  it('never by the author, never from another state, never on a red or missing gate result', async () => {
    const r = await escalatedLane()
    expect(await r.svc.resolve('509/follow', 'p-leo', 'mine is fine')).toMatchObject({ ok: false, code: 'not-lead' })
    const open = rig(); await open.lane(); await open.deliver()
    expect(await open.svc.resolve('509/follow', 'p-lena', 'x')).toMatchObject({ ok: false, code: 'illegal-transition' })
    r.store.put({ ...r.get(), gate: 'npm test', gateResult: { ok: false, summary: 'tests failed', durationMs: 1 } as LaneRecord['gateResult'] })
    expect(await r.svc.resolve('509/follow', 'p-lena', 'approved')).toMatchObject({ ok: false, code: 'gate-pending' })
  })
})
