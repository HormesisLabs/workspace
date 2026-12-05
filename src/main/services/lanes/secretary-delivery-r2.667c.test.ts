/** 667c r2 · the cases around the round 1 review's six probes (secretary-delivery.667c.test.ts): what must NOT change
 *  with those fixes, and the edges the probes do not reach. Production LeadBus, virtual clock. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishedLines } from '../../../shared/finished-turn'
import { LeadBus, noteAudience, type LeadBusPorts, type LeadEvent } from './lead-events'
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
const asleep = () => { ports.leadPane = () => ({ sessionId: 'sleep', archived: true, name: 'Lead' }); ports.wakeLead = async () => null }
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  log = []; toSecretary = []; disk = []
  ports = {
    now: Date.now, setTimer: (fn, delay) => setTimeout(fn, delay), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    leadPane: () => ({ sessionId: 'live-lead', archived: false, name: 'Lead' }),
    hasSecretary: () => true,
    secretary: async (_id, text) => { toSecretary.push(text); return { status: 'delivered', detail: 'ok' } },
    send: async (_s, text) => { log.push(text); return { status: 'delivered', detail: 'ok' } },
    digest: { load: () => structuredClone(disk), save: (rows) => { disk = structuredClone(rows) } },
  }
  bus = new LeadBus(ports, minute)
})
afterEach(() => vi.useRealTimers())

describe('667c r2 · 1 · owed from arrival', () => {
  it('the FIRST FAIL is on disk as owed the moment it arrives, and a restart inside its first minute still pays it, once', async () => {
    bus.emit(lane('only'), 'failed')
    expect(disk[0]).toMatchObject({ delivery: 'batched', dueAt: NOW + minute })
    await vi.advanceTimersByTimeAsync(20_000)
    vi.clearAllTimers()
    vi.setSystemTime(NOW + 20_000) // clearAllTimers resets the fake clock
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(count('only FAIL')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('only FAIL')).toBe(1)
  })
  it('without a Secretary nothing is batched: a FAIL is `pending` and watch-only after a restart, as before', async () => {
    ports.hasSecretary = () => false
    bus.emit(lane('only'), 'failed')
    expect(disk[0].delivery).toBe('pending')
    vi.clearAllTimers()
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
    expect(bus.watch({}).events[0].delivery).toBe('held')
  })
  it('a routine line is never owed to the lead: restarted inside its minute it is watch-only, not typed late', async () => {
    bus.emit(lane('routine'), 'shipped')
    expect(disk[0].delivery).toBe('pending')
    vi.clearAllTimers()
    bus = new LeadBus(ports, minute)
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
  })
})

describe('667c r2 · 2 and 3 · an asleep ordinary lead', () => {
  it('is not woken for a routine line the Secretary refused: it is held for lanes.watch, as before there was a Secretary', async () => {
    asleep()
    ports.secretary = async () => ({ status: 'failed', detail: 'x' })
    const e = bus.emit(lane('routine'), 'shipped')
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
    expect(e!.delivery).toBe('held')
  })
  it('without a Secretary a card decision is held and a note is not sent, as before', async () => {
    asleep()
    ports.hasSecretary = () => false
    const e = bus.emit(lane('judge'), 'judge-decided', { cardTitle: 'release', choice: 'approve' })
    bus.note('p-lead', '[finished] Ana Z.: DONE')
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
    expect(e!.delivery).toBe('held')
  })
  it('a refused note whose send fails is tried again, and reaches the lead once', async () => {
    asleep()
    ports.secretary = async () => ({ status: 'failed', detail: 'x' })
    let fail = true
    ports.send = async (_s, text) => { if (fail) return { status: 'failed', detail: 'pty busy' }; log.push(text); return { status: 'delivered', detail: 'ok' } }
    bus.routine('p-lead', 'Project is over its disk budget')
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(log).toHaveLength(0)
    fail = false
    await vi.advanceTimersByTimeAsync(6 * minute)
    expect(count('over its disk budget')).toBe(1)
    await vi.advanceTimersByTimeAsync(60 * minute)
    expect(count('over its disk budget')).toBe(1)
  })
  it('a lead that is gone cannot be told: nothing is typed anywhere', async () => {
    ports.leadPane = () => null
    ports.secretary = async () => ({ status: 'failed', detail: 'x' })
    bus.routine('p-lead', 'Project is over its disk budget')
    await vi.advanceTimersByTimeAsync(31 * minute)
    expect(log).toHaveLength(0)
  })
})

describe('667c r2 · 4 · a failed hand-off is its sender\'s', () => {
  const closed = (evidence: string, failed?: true) => finishedLines({ closed: [{
    receipt: { id: 'r', at: 1, updatedAt: 1, source: { paneId: 'p-lead', sessionId: 's-lead', title: 'Lead' }, target: { paneId: 'worker', sessionId: 's-worker', title: 'Ana' }, kind: 'delegation', status: 'delivered', text: 'brief', truncated: false },
    closed: { by: 'delivered', at: 2, evidence, ...(failed ? { failed } : {}) },
  }] })[0]
  it('the recorded outcome travels with the line, whatever the line shows', () => {
    expect(closed('turn: NOT DELIVERED: see /Users/somebody/notes.md', true)).toMatchObject({ text: '[finished] Ana', failed: true })
    expect(closed('turn: DONE: tests passed').failed).toBeUndefined()
  })
  it('the service\'s flag keeps a failed note with the lead even when its words read as a success', async () => {
    bus.note('p-lead', '[finished] Ana: DONE: all good', { lead: true })
    await vi.advanceTimersByTimeAsync(minute)
    expect(count('[finished] Ana: DONE: all good')).toBe(1)
    expect(toSecretary).toHaveLength(0)
  })
  it('a line that shows no words is the lead\'s; one with plain words of success is the Secretary\'s', () => {
    expect(noteAudience('[finished] Ana')).toBe('lead')
    expect(noteAudience('[finished] Ana (T-3)')).toBe('lead')
    expect(noteAudience('[finished] Ana (T-3): DELIVERED: patch at tmp')).toBe('secretary')
    expect(noteAudience('[finished] Agent Q: routine check complete')).toBe('secretary')
  })
})
