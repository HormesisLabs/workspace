/**
 * 678 (21 Nov, founder: "Why the heck is it still waiting for a new slot?"), on top of 669b's warn rule and 669c C4.
 *  (a) No head-of-line block: a head too big for the machine as it is (the memory it waits for is held outside the
 *      slots) no longer closes the queue at twenty minutes; a smaller run behind it starts, and the pass says why.
 *      541's reservation stays where it helps: while running runs hold what the head needs.
 *  (b) An unused grant is not lost: it goes back to the FRONT of the queue once, waits there for its owner to ask
 *      (holding nobody), and is taken back for good the second time, after 20 min unasked, or when its pane is gone.
 * Measured: founder's log 21 Nov 10:29–19:00Z, 50 reclaims, 23 with no run ever seen (`tmp/next191/678-…/measure`).
 */
import { describe, expect, it } from 'vitest'
import {
  BACKFILL_MAX_WAIT_MS, SLOT_START_GRACE_MS, UNUSED_GRANT_RETRIES, UNUSED_PARK_MAX_MS,
  acquire, claim, createState, drain, estimateStart, reconcile, release, ticketStatus,
  type HeavyKind, type HeavySlotsState, type HostReading, type SampledProcess,
} from './heavy-slots'

const GB = 1024 ** 3
const MIN = 60_000
const roomy: HostReading = { availableMem: 16 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, memPressure: 'normal', swapUsed: 0, swapTotal: 0 }
/** 7 GB available, no swap to spare: 5 GB of headroom after the 2 GB reserve. A 6 GB run does not fit, a 1.5 GB one does. */
const tight: HostReading = { ...roomy, availableMem: 7 * GB }
const sample = (s: HeavySlotsState, host: HostReading, now: number, procs: SampledProcess[] = [], paneAlive?: (id: string) => boolean) =>
  reconcile(s, { procs, host, now, ...(paneAlive ? { paneAlive } : {}) })
const ask = (s: HeavySlotsState, kind: HeavyKind, pane: string, memoryMb: number, now: number) =>
  acquire(s, { kind, owner: { role: `pane:${pane}`, paneId: pane }, memoryMb }, now)
const ids = (list: Array<{ id: string }>) => list.map((t) => t.id)

describe('678 (a): a head too big for the machine does not block smaller runs behind it', () => {
  it('nothing granted, the head waited over twenty minutes and cannot fit: the smaller run behind it starts, and the pass says why', () => {
    let s = sample(createState({ budget: 3 }), tight, 0).state
    const big = ask(s, 'simulator', 'sim', 6144, 0)
    expect(big.result.granted).toBe(false)
    const small = ask(big.state, 'browser', 'web', 1536, 1)
    // Young head: 541's backfill already lets the small one through at once; hold it back to test the old head.
    s = release(small.state, small.result.ticket.id, 2).state
    const late = BACKFILL_MAX_WAIT_MS + MIN
    s = sample(s, tight, late - 1_000).state // a fresh sample (a stale one holds everything, 642)
    expect(ids(s.queue)).toEqual([big.result.ticket.id])
    const again = ask(s, 'browser', 'web', 1536, late)
    expect(again.result.granted).toBe(true)
    expect(ids(again.state.queue)).toEqual([big.result.ticket.id])
  })

  it('the same through the queue (drain): started, with the head named and its reason', () => {
    // Closed by the disk floor while both are asked, so both queue; then the machine as it is on a tight day.
    const closed = sample(createState({ budget: 3 }), { ...tight, freeDisk: GB }, 0).state
    const big = ask(closed, 'simulator', 'sim', 6144, 0)
    const small = ask(big.state, 'browser', 'web', 1536, 1)
    expect(ids(small.state.queue)).toEqual([big.result.ticket.id, small.result.ticket.id])
    const r = sample(small.state, tight, BACKFILL_MAX_WAIT_MS + MIN)
    expect(ids(r.started)).toEqual([small.result.ticket.id])
    expect(ids(r.state.queue)).toEqual([big.result.ticket.id])
    expect(r.passed).toEqual([{ started: small.result.ticket.id, over: [{ id: big.result.ticket.id, reason: expect.stringMatching(/needs ~6 GB, 5 GB of memory headroom free/) }] }])
  })

  it('541 kept: while a running run holds what the old head needs, the head reserves and nothing passes it', () => {
    // 9 GB available: the 6 GB head fits an idle machine (7 GB after the reserve), but a 3 GB run was promised first.
    const host: HostReading = { ...roomy, availableMem: 9 * GB }
    let s = sample(createState({ budget: 3 }), host, 0).state
    const running = ask(s, 'build', 'b', 3072, 0)
    expect(running.result.granted).toBe(true)
    const big = ask(running.state, 'simulator', 'sim', 6144, 1)
    expect(big.result.granted).toBe(false)
    const late = BACKFILL_MAX_WAIT_MS + MIN
    // A fresh sample: the build's tree now holds its 3 GB, so 6 GB is available (4 GB after the reserve).
    s = sample(big.state, { ...host, availableMem: 6 * GB }, late - 1_000, [{ pid: 9, ppid: 1, cls: 'node', command: 'node build.mjs', owner: { paneId: 'b', tabId: 't', title: 'b' }, startedAt: 10, rss: 3 * GB }]).state
    expect(ids(s.granted)).toEqual([running.result.ticket.id])
    const small = ask(s, 'browser', 'web', 1536, late)
    expect(small.result).toMatchObject({ granted: false, reason: expect.stringMatching(/needs ~6 GB/) })
    expect(drain(small.state, late).started).toEqual([])
    // The build ends and its memory comes back: the head goes first, then the small one.
    s = release(small.state, running.result.ticket.id, late + 1).state
    const r = sample(s, host, late + 30_000)
    expect(ids(r.started)).toEqual([big.result.ticket.id])
    expect(r.passed).toEqual([])
  })

  it('today replayed on 343 (warn, 15 GB available, swap 9 of 10 GB, queue 6 + 6 + 1.5 GB): one 6 GB run starts, 669b’s 8 GB line then holds the rest', () => {
    const today: HostReading = { availableMem: 15 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, memPressure: 'warn', swapUsed: 9 * GB, swapTotal: 10 * GB }
    const closed = sample(createState({ budget: 3 }), { ...today, freeDisk: GB }, 0).state
    const a = ask(closed, 'test', 'uma', 6144, 0)
    const b = ask(a.state, 'simulator', 'mila', 6144, 1)
    const c = ask(b.state, 'browser', 'omar', 1536, 2)
    const r = sample(c.state, today, 30_000)
    // Pinned as 669b ruled it (PM, 21 Nov: the flat line stays in this lane); DELIVERY proposes the per-ticket fit.
    expect(ids(r.started)).toEqual([a.result.ticket.id])
    expect(ticketStatus(r.state, c.result.ticket.id, 30_001)).toMatchObject({ state: 'queued', reason: expect.stringMatching(/warn with 7 GB of RAM headroom, under 8 GB/) })
  })
})

describe('678 (b): a grant nobody used goes back to the front of the queue', () => {
  const granted = (pane = 'owner') => {
    const s = sample(createState({ budget: 1 }), roomy, 0).state
    const mine = ask(s, 'test', pane, 2048, 1_000)
    expect(mine.result.granted).toBe(true)
    const next = ask(mine.state, 'build', 'other', 2048, 2_000)
    expect(next.result.granted).toBe(false)
    return { s: next.state, mine: mine.result.ticket.id, other: next.result.ticket.id }
  }
  /** Samples every 30 s until `until`, returning the last one. */
  const run = (s: HeavySlotsState, from: number, until: number, paneAlive?: (id: string) => boolean) => {
    let r = sample(s, roomy, from, [], paneAlive)
    for (let now = from + 30_000; now <= until; now += 30_000) r = sample(r.state, roomy, now, [], paneAlive)
    return r
  }

  it('the cap is one re-queue, and an unasked ticket is dropped after twenty minutes', () => {
    expect(UNUSED_GRANT_RETRIES).toBe(1)
    expect(UNUSED_PARK_MAX_MS).toBe(20 * MIN)
  })

  it('after the 120 s grace it is not reclaimed: it is first in the queue, waiting for its owner, and the slot moves on', () => {
    const g = granted()
    const r = run(g.s, 30_000, 1_000 + SLOT_START_GRACE_MS + 30_000)
    expect(r.reclaimed).toEqual([])
    expect(ids(r.requeued)).toEqual([g.mine])
    expect(ids(r.state.queue)).toEqual([g.mine])
    expect(r.state.queue[0]).toMatchObject({ grantedAt: null, unused: 1, missed: 0, awaitingOwner: { reason: expect.stringMatching(/no run was seen for 1\d\d s.*workspace\.heavy\.wait/) } })
    // It holds nobody: the next run took the slot in the same pass.
    expect(ids(r.state.granted)).toEqual([g.other])
    expect(ids(r.started)).toEqual([g.other])
    const st = ticketStatus(r.state, g.mine, 200_000)
    expect(st).toMatchObject({ state: 'queued', position: 1, etaMs: null, reason: expect.stringMatching(/keeps the front of the queue/) })
    expect(estimateStart(r.state, g.mine, 200_000)).toBeNull()
  })

  it('while it waits for its owner it is never granted again, and tickets behind it are not counted as waiting on it', () => {
    const g = granted()
    let r = run(g.s, 30_000, 151_000)
    let s = release(r.state, g.other, 160_000).state
    expect(s.granted).toEqual([])
    expect(ids(s.queue)).toEqual([g.mine])
    const third = ask(s, 'tsc', 'third', 1024, 170_000)
    expect(third.result.granted).toBe(true)
    s = third.state
    const fourth = ask(s, 'tsc', 'fourth', 1024, 171_000)
    expect(fourth.result).toMatchObject({ granted: false, reason: expect.stringMatching(/^1 of 1 heavy slots in use$/) })
    r = sample(s, roomy, 180_000)
    expect(ids(r.state.granted)).toEqual([third.result.ticket.id])
  })

  it('its owner asks (claim): it is the head again and takes the next free slot, ahead of everyone who came later', () => {
    const g = granted()
    const r = run(g.s, 30_000, 151_000)
    const later = ask(r.state, 'tsc', 'later', 1024, 160_000)
    const c = claim(later.state, g.mine)
    expect(c.claimed).toBe(true)
    expect(c.state.queue[0].awaitingOwner).toBeUndefined()
    expect(claim(c.state, g.mine).claimed).toBe(false)
    const freed = release(c.state, g.other, 170_000)
    expect(ids(freed.started)).toEqual([g.mine])
    expect(freed.state.granted[0]).toMatchObject({ id: g.mine, grantedAt: 170_000, unused: 1, missed: 0 })
    expect(ids(freed.state.queue)).toEqual([later.result.ticket.id])
  })

  it('capped: a second unused grant is taken back for good', () => {
    const g = granted()
    let r = run(g.s, 30_000, 151_000)
    const freed = release(claim(r.state, g.mine).state, g.other, 170_000)
    expect(ids(freed.state.granted)).toEqual([g.mine])
    r = run(freed.state, 180_000, 170_000 + SLOT_START_GRACE_MS + 30_000)
    expect(ids(r.reclaimed)).toEqual([g.mine])
    expect(r.requeued).toEqual([])
    expect(r.state.queue).toEqual([])
  })

  it('a re-queued ticket nobody asks about leaves after twenty minutes; one whose pane is gone leaves at the next sample', () => {
    const g = granted()
    const parked = run(g.s, 30_000, 151_000)
    const since = parked.state.queue[0].awaitingOwner!.since
    const kept = run(parked.state, since + 30_000, since + UNUSED_PARK_MAX_MS - 30_000)
    expect(ids(kept.state.queue)).toContain(g.mine)
    const gone = sample(kept.state, roomy, since + UNUSED_PARK_MAX_MS)
    expect(ids(gone.expired)).toEqual([g.mine])
    expect(ids(gone.state.queue)).not.toContain(g.mine)
    expect(gone.reclaimed).toEqual([])

    const closedPane = sample(parked.state, roomy, since + 30_000, [], (id) => id !== 'owner')
    expect(ids(closedPane.expired)).toEqual([g.mine])
  })

  it('not re-queued: a grant whose run was seen and ended, a spawn’s ticket, one with the ownership warning, one whose pane is gone', () => {
    // Seen, then gone: the run ended; nothing to give back to.
    const g = granted()
    const proc: SampledProcess = { pid: 500, ppid: 1, cls: 'vitest', command: 'node vitest run', owner: { paneId: 'owner', tabId: 't', title: 'o' }, startedAt: 5_000 }
    let r = sample(g.s, roomy, 30_000, [proc])
    expect(r.state.granted[0].pid).toBe(500)
    r = sample(r.state, roomy, 60_000)
    r = sample(r.state, roomy, 90_000)
    expect(ids(r.reclaimed)).toEqual([g.mine])
    expect(r.requeued).toEqual([])

    // A spawn's ticket: Workspace typed its command, nobody will ask for it again.
    const s0 = sample(createState({ budget: 1 }), roomy, 0).state
    const spawn = acquire(s0, { kind: 'test', owner: { role: 'pane:sp', paneId: 'sp' }, endsWithPane: true }, 1_000)
    const sp = run(spawn.state, 30_000, 151_000)
    expect(ids(sp.reclaimed)).toEqual([spawn.result.ticket.id])
    expect(sp.requeued).toEqual([])

    // The holder's pane is gone.
    const dead = run(granted('dead').s, 30_000, 151_000, (id) => id !== 'dead')
    expect(dead.requeued).toEqual([])
    expect(dead.reclaimed).toHaveLength(1)
  })
})
