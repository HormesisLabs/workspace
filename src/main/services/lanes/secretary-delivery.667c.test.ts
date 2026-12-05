/** 667c r2 · the six contract probes of the round 1 review (tmp/next191/667c-secretary-finish-review-r1/REVIEW.md), as
 *  the reviewer wrote them, on the production routing code with a virtual clock. Each failed on ff7a5803. */
import { finishedLines } from '../../../shared/finished-turn'
import { renderPermaTemplate } from '../perma-agents/templates'
import { secretaryTarget } from '../perma-agents/secretary-route'
import { routineNoticeTo } from './routine-notice'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LeadBus, type LeadBusPorts, type LeadEvent } from './lead-events'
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


it('retains a second FAIL when restarted during initial coalescing', async () => {
  bus.emit(lane('first'), 'failed')
  await vi.advanceTimersByTimeAsync(minute)
  bus.emit(lane('second'), 'failed')
  await vi.advanceTimersByTimeAsync(15_000)
  vi.clearAllTimers()
  bus = new LeadBus(ports, minute)
  await vi.advanceTimersByTimeAsync(31 * minute)
  expect(count('second FAIL')).toBe(1)
})

it('pays an already persisted FAIL on its deadline after a near-deadline restart', async () => {
  await holdSecondFail()
  const deadline = disk.find(e => e.laneId === 'second')!.dueAt!
  vi.clearAllTimers()
  vi.setSystemTime(deadline - 5_000)
  bus = new LeadBus(ports, minute)
  await vi.advanceTimersByTimeAsync(5_000)
  const atDeadline = count('second FAIL')
  await vi.advanceTimersByTimeAsync(55_000)
  expect(atDeadline).toBe(1)
})

it('sends the judge decision to a sleeping ordinary lead during a batch', async () => {
  ports.leadPane = () => ({sessionId: 'sleep', archived: true, name: 'Lead'})
  ports.wakeLead = async () => null
  bus.emit(lane('waiting'), 'failed')
  await vi.advanceTimersByTimeAsync(minute)
  const card = bus.emit(lane('judge'), 'judge-decided', { cardTitle: 'release', choice: 'approve' })
  await vi.advanceTimersByTimeAsync(minute)
  expect(count('founder decided')).toBe(1)
  expect(card?.delivery).toBe('delivered')
})

it('delivers a rejected disk notice to an archived lead', async () => {
  ports.leadPane = () => ({sessionId: 'sleep', archived: true, name: 'Lead'})
  ports.wakeLead = async () => null
  ports.secretary = async () => ({status: 'failed', detail: 'unavailable'})
  const text = 'Project is over its disk budget'
  expect(routineNoticeTo({isLead: () => true, hasSecretary: () => true, bus: () => bus}, 'p-lead', text)).toBe(true)
  await vi.advanceTimersByTimeAsync(31 * minute)
  expect(count(text)).toBe(1)
})

it('sends a failed delegation to its lead even when the detail is withheld', async () => {
  const [line] = finishedLines({closed: [{
    receipt: {id: 'r', at: 1, updatedAt: 1, source: {paneId: 'p-lead', sessionId: 's-lead', title: 'Lead'}, target: {paneId: 'worker', sessionId: 's-worker', title: 'Ana'}, kind: 'delegation', status: 'delivered', text: 'brief', truncated: false},
    closed: {by: 'delivered', at: 2, failed: true, evidence: 'turn: NOT DELIVERED: see /Users/somebody/notes.md'}
  }]})
  expect(line.text).toBe('[finished] Ana')
  bus.note(line.leadPaneId, line.text)
  await vi.advanceTimersByTimeAsync(minute)
  expect(count(line.text)).toBe(1)
})

it('preserves a non-lead delegator as the recipient of its worker completion', async () => {
  const tpl = renderPermaTemplate({template: 'secretary'})
  if (!tpl.ok) throw new Error(tpl.error)
  ports.hasSecretary = id => !!secretaryTarget({pane: () => ({domainId: 'project'}), root: () => '/project', definition: () => tpl.value.agent}, id)
  ports.leadPane = () => ({sessionId: 's-dev', name: 'Developer', archived: false})
  const [line] = finishedLines({closed: [{
    receipt: {id: 'r', at: 1, updatedAt: 1, source: {paneId: 'dev', sessionId: 's-dev', title: 'Developer'}, target: {paneId: 'worker', sessionId: 's-worker', title: 'Ana'}, kind: 'delegation', status: 'delivered', text: 'brief', truncated: false},
    closed: {by: 'delivered', at: 2, evidence: 'turn: DONE: tests passed'}
  }]})
  expect(line.leadPaneId).toBe('dev')
  bus.note(line.leadPaneId, line.text)
  await vi.advanceTimersByTimeAsync(minute)
  expect(count(line.text)).toBe(1)
})
