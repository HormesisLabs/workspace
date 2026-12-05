import { afterEach, expect, it, vi } from 'vitest'
import { ApprovalDigest, DIGEST_PART_CHARS, type DigestItem } from './approval-digest'

afterEach(() => { vi.useRealTimers() })
it('synthetic hour: 20 stale asks and 10 blocked asks become one wake, not 30', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async (_lead: string, _text: string, _current: () => boolean) => {})
  const digest = new ApprovalDigest(send)
  const calls: DigestItem[] = Array.from({ length: 30 }, (_, i) => ({ id: String(i), lead: 'lead', text: `command ${i}`, current: () => i >= 20, failed: vi.fn() }))
  // Baseline host called queueInput immediately for each episode, before its
  // live state could be rechecked at the end of a batching window.
  const before = vi.fn()
  for (const call of calls) { before(call.lead, call.text); digest.add(call) }
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(before).toHaveBeenCalledTimes(30)
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][1]).toContain('10 unresolved')
  digest.dispose()
})
it('separates leads, coalesces duplicates, and rejects stale delivery at the hook', async () => {
  vi.useFakeTimers()
  let current = true
  const send = vi.fn(async (_lead: string, _text: string, _current: () => boolean) => {})
  const digest = new ApprovalDigest(send)
  const item = { id: 'a', lead: 'one', text: 'one command', current: () => current, failed: vi.fn() }
  digest.add(item); digest.add(item); digest.add({ ...item, lead: 'two' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[0][1]).toContain('1 unresolved')
  current = false
  expect(send.mock.calls[0][2]()).toBe(false)
  digest.dispose()
})
it('delivery failure reaches every owning episode without clearing requests', async () => {
  vi.useFakeTimers()
  const failed = vi.fn()
  const digest = new ApprovalDigest(async () => { throw new Error('inbox full') })
  for (const id of ['a', 'b']) digest.add({ id, lead: 'lead', text: id, current: () => true, failed })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(failed).toHaveBeenCalledTimes(2)
  digest.dispose()
})

it('review 505 F3: an overflowing digest is split into bounded parts; every item arrives whole, none dropped', async () => {
  vi.useFakeTimers()
  const sent: string[] = []
  const digest = new ApprovalDigest(async (_lead, text) => { sent.push(text) })
  for (let i = 0; i < 8; i++) digest.add({ id: `d${i}`, lead: 'owner', text: `DECISION_${i}:${'x'.repeat(3900)}:END_${i}`, current: () => true, failed: vi.fn() })
  await vi.advanceTimersByTimeAsync(60_000)
  digest.dispose()
  expect(sent.length).toBe(2)
  for (const text of sent) expect(text.length).toBeLessThanOrEqual(DIGEST_PART_CHARS + 200)
  for (let i = 0; i < 8; i++) expect(sent.filter(t => t.includes(`DECISION_${i}:`) && t.includes(`:END_${i}`)), `item ${i} whole once`).toHaveLength(1)
  expect(sent[0]).toMatch(/^\[approval digest\] 8 unresolved request\(s\), part 1 of 2\./)
  expect(sent.join('')).not.toContain('truncated')
})
