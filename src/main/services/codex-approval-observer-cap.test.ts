import { afterEach, expect, it, vi } from 'vitest'
import { CodexApprovalObserver } from './codex-approval-observer'
import type { GuardianReview } from './codex-approval-evidence'

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }))
vi.mock('./logger', () => ({ getLogger: () => log }))
afterEach(() => vi.useRealTimers())
const start = 1_800_000_000_000
const request = (i: number) => ({ paneId: 'pane', requestId: `call-${i}`, providerSessionId: 'parent', rootTurnId: `turn-${i}`, actionKey: `action-${i}`, observedAt: Date.now() })
const review = (r: ReturnType<typeof request>): GuardianReview => ({ id: `review-${r.requestId}`, parentSessionId: r.providerSessionId, rootTurnId: r.rootTurnId, actionKey: r.actionKey, requestedAt: r.observedAt + 1, completedAt: r.observedAt + 2, outcome: 'allow' })

it('keeps retiring after 10,000 resolved approvals, bounds archives and preserves a live old approval', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  let reviews: GuardianReview[] = []
  const observer = new CodexApprovalObserver(async () => reviews)
  const old = request(-1), oldResolved = vi.fn()
  observer.track(old, () => true, oldResolved)
  let retired = 0
  for (let i = 0; i < 10_000; i++) {
    vi.setSystemTime(start + 10 * (i + 1))
    const r = request(i)
    observer.track(r, () => true, () => retired++)
    reviews = [review(r)]
    vi.setSystemTime(Date.now() + 3)
    await observer.poll()
  }
  expect(retired).toBe(10_000)
  expect(oldResolved).not.toHaveBeenCalled()
  const state = observer as any
  expect(state.history.size).toBeLessThanOrEqual(4096 + state.pending.size)
  expect(state.consumed.size).toBeLessThanOrEqual(4096)
  expect(state.diagnosticReasons.size).toBeLessThanOrEqual(4096)
  reviews = [review(old)]
  await observer.poll()
  expect(oldResolved).toHaveBeenCalledOnce()
  observer.forget('pane')
}, 30_000)

it('does not expire a still-current approval after one day or drop it at 512 pending', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  let reviews: GuardianReview[] = []
  const observer = new CodexApprovalObserver(async () => reviews), resolved = vi.fn()
  const old = request(-1)
  observer.track(old, () => true, resolved)
  for (let i = 0; i < 600; i++) observer.track(request(i), () => true, vi.fn())
  vi.setSystemTime(start + 86_400_001)
  reviews = [review(old)]
  await observer.poll()
  expect(resolved).toHaveBeenCalledOnce()
  expect((observer as any).pending.size).toBe(600)
  observer.forget('pane')
})

function flood(observer: CodexApprovalObserver, count = 10_000) {
  for (let i = 0; i < count; i++) {
    vi.setSystemTime(Date.now() + 10)
    observer.track({ ...request(i), event: i % 2 ? 'PostToolUse' : 'PreToolUse' }, () => false, vi.fn())
  }
}

it('keeps native proof and callbacks through 10k PRE/POST observations, including an in-flight read', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start); log.debug.mockClear()
  let finish!: (reviews: GuardianReview[]) => void
  const observer = new CodexApprovalObserver(() => new Promise(r => { finish = r }))
  const r = request(-1), resolved = vi.fn()
  observer.track({ ...r, event: 'PreToolUse', nativeToolUseId: r.requestId }, () => false, vi.fn())
  observer.track({ ...r, event: 'PermissionRequest', requestId: 'observation:one', observationId: 'observation:one' }, () => true, resolved)
  const reading = observer.poll()
  flood(observer)
  expect((observer as any).history.size).toBeLessThanOrEqual(4097)
  finish([review(r)]); await reading
  expect(resolved).toHaveBeenCalledOnce()
  expect(log.debug).toHaveBeenCalledTimes(1)
  expect(log.warn).not.toHaveBeenCalled()
  observer.forget('pane')
}, 30_000)

it('does not reuse evicted reviews for delayed equal-action hooks, but accepts fresh evidence', async () => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const old = request(-1), oldReview = review(old)
  let reviews = [oldReview]
  const observer = new CodexApprovalObserver(async () => reviews), resolved = vi.fn()
  observer.track(old, () => false, vi.fn())
  flood(observer)
  observer.track({ ...old, requestId: 'late' }, () => true, resolved)
  await observer.poll()
  expect(resolved).not.toHaveBeenCalled()
  observer.forget('pane')
  vi.setSystemTime(Date.now() + 10)
  const fresh = request(20_000)
  observer.track(fresh, () => true, resolved)
  reviews = [oldReview, review(fresh)]
  vi.setSystemTime(Date.now() + 3)
  await observer.poll()
  expect(resolved).toHaveBeenCalledOnce()
  observer.forget('pane')
}, 30_000)

it.each(['forget-call', 'forget-pane', 'current-false'])('releases callbacks and diagnostic state on %s', async mode => {
  vi.useFakeTimers(); vi.setSystemTime(start)
  const r = request(-1), resolved = vi.fn()
  let current = true
  const observer = new CodexApprovalObserver(async () => [{ ...review(r), actionKey: 'missing' }])
  observer.track(r, () => current, resolved)
  vi.setSystemTime(start + 10)
  await observer.poll()
  expect((observer as any).diagnosticReasons.size).toBe(1)
  if (mode === 'current-false') { current = false; await observer.poll() }
  else observer.forget('pane', mode === 'forget-call' ? r.requestId : undefined)
  expect((observer as any).pending.size).toBe(0)
  expect((observer as any).diagnosticReasons.size).toBe(0)
  expect((observer as any).timer).toBeUndefined()
  expect(resolved).not.toHaveBeenCalled()
})
