/**
 * 431: time asleep does not count.
 *
 * The wall clock runs while the Mac sleeps. A rule that asks "has this waited long enough to act on?" by comparing
 * `now - since` with a limit therefore fires after a long sleep as if the time had been worked: on 13 Oct a sleep of
 * 3 h 45 min handed leads' questions to the founder and expired bell items nobody had seen.
 *
 * Such a rule compares the AWAKE age instead: the wall-clock age minus the sleep inside it. What a human reads as an
 * age ("3 h ago") stays on the wall clock, and no stored time is rewritten.
 *
 * The record of sleeps is lane 428's (keep-awake: written at suspend and at resume). This file only does the
 * arithmetic. With no record nothing is subtracted, which is the behaviour before 431.
 */

/** One sleep, in wall-clock ms. `resumeAt` is null while the Mac is still asleep (or has just woken and not said so). */
export interface SleepSpan { suspendAt: number; resumeAt: number | null }

/** Ms of the interval [from, to] that fell inside a sleep. */
export type Asleep = (from: number, to: number) => number

export const NO_SLEEP: Asleep = () => 0

/**
 * Ms of [from, to] spent asleep. A sleep still open counts up to `to`: a tick that runs before the wake is announced
 * must not see the jump. Overlapping or repeated spans are counted once, and the answer is never below 0 or above the
 * interval, so a wrong record can stretch a limit by no more than the time that really passed.
 */
export function asleepBetween(spans: readonly SleepSpan[], from: number, to: number): number {
  if (!(to > from) || !spans.length) return 0
  const cut: Array<[number, number]> = []
  for (const s of spans) {
    if (!s || !Number.isFinite(s.suspendAt)) continue
    const start = Math.max(from, s.suspendAt)
    const end = Math.min(to, s.resumeAt === null || !Number.isFinite(s.resumeAt) ? to : s.resumeAt)
    if (end > start) cut.push([start, end])
  }
  cut.sort((a, b) => a[0] - b[0])
  let total = 0
  let covered = from
  for (const [start, end] of cut) {
    if (end <= covered) continue
    total += end - Math.max(start, covered)
    covered = end
  }
  return Math.max(0, Math.min(total, to - from))
}

/** How long ago `at` was, counting only the time awake. */
export function awakeAge(spans: readonly SleepSpan[], at: number, now: number): number {
  return Math.max(0, now - at - asleepBetween(spans, at, now))
}

/** `now`, moved back by the sleep since `since`: what a rule written as `now - since >= limit` compares with. */
export function awakeNow(asleep: Asleep, since: number, now: number): number {
  if (!(now > since)) return now
  const slept = asleep(since, now)
  return now - Math.max(0, Math.min(Number.isFinite(slept) ? slept : 0, now - since))
}
