import { describe, it, expect, beforeEach } from 'vitest'
import { LEAD_COALESCE_MS, LEAD_ROUTES, LeadBus, formatLeadMessage, leadLine, type LeadBusPorts } from './lead-events'
import { newLane } from './machine'
import { approxTokens, type LaneRecord } from './schema'
import { LaneService, type LaneServicePorts } from './service'
import { fileLeadDigest, MemoryLaneStore } from './store'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { judgeVerdict, transition } from './machine'
import { briefFor } from './events'
import { founderBrief } from './board'

const NOW = 1_800_000_000_000
const SHA = 'a'.repeat(64)

function lane(id = '154/lead-events', over: Partial<LaneRecord> = {}): LaneRecord {
  return { ...newLane({
    id, title: 'Lead events', project: 'hw', release: 154,
    owner: { paneId: 'p-o', sessionId: 's-o', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', sessionId: 's-r', name: 'Priya Z.' }, integrator: { paneId: 'p-i', sessionId: 's-i', name: 'Sam' },
    lead: { paneId: 'p-lead', sessionId: 's-lead', name: 'Orchestrator' }, base: '/b', baseSha: null, brief: '/B.md', gate: '',
  }, NOW), ...over }
}

interface Fake { ports: LeadBusPorts; sent: Array<{ sessionId: string; text: string }>; timers: Array<{ fn: () => void; ms: number; cleared: boolean }>; clock: { now: number }; lead: { sessionId: string; archived: boolean; name: string } | null; status: 'delivered' | 'parked' | 'failed' }
function fake(): Fake {
  const f: Fake = { ports: null as unknown as LeadBusPorts, sent: [], timers: [], clock: { now: NOW }, lead: { sessionId: 's-lead', archived: false, name: 'Orchestrator' }, status: 'delivered' }
  f.ports = {
    leadPane: () => f.lead,
    send: async (sessionId, text) => { f.sent.push({ sessionId, text }); return { status: f.status, detail: f.status === 'parked' ? 'someone has typed in this pane' : 'hook' } },
    now: () => f.clock.now,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; f.timers.push(t); return t },
    clearTimer: (h) => { (h as { cleared: boolean }).cleared = true },
  }
  return f
}
const fire = async (f: Fake) => { for (const t of f.timers.filter((x) => !x.cleared)) { t.cleared = true; t.fn() } await new Promise((r) => setTimeout(r, 0)) }

describe('lead routing table', () => {
  it('routes exactly the transitions that change the lead\'s next move; founder gates reach the lead only as an outcome', () => {
    const routed = Object.entries(LEAD_ROUTES).filter(([, v]) => v).map(([k]) => k).sort()
    // 482: a nudge (passed too long, no brief, no delivery) is the lead's next move too.
    expect(routed).toEqual(['delivered', 'escalated', 'failed', 'judge-decided', 'nudge', 'passed', 'review-unavailable', 'shipped', 'staged', 'stalled'])
    for (const k of ['assigned', 'working', 'reviewing', 'gate-passed', 'gate-failed', 'dropped', 'judge-posted']) expect(LEAD_ROUTES[k], k).toBe(false)
  })

  it('every line is ≤ 80 tokens, starts with the lane id, and carries a pointer or reason — never a diff', () => {
    const long = lane('154/a-very-long-lane-identifier-for-the-budget-test', {
      round: 3, artifacts: { patch: '/p', sha: SHA, report: '/R', review: '/Users/alexmorgan/Work/HormesisWorkspace/tmp/next154/lead-events/REVIEW-round-3-with-a-long-name.md' },
      required: ['x'.repeat(400), 'second'], stalled: 'reviewing for 50 min without a verdict',
    })
    for (const k of ['delivered', 'passed', 'failed', 'escalated', 'stalled', 'staged', 'shipped', 'judge-decided'] as const) {
      const line = leadLine(long, k, { reason: 'reviewing for 50 min', choice: 'approve', cardTitle: 'Render: Home at Mid zoom '.repeat(10) })
      expect(approxTokens(line), `${k}: ${approxTokens(line)}`).toBeLessThanOrEqual(80)
      expect(line.startsWith(long.id)).toBe(true)
      expect(line).not.toMatch(/diff --git|\n/)
    }
    expect(leadLine(lane(), 'failed', {})).toMatch(/FAIL r1: see review; owner briefed/)
    expect(leadLine(lane('x', { required: ['toast 5 s', 'Esc'] }), 'failed')).toMatch(/FAIL r1: toast 5 s \(\+1\)/)
    expect(leadLine(lane(), 'judge-decided', { cardTitle: 'Home render', choice: 'approve' })).toBe('154/lead-events: founder decided "Home render" → approve')
  })
})

describe('LeadBus', () => {
  let f: Fake
  let bus: LeadBus
  beforeEach(() => { f = fake(); bus = new LeadBus(f.ports) })

  it('coalesces events to the same lead within 60 s into ONE draft-safe message', async () => {
    bus.emit(lane('154/a'), 'delivered')
    f.clock.now += 20_000
    bus.emit(lane('154/b'), 'passed')
    bus.emit(lane('154/a'), 'failed')
    expect(f.timers).toHaveLength(1)
    expect(f.timers[0].ms).toBe(LEAD_COALESCE_MS)
    expect(f.sent).toEqual([])
    await fire(f)
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0].sessionId).toBe('s-lead')
    expect(f.sent[0].text).toMatch(/^\[lanes\] 3 lane events:\n- 154\/a delivered r1.*\n- 154\/b PASSED r1.*\n- 154\/a FAIL r1/)
    expect(bus.__digest().map((e) => e.delivery)).toEqual(['delivered', 'delivered', 'delivered'])
    // the next event opens a new window
    bus.emit(lane('154/c'), 'staged')
    expect(f.timers.filter((t) => !t.cleared)).toHaveLength(1)
    await fire(f)
    expect(f.sent[1].text).toBe('[lanes] 154/c staged')
  })

  it('different leads get separate messages; unrouted kinds and lanes without a lead are not recorded', async () => {
    bus.emit(lane('154/a'), 'delivered')
    bus.emit(lane('154/b', { lead: { paneId: 'p-lead-2', sessionId: 's-2', name: 'BIG LEAD' } }), 'escalated')
    expect(bus.emit(lane('154/c', { lead: null }), 'passed')).toBeNull()
    expect(bus.emit(lane('154/d'), 'working' as never)).toBeNull()
    expect(f.timers).toHaveLength(2)
    await fire(f)
    expect(f.sent).toHaveLength(2)
  })

  it('a lead pane with a founder draft: the message parks (the inbox redelivers on idle) and no retry is sent', async () => {
    f.status = 'parked'
    bus.emit(lane(), 'passed')
    await fire(f)
    expect(f.sent).toHaveLength(1)
    expect(bus.__digest()[0].delivery).toBe('parked')
    await fire(f)
    expect(f.sent).toHaveLength(1) // the harness never re-types; WS-027's inbox owns redelivery
  })

  it('548: a sleeping lead is woken for a move only it can make (escalated, or passed/staged as integrator or with none); routine lines stay held', async () => {
    f.lead = { sessionId: 's-lead', archived: true, name: 'Orchestrator' }
    const leadPane = { paneId: 'p-lead', sessionId: 's-lead', name: 'Orchestrator' }
    const cases: Array<[LaneRecord, 'escalated' | 'passed' | 'staged', number]> = [
      [lane('548/esc'), 'escalated', 1],
      [lane('548/own-pass', { integrator: leadPane }), 'passed', 1],
      [lane('548/own-staged', { integrator: leadPane }), 'staged', 1],
      [lane('548/none', { integrator: null }), 'passed', 1],
      [lane('548/other-pass'), 'passed', 0], // its integrator holds the move and is briefed by queueInput
    ]
    for (const [r, kind, sent] of cases) {
      f.sent.length = 0
      const ev = bus.emit(r, kind)!
      await bus.flush('p-lead')
      expect(f.sent.length, r.id).toBe(sent)
      expect(ev.delivery, r.id).toBe(sent ? 'delivered' : 'held')
    }
  })

  it('548: in one window only the waking line is sent, the routine one stays held; a gone lead has nothing to wake', async () => {
    f.lead = { sessionId: 's-lead', archived: true, name: 'Orchestrator' }
    const routine = bus.emit(lane('548/a'), 'delivered')!
    const wake = bus.emit(lane('548/b'), 'escalated')!
    await fire(f)
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0].text).toContain('548/b')
    expect(f.sent[0].text).not.toContain('548/a')
    expect([routine.delivery, wake.delivery]).toEqual(['held', 'delivered'])
    f.sent.length = 0
    f.lead = null
    const gone = bus.emit(lane('548/c'), 'escalated')!
    await fire(f)
    expect(f.sent).toEqual([])
    expect(gone.delivery).toBe('held')
  })

  it('an archived or gone lead gets nothing typed for routine lines; they wait in the digest for lanes.watch', async () => {
    f.lead = { sessionId: 's-lead', archived: true, name: 'Orchestrator' }
    bus.emit(lane('154/a'), 'delivered')
    bus.emit(lane('154/b'), 'failed')
    await fire(f)
    expect(f.sent).toEqual([])
    expect(bus.__digest().map((e) => e.delivery)).toEqual(['held', 'held'])
    f.lead = null
    bus.emit(lane('154/c'), 'shipped')
    await fire(f)
    expect(f.sent).toEqual([])
    const w = bus.watch({ project: 'hw', release: 154 })
    expect(w.events.map((e) => [e.laneId, e.kind, e.delivery])).toEqual([['154/a', 'delivered', 'held'], ['154/b', 'failed', 'held'], ['154/c', 'shipped', 'held']])
    expect(w.cursor).toBe(3)
    expect(bus.watch({ cursor: w.cursor }).events).toEqual([])
    bus.emit(lane('154/d'), 'passed')
    expect(bus.watch({ cursor: w.cursor }).events.map((e) => e.laneId)).toEqual(['154/d'])
    expect(bus.watch({ release: 153 }).events).toEqual([])
    expect(bus.watch({ leadPaneId: 'someone-else' }).events).toEqual([])
  })

  it('formats a single event as one line', () => {
    expect(formatLeadMessage([{ seq: 1, at: 0, laneId: 'x', project: null, release: null, leadPaneId: 'p', kind: 'staged', line: 'x staged', delivery: 'pending' }])).toBe('[lanes] x staged')
  })
})

describe('lane service → lead (per-transition routing, judge link)', () => {
  function service() {
    const f = fake()
    const bus = new LeadBus(f.ports)
    const store = new MemoryLaneStore()
    const ports: LaneServicePorts = {
      store,
      pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
      brief: async () => ({ status: 'delivered', detail: '' }),
      runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
      sha256: async () => SHA, fileExists: () => true, escalate: () => {}, inbox: () => {},
      leadBus: bus, now: () => f.clock.now, log: { info: () => {}, warn: () => {} },
    }
    return { svc: new LaneService(ports), bus, f, store }
  }
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it('create → deliver → gate → FAIL → deliver → PASS → stage → ship: the lead digest holds exactly the routed transitions', async () => {
    const { svc, bus } = service()
    await svc.create({ id: '154/x', title: 'X', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: 'npx tsc' }, 'p-lead')
    await svc.deliver('154/x', { patch: '/p', sha: SHA, report: '/R' }, 'p-o'); await flush()
    await svc.review('154/x', { verdict: 'FAIL', reviewPath: '/REV', required: ['toast 5 s'] }, 'p-r')
    await svc.deliver('154/x', { patch: '/p', sha: SHA, report: '/R' }, 'p-o'); await flush()
    await svc.review('154/x', { verdict: 'PASS', reviewPath: '/REV' }, 'p-r')
    await svc.stage('154/x', 'p-i'); await svc.ship('154/x', 'p-i')
    expect(bus.watch({}).events.map((e) => e.kind)).toEqual(['delivered', 'failed', 'delivered', 'passed', 'staged', 'shipped'])
    expect(bus.watch({}).events.every((e) => e.leadPaneId === 'p-lead')).toBe(true)
  })

  it('stall ticks and escalations reach the lead', async () => {
    const { svc, bus, f } = service()
    await svc.create({ id: '154/s', title: 'S', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '', maxRounds: 1 }, 'p-lead')
    await svc.deliver('154/s', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    f.clock.now += 11 * 60_000
    svc.tick()
    await svc.review('154/s', { verdict: 'FAIL', reviewPath: '/REV', required: ['x'] }, 'p-r')
    expect(bus.watch({}).events.map((e) => e.kind)).toEqual(['delivered', 'stalled', 'escalated'])
  })

  it('a judge card posted by a lane agent is linked (named or inferred); the decision is recorded on the lane and the lead gets only the outcome', async () => {
    const { svc, bus, store } = service()
    await svc.create({ id: '154/j', title: 'J', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    // inferred: the poster owns exactly one open lane
    const linked = await svc.judgePosted({ id: 'card-1', title: 'Render at Mid zoom', paneId: 'p-o' })
    expect(linked?.judgeCardId).toBe('card-1')
    expect(bus.watch({}).events).toEqual([]) // posted: nothing to the lead (the card goes to the founder)
    expect(svc.boardFor('p-lead')!.decisions.map((d) => d.kind)).toEqual(['judge'])
    const decided = await svc.judgeDecided({ id: 'card-1', title: 'Render at Mid zoom', choice: 'approve' })
    expect(decided?.judgeCardId).toBeNull()
    expect(decided?.events.map((e) => e.kind).slice(-2)).toEqual(['judge-posted', 'judge-decided'])
    expect(bus.watch({}).events.map((e) => [e.kind, e.line])).toEqual([['judge-decided', '154/j: founder decided "Render at Mid zoom" → approve']])
    expect(svc.boardFor('p-lead')!.decisions).toEqual([])
    // not linked: an unrelated pane, an ambiguous poster, or an unknown card
    await svc.create({ id: '154/k', title: 'K', owner: 'p-o', reviewer: 'p-r2', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    expect(await svc.judgePosted({ id: 'card-2', title: 'x', paneId: 'p-stranger' })).toBeNull()
    expect(await svc.judgePosted({ id: 'card-3', title: 'x', paneId: 'p-o' })).toBeNull() // owns two open lanes
    expect((await svc.judgePosted({ id: 'card-4', title: 'x', paneId: 'p-o', lane: '154/k' }))?.id).toBe('154/k') // named explicitly
    expect(await svc.judgeDecided({ id: 'card-unknown', title: 'x', choice: 'reject' })).toBeNull()
    expect(store.get('154/k')!.judgeCardId).toBe('card-4')
  })
})

// ── s2: the founder's decision advances the lane; the digest survives a restart ──

describe('judge decision advances a visible lane (s2)', () => {
  function service() {
    const f = fake()
    const bus = new LeadBus(f.ports)
    const store = new MemoryLaneStore()
    const briefs: Array<{ to: string; kind: string; text: string }> = []
    const escalations: string[] = []
    const ports: LaneServicePorts = {
      store,
      pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
      brief: async (target, text, kind) => { briefs.push({ to: target.paneId, kind, text }); return { status: 'delivered', detail: '' } },
      runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
      sha256: async () => SHA, fileExists: () => true, escalate: (r) => { escalations.push(r.id) }, inbox: () => {},
      leadBus: bus, now: () => f.clock.now, log: { info: () => {}, warn: () => {} },
    }
    return { svc: new LaneService(ports), bus, store, briefs, escalations }
  }
  const toPassed = async (svc: LaneService, id: string, visible = true) => {
    await svc.create({ id, title: 'Home render', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '', visible }, 'p-lead')
    await svc.deliver(id, { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.review(id, { verdict: 'PASS', reviewPath: '/REV' }, 'p-r')
  }

  it('reads Approve / Reject / request changes; anything else is only recorded', () => {
    expect(['Approve', 'approve with nits', 'Reject', 'Request changes', 'picked B', 'Later'].map(judgeVerdict)).toEqual(['approve', 'approve', 'reject', 'reject', 'other', 'other'])
  })

  it('a visible PASS asks the owner for a judge card instead of briefing the integrator; an agent cannot stage it', async () => {
    const { svc, briefs, store } = service()
    await toPassed(svc, '156/v')
    expect(store.get('156/v')!.state).toBe('passed')
    expect(briefs.map((b) => [b.to, b.kind])).toEqual([['p-o', 'next'], ['p-r', 'assigned'], ['p-r', 'delivered'], ['p-o', 'judge']])
    expect(briefs.at(-1)!.text).toContain('workspace.judge.request({ lane: "156/v"')
    expect(svc.boardFor('p-lead')!.rows[0]).toMatchObject({ waitingOn: 'owner', judge: 'needed' })
    expect(await svc.stage('156/v', 'p-i')).toMatchObject({ ok: false, code: 'judge-pending' })
    // the human staging it is the founder's own call
    expect(await svc.stage('156/v', null)).toMatchObject({ ok: true })
  })

  it('Approve on the linked card notifies the integrator (no lead relay), and the integrator can stage', async () => {
    const { svc, briefs, bus } = service()
    await toPassed(svc, '156/a')
    await svc.judgePosted({ id: 'card-a', title: 'Home at Mid zoom', paneId: 'p-o' })
    expect(svc.boardFor('p-lead')!.rows[0]).toMatchObject({ waitingOn: 'human', judge: 'open' })
    const r = await svc.judgeDecided({ id: 'card-a', title: 'Home at Mid zoom', choice: 'Approve' })
    expect(r).toMatchObject({ state: 'passed', judgeCardId: null, judge: { cardId: 'card-a', verdict: 'approve', round: 1 } })
    expect(briefs.at(-1)).toMatchObject({ to: 'p-i', kind: 'passed' })
    expect(svc.boardFor('p-lead')!.rows[0]).toMatchObject({ waitingOn: 'integrator', judge: 'approved' })
    expect(await svc.stage('156/a', 'p-i')).toMatchObject({ ok: true })
    expect(bus.watch({}).events.map((e) => e.kind)).toEqual(['delivered', 'passed', 'judge-decided', 'staged'])
  })

  it('343: a text-only answer on the linked card is recorded with its text but never stages: no integrator brief, staging stays locked', async () => {
    const { svc, briefs } = service()
    await toPassed(svc, '156/t')
    await svc.judgePosted({ id: 'card-t', title: 'Home at Mid zoom', paneId: 'p-o' })
    const n = briefs.length
    const r = await svc.judgeDecided({ id: 'card-t', title: 'Home at Mid zoom', choice: 'answered in text', comment: 'tighten the gap first' })
    expect(r).toMatchObject({ state: 'passed', judgeCardId: null, judge: { verdict: 'other', comment: 'tighten the gap first' } })
    expect(briefs.slice(n).filter((b) => b.kind === 'passed')).toEqual([])
    expect(await svc.stage('156/t', 'p-i')).toMatchObject({ ok: false, code: 'judge-pending' })
  })

  it('a card posted before the PASS: the PASS does not ask again, and Approve then notifies the integrator', async () => {
    const { svc, briefs } = service()
    await svc.create({ id: '156/e', title: 'E', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '', visible: true }, 'p-lead')
    await svc.deliver('156/e', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.judgePosted({ id: 'card-e', title: 'E render', paneId: 'p-o' })
    await svc.review('156/e', { verdict: 'PASS', reviewPath: '/REV' }, 'p-r')
    expect(briefs.map((b) => b.kind)).toEqual(['next', 'assigned', 'delivered'])
    await svc.judgeDecided({ id: 'card-e', title: 'E render', choice: 'Approve' })
    expect(briefs.map((b) => b.kind)).toEqual(['next', 'assigned', 'delivered', 'passed'])
  })

  it('an approval before the review stands: the PASS goes straight to the integrator', async () => {
    const { svc, briefs } = service()
    await svc.create({ id: '156/b', title: 'B', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '', visible: true }, 'p-lead')
    await svc.deliver('156/b', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.judgePosted({ id: 'card-b', title: 'B render', paneId: 'p-o' })
    const approved = await svc.judgeDecided({ id: 'card-b', title: 'B render', choice: 'Approve' })
    expect(approved!.state).toBe('delivered')
    await svc.review('156/b', { verdict: 'PASS', reviewPath: '/REV' }, 'p-r')
    expect(briefs.at(-1)).toMatchObject({ to: 'p-i', kind: 'passed' })
  })

  it('review r1: an approval counts only for its round — FAIL + a changed re-delivery asks for a new card and locks staging', async () => {
    const { svc, briefs, store } = service()
    await svc.create({ id: '156/f', title: 'F', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '', visible: true }, 'p-lead')
    await svc.deliver('156/f', { patch: '/p1', sha: SHA, report: '/R' }, 'p-o')
    await svc.judgePosted({ id: 'card-r1', title: 'F r1 render', paneId: 'p-o' })
    await svc.judgeDecided({ id: 'card-r1', title: 'F r1 render', choice: 'Approve' })
    await svc.review('156/f', { verdict: 'FAIL', reviewPath: '/REV1', required: ['tests'] }, 'p-r')
    await svc.deliver('156/f', { patch: '/p2', sha: SHA, report: '/R2' }, 'p-o')
    expect(store.get('156/f')!.round).toBe(2)
    await svc.review('156/f', { verdict: 'PASS', reviewPath: '/REV2' }, 'p-r')
    expect(briefs.at(-1)).toMatchObject({ to: 'p-o', kind: 'judge' })
    expect(briefs.some((b) => b.kind === 'passed')).toBe(false)
    expect(svc.boardFor('p-lead')!.rows[0]).toMatchObject({ judge: 'needed', waitingOn: 'owner' })
    expect(await svc.stage('156/f', 'p-i')).toMatchObject({ ok: false, code: 'judge-pending', error: expect.stringContaining('approved round 1') })
    // the new round's card, approved → integrator → stage
    await svc.judgePosted({ id: 'card-r2', title: 'F r2 render', paneId: 'p-o' })
    await svc.judgeDecided({ id: 'card-r2', title: 'F r2 render', choice: 'Approve' })
    expect(briefs.at(-1)).toMatchObject({ to: 'p-i', kind: 'passed' })
    expect(await svc.stage('156/f', 'p-i')).toMatchObject({ ok: true })
  })

  it('review r1: a card posted in round 1 but decided after the round-2 delivery approves round 1 only', async () => {
    const { svc, briefs, store } = service()
    await svc.create({ id: '156/g', title: 'G', owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '', visible: true }, 'p-lead')
    await svc.deliver('156/g', { patch: '/p1', sha: SHA, report: '/R' }, 'p-o')
    await svc.judgePosted({ id: 'card-old', title: 'G r1', paneId: 'p-o' })
    await svc.review('156/g', { verdict: 'FAIL', reviewPath: '/REV1', required: ['x'] }, 'p-r')
    await svc.deliver('156/g', { patch: '/p2', sha: SHA, report: '/R2' }, 'p-o')
    await svc.review('156/g', { verdict: 'PASS', reviewPath: '/REV2' }, 'p-r')
    const r = await svc.judgeDecided({ id: 'card-old', title: 'G r1', choice: 'Approve' })
    expect(r).toMatchObject({ state: 'passed', round: 2, judge: { verdict: 'approve', round: 1 }, judgeCardId: null })
    expect(briefs.some((b) => b.kind === 'passed')).toBe(false)
    expect(await svc.stage('156/g', 'p-i')).toMatchObject({ ok: false, code: 'judge-pending' })
    expect(store.get('156/g')!.judgeCardRound).toBeNull()
    // and a stale card's Reject does not send round 2 back either
    await svc.judgePosted({ id: 'card-old-2', title: 'G r2 (posted r2)', paneId: 'p-o' })
    const h = await svc.create({ id: '156/h', title: 'H', owner: 'p-o2', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '', visible: true }, 'p-lead')
    expect(h.ok).toBe(true)
    await svc.deliver('156/h', { patch: '/p1', sha: SHA, report: '/R' }, 'p-o2')
    await svc.judgePosted({ id: 'card-h1', title: 'H r1', paneId: 'p-o2' })
    await svc.review('156/h', { verdict: 'FAIL', reviewPath: '/REV1', required: ['x'] }, 'p-r')
    await svc.deliver('156/h', { patch: '/p2', sha: SHA, report: '/R2' }, 'p-o2')
    const stale = await svc.judgeDecided({ id: 'card-h1', title: 'H r1', choice: 'Reject', comment: 'old render' })
    expect(stale).toMatchObject({ state: 'delivered', round: 2, judge: { verdict: 'reject', round: 1 } })
  })

  it('Reject returns the lane to the owner as a fix round with the founder\'s words; never an escalation; staging stays locked', async () => {
    const { svc, briefs, escalations, bus, store } = service()
    await toPassed(svc, '156/r')
    await svc.judgePosted({ id: 'card-r', title: 'Sidebar render', paneId: 'p-o' })
    const r = await svc.judgeDecided({ id: 'card-r', title: 'Sidebar render', choice: 'Reject', comment: 'icons are 2 px low' })
    expect(r).toMatchObject({ state: 'failed', judge: { verdict: 'reject', comment: 'icons are 2 px low' } })
    expect(r!.required).toEqual(['founder (judge card "Sidebar render"): Reject — icons are 2 px low'])
    const owner = briefs.at(-1)!
    expect(owner).toMatchObject({ to: 'p-o', kind: 'failed' })
    expect(owner.text).toContain('the founder rejected its judge card')
    expect(owner.text).toContain('icons are 2 px low')
    expect(escalations).toEqual([])
    expect(bus.watch({}).events.map((e) => e.kind)).toEqual(['delivered', 'passed', 'judge-decided', 'failed'])
    // the fix round: deliver → PASS asks for a new card; stage is refused until it is approved
    await svc.deliver('156/r', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    expect(store.get('156/r')!.round).toBe(2)
    await svc.review('156/r', { verdict: 'PASS', reviewPath: '/REV2' }, 'p-r')
    expect(briefs.at(-1)).toMatchObject({ to: 'p-o', kind: 'judge' })
    // round 2 is a new patch: the round-1 reject no longer describes it; it needs its own approval
    expect(await svc.stage('156/r', 'p-i')).toMatchObject({ ok: false, code: 'judge-pending', error: expect.stringContaining('approves its judge card') })
    expect(svc.boardFor('p-lead')!.rows[0].judge).toBe('needed')
  })

  it('a non-visible lane keeps v1 behaviour: PASS briefs the integrator, a decision is recorded without moving it', async () => {
    const { svc, briefs, store } = service()
    await toPassed(svc, '156/n', false)
    expect(briefs.at(-1)).toMatchObject({ to: 'p-i', kind: 'passed' })
    await svc.judgePosted({ id: 'card-n', title: 'N', paneId: 'p-o' })
    await svc.judgeDecided({ id: 'card-n', title: 'N', choice: 'Approve' })
    expect(store.get('156/n')).toMatchObject({ state: 'passed', judge: { verdict: 'approve' } })
    expect(briefs.filter((b) => b.kind === 'passed')).toHaveLength(1)
    expect(svc.boardFor('p-lead')!.rows[0].judge).toBe('none')
  })

  it('Reject while the owner is still working, or a pick, is recorded only', () => {
    const r = lane('156/w', { visible: true, state: 'working', judgeCardId: 'c' })
    const t = transition(r, { type: 'judge', cardId: 'c', title: 'T', choice: 'Reject' }, NOW)
    expect(t).toMatchObject({ ok: true, to: 'working', effects: [] })
    const p = transition(lane('156/w', { visible: true, state: 'passed', judgeCardId: 'c' }), { type: 'judge', cardId: 'c', title: 'T', choice: 'picked B' }, NOW)
    expect(p).toMatchObject({ ok: true, to: 'passed', effects: [] })
  })

  it('the judge brief fits its budget even with a long lane id', () => {
    const b = briefFor(lane('156/a-very-long-lane-identifier-for-the-judge-brief-budget', { visible: true }), { kind: 'brief-owner-judge' })!
    expect(b).toMatchObject({ to: 'owner', kind: 'judge', overBudget: false })
  })
})

describe('lead digest persistence (s2)', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'lead-digest-')); return () => rmSync(dir, { recursive: true, force: true }) })

  it('survives a restart: the cursor continues, pending lines load as held (never typed late), junk rows are skipped', async () => {
    const f = fake()
    const bus = new LeadBus({ ...f.ports, digest: fileLeadDigest(dir) })
    bus.emit(lane('156/a'), 'delivered')
    await fire(f)
    bus.emit(lane('156/b'), 'passed') // still pending in its window when the app stops
    const first = bus.watch({})
    expect(first.events.map((e) => [e.laneId, e.delivery])).toEqual([['156/a', 'delivered'], ['156/b', 'pending']])
    appendFileSync(join(dir, 'lead-digest.jsonl'), 'not json\n{"seq":"x"}\n')

    const f2 = fake()
    const again = new LeadBus({ ...f2.ports, digest: fileLeadDigest(dir) })
    expect(again.watch({}).events.map((e) => [e.seq, e.laneId, e.delivery])).toEqual([[1, '156/a', 'delivered'], [2, '156/b', 'held']])
    expect(again.watch({ cursor: first.cursor }).events).toEqual([])
    const next = again.emit(lane('156/c'), 'staged')!
    expect(next.seq).toBe(3)
    await fire(f2)
    expect(f2.sent.map((m) => m.text)).toEqual(['[lanes] 156/c staged'])
  })

  it('an unreadable digest starts empty and a failed save never breaks the bus', () => {
    const f = fake()
    const warns: string[] = []
    const bus = new LeadBus({ ...f.ports, log: { info: () => {}, warn: (m) => warns.push(m) }, digest: { load: () => { throw new Error('EACCES') }, save: () => { throw new Error('ENOSPC') } } })
    expect(bus.emit(lane('156/z'), 'delivered')?.seq).toBe(1)
    expect(warns.join(' ')).toMatch(/unreadable.*EACCES|EACCES/)
    expect(warns.join(' ')).toContain('ENOSPC')
  })

  it('the digest file is .jsonl, so the lane store never reads it as a record', () => {
    writeFileSync(join(dir, 'x.json'), '{}')
    fileLeadDigest(dir).save([])
    expect(fileLeadDigest(dir).load()).toEqual([])
  })
})

describe('perma train lead wake (PLAN-TRAIN-LEAD s1)', () => {
  it('an archived lead bound to a perma agent is woken with the coalesced lines; an unbound one is held as before', async () => {
    const f = fake()
    const woken: Array<{ paneId: string; text: string }> = []
    const bus = new LeadBus({ ...f.ports, wakeLead: async (paneId, text) => { if (paneId !== 'p-lead') return null; woken.push({ paneId, text }); return { status: 'delivered', detail: 'woke' } } })
    f.lead = { sessionId: 's-lead', archived: true, name: 'Train lead' }
    bus.emit(lane('156/a'), 'delivered')
    bus.emit(lane('156/b'), 'passed')
    await fire(f)
    expect(woken).toEqual([{ paneId: 'p-lead', text: '[lanes] 2 lane events:\n- 156/a delivered r1 by Nils Y. (?); gate + review started\n- 156/b PASSED r1; integrator briefed' }])
    expect(f.sent).toEqual([])
    expect(bus.watch({}).events.map((e) => e.delivery)).toEqual(['delivered', 'delivered'])

    bus.emit(lane('156/c', { lead: { paneId: 'p-chat', sessionId: 's-chat', name: 'chat lead' } }), 'staged')
    await fire(f)
    expect(woken).toHaveLength(1)
    expect(bus.watch({}).events.at(-1)!.delivery).toBe('held')
  })

  it('a wake that throws or fails marks the lines failed (still in the digest), never retyped', async () => {
    const f = fake()
    const bus = new LeadBus({ ...f.ports, wakeLead: async () => { throw new Error('spawn refused') } })
    f.lead = null
    bus.emit(lane('156/d'), 'escalated')
    await fire(f)
    expect(bus.watch({}).events.map((e) => e.delivery)).toEqual(['failed'])
    expect(f.sent).toEqual([])
  })
})

// ── lead-events s3: the idle pull, lanes.next, idle specialists on the board, the founder brief ──

describe('lead-events s3: nobody is idle-until-briefed', () => {
  function service(idle: Array<{ paneId: string; name: string; projectId: string | null; idleForMs: number }> = []) {
    const f = fake()
    const store = new MemoryLaneStore()
    const briefs: Array<{ to: string; kind: string; text: string; laneId: string }> = []
    const founder: Array<{ lead: string; title: string; markdown: string; needYou: number }> = []
    const ports: LaneServicePorts = {
      store,
      pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null }),
      brief: async (target, text, kind, laneId) => { briefs.push({ to: target.paneId, kind, text, laneId }); return { status: 'delivered', detail: 'hook' } },
      runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
      sha256: async () => SHA, fileExists: () => true, escalate: () => {}, inbox: () => {},
      idlePanes: () => idle, founderBrief: async (lead, b) => { founder.push({ lead: lead.paneId, ...b }) },
      leadBus: new LeadBus(f.ports), now: () => f.clock.now, log: { info: () => {}, warn: () => {} },
    }
    return { svc: new LaneService(ports), briefs, founder, store, f }
  }

  it('the owner is briefed at creation (≤ 120 tokens, pointers only, start + deliver named), and the reviewer still gets its notice', async () => {
    const { svc, briefs } = service()
    await svc.create({ id: '168/a', title: 'A', owner: 'p-o', reviewer: 'p-r', base: '/private/tmp/hormesis-founder-168-x', brief: '/B.md#scope', gate: '' }, 'p-lead')
    expect(briefs.map((b) => [b.to, b.kind])).toEqual([['p-o', 'next'], ['p-r', 'assigned']])
    expect(briefs[0].text).toMatch(/Lane 168\/a is yours.*Brief: \/B\.md#scope.*workspace\.lanes\.start\(\{ id: "168\/a" \}\)/)
    expect(approxTokens(briefs[0].text)).toBeLessThanOrEqual(120)
  })

  it('lanes.next: the oldest assigned lane you own, or your fix round; nothing while one is in progress; null when the queue is empty', async () => {
    const { svc, f } = service()
    await svc.create({ id: '168/first', title: 'F', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    f.clock.now += 1000
    await svc.create({ id: '168/second', title: 'S', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    expect(svc.next('p-o')!.lane.id).toBe('168/first')
    expect(svc.next('p-r')).toBeNull()
    await svc.start('168/first', 'p-o')
    expect(svc.next('p-o')).toBeNull() // one in progress
    await svc.deliver('168/first', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.review('168/first', { verdict: 'FAIL', reviewPath: '/REV', required: ['x'] }, 'p-r')
    const fix = svc.next('p-o')!
    expect(fix.lane.id).toBe('168/first'); expect(fix.brief).toMatch(/review FAIL/) // the fix round comes before the queued lane
    // review s3 r1: the fix round wins even when it is the NEWER lane and an older assignment is queued
    f.clock.now += 1000
    await svc.create({ id: '168/newer', title: 'N', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    await svc.start('168/newer', 'p-o'); await svc.deliver('168/newer', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.start('168/first', 'p-o'); await svc.deliver('168/first', { patch: '/p', sha: SHA, report: '/R' }, 'p-o')
    await svc.review('168/first', { verdict: 'PASS', reviewPath: '/REV' }, 'p-r')
    await svc.review('168/newer', { verdict: 'FAIL', reviewPath: '/REV2', required: ['y'] }, 'p-r')
    expect(svc.next('p-o')!.lane.id).toBe('168/newer') // not '168/second', the older assignment
  })

  it('the idle pull types the next lane to a pane idle ≥ 3 min with nothing in progress, once per 30 min; busy or fresh panes are left alone', async () => {
    const idle = [{ paneId: 'p-o', name: 'Nils', projectId: 'hw', idleForMs: 4 * 60_000 }, { paneId: 'p-x', name: 'X', projectId: 'hw', idleForMs: 9 * 60_000 }, { paneId: 'p-fresh', name: 'Fresh', projectId: 'hw', idleForMs: 60_000 }]
    const { svc, briefs, f } = service(idle)
    await svc.create({ id: '168/q', title: 'Q', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    await svc.create({ id: '168/f', title: 'F', owner: 'p-fresh', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    briefs.length = 0
    f.clock.now += 31 * 60_000 // the creation brief is older than the repeat window
    expect(await svc.idleTick(idle)).toEqual([{ paneId: 'p-o', laneId: '168/q', status: 'delivered' }])
    expect(briefs.map((b) => [b.to, b.kind, b.laneId])).toEqual([['p-o', 'next', '168/q']])
    expect(await svc.idleTick(idle)).toEqual([]) // repeated within 30 min: not again
    f.clock.now += 31 * 60_000
    expect(await svc.idleTick(idle)).toHaveLength(1)
    await svc.start('168/q', 'p-o')
    f.clock.now += 31 * 60_000
    expect(await svc.idleTick(idle)).toEqual([]) // in progress
  })

  it("the board lists idle specialists with their queue depth; the lead sees who to assign", async () => {
    const { svc } = service([{ paneId: 'p-o', name: 'Nils', projectId: 'hw', idleForMs: 10 * 60_000 }, { paneId: 'p-z', name: 'Zed', projectId: 'hw', idleForMs: 20 * 60_000 }, { paneId: 'p-bb', name: 'BB', projectId: 'birdbite', idleForMs: 20 * 60_000 }])
    await svc.create({ id: '168/q', title: 'Q', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    expect(svc.boardFor('p-lead')!.idle).toEqual([{ paneId: 'p-z', name: 'Zed', idleMin: 20, queued: 0 }, { paneId: 'p-o', name: 'Nils', idleMin: 10, queued: 1 }])
  })

  it('the founder brief: three lines from the store (installable, next + ETA, needs you), stalls and idle, per lead with open lanes', async () => {
    const { svc, founder, f } = service([{ paneId: 'p-z', name: 'Zed', projectId: 'hw', idleForMs: 20 * 60_000 }])
    await svc.create({ id: '168/s', title: 'Staged one', release: 168, owner: 'p-o', reviewer: 'p-r', integrator: 'p-i', base: '/b', brief: '/B.md', gate: '' }, 'p-lead')
    await svc.deliver('168/s', { patch: '/p', sha: SHA, report: '/R' }, 'p-o'); await svc.review('168/s', { verdict: 'PASS', reviewPath: '/REV' }, 'p-r'); await svc.stage('168/s', 'p-i')
    await svc.create({ id: '168/e', title: 'Escalated', release: 168, owner: 'p-o2', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '', maxRounds: 1 }, 'p-lead')
    await svc.deliver('168/e', { patch: '/p', sha: SHA, report: '/R' }, 'p-o2'); await svc.review('168/e', { verdict: 'FAIL', reviewPath: '/REV', required: ['x'] }, 'p-r')
    await svc.setTrain('p-lead', { installable: 167, nextBuildAt: f.clock.now + 3_600_000 })
    const briefs = await svc.founderBriefs()
    expect(briefs).toEqual([{ leadPaneId: 'p-lead', title: expect.stringMatching(/^Train brief \d\d:\d\d · hw$/), needYou: 1 }])
    const md = founder[0].markdown
    expect(md).toMatch(/1\. Installable: founder\.167\./)
    expect(md).toMatch(/2\. Next build: \d\d:\d\d with 168\/s\./)
    expect(md).toMatch(/3\. Needs you: 1 — 168\/e: failed 1 round/)
    expect(md).toMatch(/Idle: Zed 20 min, nothing queued\./)
    expect(md).toMatch(/Open lanes: 2 \(0 building, 0 in review, 0 passed, 1 staged\)/)
    // a lead with nothing open gets no brief
    const quiet = service(); await quiet.svc.create({ id: '168/d', title: 'D', owner: 'p-o', reviewer: 'p-r', base: '/b', brief: '/B.md', gate: '' }, 'p-lead2'); await quiet.svc.drop('168/d', 'p-lead2', 'not needed')
    expect(await quiet.svc.founderBriefs()).toEqual([])
  })

  it('founderBrief is pure and says "nothing open" plainly', () => {
    const b = founderBrief({ lanes: [], project: 'hw', now: NOW })
    expect(b.markdown).toMatch(/1\. Installable: —\.\n2\. Next: nothing open\.\n3\. Needs you: nothing\./)
  })
})

it('460: auto-lane failures reach the lead bus; docs-target notices do not enter it', async () => {
  const f = fake(), bus = new LeadBus(f.ports)
  expect(bus.emit(lane('auto/460', { auto: true }), 'failed')).not.toBeNull()
  expect(bus.emit(lane('460/docs', { target: 'docs/design' }), 'failed')).toBeNull()
  await fire(f)
  expect(f.sent).toHaveLength(1)
  expect(f.sent[0].sessionId).toBe('s-lead')
  expect(f.sent[0].text).toContain('auto/460')
  expect(f.sent[0].text).not.toContain('460/docs')
})

it('505: stall events go to the helper; actual coordination outcomes stay with the lead', async () => {
  const f = fake()
  f.ports.routineCoordinator = () => 'p-helper'
  f.ports.leadPane = id => ({ sessionId: id === 'p-helper' ? 's-helper' : 's-lead', archived: false, name: id })
  const bus = new LeadBus(f.ports)
  bus.emit(lane(), 'stalled', { reason: 'no output' })
  bus.emit(lane(), 'judge-decided', { choice: 'A' })
  await fire(f)
  expect(f.sent.find(s => s.sessionId === 's-helper')?.text).toContain('stalled')
  expect(f.sent.find(s => s.sessionId === 's-lead')?.text).not.toContain('stalled')
  expect(f.sent.find(s => s.sessionId === 's-lead')?.text).toContain('founder decided')
})
