// 678 r2: the reviewer's probes (tmp/reviews/678-heavy-gate-r2/reviewer-678-r2.test.ts), kept as written. On 2f485635 the
// released and expired cases handed an obsolete notice to the hook, and Health had no row for a stale-governor wait.
import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'
import { HeavySlotsBroker, heavySlots, resetHeavySlots } from './heavy-slots'
import { heavyHeld, type HealthSnapshot } from './workspace-health/invariants'

const GB = 1024 ** 3
const healthy = { availableMem: 32 * GB, totalMem: 64 * GB, freeDisk: 80 * GB, memPressure: 'normal' as const }
let inbox: DraftInbox
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: () => ({ leaf: { sessionId: 's' } }), projectNameOfTab: () => null } }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSession: () => ({}),
  queueInput: (...args: Parameters<DraftInbox['submit']>) => inbox.submit(...args),
  withdrawInboxItem: (...args: Parameters<DraftInbox['withdraw']>) => inbox.withdraw(...args),
} }))
afterEach(() => { inbox?.dispose(); vi.restoreAllMocks() })

it.each(['live', 'released', 'expired'] as const)('a draft-parked notice reaches the hook only while actionable (%s)', async state => {
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  inbox = new DraftInbox({
    exists: () => true,
    quickHold: () => ({ hold: true, draft: true, reason: 'unsent draft' }),
    deliver: async () => { throw new Error('must never type onto the draft') },
  })
  resetHeavySlots()
  const broker = heavySlots()
  const sample = async (ms: number) => { now += ms; broker.feedSample([], healthy); await vi.dynamicImportSettled() }
  await sample(0)
  const { ticket, granted } = broker.take({ kind: 'test', owner: { paneId: 'p', role: 'pane:p' } })
  expect(granted).toBe(true)
  await sample(30_000)
  await sample(90_000)
  expect(broker.status(ticket.id)?.ticket.awaitingOwner).toBeDefined()
  expect(inbox.snapshot().s.count).toBe(1)
  if (state === 'released') broker.give(ticket.id)
  if (state === 'expired') await sample(20 * 60_000)
  if (state !== 'live') expect(broker.status(ticket.id)).toBeNull()
  const taken = inbox.takeForHook('s', 'PostToolUse', 'h')
  inbox.settleHook('s', 'h', true)
  const notices = taken.map(t => t.text).filter(line => line.includes('keeps the front of the queue'))
  console.info(JSON.stringify({ state, ticket: ticket.id, brokerState: broker.status(ticket.id)?.state ?? 'ended', handedToHook: notices }))
  expect(notices).toHaveLength(state === 'live' ? 1 : 0)
})

it('Health shows a sustained stale-governor hold after the last healthy sample', () => {
  let now = 1_000_000
  const broker = new HeavySlotsBroker({ now: () => now, cores: () => 12, log: () => {} })
  broker.feedSample([], healthy)
  now += 61_000
  expect(broker.take({ kind: 'test', owner: { paneId: 'p', role: 'pane:p' } }).granted).toBe(false)
  broker.heldQueue()
  now += 120_000
  expect(broker.admissionHolds().map(h => h.signal)).toEqual(['stale-governor'])
  const rows = heavyHeld({ now, heavyHeld: broker.heldQueue() } as HealthSnapshot)
  console.info(JSON.stringify({ heldBy: broker.admissionHolds(), queued: broker.current().queue.length, healthRows: rows.length }))
  expect(rows.map(row => row.detail).join(' ')).toMatch(/sample|governor/i)
})
