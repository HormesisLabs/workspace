import { afterEach, expect, it, vi } from 'vitest'
import { ApprovalDigest } from './approval-digest'
afterEach(() => vi.useRealTimers())
it('keeps every accepted helper decision visible when the digest exceeds its size limit', async () => {
  vi.useFakeTimers()
  const send = vi.fn(async (_lead: string, _text: string, _current: () => boolean) => {})
  const digest = new ApprovalDigest(send)
  // Matches escalateHelperDecision: accepted reason <=4000, unique keys, no backing approval episode.
  const markers = Array.from({ length: 8 }, (_, i) => `NEEDS_REAL_DECISION_${i}`)
  for (const marker of markers) expect(digest.add({ id: `helper:opus:${marker}`, lead: 'owner', text: marker + 'x'.repeat(3900), current: () => true, failed: vi.fn() })).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  const text = send.mock.calls.map(c => c[1]).join('\n')
  digest.dispose()
  expect(text.includes('NEEDS_REAL_DECISION_7'), 'accepted final helper decision absent from digest').toBe(true)
})
