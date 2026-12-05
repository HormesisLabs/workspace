import { describe, expect, it } from 'vitest'
import type { Express, Request } from 'express'
import { LeadBus, WAKE_DIGEST_EVERY_MS, type LeadBusPorts, type LeadEvent } from './lead-events'
import { newLane } from './machine'
import { NUDGE_DUE_PASSED_MS, NUDGE_NO_BRIEF_MS, NUDGE_PASSED_MS, nudgesDue, openWork, wakeDigestKeyed } from './open-work'
import { installLanesApi } from './routes'
import { LaneService, parseHoldUntil, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneBranch, LaneRecord } from './schema'

/**
 * 656 (BirdBite BigLead, 18 Nov): lane nudges and "[my lanes]" digests woke ~600k-token leads every 10–20 min.
 * 1. `lanes.hold({ id, until, reason })`: no nudge, no digest line until the date, then ONE nudge.
 * 2. A nudge that is not due goes to the lead's inbox (rides its next message), never a wake of its own; the digest
 *    at most once per 6 h per lead, and only when it changed.
 * 3. A lane only the human can move: one Needs-you item, never a nudge to the lead.
 */
const NOW = Date.parse('2026-11-18T12:00:00Z')
const H = 3_600_000
const D = 24 * H
const B: LaneBranch = { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' }

function rig(over: Partial<LaneServicePorts> = {}) {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const lead: Array<{ kind: string; line: string; quiet: boolean }> = []
  const human: Array<{ id: string; line: string }> = []
  const settled: string[] = []
  const leadBus = { emit: (r: LaneRecord, kind: string, extra?: { reason?: string; quiet?: boolean }) => { lead.push({ kind, line: extra?.reason ?? r.id, quiet: extra?.quiet === true }); return null }, note() {}, watch: () => ({ events: [], cursor: 0 }) } as unknown as LeadBus
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id === 'pm' ? 'Lena T.' : id === 'big' ? 'BigLead' : id, projectId: 'p', lastOutputAt: null }),
    brief: async () => ({ status: 'delivered', detail: 'typed' }),
    runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
    sha256: async () => 'a'.repeat(64), fileExists: () => true, escalate: () => {}, inbox: () => {},
    docsFacts: () => ({ status: { path: '/p/STATUS.md', ageMs: 3 * H }, index: '/p/docs/INDEX.md' }),
    humanNudge: (r, line) => { human.push({ id: r.id, line }) },
    humanNudgeSettled: (r) => { settled.push(r.id) },
    leadBus, now: () => clock.now, log: { info() {}, warn() {} },
    ...over,
  }
  const svc = new LaneService(ports)
  /** BirdBite's shape: the lead (BigLead) opened it, the PM integrates. */
  const put = (id: string, o: Partial<LaneRecord> = {}): LaneRecord => {
    const l = newLane({ id, title: id, project: 'p', release: null, owner: { paneId: `o-${id}`, sessionId: null, name: `Owner ${id}` }, reviewer: { paneId: 'rv', sessionId: null, name: 'Rev' }, integrator: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, lead: { paneId: 'big', sessionId: null, name: 'BigLead' }, base: '/repo', baseSha: null, brief: '/B.md', gate: '' }, clock.now)
    const r = { ...l, ...o }
    store.put(r)
    return r
  }
  const passed = (id: string, o: Partial<LaneRecord> = {}) => put(id, { state: 'passed', artifacts: { patch: null, sha: B.head, report: '/R.md', review: '/V.md', branch: B }, ...o })
  return { svc, store, lead, human, settled, clock, put, passed }
}

describe('656 item 1: lanes.hold', () => {
  it('the lead or the human holds; the owner, the reviewer and another pane are refused; dates are checked', async () => {
    const r = rig()
    r.passed('b/held', { stateSince: NOW - 2 * H })
    expect(await r.svc.hold('b/held', 'o-b/held', { until: '2026-12-08', reason: 'x' })).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.hold('b/held', 'rv', { until: '2026-12-08', reason: 'x' })).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.hold('b/held', 'big', { until: '2026-11-17', reason: 'x' })).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.hold('b/held', 'big', { until: '2027-06-01', reason: 'x' })).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.hold('b/held', 'big', { until: 'next week', reason: 'x' })).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.hold('b/held', 'big', { until: '2026-12-08' })).toMatchObject({ ok: false, code: 'bad-input' })
    const ok = await r.svc.hold('b/held', 'big', { until: '2026-12-08', reason: '8–10 Dec release' })
    expect(ok).toMatchObject({ ok: true })
    expect(r.store.get('b/held')!.hold).toMatchObject({ until: Date.parse('2026-12-08T23:59:59.999Z'), reason: '8–10 Dec release', by: 'big', byName: 'BigLead' })
    expect(r.store.get('b/held')!.events.at(-1)).toMatchObject({ kind: 'held', detail: 'held until 2026-12-08 by BigLead: 8–10 Dec release' })
    // The human (no calling pane) too, and `until: null` releases.
    expect(await r.svc.hold('b/held', null, { until: null })).toMatchObject({ ok: true })
    expect(r.store.get('b/held')!.hold).toBeNull()
    expect(r.store.get('b/held')!.events.at(-1)!.kind).toBe('hold-released')
    expect(await r.svc.hold('b/held', null, { until: '2026-12-01T09:00:00Z', reason: 'founder: after the release' })).toMatchObject({ ok: true })
    // A closed lane has nothing to hold.
    r.put('b/done', { state: 'shipped' })
    expect(await r.svc.hold('b/done', 'big', { until: '2026-12-08', reason: 'x' })).toMatchObject({ ok: false, code: 'illegal-transition' })
    expect(parseHoldUntil('2026-02-30')).toBeNull()
  })

  it('while held: no nudge, no digest line, "held until … (reason)" in open work; on the date ONE nudge that wakes, then nothing', async () => {
    const r = rig()
    r.passed('b/held', { stateSince: NOW - 2 * H })
    r.passed('b/free', { stateSince: NOW - 2 * H })
    await r.svc.hold('b/held', 'big', { until: '2026-12-08', reason: '8–10 Dec release' })
    r.clock.now += 3 * D // past 12 h and 48 h
    // 694 5a item 4: the 48 h nudge of a lane with its own integrator goes to that integrator, not the lead.
    expect(r.svc.nudgeTick().map((x) => [x.id, x.to])).toEqual([['b/free', 'integrator']])
    expect(r.lead).toEqual([])
    const rows = r.svc.openWorkFor('p')
    expect(rows.find((x) => x.id === 'b/held')).toMatchObject({ note: 'held until 8 Dec (8–10 Dec release); passed, not shipped', heldUntil: Date.parse('2026-12-08T23:59:59.999Z') })
    const digest = r.svc.wakeDigestFor('big')!.text
    expect(digest).not.toMatch(/- b\/held/)
    expect(digest.split('\n')[0]).toBe('[my lanes] 1 open, oldest 3 d (+1 held):')
    expect(digest).toMatch(/^held: 1 lane, first ends 8 Dec/m)
    // The date: one nudge, due (it wakes), standing for the passed and passed-due rules too.
    r.lead.length = 0
    r.clock.now = Date.parse('2026-12-09T00:00:01Z')
    expect(r.svc.nudgeTick().filter((x) => x.id === 'b/held')).toEqual([{ id: 'b/held', key: `hold-ended@${Date.parse('2026-12-08T23:59:59.999Z')}`, to: 'wake' }])
    // 694 5a r2: what is due with it is the 48 h line (the 12 h one is gone).
    expect(r.lead).toEqual([{ kind: 'nudge', quiet: false, line: 'b/held: the hold until 8 Dec (8–10 Dec release) ended: passed, not shipped; passed 494 h ago and is still not shipped: merge, stage or drop it, or hold it until a date (workspace.lanes.hold)' }])
    r.clock.now += 10 * D
    expect(r.svc.nudgeTick().filter((x) => x.id === 'b/held')).toEqual([])
    expect(r.svc.wakeDigestFor('big')!.text).toMatch(/- b\/held passed/)
  })

  it('HTTP: POST /api/lanes/:id/hold → service.hold with the caller', async () => {
    const r = rig()
    r.passed('b/http')
    const routes = new Map<string, (req: unknown, res: unknown) => unknown>()
    const app = { get: (p: string, _a: unknown, h: never) => routes.set(`GET ${p}`, h), post: (p: string, _a: unknown, h: never) => routes.set(`POST ${p}`, h) } as unknown as Express
    installLanesApi(app, (() => {}) as never, { service: () => r.svc, callerPaneId: (req) => (req as Request).header('x-hormesis-source-pane') ?? null })
    const call = async (body: unknown, pane?: string) => {
      let status = 200, out: unknown
      const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
      await routes.get('POST /api/lanes/:id/hold')!({ body, params: { id: 'b/http' }, query: {}, header: (n: string) => (n.toLowerCase() === 'x-hormesis-source-pane' ? pane : undefined) }, res)
      return { status, body: out as { ok: boolean } }
    }
    expect((await call({ until: '2026-12-08', reason: 'release' }, 'o-b/http')).status).toBe(403)
    expect((await call({ until: '2026-12-08', reason: 'release' }, 'big'))).toMatchObject({ status: 200, body: { ok: true } })
    expect(r.store.get('b/http')!.hold?.reason).toBe('release')
  })
})

describe('656 item 2: nudges go to the inbox unless due; the digest every 6 h at most, only when changed', () => {
  it('who hears what: inbox for a lane another integrator owns; a wake when it waits on the lead, passed > 48 h, or no brief', () => {
    const r = rig()
    const at = (o: Partial<LaneRecord>) => ({ ...r.passed('x'), stateSince: NOW - NUDGE_PASSED_MS - H, ...o })
    // 694 5a r2 (review fix 5): one nudge per passed episode, at 48 h: nothing at 13 h, whoever integrates.
    expect(nudgesDue(at({}), NOW).map((n) => n.to)).toEqual([])
    expect(nudgesDue(at({ integrator: { paneId: 'big', sessionId: null, name: 'BigLead' } }), NOW).map((n) => n.to)).toEqual([])
    // 48 h on, with no hold: the due one only (it covers the 12 h line it was never sent).
    // 694 5a item 4: that due one goes to the lane's own integrator (here not the lead); with lead = integrator, a wake.
    expect(nudgesDue(at({ stateSince: NOW - NUDGE_DUE_PASSED_MS - H }), NOW)).toEqual([expect.objectContaining({ key: `passed-due@${NOW - NUDGE_DUE_PASSED_MS - H}`, to: 'integrator' })])
    expect(nudgesDue(at({ stateSince: NOW - NUDGE_DUE_PASSED_MS - H, integrator: { paneId: 'big', sessionId: null, name: 'BigLead' } }), NOW).map((n) => n.to)).toEqual(['wake'])
    const assigned = { ...r.put('y'), stateSince: NOW - NUDGE_NO_BRIEF_MS - H }
    expect(nudgesDue(assigned, NOW).map((n) => [n.key.split('@')[0], n.to])).toEqual([['no-brief', 'wake']])
    const working = { ...r.put('z', { state: 'working' }), stateSince: NOW - 25 * H }
    expect(nudgesDue(working, NOW).map((n) => [n.key.split('@')[0], n.to])).toEqual([['no-delivery', 'inbox']])
  })

  it('the service sends a quiet nudge to the bus as quiet, and records where it went', () => {
    const r = rig()
    // 694 5a r2: the 12 h passed line is gone; a working lane with no delivery for 25 h is the quiet one now.
    r.put('b/1', { state: 'working', stateSince: NOW - 25 * H })
    expect(r.svc.nudgeTick()).toEqual([{ id: 'b/1', key: `no-delivery@${NOW - 25 * H}`, to: 'inbox' }])
    expect(r.lead).toEqual([expect.objectContaining({ kind: 'nudge', quiet: true })])
    expect(r.store.get('b/1')!.events.at(-1)!.detail).toMatch(/^to the inbox: b\/1: Owner b\/1 has worked 25 h/)
  })

  function bus(over: Partial<LeadBusPorts> = {}) {
    const sent: string[] = []
    let now = NOW
    const timers: Array<() => void> = []
    const saved: LeadEvent[][] = []
    const open = new Set(['b/1', 'b/2', 'b/3'])
    let digest: { text: string; key: string } = { text: '[my lanes] A', key: 'A' }
    let status: 'delivered' | 'parked' | 'failed' = 'parked'
    const b = new LeadBus({
      leadPane: () => ({ sessionId: 's-big', archived: false, name: 'BigLead' }),
      send: async (_s, text) => { sent.push(text); return { status, detail: 'hook' } },
      now: () => now, setTimer: (fn) => { timers.push(fn); return fn }, clearTimer: () => {},
      wakeDigest: () => digest, laneOpen: (id) => open.has(id),
      digest: { load: () => [], save: (e) => { saved.push(e.map((x) => ({ ...x }))) } },
      ...over,
    })
    const fire = async () => { while (timers.length) timers.shift()!(); await new Promise((res) => setTimeout(res, 0)) }
    return { b, sent, timers, fire, saved, open, tick: (ms: number) => { now += ms }, setDigest: (d: typeof digest) => { digest = d }, setStatus: (s: typeof status) => { status = s } }
  }

  it('LeadBus: a quiet nudge opens no message; it rides the lead\'s next message, once; closed lanes and failures are handled', async () => {
    const r = rig()
    const lane = (id: string) => ({ ...r.passed(id), lead: { paneId: 'big', sessionId: null, name: 'BigLead' } })
    const t = bus()
    const ev = t.b.emit(lane('b/1'), 'nudge', { reason: 'b/1 passed 13 h ago and is not shipped', quiet: true })!
    expect(ev.delivery).toBe('inbox')
    expect(t.timers).toHaveLength(0)
    await t.fire()
    expect(t.sent).toEqual([])
    t.b.emit(lane('b/2'), 'nudge', { reason: 'b/2 quiet', quiet: true })
    t.b.emit(lane('b/3'), 'nudge', { reason: 'b/3 quiet', quiet: true })
    t.open.delete('b/2') // shipped meanwhile
    expect(t.b.inboxCount('big')).toBe(3)
    // Something else wakes the lead (a delivery on another lane): the inbox rides that message.
    t.b.emit(lane('b/9'), 'delivered')
    await t.fire()
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]).toMatch(/^\[lanes\] b\/9 delivered r1/)
    expect(t.sent[0]).toMatch(/\[lanes\] waiting for you \(sent with this message, never a wake of their own\):\n- nudge: b\/1 passed 13 h ago and is not shipped\n- nudge: b\/3 quiet/)
    expect(t.sent[0]).not.toMatch(/b\/2 quiet/)
    expect(t.b.inboxCount('big')).toBe(0)
    expect(t.b.__digest().map((e) => [e.laneId, e.delivery])).toEqual([['b/1', 'parked'], ['b/2', 'held'], ['b/3', 'parked'], ['b/9', 'parked']])
    // A failed message leaves its inbox lines for the next one.
    t.b.emit(lane('b/1'), 'nudge', { reason: 'again', quiet: true })
    t.setStatus('failed')
    t.b.emit(lane('b/9'), 'failed'); await t.fire()
    expect(t.b.inboxCount('big')).toBe(1)
  })

  it('r2: a flush that overlaps an unresolved send does not take the same inbox line; a failed first send gives it back, once', async () => {
    const r = rig()
    const lane = (id: string) => ({ ...r.passed(id), lead: { paneId: 'big', sessionId: null, name: 'BigLead' } })
    const sent: string[] = []
    const held: Array<(v: { status: 'delivered' | 'parked' | 'failed'; detail: string }) => void> = []
    const timers: Array<() => void> = []
    const b = new LeadBus({
      leadPane: () => ({ sessionId: 's-big', archived: false, name: 'BigLead' }),
      // The first send stays unresolved until the test resolves it; later sends resolve at once.
      send: (_s, text) => { sent.push(text); return sent.length === 1 ? new Promise((res) => { held.push(res) }) : Promise.resolve({ status: 'parked' as const, detail: 'hook' }) },
      now: () => NOW, setTimer: (fn) => { timers.push(fn); return fn }, clearTimer: () => {}, laneOpen: () => true,
    })
    const fire = async () => { while (timers.length) timers.shift()!(); await new Promise((res) => setTimeout(res, 0)) }
    b.emit(lane('b/1'), 'nudge', { reason: 'QUIET-LINE', quiet: true })
    b.emit(lane('b/8'), 'delivered'); await fire()
    expect(held).toHaveLength(1)
    expect(sent[0]).toMatch(/QUIET-LINE/)
    b.emit(lane('b/9'), 'delivered'); await fire()
    expect(sent).toHaveLength(2)
    expect(sent[1], 'the line is claimed by the send in flight').not.toMatch(/QUIET-LINE/)
    // The first send fails: the line is back in the inbox and rides the next message, once.
    held[0]({ status: 'failed', detail: 'x' }); await new Promise((res) => setTimeout(res, 0))
    expect(b.inboxCount('big')).toBe(1)
    b.emit(lane('b/9'), 'failed'); await fire()
    expect(sent.filter((t) => t.includes('QUIET-LINE'))).toHaveLength(2)
    expect(sent[2]).toMatch(/QUIET-LINE/)
    expect(b.inboxCount('big')).toBe(0)
  })

  it('LeadBus: a must-wake event is never quiet; inbox lines survive a restart; a SessionStart takes them', async () => {
    const r = rig()
    const esc = { ...r.put('b/1', { state: 'escalated' }), lead: { paneId: 'big', sessionId: null, name: 'BigLead' } }
    const t = bus()
    expect(t.b.emit(esc, 'escalated', { quiet: true })!.delivery).toBe('pending')
    const quiet = t.b.emit({ ...esc, state: 'passed' }, 'nudge', { reason: 'q', quiet: true })!
    const rows = t.saved.at(-1)!
    const again = new LeadBus({ leadPane: () => null, send: async () => ({ status: 'delivered', detail: '' }), now: () => NOW, setTimer: () => 0, clearTimer: () => {}, laneOpen: () => true, wakeDigest: () => null, digest: { load: () => rows, save: () => {} } })
    expect(again.__digest().find((e) => e.seq === quiet.seq)!.delivery).toBe('inbox')
    const start = again.sessionStartText('big')!
    expect(start.text).toMatch(/waiting for you[^\n]*\n- nudge: q$/)
    start.settle('delivered')
    expect(again.inboxCount('big')).toBe(0)
    expect(again.sessionStartText('big')).toBeNull()
  })

  it('the digest: at most once per 6 h per lead, and only when it changed', async () => {
    const r = rig()
    const lane = { ...r.passed('b/1'), lead: { paneId: 'big', sessionId: null, name: 'BigLead' } }
    const t = bus()
    const has = () => t.sent.at(-1)!.includes('[my lanes]')
    t.b.emit(lane, 'delivered'); await t.fire(); expect(has()).toBe(true)
    t.tick(20 * 60_000); t.setDigest({ text: '[my lanes] B', key: 'B' })
    t.b.emit(lane, 'failed'); await t.fire(); expect(has(), 'changed, but within 6 h').toBe(false)
    t.tick(WAKE_DIGEST_EVERY_MS); t.setDigest({ text: '[my lanes] A older', key: 'A' })
    t.b.emit(lane, 'passed'); await t.fire(); expect(has(), 'the same rows, only older: not again').toBe(false)
    t.setDigest({ text: '[my lanes] C', key: 'C' })
    t.b.emit(lane, 'staged'); await t.fire(); expect(has(), 'changed and 6 h on').toBe(true)
    expect(t.b.wakeDigestNow('big'), 'the SessionStart shares the limit').toBeNull()
  })

  it('the digest key ignores ages and STATUS.md\'s age, and changes when a row changes', () => {
    const r = rig()
    const lanes = [r.passed('b/1', { stateSince: NOW - 3 * H }), r.put('b/2', { state: 'working', stateSince: NOW - H })]
    const at = (now: number, ls = lanes, statusAge = 3 * H) => wakeDigestKeyed({ rows: openWork({ lanes: ls, now }), status: { path: '/S.md', ageMs: statusAge }, index: '/I.md', now })
    expect(at(NOW + 5 * H, lanes, 9 * H).key).toBe(at(NOW).key)
    expect(at(NOW + 5 * H).text).not.toBe(at(NOW).text)
    expect(at(NOW, [lanes[0], { ...lanes[1], state: 'delivered' }]).key).not.toBe(at(NOW).key)
  })
})

describe('656 item 3: a lane only the human can move', () => {
  it('passed with no integrator: one Needs-you item, nothing to the lead; settled when the lane moves', async () => {
    const r = rig()
    r.passed('b/human', { integrator: null, stateSince: NOW - NUDGE_PASSED_MS - H })
    expect(r.svc.nudgeTick()).toEqual([{ id: 'b/human', key: `human@${NOW - NUDGE_PASSED_MS - H}`, to: 'human' }])
    expect(r.human).toEqual([{ id: 'b/human', line: 'b/human passed 13 h ago and only the human can merge or stage it (no integrator)' }])
    r.clock.now += 3 * D
    expect(r.svc.nudgeTick(), 'once: not again at 48 h').toEqual([])
    expect(r.lead).toEqual([])
    expect(await r.svc.drop('b/human', null, 'not wanted')).toMatchObject({ ok: true })
    expect(r.settled).toEqual(['b/human'])
  })

  it('a judge card open is already its Needs-you item: no nudge to anyone', () => {
    const r = rig()
    const l = r.passed('b/card', { visible: true, judgeCardId: 'card-1', stateSince: NOW - 3 * D })
    expect(nudgesDue(l, NOW)).toEqual([])
  })
})
