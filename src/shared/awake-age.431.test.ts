import { describe, expect, it } from 'vitest'
import { asleepBetween, awakeAge, awakeNow, type Asleep, type SleepSpan } from './awake-age'
import { detectThreadStall, founderDeadline, founderDue, PULSE_ROUTING, STALL_DEFAULTS, type PaneLiveness, type StallEpisode, type ThreadRecord } from './pulse'
import { nextClockDelayMs, OWNER_ANSWER_WINDOW_MS, QUESTION_NUDGE_STEPS_MS } from './question-routing'

/**
 * 431: time asleep does not count. 13 Oct: the Mac slept 3 h 45 min; at the wake every age compared with the wall
 * clock was 3 h 45 min larger, so leads' questions went to the founder and stalls opened for work nobody could do.
 * The picture used throughout: something happened 10 minutes before a 4-hour sleep; the look is 5 minutes after the wake.
 */
const MIN = 60_000, H = 60 * MIN
const T0 = Date.UTC(2026, 9, 13, 9, 0, 0)
const SLEPT = T0 + 10 * MIN
const WOKE = SLEPT + 4 * H
const NOW = WOKE + 5 * MIN
const spans: SleepSpan[] = [{ suspendAt: SLEPT, resumeAt: WOKE }]
const asleep: Asleep = (from, to) => asleepBetween(spans, from, to)

describe('431: the arithmetic', () => {
  it('no record, or an interval with no sleep in it: nothing is subtracted', () => {
    expect(asleepBetween([], T0, NOW)).toBe(0)
    expect(asleepBetween(spans, T0, SLEPT)).toBe(0)
    expect(asleepBetween(spans, WOKE, NOW)).toBe(0)
    expect(awakeAge([], T0, NOW)).toBe(NOW - T0)
  })

  it('a sleep inside the interval is subtracted whole; one that overlaps an end, only the part inside', () => {
    expect(asleepBetween(spans, T0, NOW)).toBe(4 * H)
    expect(awakeAge(spans, T0, NOW)).toBe(15 * MIN)
    expect(asleepBetween(spans, SLEPT + H, NOW)).toBe(3 * H)
    expect(asleepBetween(spans, T0, SLEPT + H)).toBe(H)
    expect(asleepBetween(spans, SLEPT + H, SLEPT + 2 * H)).toBe(H)
  })

  it('a sleep still open counts up to the moment asked about: a tick before the wake is announced sees no jump', () => {
    const open: SleepSpan[] = [{ suspendAt: SLEPT, resumeAt: null }]
    expect(asleepBetween(open, T0, WOKE + 2000)).toBe(4 * H + 2000)
    expect(awakeAge(open, T0, WOKE + 2000)).toBe(10 * MIN)
  })

  it('several sleeps add up; overlapping or repeated ones are counted once; dark wakes between them count as awake', () => {
    const two: SleepSpan[] = [{ suspendAt: T0 + 10 * MIN, resumeAt: T0 + 30 * MIN }, { suspendAt: T0 + 31 * MIN, resumeAt: T0 + 4 * H }]
    expect(asleepBetween(two, T0, T0 + 5 * H)).toBe(20 * MIN + 3 * H + 29 * MIN)
    const twice: SleepSpan[] = [...spans, ...spans, { suspendAt: SLEPT + H, resumeAt: SLEPT + 2 * H }]
    expect(asleepBetween(twice, T0, NOW)).toBe(4 * H)
  })

  it('a wrong record can never make an age negative or stretch a limit past the time that really passed', () => {
    const wrong: SleepSpan[] = [{ suspendAt: T0 - 100 * H, resumeAt: NOW + 100 * H }, { suspendAt: Number.NaN, resumeAt: 5 }, { suspendAt: NOW, resumeAt: T0 }]
    expect(asleepBetween(wrong, T0, NOW)).toBe(NOW - T0)
    expect(awakeAge(wrong, T0, NOW)).toBe(0)
    expect(asleepBetween(spans, NOW, T0)).toBe(0)
    expect(awakeNow(() => 99 * H, T0, NOW)).toBe(T0)
    expect(awakeNow(() => -5, T0, NOW)).toBe(NOW)
    expect(awakeNow(() => Number.NaN, T0, NOW)).toBe(NOW)
  })
})

describe('431: a question waits 30 WORKING minutes on its owner (192)', () => {
  it('asked 10 min before a 4 h sleep, 5 min after the wake: 15 min waited, the first nudge is due now, the hand-over in 15 min', () => {
    // The wall clock alone says the window ended hours ago.
    expect(nextClockDelayMs(0, T0, NOW)).toBe(0)
    expect(NOW - T0).toBeGreaterThan(OWNER_ANSWER_WINDOW_MS)
    const now = awakeNow(asleep, T0, NOW)
    expect(now - T0).toBe(15 * MIN)
    expect(now - T0 >= OWNER_ANSWER_WINDOW_MS).toBe(false)
    expect(nextClockDelayMs(1, T0, now)).toBe(OWNER_ANSWER_WINDOW_MS - QUESTION_NUDGE_STEPS_MS[0])
  })
})

const live = (o: Partial<PaneLiveness> = {}): PaneLiveness => ({ exists: true, archived: false, exited: false, state: 'idle', lastOutputAt: NOW - MIN, transcriptAt: NOW - MIN, turnStartedAt: null, progressAt: null, parked: null, ...o })
const thread = (o: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id: 't', projectId: 'p', title: 'T', area: 'bug', state: 'working', next: '', blockedOn: '', note: '', eta: '', etaAt: null, links: [],
  owner: { paneId: 'o', name: 'Owner' }, helpers: [], lanes: [], laneStates: {}, asks: [], expectEveryMs: null, createdAt: T0 - 24 * H, saidAt: NOW - MIN,
  saidBy: 'Owner', stateSince: T0, events: [], stall: null, seenAt: null, ownerState: null, parked: 0, ...o,
})
const facts = (owner: PaneLiveness) => ({ owner, helpersAliveAt: null, laneStall: null })

describe('431: pulse stalls are judged on time awake', () => {
  it('an agent mid-turn when the Mac slept is not a hung turn at the wake; after 20 working minutes without progress it is, and the text says the real age', () => {
    const owner = live({ state: 'working', turnStartedAt: T0, progressAt: T0 + 5 * MIN, transcriptAt: T0 + 5 * MIN, lastOutputAt: T0 + 5 * MIN })
    expect(detectThreadStall(thread(), facts(owner), NOW)?.kind).toBe('hung-turn') // before 431
    expect(detectThreadStall(thread(), facts(owner), NOW, STALL_DEFAULTS, asleep)).toBeNull()
    const later = WOKE + 16 * MIN
    expect(detectThreadStall(thread({ saidAt: later - MIN }), facts(owner), later, STALL_DEFAULTS, asleep)).toMatchObject({ kind: 'hung-turn', text: 'Hung turn 4 h 26 min' })
  })

  it('silent, parked piles and an owner asleep with the thread open: the same', () => {
    const quiet = live({ lastOutputAt: T0, transcriptAt: T0 })
    const silentAt = WOKE + 2 * H // 2 h 10 min awake since the last word; 6 h 10 min by the wall clock
    expect(detectThreadStall(thread({ saidAt: T0 }), facts(quiet), silentAt)?.kind).toBe('silent')
    expect(detectThreadStall(thread({ saidAt: T0 }), facts(quiet), silentAt, STALL_DEFAULTS, asleep)).toBeNull()
    expect(detectThreadStall(thread({ saidAt: T0 }), facts(quiet), WOKE + 3 * H, STALL_DEFAULTS, asleep)).toMatchObject({ kind: 'silent', text: 'Silent 7 h' })

    const pile = live({ parked: { count: 1, oldestAt: T0, draft: false } })
    expect(detectThreadStall(thread(), facts(pile), NOW)).toMatchObject({ kind: 'parked', tone: 'red' })
    expect(detectThreadStall(thread(), facts(pile), NOW, STALL_DEFAULTS, asleep)).toBeNull()
    expect(detectThreadStall(thread({ saidAt: WOKE + 24 * MIN }), facts(pile), WOKE + 25 * MIN, STALL_DEFAULTS, asleep)).toMatchObject({ kind: 'parked', tone: 'amber' })

    const asleepOwner = live({ archived: true, lastOutputAt: T0 + 5 * MIN, transcriptAt: null })
    expect(detectThreadStall(thread({ saidAt: T0 + 5 * MIN }), facts(asleepOwner), WOKE + 2 * MIN)?.kind).toBe('owner-gone')
    expect(detectThreadStall(thread({ saidAt: T0 + 5 * MIN }), facts(asleepOwner), WOKE + 2 * MIN, STALL_DEFAULTS, asleep)).toBeNull()
  })

  it('late stays on the wall clock: an ETA is a promise in real time', () => {
    const t = thread({ etaAt: T0 + 30 * MIN })
    expect(detectThreadStall(t, facts(live()), NOW, STALL_DEFAULTS, asleep)).toMatchObject({ kind: 'late', text: 'Late 3 h 45 min' })
  })

  it('with no sleep the answers are the ones before 431', () => {
    // A turn that began and stopped making progress after the wake: no sleep inside any of its ages.
    const at = WOKE + H
    const owner = live({ state: 'working', turnStartedAt: at - 40 * MIN, progressAt: at - 30 * MIN, transcriptAt: at - 30 * MIN })
    const t = thread({ saidAt: at - MIN })
    expect(detectThreadStall(t, facts(owner), at, STALL_DEFAULTS, asleep)).toEqual(detectThreadStall(t, facts(owner), at))
    expect(detectThreadStall(t, facts(owner), at, STALL_DEFAULTS, asleep)).toMatchObject({ kind: 'hung-turn', text: 'Hung turn 40 min' })
  })
})

describe('431: the lead gets its 30 working minutes before the founder hears of a red stall', () => {
  const ep = (o: Partial<StallEpisode>): StallEpisode => ({ id: 'e', threadKey: 't', kind: 'hung-turn', tone: 'red', openedAt: 0, founderAt: 0, leadToldAt: 0, founderToldAt: null, attentionKey: null, ackedUntil: null, ackedBy: null, ...o })

  it('a hung turn that began before the sleep: "2 h of turn" does not include the sleep', () => {
    const opened = WOKE + 21 * MIN
    // Before 431: the turn began over 2 h ago by the wall clock, so the founder is told the moment the stall opens.
    expect(founderDeadline('hung-turn', 'red', opened, T0, true)).toBeLessThan(opened)
    expect(founderDeadline('hung-turn', 'red', opened, T0, true, asleep)).toBe(opened + PULSE_ROUTING.leadAckMs)
    // A turn that has really run 2 h awake is still the founder's at once.
    const long = WOKE + 110 * MIN // 10 min before the sleep + 110 after = 2 h awake
    expect(founderDeadline('hung-turn', 'red', long, T0, true, asleep)).toBe(long)
  })

  it('a stall opened before the sleep is not due at the wake; it is due once 30 minutes awake have passed', () => {
    const e = ep({ kind: 'owner-gone', openedAt: T0, founderAt: T0 + PULSE_ROUTING.leadAckMs })
    expect(founderDue(e, NOW)).toBe(true) // before 431
    expect(founderDue(e, NOW, asleep)).toBe(false)
    expect(founderDue(e, WOKE + 19 * MIN, asleep)).toBe(false)
    expect(founderDue(e, WOKE + 20 * MIN, asleep)).toBe(true)
    expect(founderDue(ep({ openedAt: T0, founderAt: T0 }), NOW, asleep)).toBe(true) // no lead: at once, as before
  })
})
