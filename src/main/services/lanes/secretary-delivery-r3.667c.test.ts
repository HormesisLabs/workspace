/** 667c · the three defects of the round 2 review (tmp/next191/667c-secretary-finish-review-r2/REVIEW.md), each as the
 *  reviewer reproduced it, on the production LeadBus with a virtual clock; plus what must not change beside them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEAD_BATCH_MS, LeadBus, type LeadBusPorts, type LeadEvent } from './lead-events'
import { newLane } from './machine'
import { routineNoticeTo } from './routine-notice'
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
let log: Array<{ at: number; text: string }>
let toSecretary: string[]
let disk: LeadEvent[]
let ports: LeadBusPorts
let bus: LeadBus
let archived: boolean
const count = (needle: string) => log.map((l) => l.text).join('\n').split(needle).length - 1
const minuteOf = (needle: string) => { const l = log.find((x) => x.text.includes(needle)); return l ? Math.round((l.at - NOW) / minute) : null }
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  log = []; toSecretary = []; disk = []; archived = false
  ports = {
    now: Date.now, setTimer: (fn, delay) => setTimeout(fn, delay), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    leadPane: () => ({ sessionId: 's-lead', archived, name: 'Lead' }),
    wakeLead: async () => null,
    hasSecretary: () => true,
    secretary: async (_id, text) => { toSecretary.push(text); return { status: 'delivered', detail: 'ok' } },
    send: async (_s, text) => { log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } },
    digest: { load: () => structuredClone(disk), save: (rows) => { disk = structuredClone(rows) } },
  }
  bus = new LeadBus(ports, minute)
})
afterEach(() => vi.useRealTimers())

describe('667c r3 · 1 · the saved deadline is the deadline', () => {
  it('a FAIL saved as due at minute 31 is paid at minute 31 to a lead that fell asleep across a restart, once', async () => {
    bus.emit(lane('first'), 'failed')
    await vi.advanceTimersByTimeAsync(minute)
    expect(minuteOf('first FAIL')).toBe(1)
    await vi.advanceTimersByTimeAsync(19 * minute)
    bus.emit(lane('second'), 'failed') // minute 20
    expect(disk.find((e) => e.laneId === 'second')).toMatchObject({ delivery: 'batched', dueAt: NOW + minute + LEAD_BATCH_MS })
    await vi.advanceTimersByTimeAsync(10 * minute) // minute 30
    vi.clearAllTimers()
    vi.setSystemTime(NOW + 30 * minute) // clearAllTimers resets the fake clock: the restart is AT minute 30
    archived = true
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(minute + 1_000) // minute 31, and a second for the send to settle
    expect(minuteOf('second FAIL')).toBe(31)
    expect(log.find((l) => l.text.includes('second FAIL'))!.at).toBe(NOW + minute + LEAD_BATCH_MS) // sent ON the saved deadline
    expect(disk.find((e) => e.laneId === 'second')?.delivery).toBe('delivered')
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('second FAIL')).toBe(1)
  })
  it('a held line keeps the deadline it was given at arrival: a later flush never moves it', async () => {
    bus.emit(lane('first'), 'failed')
    await vi.advanceTimersByTimeAsync(minute)
    bus.emit(lane('second'), 'failed') // minute 1: due at minute 31
    const due = disk.find((e) => e.laneId === 'second')!.dueAt
    await vi.advanceTimersByTimeAsync(5 * minute)
    archived = true
    bus.emit(lane('routine'), 'shipped') // re-times the slot: a flush at minute 7 with the lead asleep
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(disk.find((e) => e.laneId === 'second')?.dueAt).toBe(due)
    await vi.advanceTimersByTimeAsync(23 * minute)
    expect(minuteOf('second FAIL')).toBe(31)
  })
  it('a saved deadline far in the future (a clock change) is waited for in steps of one batch, never in a tight timer loop', async () => {
    await vi.advanceTimersByTimeAsync(0)
    disk = [{ seq: 1, at: NOW, laneId: 'far', project: 'hw', release: null, leadPaneId: 'p-lead', kind: 'failed', line: 'far FAIL r1: x; owner briefed', delivery: 'batched', dueAt: NOW + 60 * 24 * 60 * minute }]
    archived = true
    let timers = 0
    const real = ports.setTimer
    ports.setTimer = (fn, ms) => { timers++; expect(ms).toBeLessThanOrEqual(LEAD_BATCH_MS); return real(fn, ms) }
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(3 * 60 * minute)
    expect(timers).toBeLessThanOrEqual(8) // one per half hour, not one per millisecond
    expect(log).toHaveLength(0)
  })
  it('a FAIL that arrives for a lead already asleep is due 30 min after it (one wake for the half hour), and is paid then', async () => {
    archived = true
    bus.emit(lane('a'), 'failed')
    expect(disk[0]).toMatchObject({ delivery: 'batched', dueAt: NOW + LEAD_BATCH_MS })
    await vi.advanceTimersByTimeAsync(29 * minute)
    expect(log).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(minute)
    expect(minuteOf('a FAIL')).toBe(30)
  })
  it('a lead back at its prompt before that hears it in the next window, not at the far deadline', async () => {
    archived = true
    bus.emit(lane('a'), 'failed')
    await vi.advanceTimersByTimeAsync(5 * minute)
    archived = false
    bus.emit(lane('routine'), 'shipped')
    await vi.advanceTimersByTimeAsync(minute)
    expect(minuteOf('a FAIL')).toBe(6)
  })
})

describe('667c r3 · 2 · a refused notice is kept until the lead has it', () => {
  it('an awake lead whose first send fails gets it on the retry, once', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    let attempts = 0
    ports.send = async (_s, text) => { if (++attempts === 1) return { status: 'failed', detail: 'pty busy' }; log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } }
    expect(routineNoticeTo({ isLead: () => true, hasSecretary: () => true, bus: () => bus }, 'p-lead', 'Project is over its disk budget')).toBe(true)
    await vi.advanceTimersByTimeAsync(minute)
    expect(attempts).toBe(1)
    expect(log).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(6 * minute)
    expect(count('over its disk budget')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('over its disk budget')).toBe(1)
  })
  it('a send that throws is retried the same way', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    let attempts = 0
    ports.send = async (_s, text) => { if (++attempts === 1) throw new Error('pty gone'); log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } }
    bus.routine('p-lead', 'Project is over its disk budget')
    await vi.advanceTimersByTimeAsync(7 * minute)
    expect(count('over its disk budget')).toBe(1)
  })
  it('a note nobody handed to a Secretary is not retried: a failed send loses it, as before (429)', async () => {
    ports.hasSecretary = () => false
    let attempts = 0
    ports.send = async () => { attempts++; return { status: 'failed', detail: 'pty busy' } }
    bus.note('p-lead', '[finished] Ana Z.: DONE')
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(attempts).toBe(1)
  })
})

describe('667c r3 · 3 · a recorded failed hand-off reaches a sleeping lead', () => {
  it('the lead is woken for it within the window, once', async () => {
    archived = true
    bus.note('p-lead', '[finished] Ana', { lead: true })
    await vi.advanceTimersByTimeAsync(minute)
    expect(count('[finished] Ana')).toBe(1)
    expect(toSecretary).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('[finished] Ana')).toBe(1)
  })
  it('a failed send to it is retried', async () => {
    archived = true
    let attempts = 0
    ports.send = async (_s, text) => { if (++attempts === 1) return { status: 'failed', detail: 'waking' }; log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } }
    bus.note('p-lead', '[finished] Ana', { lead: true })
    await vi.advanceTimersByTimeAsync(7 * minute)
    expect(count('[finished] Ana')).toBe(1)
  })
  it('an ordinary finished note for a sleeping lead with no Secretary is still not sent (429 unchanged)', async () => {
    archived = true
    ports.hasSecretary = () => false
    bus.note('p-lead', '[finished] Ana Z.: DONE')
    bus.note('p-lead', '[finished] Ana', { lead: true })
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
  })
})

describe('667c r4 · the round 3 review (tmp/next191/667c-secretary-finish-review-r3/REVIEW.md)', () => {
  it('a failed hand-off reaches a sleeping lead in the normal window while a review FAIL waits for its batch, and takes the FAIL with it (667d: one wake)', async () => {
    archived = true
    bus.emit(lane('held'), 'failed') // minute 0, due at minute 30
    await vi.advanceTimersByTimeAsync(2 * minute)
    bus.note('p-lead', '[finished] Ana', { lead: true }) // minute 2
    await vi.advanceTimersByTimeAsync(minute + 1_000)
    expect(minuteOf('[finished] Ana')).toBe(3)
    expect(minuteOf('held FAIL')).toBe(3)
    await vi.advanceTimersByTimeAsync(27 * minute)
    expect(count('[finished] Ana')).toBe(1)
    expect(count('held FAIL')).toBe(1)
  })
  it('a refused notice does the same', async () => {
    archived = true
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    bus.emit(lane('held'), 'failed')
    await vi.advanceTimersByTimeAsync(2 * minute)
    bus.routine('p-lead', 'Project is over its disk budget')
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(count('over its disk budget')).toBe(1)
    expect(count('held FAIL')).toBe(1)
    await vi.advanceTimersByTimeAsync(40 * minute)
    expect(count('held FAIL')).toBe(1)
  })
  it('each new notice has its own retries: ten in a row with the same words, each failing once, all arrive', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    let failNext = true, attempts = 0
    ports.send = async (_s, text) => { attempts++; if (failNext) { failNext = false; return { status: 'failed', detail: 'pty busy' } } log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } }
    for (let i = 1; i <= 10; i++) {
      failNext = true
      bus.routine('p-lead', 'Project is over its disk budget')
      await vi.advanceTimersByTimeAsync(10 * minute)
      expect(count('over its disk budget'), `notice ${i}`).toBe(i)
    }
    expect(attempts).toBe(20)
  })
})

describe('667d · an owed note that exhausts its retries is kept, not dropped (review of 12a7aa48)', () => {
  const NOTE = 'Project is over its disk budget: 24.0 GB of 20.0 GB on 2026-11-20. Close finished lanes.'
  it('it is in the lead\'s digest once, with its full text and a failed status, and still there after a restart', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    let attempts = 0
    const warned: string[] = []
    ports.log = { info: () => {}, warn: (m) => { warned.push(m) } }
    ports.send = async () => { attempts++; return { status: 'failed', detail: 'pty gone' } }
    bus = new LeadBus(ports, minute)
    bus.routine('p-lead', NOTE)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(attempts).toBe(7) // the first send and six retries
    const kept = () => bus.watch({ leadPaneId: 'p-lead' }).events.filter((e) => e.kind === 'note')
    expect(kept()).toHaveLength(1)
    expect(kept()[0]).toMatchObject({ line: NOTE, delivery: 'failed', leadPaneId: 'p-lead' })
    expect(warned.join('\n')).toContain(NOTE)
    expect(disk.filter((e) => e.kind === 'note')).toHaveLength(1)
    // After a restart it is still listed, and nothing is typed for it.
    const at = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(at)
    ports.send = async (_s, text) => { log.push({ at: Date.now(), text }); return { status: 'delivered', detail: 'ok' } }
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(kept()).toHaveLength(1)
    expect(kept()[0].line).toBe(NOTE)
    expect(log).toHaveLength(0)
  })
  it('a note that does arrive leaves no row', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
    bus.routine('p-lead', NOTE)
    await vi.advanceTimersByTimeAsync(10 * minute)
    expect(count('over its disk budget')).toBe(1)
    expect(disk.filter((e) => e.kind === 'note')).toHaveLength(0)
  })
  it('the same for a failed hand-off owed to a sleeping lead', async () => {
    archived = true
    ports.send = async () => ({ status: 'failed', detail: 'will not wake' })
    bus.note('p-lead', '[finished] Ana', { lead: true })
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(bus.watch({ leadPaneId: 'p-lead' }).events.filter((e) => e.kind === 'note')).toMatchObject([{ line: '[finished] Ana', delivery: 'failed' }])
  })
})
