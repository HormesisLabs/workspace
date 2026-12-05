// T-X9K1PJ: the archive-tier pass waits for a quiet keyboard, bounded.
import { describe, expect, it } from 'vitest'
import { TIER_PASS_QUIET_MAX_WAIT_MS, TIER_PASS_QUIET_MS, waitForQuietKeyboard } from './tier-pass-quiet'

function clock(lastKeys: () => number) {
  let now = 1_000_000
  const sleeps: number[] = []
  return {
    deps: { now: () => now, lastHumanInputAnyAt: lastKeys, sleep: async (ms: number) => { sleeps.push(ms); now += ms } },
    sleeps,
    at: () => now,
  }
}

describe('T-X9K1PJ: the tier pass waits for a quiet keyboard', () => {
  it('runs at once when nobody has typed for 2 s', async () => {
    const c = clock(() => 1_000_000 - TIER_PASS_QUIET_MS)
    expect(await waitForQuietKeyboard(c.deps)).toBe(0)
    expect(c.sleeps).toEqual([])
  })
  it('a key 300 ms ago: waits until 2 s after the LAST key, re-reading the stamp each time', async () => {
    let last = 1_000_000 - 300
    const c = clock(() => last)
    // the founder keeps typing for a while: the stamp moves while we wait
    const typingUntil = 1_000_000 + 3_000
    const origSleep = c.deps.sleep
    c.deps.sleep = async (ms) => { await origSleep(ms); if (c.at() < typingUntil) last = c.at() }
    const waited = await waitForQuietKeyboard(c.deps)
    expect(waited).toBeGreaterThanOrEqual(3_000 + TIER_PASS_QUIET_MS - 500)
    expect(c.at() - last).toBeGreaterThanOrEqual(TIER_PASS_QUIET_MS)
    expect(Math.max(...c.sleeps)).toBeLessThanOrEqual(500)
  })
  it('bounded: a founder who never stops typing still gets the pass after 60 s', async () => {
    const c = clock(() => c.at())
    const waited = await waitForQuietKeyboard(c.deps)
    expect(waited).toBeGreaterThanOrEqual(TIER_PASS_QUIET_MAX_WAIT_MS)
    expect(waited).toBeLessThan(TIER_PASS_QUIET_MAX_WAIT_MS + 1_000)
  })
  it('no keyboard reader at all (older deps): runs at once', async () => {
    expect(await waitForQuietKeyboard({ now: () => 5 })).toBe(0)
  })
})
