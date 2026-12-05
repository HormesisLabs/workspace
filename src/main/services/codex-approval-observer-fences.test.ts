import { afterEach, expect, it, vi } from 'vitest'
import { CodexApprovalObserver } from './codex-approval-observer'
import { permissionCandidate } from './codex-invocation-evidence'
import type { GuardianReview } from './codex-approval-evidence'

vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
afterEach(() => vi.useRealTimers())
const start = 1_800_000_000_000
const observation = (i: number) => ({ paneId: 'A', requestId: `call-${i}`, providerSessionId: 'parent', rootTurnId: 'turn', actionKey: `action-${i}`, observedAt: start })
const reviewFor = (r: ReturnType<typeof observation>, requestedAt = start + 10): GuardianReview => ({ id: `review-${r.requestId}`, parentSessionId: r.providerSessionId, rootTurnId: r.rootTurnId, actionKey: r.actionKey, requestedAt, completedAt: requestedAt + 1, outcome: 'allow' })
function fill(observer: CodexApprovalObserver, count = 4096, offset = 0) {
  for (let i = 0; i < count; i++) observer.track(observation(i + offset), () => false, () => {})
}

it.each(['other-pane', 'same-pane-other-action', 'same-millisecond'])(
  'retires an approval overtaken by unrelated eviction: %s', async mode => {
    vi.useFakeTimers(); vi.setSystemTime(start)
    const r = { ...observation(-1), paneId: mode === 'same-pane-other-action' ? 'A' : 'B', observedAt: start + 100 }
    const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(r, start + 110)])
    fill(observer)
    vi.setSystemTime(start + (mode === 'same-millisecond' ? 100 : 105))
    observer.track(observation(4096), () => false, () => {})
    vi.setSystemTime(start + (mode === 'same-millisecond' ? 100 : 120))
    observer.track(r, () => true, resolve)
    vi.setSystemTime(start + 130)
    await observer.poll()
    expect(resolve).toHaveBeenCalledOnce()
    observer.forget(r.paneId)
  },
)

it('keeps a delivery-gap approval working after 10k evictions and bounded fence-map overflow', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const r = { ...observation(-1), paneId: 'B', observedAt: start + 20_000 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(r, start + 20_010)])
  fill(observer)
  for (let i = 4096; i < 14_096; i++) {
    vi.setSystemTime(start + i)
    observer.track(observation(i), () => false, () => {})
  }
  vi.setSystemTime(start + 20_005)
  observer.track(observation(14_096), () => false, () => {})
  vi.setSystemTime(start + 20_020)
  observer.track(r, () => true, resolve)
  await observer.poll()
  expect(resolve).toHaveBeenCalledOnce()
  expect((observer as any).evictionFences.size).toBeLessThanOrEqual(4096)
  expect((observer as any).evictedBefore).toBeGreaterThan(start)
  expect((observer as any).evictedBefore).toBeLessThan(r.observedAt)
  observer.forget(r.paneId)
}, 30_000)

it.each(['action', 'native'])('M12: uses eviction time for the %s identity, not the evicted observation time', async identity => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = { ...observation(-1), nativeToolUseId: 'native' }
  const late = { ...old, requestId: 'late', observedAt: start + 10,
    ...(identity === 'native' ? { providerSessionId: 'different-parent', actionKey: 'different-action', rootTurnId: 'different-turn' } : { paneId: 'B', nativeToolUseId: undefined }) }
  // E stamped at t; late hook at t+10; never-consumed R requested at t+20;
  // E evicted at t+100; late hook only reaches track at t+110.
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(late, start + 20)])
  observer.track(old, () => false, () => {})
  fill(observer, 4095)
  vi.setSystemTime(start + 100)
  observer.track(observation(4095), () => false, () => {})
  vi.setSystemTime(start + 110)
  observer.track(late, () => true, resolve)
  await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  observer.forget(late.paneId)
})

it('M6: a backdated hook stays incomplete even when its offered review is newer than the fence', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = observation(-1), late = { ...old, requestId: 'late', observedAt: start + 10 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(late, start + 120)])
  observer.track(old, () => false, () => {}); fill(observer, 4095)
  vi.setSystemTime(start + 100); observer.track(observation(4095), () => false, () => {})
  vi.setSystemTime(start + 130); observer.track(late, () => true, resolve)
  const entry = [...(observer as any).pending.values()][0] as any
  expect(entry.evidenceAfter).toBe(start + 100)
  expect(reviewFor(late, start + 120).requestedAt).toBeGreaterThan(entry.evidenceAfter)
  await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  observer.forget('A')
})

it('M5: the review fence independently rejects old evidence if the incomplete flag is absent', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = observation(-1), late = { ...old, requestId: 'late', observedAt: start + 10 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(late, start + 20)])
  observer.track(old, () => false, () => {}); fill(observer, 4095)
  vi.setSystemTime(start + 100); observer.track(observation(4095), () => false, () => {})
  vi.setSystemTime(start + 110); observer.track(late, () => true, resolve)
  const entry = [...(observer as any).pending.values()][0] as any
  // Deliberate fault injection: isolate this defense from the admission flag.
  // No other identity/time/ambiguity guard rejects this candidate.
  entry.incomplete = false
  await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  observer.forget('A')
})

it('M1/M3/M4: keeps the pending entry but withholds inference after its related proof exceeds 4096', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const r = { ...observation(-1), nativeToolUseId: 'reused-native' }
  const resolve = vi.fn(), review = reviewFor(r), observer = new CodexApprovalObserver(async () => [review])
  observer.track(r, () => true, resolve)
  for (let i = 0; i < 4100; i++) observer.track({ ...observation(i), nativeToolUseId: r.nativeToolUseId }, () => false, () => {})
  const state = observer as any
  expect(state.pending.size).toBe(1)
  const key = [...state.pending.keys()][0]
  expect(state.history.has(key)).toBe(true)
  expect(state.history.size).toBeLessThanOrEqual(4097)
  // The retained candidate is unique: only the lost-proof guard can hold it.
  expect(permissionCandidate([...state.history], review, [review]).key).toBe(key)
  vi.setSystemTime(start + 100)
  await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  expect(state.pending.size).toBe(1)
  observer.forget('A')
})

it('M7: consumed IDs independently reject a re-offered review before any eviction', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const r = observation(-1), review = reviewFor(r), resolve = vi.fn()
  const observer = new CodexApprovalObserver(async () => [review])
  observer.track(r, () => true, resolve)
  vi.setSystemTime(start + 100); await observer.poll()
  expect(resolve).toHaveBeenCalledOnce()
  const state = observer as any
  expect(state.consumed.has(review.id)).toBe(true)
  // Deliberately remove the independent history-dedup defense to test the
  // consumed-review guard alone. There has been no eviction or time fence.
  state.history.clear()
  observer.track({ ...r, requestId: 'duplicate' }, () => true, resolve)
  expect(state.evictedBefore).toBe(-Infinity)
  await observer.poll()
  expect(resolve).toHaveBeenCalledOnce()
  observer.forget('A')
})

it('M11: track releases dead callbacks without waiting for a poll', () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const observer = new CodexApprovalObserver(async () => [])
  let current = true
  observer.track(observation(-1), () => current, vi.fn())
  current = false
  observer.track(observation(1), () => false, vi.fn())
  expect((observer as any).pending.size).toBe(0)
  expect((observer as any).timer).toBeUndefined()
})

it.each([
  { providerSessionId: 'other-parent' },
  { rootTurnId: 'other-turn' },
  { actionKey: 'other-action' },
  { paneId: 'other-pane', actionKey: 'other-action', nativeToolUseId: 'native' },
])('does not share an eviction fence with an unrelated identity: %j', async different => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = { ...observation(-1), nativeToolUseId: 'native' }
  const r = { ...observation(-1), ...different, requestId: 'new', observedAt: start + 10 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(r, start + 20)])
  observer.track(old, () => false, () => {}); fill(observer, 4095)
  vi.setSystemTime(start + 100); observer.track(observation(4095), () => false, () => {})
  vi.setSystemTime(start + 110); observer.track(r, () => true, resolve)
  await observer.poll()
  expect(resolve).toHaveBeenCalledOnce()
  observer.forget(r.paneId)
})

it('folds forgotten identity fences into the global floor only on map overflow', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = observation(-1), late = { ...old, requestId: 'late', observedAt: start + 10 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(late, start + 20)])
  observer.track(old, () => false, () => {}); fill(observer, 4095)
  vi.setSystemTime(start + 100); observer.track(observation(4095), () => false, () => {})
  const state = observer as any
  expect(state.evictedBefore).toBe(-Infinity)
  expect(state.evictionFences.size).toBe(1)
  for (let i = 4096; i < 8192; i++) {
    vi.setSystemTime(start + i)
    observer.track(observation(i), () => false, () => {})
  }
  expect(state.evictionFences.size).toBe(4096)
  expect(state.evictedBefore).toBe(start + 100)
  observer.track(late, () => true, resolve)
  await observer.poll()
  expect(resolve).not.toHaveBeenCalled()
  observer.forget('A')
}, 30_000)

it.each([
  { atCap: false, interleaved: false },
  { atCap: false, interleaved: true },
  { atCap: true, interleaved: false },
])('delivery-race control: %j', async ({ atCap, interleaved }) => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const r = { ...observation(-1), paneId: 'B', observedAt: start + 100 }
  const resolve = vi.fn(), observer = new CodexApprovalObserver(async () => [reviewFor(r, start + 110)])
  fill(observer, atCap ? 4096 : 10)
  if (interleaved) {
    vi.setSystemTime(start + 105)
    observer.track(observation(4096), () => false, () => {})
  }
  vi.setSystemTime(start + 120)
  observer.track(r, () => true, resolve)
  await observer.poll()
  expect(resolve).toHaveBeenCalledOnce()
  observer.forget('B')
})
