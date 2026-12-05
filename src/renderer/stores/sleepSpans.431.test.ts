import { beforeEach, describe, expect, it } from 'vitest'
import { isStalled, STALL_MS } from '../views/home/packets'
import { backlogCount, delegatedAudit, isStale, notificationCenter, NOTIFICATION_STALE_AFTER_MS, pickBarNotification, type WorkspaceNotification } from './notificationCenter'
import { asleepMs, setSleepSpans, startSleepSpans } from './sleepSpans'

/**
 * 431: a bell item lives 2 hours AWAKE. 13 Oct: the Mac slept 3 h 45 min and every item on the bell was swept within
 * ten seconds of the wake, unseen. The picture: an item raised 30 minutes before a 4-hour sleep; the sweep runs 10
 * seconds after the wake.
 */
const MIN = 60_000, H = 60 * MIN
const T0 = Date.UTC(2026, 9, 13, 9, 0, 0)
const SLEPT = T0 + 30 * MIN
const WOKE = SLEPT + 4 * H
const SWEEP = WOKE + 10_000

const note = (over: Partial<WorkspaceNotification> = {}): WorkspaceNotification => ({ id: 'n', severity: 'warn', title: 'Lena T. needs you', createdAt: T0, pending: true, ...over })

beforeEach(() => { notificationCenter.reset(); setSleepSpans([]) })

describe('431: the bell after a sleep', () => {
  it('before the record is known: swept at the wake (the behaviour before 431)', () => {
    notificationCenter.record(note())
    notificationCenter.expireStale(SWEEP)
    expect(notificationCenter.getState().pending).toEqual([])
  })

  it('with the record: still on the bell at the wake, still carrying its real time, and gone after 2 hours awake', () => {
    setSleepSpans([{ suspendAt: SLEPT, resumeAt: WOKE }])
    notificationCenter.record(note())
    notificationCenter.expireStale(SWEEP)
    expect(notificationCenter.getState().pending.map((n) => [n.id, n.createdAt])).toEqual([['n', T0]])
    expect(pickBarNotification(notificationCenter.getState(), SWEEP)?.id).toBe('n')
    expect(backlogCount(notificationCenter.getState(), () => false, SWEEP)).toBe(1)
    notificationCenter.expireStale(WOKE + 89 * MIN)
    expect(notificationCenter.getState().pending).toHaveLength(1)
    notificationCenter.expireStale(WOKE + 90 * MIN) // 30 min before the sleep + 90 after = 2 h awake
    expect(notificationCenter.getState().pending).toEqual([])
  })

  it('a sleep still open (the wake not yet announced) already counts', () => {
    setSleepSpans([{ suspendAt: SLEPT, resumeAt: null }])
    expect(isStale(note(), SWEEP)).toBe(false)
    expect(isStale(note(), SWEEP, NOTIFICATION_STALE_AFTER_MS, () => 0)).toBe(true)
  })

  it('the delegated list sweeps on the same clock', () => {
    setSleepSpans([{ suspendAt: SLEPT, resumeAt: WOKE }])
    const waiting = [note({ id: 'w', waitingFor: 'lead' })]
    expect(delegatedAudit({ pending: [], latest: null, expanded: false, waiting }, SWEEP).items).toHaveLength(1)
    setSleepSpans([])
    expect(delegatedAudit({ pending: [], latest: null, expanded: false, waiting }, SWEEP).items).toHaveLength(0)
  })

  it('an item raised after the wake, and any item with no sleep in its life, age as before', () => {
    setSleepSpans([{ suspendAt: SLEPT, resumeAt: WOKE }])
    expect(isStale(note({ createdAt: WOKE }), WOKE + 2 * H - 1)).toBe(false)
    expect(isStale(note({ createdAt: WOKE }), WOKE + 2 * H)).toBe(true)
  })
})

describe('431: the "stalled" ring on a working card (no output for 20 min)', () => {
  it('an agent working when the Mac slept has no ring at the wake; it has one after 20 minutes awake without output', () => {
    const lastOutput = SLEPT - 5 * MIN
    expect(isStalled('working', lastOutput, SWEEP)).toBe(true) // before the record is known
    setSleepSpans([{ suspendAt: SLEPT, resumeAt: WOKE }])
    expect(isStalled('working', lastOutput, SWEEP)).toBe(false)
    expect(isStalled('working', lastOutput, WOKE + 15 * MIN)).toBe(false)
    expect(isStalled('working', lastOutput, WOKE + 15 * MIN + 1)).toBe(true)
    expect(isStalled('working', WOKE, WOKE + STALL_MS + 1)).toBe(true)
  })
})

describe('431: how the window learns of sleeps (one read, then a push when one begins or ends)', () => {
  it('reads the list at start and replaces it on every push; stopping unsubscribes', async () => {
    let push: (spans: unknown) => void = () => {}
    let off = 0
    const stop = startSleepSpans({
      sleepSpans: async () => [{ suspendAt: SLEPT, resumeAt: null }],
      onSleepSpans: (cb) => { push = cb; return () => { off++ } },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(asleepMs(T0, SLEPT + H)).toBe(H)
    push([{ suspendAt: SLEPT, resumeAt: WOKE }])
    expect(asleepMs(T0, SWEEP)).toBe(4 * H)
    stop()
    expect(off).toBe(1)
  })

  it('no bridge (a test page, an older preload), a read that fails, or a list that is not one: no record, nothing subtracted', async () => {
    expect(() => startSleepSpans(undefined)()).not.toThrow()
    startSleepSpans({ sleepSpans: async () => { throw new Error('no handler') }, onSleepSpans: () => () => {} })
    await Promise.resolve()
    await Promise.resolve()
    expect(asleepMs(T0, SWEEP)).toBe(0)
    setSleepSpans('nonsense')
    expect(asleepMs(T0, SWEEP)).toBe(0)
    setSleepSpans([{ suspendAt: 'x', resumeAt: 5 }, null, { suspendAt: SLEPT, resumeAt: WOKE }])
    expect(asleepMs(T0, SWEEP)).toBe(4 * H)
  })
})
