/** 667c · the review's r1 probes of lane 667 (tmp/next191/667-project-secretary-review-r1/REVIEW.md, items 1, 2, 4), on
 *  the production LeadBus with a deterministic clock, plus the cases around them. Urgent lines are on time whatever the
 *  Secretary or a batch is doing; a batched line is a durable debt to the lead, paid once; routine notices go to the
 *  Secretary and come back to the lead when it cannot take them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEAD_BATCH_MS, LeadBus, noteAudience, type LeadBusPorts, type LeadEvent } from './lead-events'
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

const minute = 60_000
let log: string[]
let toSecretary: string[]
let disk: LeadEvent[]
let ports: LeadBusPorts
let bus: LeadBus
const count = (needle: string) => log.join('\n').split(needle).length - 1
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  log = []
  toSecretary = []
  disk = []
  ports = {
    now: Date.now,
    setTimer: (fn, delay) => setTimeout(fn, delay),
    clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    leadPane: () => ({ sessionId: 'live-lead', archived: false, name: 'Lead' }),
    hasSecretary: () => true,
    secretary: async (_id, text) => { toSecretary.push(text); return { status: 'delivered', detail: 'ok' } },
    send: async (_s, text) => { log.push(text); return { status: 'delivered', detail: 'ok' } },
    digest: { load: () => structuredClone(disk), save: rows => { disk = structuredClone(rows) } },
  }
  bus = new LeadBus(ports, minute)
})
afterEach(() => vi.useRealTimers())

async function holdSecondFail() {
  bus.emit(lane('first'), 'failed')
  await vi.advanceTimersByTimeAsync(minute)
  bus.emit(lane('second'), 'failed')
  await vi.advanceTimersByTimeAsync(minute)
  expect(log).toHaveLength(1)
}

describe('667c · 1 · urgent lines are on time', () => {
  it('a judge decision goes in the normal window while a FAIL batch is waiting, and takes the batch along', async () => {
    await holdSecondFail()
    bus.emit(lane('card'), 'judge-decided', { cardTitle: 'release', choice: 'approve' })
    await vi.advanceTimersByTimeAsync(minute)
    expect(log.join('\n')).toContain('founder decided')
    expect(count('second FAIL')).toBe(1)
    await vi.advanceTimersByTimeAsync(40 * minute)
    expect(count('second FAIL')).toBe(1) // the batch was paid with it: not again at its old deadline
  })
  it('an escalation goes while the Secretary has yet to answer for the routine lines', async () => {
    let done!: () => void
    ports.secretary = () => new Promise(resolve => { done = () => resolve({ status: 'delivered', detail: 'ok' }) })
    const routine = bus.emit(lane('routine'), 'shipped')
    bus.emit(lane('urgent'), 'escalated')
    await vi.advanceTimersByTimeAsync(minute)
    try { expect(log.join('\n')).toContain('ESCALATED') } finally { done() }
    await vi.advanceTimersByTimeAsync(0)
    expect(routine!.delivery).toBe('secretary')
    expect(log.join('\n')).not.toContain('routine merged')
  })
  it('a Secretary that never answers: its lines go to the lead after the hand-over limit, once', async () => {
    ports.secretary = () => new Promise(() => {})
    bus.emit(lane('routine'), 'shipped')
    await vi.advanceTimersByTimeAsync(minute)
    expect(log).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(6 * minute)
    expect(count('routine merged')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('routine merged')).toBe(1)
  })
  it('a routine line arriving while a batch waits goes to the Secretary in its own minute; the batch keeps its deadline', async () => {
    await holdSecondFail()
    bus.emit(lane('other'), 'shipped')
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary.join('\n')).toContain('other merged')
    expect(log).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30 * minute)
    expect(count('second FAIL')).toBe(1)
  })
})

describe('667c · 2 · a batched line is a debt to the lead, paid once', () => {
  it('is delivered after a restart during its batch window', async () => {
    await holdSecondFail()
    expect(disk.find(e => e.laneId === 'second')?.delivery).toBe('batched')
    const at = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(at) // clearAllTimers resets the fake clock: the restart is at the same moment
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(count('second FAIL')).toBe(1)
    expect(disk.find(e => e.laneId === 'second')?.delivery).toBe('delivered')
    // A second restart finds nothing owed.
    const again = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(again)
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('second FAIL')).toBe(1)
  })
  it('a restart long after the deadline pays it in the first window', async () => {
    await holdSecondFail()
    vi.clearAllTimers()
    vi.setSystemTime(NOW + 5 * 60 * minute)
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(minute)
    expect(count('second FAIL')).toBe(1)
  })
  it('reaches an asleep ordinary lead by the batch deadline (it is woken through send), once', async () => {
    ports.leadPane = () => ({ sessionId: 'sleeping-lead', archived: true, name: 'Lead' })
    const e = bus.emit(lane('needs-review'), 'failed')
    await vi.advanceTimersByTimeAsync(minute)
    expect(log).toHaveLength(0) // not woken in the first minute for a line its owner already has
    expect(e!.delivery).toBe('batched')
    await vi.advanceTimersByTimeAsync(30 * minute)
    expect(count('needs-review FAIL')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('needs-review FAIL')).toBe(1)
  })
  it('a failed send keeps the debt and tries again; the lead gets it once', async () => {
    let fail = true
    ports.send = async (_s, text) => { if (fail) return { status: 'failed', detail: 'pty busy' }; log.push(text); return { status: 'delivered', detail: 'ok' } }
    const e = bus.emit(lane('a'), 'failed')
    await vi.advanceTimersByTimeAsync(minute)
    expect(e!.delivery).toBe('batched')
    fail = false
    await vi.advanceTimersByTimeAsync(6 * minute)
    expect(count('a FAIL')).toBe(1)
    expect(e!.delivery).toBe('delivered')
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('a FAIL')).toBe(1)
  })
  it('a lead that is gone owes nothing typed: the line is held for lanes.watch, as before', async () => {
    ports.leadPane = () => null
    const e = bus.emit(lane('a'), 'failed')
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
    expect(e!.delivery).toBe('held')
  })
  it('without a Secretary an asleep lead\'s FAIL is held, as before', async () => {
    ports.hasSecretary = () => false
    ports.leadPane = () => ({ sessionId: 'sleeping-lead', archived: true, name: 'Lead' })
    const e = bus.emit(lane('a'), 'failed')
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
    expect(e!.delivery).toBe('held')
  })
})

describe('667c · 4 · routine notices go to the Secretary', () => {
  it('an ordinary finished-turn note goes to the Secretary; the lead is not messaged for it', async () => {
    bus.note('p-lead', '[finished] Agent Q: routine check complete')
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary.join('\n')).toContain('routine check complete')
    expect(log).toHaveLength(0)
  })
  it('the lead still hears of it with its next message for anything else, once', async () => {
    bus.note('p-lead', '[finished] Agent Q (T-1): DELIVERED: done')
    await vi.advanceTimersByTimeAsync(minute)
    bus.emit(lane('urgent'), 'escalated')
    await vi.advanceTimersByTimeAsync(minute)
    expect(log[0]).toContain('ESCALATED')
    expect(log[0]).toContain('[finished] Agent Q (T-1)')
    bus.emit(lane('again'), 'escalated')
    await vi.advanceTimersByTimeAsync(minute)
    expect(count('[finished] Agent Q (T-1)')).toBe(1)
  })
  it.each(['[finished] Ana Z. (T-2): NOT DELIVERED: tests red', '[finished] Ana Z.: VERDICT: FAIL, two required fixes', '[finished] Ana Z.: DONE, but which base should I use?', '[finished] Ana Z.: blocked on the account'])('a note the lead has to act on stays the lead\'s: %s', async (text) => {
    expect(noteAudience(text)).toBe('lead')
    bus.note('p-lead', text)
    await vi.advanceTimersByTimeAsync(minute)
    expect(log.join('\n')).toContain(text)
    expect(toSecretary).toHaveLength(0)
  })
  it.each(['failed', 'throws', 'none'] as const)('a Secretary that cannot take a note (%s) leaves it to the lead, once', async (how) => {
    ports.secretary = async () => { if (how === 'throws') throw new Error('pty gone'); return how === 'none' ? null : { status: 'failed', detail: 'x' } }
    bus.note('p-lead', '[finished] Agent Q: routine check complete')
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(count('routine check complete')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('routine check complete')).toBe(1)
  })
  it('a quiet nudge goes to the Secretary instead of waiting in the lead\'s inbox', async () => {
    const e = bus.emit(lane('slow'), 'nudge', { reason: 'slow passed 13 h ago', quiet: true })
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary.join('\n')).toContain('slow passed 13 h ago')
    expect(e!.delivery).toBe('secretary')
    expect(bus.inboxCount('p-lead')).toBe(0)
    expect(log).toHaveLength(0)
  })
  it('a quiet nudge the Secretary cannot take waits in the lead\'s inbox (never a wake of its own)', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'x' })
    const e = bus.emit(lane('slow'), 'nudge', { reason: 'slow passed 13 h ago', quiet: true })
    await vi.advanceTimersByTimeAsync(10 * minute)
    expect(log).toHaveLength(0)
    expect(e!.delivery).toBe('inbox')
    expect(bus.inboxCount('p-lead')).toBe(1)
  })
  it('"My lanes" rides the Secretary\'s message, not the lead\'s', async () => {
    ports.wakeDigest = () => ({ text: '[my lanes] 3 open', key: 'k1' })
    bus.emit(lane('a'), 'shipped')
    bus.emit(lane('b'), 'escalated')
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary.join('\n')).toContain('[my lanes] 3 open')
    expect(log.join('\n')).toContain('ESCALATED')
    expect(log.join('\n')).not.toContain('[my lanes]')
    expect(bus.sessionStartText('p-lead')).toBeNull()
  })
  it('without a Secretary the note, the quiet nudge and "My lanes" are the lead\'s, as before', async () => {
    ports.hasSecretary = () => false
    ports.wakeDigest = () => ({ text: '[my lanes] 3 open', key: 'k1' })
    bus.note('p-lead', '[finished] Agent Q: routine check complete')
    const e = bus.emit(lane('slow'), 'nudge', { reason: 'slow passed 13 h ago', quiet: true })
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary).toHaveLength(0)
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('routine check complete')
    expect(log[0]).toContain('slow passed 13 h ago') // the inbox line rides the lead's message
    expect(log[0]).toContain('[my lanes] 3 open')
    expect(e!.delivery).toBe('delivered')
    expect(LEAD_BATCH_MS).toBe(30 * minute)
  })
})
