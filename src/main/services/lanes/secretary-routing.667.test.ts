/** 667 · a project's Secretary takes its lead's routine lane lines; what needs the lead still reaches the lead; nothing is lost. */
import { beforeEach, describe, expect, it } from 'vitest'
import { LEAD_BATCH_MS, LeadBus, isLeadEvent, leadAudience, type LeadBusPorts, type LeadEvent } from './lead-events'
import { newLane } from './machine'
import type { LaneRecord } from './schema'

const NOW = 1_800_000_000_000
function lane(id: string, over: Partial<LaneRecord> = {}): LaneRecord {
  return { ...newLane({
    id, title: id, project: 'hw', release: null,
    owner: { paneId: 'p-o', sessionId: 's-o', name: 'Nils Y.' }, reviewer: { paneId: 'p-r', sessionId: 's-r', name: 'Priya Z.' }, integrator: { paneId: 'p-i', sessionId: 's-i', name: 'Sam' },
    lead: { paneId: 'p-lead', sessionId: 's-lead', name: 'Lena T.' }, base: '/b', baseSha: null, brief: '/B.md', gate: '',
  }, NOW), ...over }
}
interface Fake {
  ports: LeadBusPorts; sent: string[]; toSecretary: string[]; timers: Array<{ fn: () => void; ms: number; cleared: boolean }>; clock: { now: number }
  lead: { sessionId: string; archived: boolean; name: string } | null
  secretary: 'delivered' | 'parked' | 'failed' | 'throws' | null
}
function fake(secretary: Fake['secretary'] = 'delivered'): Fake {
  const f: Fake = { ports: null as unknown as LeadBusPorts, sent: [], toSecretary: [], timers: [], clock: { now: NOW }, lead: { sessionId: 's-lead', archived: false, name: 'Lena T.' }, secretary }
  f.ports = {
    leadPane: () => f.lead,
    send: async (_s, text) => { f.sent.push(text); return { status: 'delivered', detail: 'hook' } },
    now: () => f.clock.now,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; f.timers.push(t); return t },
    clearTimer: (h) => { (h as { cleared: boolean }).cleared = true },
    hasSecretary: () => f.secretary !== null,
    secretary: async (_lead, text) => {
      if (f.secretary === null) return null
      if (f.secretary === 'throws') throw new Error('pty gone')
      if (f.secretary !== 'failed') f.toSecretary.push(text)
      return { status: f.secretary, detail: 'x' }
    },
  }
  return f
}
const fire = async (f: Fake) => { for (const t of f.timers.filter((x) => !x.cleared)) { t.cleared = true; t.fn() } for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) }
const lines = (texts: string[]) => texts.join('\n')
/** Every emitted line is in exactly one place: a message to the lead or one to the Secretary. */
const accounted = (f: Fake, evs: Array<LeadEvent | null>) => evs.every((e) => e && (lines(f.sent).includes(e.line) !== lines(f.toSecretary).includes(e.line)))

describe('667 · who a lead line is for', () => {
  const ev = (kind: LeadEvent['kind'], over: Partial<LeadEvent> = {}): LeadEvent => ({ seq: 1, at: NOW, laneId: 'a', project: 'hw', release: null, leadPaneId: 'p-lead', kind, line: 'a', delivery: 'pending', ...over })
  it('routine outcomes are the Secretary\'s', () => {
    for (const k of ['delivered', 'passed', 'staged', 'shipped'] as const) expect(leadAudience(ev(k)), k).toBe('secretary')
    expect(leadAudience(ev('failed', { line: 'a rebase r1 (no review round spent): x; owner briefed' }))).toBe('secretary')
  })
  it('a decision or a move only the lead can make is the lead\'s at once', () => {
    for (const k of ['escalated', 'review-unavailable', 'judge-decided'] as const) expect(leadAudience(ev(k)), k).toBe('lead')
    for (const k of ['passed', 'staged', 'delivered'] as const) expect(leadAudience(ev(k, { wake: true })), k).toBe('lead')
  })
  it('a FAIL, a stall and a due nudge are the lead\'s, batched', () => {
    for (const k of ['failed', 'stalled', 'nudge'] as const) expect(leadAudience(ev(k)), k).toBe('batched')
  })
})

describe('667 · LeadBus with a Secretary', () => {
  let f: Fake
  let bus: LeadBus
  beforeEach(() => { f = fake(); bus = new LeadBus(f.ports) })

  it('routine lines go to the Secretary in one message naming the lead; the lead is not woken', async () => {
    const a = bus.emit(lane('a'), 'delivered'), b = bus.emit(lane('b'), 'passed'), c = bus.emit(lane('c'), 'shipped')
    await fire(f)
    expect(f.sent).toEqual([])
    expect(f.toSecretary).toHaveLength(1)
    expect(f.toSecretary[0]).toMatch(/Lena T\./)
    expect(accounted(f, [a, b, c])).toBe(true)
    expect([a, b, c].map((e) => e!.delivery)).toEqual(['secretary', 'secretary', 'secretary'])
  })

  it('what needs the lead goes to the lead in the same minute, and only that', async () => {
    const d = bus.emit(lane('a'), 'delivered'), e = bus.emit(lane('b'), 'escalated'), j = bus.emit(lane('c'), 'judge-decided', { cardTitle: 'Home', choice: 'approve' })
    const p = bus.emit(lane('d', { integrator: null }), 'passed') // nobody else will merge it: the lead's
    await fire(f)
    expect(f.sent).toHaveLength(1)
    for (const x of [e, j, p]) expect(f.sent[0]).toContain(x!.line)
    expect(f.sent[0]).not.toContain(d!.line)
    expect(f.toSecretary[0]).toContain(d!.line)
    expect(accounted(f, [d, e, j, p])).toBe(true)
  })

  it('still in lanes.watch for the lead: a line handed to the Secretary keeps its row and its lead', async () => {
    const a = bus.emit(lane('a'), 'delivered')
    await fire(f)
    const seen = bus.watch({ leadPaneId: 'p-lead' }).events
    expect(seen.map((e) => e.seq)).toEqual([a!.seq])
    expect(isLeadEvent(JSON.parse(JSON.stringify(seen[0])))).toBe(true) // a restart reloads it
  })

  it.each(['failed', 'throws'] as const)('never lost: a Secretary that cannot take the lines (%s) → they go to the lead as before', async (how) => {
    f.secretary = how
    const a = bus.emit(lane('a'), 'delivered'), b = bus.emit(lane('b'), 'staged')
    await fire(f)
    expect(f.toSecretary).toEqual([])
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0]).toContain(a!.line)
    expect(f.sent[0]).toContain(b!.line)
    expect([a, b].map((e) => e!.delivery)).toEqual(['delivered', 'delivered'])
  })

  it('never lost: parked behind the human\'s draft in the Secretary\'s pane is the Secretary\'s (its inbox keeps it), not a second copy to the lead', async () => {
    f.secretary = 'parked'
    const a = bus.emit(lane('a'), 'delivered')
    await fire(f)
    expect(f.sent).toEqual([])
    expect(f.toSecretary[0]).toContain(a!.line)
    expect(a!.delivery).toBe('secretary')
  })

  it('a FAIL reaches the lead at once when it had no batched note in the last 30 min', async () => {
    const x = bus.emit(lane('a', { required: ['toast 5 s'] }), 'failed')
    await fire(f)
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0]).toContain(x!.line)
  })

  it('batched: FAILs, stalls and nudges are ONE note at most every 30 min; none is dropped', async () => {
    const first = bus.emit(lane('a', { required: ['x'] }), 'failed')
    await fire(f)
    expect(f.sent).toHaveLength(1)
    f.clock.now += 5 * 60_000
    const second = bus.emit(lane('b', { required: ['y'] }), 'failed')
    await fire(f) // the 60 s window closes inside the 30 min: held back, timer re-armed for the rest
    expect(f.sent).toHaveLength(1)
    expect(second!.delivery).toBe('batched') // 667c: owed to the lead with its deadline, on disk
    const rearmed = f.timers.filter((t) => !t.cleared)
    expect(rearmed).toHaveLength(1)
    expect(rearmed[0].ms).toBe(LEAD_BATCH_MS - 5 * 60_000)
    f.clock.now += 10 * 60_000
    const third = bus.emit(lane('c'), 'stalled', { reason: 'reviewing for 50 min' })
    const fourth = bus.emit(lane('d'), 'nudge', { reason: 'd passed 13 h ago' })
    f.clock.now = NOW + LEAD_BATCH_MS
    await fire(f)
    expect(f.sent).toHaveLength(2)
    for (const e of [second, third, fourth]) expect(f.sent[1]).toContain(e!.line)
    expect(f.sent[1]).not.toContain(first!.line)
    expect([second, third, fourth].map((e) => e!.delivery)).toEqual(['delivered', 'delivered', 'delivered'])
  })

  it('urgent is never held by the batch: an escalation inside the 30 min goes now and takes the waiting lines with it', async () => {
    bus.emit(lane('a', { required: ['x'] }), 'failed')
    await fire(f)
    f.clock.now += 2 * 60_000
    const held = bus.emit(lane('b', { required: ['y'] }), 'failed')
    await fire(f)
    expect(f.sent).toHaveLength(1)
    f.clock.now += 60_000
    const urgent = bus.emit(lane('c'), 'escalated')
    await fire(f)
    expect(f.sent).toHaveLength(2)
    expect(f.sent[1]).toContain(urgent!.line)
    expect(f.sent[1]).toContain(held!.line)
  })

  // 667c (review r1, item 4): a plain finished note is the Secretary's now (secretary-scheduling.667c.test.ts); one the
  // lead has to act on is still the lead's, at once, and it is never held back by a batch.
  it('a finished-turn note the lead has to act on is the lead\'s as before (it is not kept anywhere, so it is never held back)', async () => {
    bus.emit(lane('a', { required: ['x'] }), 'failed')
    await fire(f)
    f.clock.now += 60_000
    bus.note('p-lead', '[finished] Ana Z. (T-1): NOT DELIVERED: tests red')
    await fire(f)
    expect(f.sent).toHaveLength(2)
    expect(f.sent[1]).toContain('[finished] Ana Z.')
    expect(f.toSecretary).toEqual([])
  })

  it('an asleep lead: its routine lines go to the Secretary instead of waiting unseen; nothing is typed into the lead', async () => {
    f.lead = { sessionId: 's-lead', archived: true, name: 'Lena T.' }
    const a = bus.emit(lane('a'), 'delivered')
    await fire(f)
    expect(f.sent).toEqual([])
    expect(f.toSecretary[0]).toContain(a!.line)
  })
})

describe('667 · LeadBus without a Secretary is unchanged', () => {
  it('every line goes to the lead in the 60 s message; no batch delay', async () => {
    const f = fake(null)
    const bus = new LeadBus(f.ports)
    const a = bus.emit(lane('a'), 'delivered'), b = bus.emit(lane('b', { required: ['x'] }), 'failed')
    await fire(f)
    f.clock.now += 60_000
    const c = bus.emit(lane('c', { required: ['y'] }), 'failed')
    await fire(f)
    expect(f.toSecretary).toEqual([])
    expect(f.sent).toHaveLength(2)
    expect(f.sent[0]).toContain(a!.line)
    expect(f.sent[0]).toContain(b!.line)
    expect(f.sent[1]).toContain(c!.line)
  })
})
