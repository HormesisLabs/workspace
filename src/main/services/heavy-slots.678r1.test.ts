// 678 r1: the reviewer's four probes (tmp/reviews/678-heavy-gate-r1/reviewer-678.test.ts), kept as they were written. Each
// failed on ae22d6ca: a withdrawn re-queue notice, a cause tied to the active signal (twice), founder arrival order.
import { afterEach, expect, it, vi } from 'vitest'
import { HeavySlotsBroker, heavySlots, resetHeavySlots } from './heavy-slots'
import { heavyHeld, type HealthSnapshot } from './workspace-health/invariants'
import { INITIAL_ADMISSION } from '../../shared/memory-admission'

const GB = 1024 ** 3
const healthy = { availableMem: 32 * GB, totalMem: 64 * GB, freeDisk: 80 * GB, memPressure: 'normal' as const, swapUsed: 9 * GB, swapTotal: 10 * GB }
let awake = false
const sent: string[] = []
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => ({ leaf: { sessionId: 'session' } }), projectNameOfTab: () => null } }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSession: () => awake ? {} : undefined,
  queueInput: (_id: string, text: string) => { sent.push(text); return { delivery: Promise.resolve({ typed: true }) } },
} }))
afterEach(() => vi.restoreAllMocks())

it('waking after expiry must not instruct the owner to wait on an ended ticket', async () => {
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  resetHeavySlots()
  const broker = heavySlots()
  broker.feedSample([], healthy)
  const { ticket, granted } = broker.take({ kind: 'test', owner: { paneId: 'p', role: 'pane:p' } })
  expect(granted).toBe(true)
  async function tick(ms: number) {
    now += ms
    broker.feedSample([], healthy)
    await vi.dynamicImportSettled()
  }
  await tick(30_000)
  await tick(90_000)
  expect(broker.status(ticket.id)?.ticket.awaitingOwner).toBeDefined()
  await tick(20 * 60_000)
  expect(broker.status(ticket.id)).toBeNull()
  expect(broker.endedTicket(ticket.id)?.state).toBe('reclaimed')
  expect(sent).toEqual([])
  awake = true
  await tick(30_000)
  expect(sent.filter(s => s.includes('keeps the front of the queue'))).toEqual([])
})

it('explains a stale normal sample without diagnosing memory pressure', () => {
  let now = 1_000_000
  const broker = new HeavySlotsBroker({ now: () => now, cores: () => 12, log: () => {} })
  broker.feedSample([], healthy)
  now += 61_000
  expect(broker.admissionHolds().map(h => h.signal)).toEqual(['stale-governor'])
  expect(broker.holdCause()?.text ?? '').not.toMatch(/Memory is tight/)
})

it('Health names the recovery window holding a ticket on fresh normal samples', () => {
  let now = 1_000_000
  const broker = new HeavySlotsBroker({ now: () => now, cores: () => 12, log: () => {} })
  const recovering = { ...INITIAL_ADMISSION, recovering: true, trippedBy: 'jetsam' as const, trippedAt: now, normalSince: now, lastJetsamAt: now }
  const sample = () => broker.feedSample([], { ...healthy, admission: { ...recovering, sampleAt: now, pressure: 'normal' } })
  sample()
  expect(broker.take({ kind: 'test', owner: { paneId: 'p', role: 'pane:p' } }).granted).toBe(false)
  for (let i = 0; i < 4; i++) { now += 30_000; sample() }
  expect(broker.admissionHolds().map(h => h.signal)).toEqual(['recovery-window'])
  const row = heavyHeld({ now, heavyHeld: broker.heldQueue() } as HealthSnapshot)[0]
  expect(row.detail).toMatch(/recover|Jetsam/i)
})

it('preserves FIFO between two founder requests when an unrelated ticket is parked at the front', () => {
  let now = 1_000_000
  const broker = new HeavySlotsBroker({ now: () => now, cores: () => 12, budget: () => 1, log: () => {} })
  const sample = (host: typeof healthy) => { now += 30_000; broker.feedSample([], host) }
  const take = (paneId: string, founder: boolean) => broker.take({ kind: 'test', founder, owner: { paneId, role: paneId } })
  sample(healthy)
  const parked = take('ordinary', false)
  const first = take('first', true)
  expect(parked.granted).toBe(true)
  expect(first.granted).toBe(false)
  for (let i = 0; i < 4; i++) sample({ ...healthy, freeDisk: 5 * GB })
  expect(broker.status(parked.ticket.id)?.ticket.awaitingOwner).toBeDefined()
  const second = take('second', true)
  expect(second.granted).toBe(false)
  sample(healthy)
  expect(broker.current().granted.map(t => t.owner.paneId)).toEqual(['first'])
})
