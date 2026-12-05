import { describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: () => true } }))

import { HeavySlotsBroker, requeueNotice, type HeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import type { HeavyTicket, HostReading } from '../../shared/heavy-slots'

/**
 * 678 through the live broker and its API: an unused grant is put back at the front and its owner told (not lost with
 * a 404); the owner's own heavy.wait is what starts it again; a smaller run that starts past a head too big for the
 * machine is logged with the reason.
 */
const GB = 1024 ** 3
type Handler = (req: unknown, res: unknown) => unknown
function mount(opts: { budget?: number } = {}) {
  const routes = new Map<string, Handler>()
  const app = { post: (p: string, _a: unknown, h: Handler) => routes.set(`POST ${p}`, h), get: (p: string, _a: unknown, h: Handler) => routes.set(`GET ${p}`, h) }
  let clock = Date.parse('2026-11-21T19:00:00Z')
  const log: string[] = []
  const requeued: HeavyTicket[] = []
  const reclaimed: HeavyTicket[] = []
  const broker = new HeavySlotsBroker({
    now: () => clock, cores: () => 12, budget: () => opts.budget ?? 1, log: (_l, line) => log.push(line),
    onRequeued: (t) => requeued.push(...t), onReclaimed: (t) => reclaimed.push(...t),
  })
  let session = 'a'
  const resolveCaller: HeavyCaller = (s) => ({ owner: { role: `pane:${s}`, paneId: `pane-${s}`, title: s }, founder: false, paneId: `pane-${s}` })
  installHeavyApi(app as never, (() => {}) as never, { broker: () => broker, caller: () => session, resolve: resolveCaller })
  const call = async (as: string, key: string, body: Record<string, unknown> = {}) => {
    session = as
    const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes.get(key)!({ body, headers: {}, header: () => undefined }, res)
    return res
  }
  /** `n` governor samples, 30 s apart. */
  const samples = (n: number, host: HostReading = OK) => { for (let i = 0; i < n; i++) { clock += 30_000; broker.feedSample([], host) } }
  return { call, broker, log, requeued, reclaimed, samples, tick: (ms: number) => { clock += ms } }
}
const OK: HostReading = { availableMem: 20 * GB, totalMem: 64 * GB, freeDisk: 200 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'normal' }

describe('678 · an unused grant goes back to the front of the queue, and its owner’s wait starts it again', () => {
  it('not reclaimed after 120 s: queued at position 1, the owner is told, the next run starts, heavy.status says who it waits for', async () => {
    const m = mount()
    m.samples(1)
    const a = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    expect(a.statusCode).toBe(200)
    const b = await m.call('b', 'POST /api/heavy/acquire', { kind: 'build' })
    expect(b.statusCode).toBe(202)

    m.samples(5) // 150 s with no run of pane a
    expect(m.reclaimed).toEqual([])
    expect(m.requeued.map((t) => t.id)).toEqual([a.body.ticket])
    expect(m.broker.endedTicket(a.body.ticket)).toBeNull()
    expect(m.log.some((l) => l.includes(`${a.body.ticket} of pane:a went unused`))).toBe(true)

    const status = await m.call('x', 'GET /api/heavy')
    expect(status.body.granted.map((g: { ticket: string }) => g.ticket)).toEqual([b.body.ticket])
    expect(status.body.queue).toEqual([expect.objectContaining({ ticket: a.body.ticket, position: 1, waitingOnOwner: expect.stringMatching(/keeps the front of the queue/) })])
  })

  it('someone else asking about it changes nothing; the owner’s own heavy.wait puts it in line and it takes the next slot', async () => {
    const m = mount()
    m.samples(1)
    const a = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    const b = await m.call('b', 'POST /api/heavy/acquire', { kind: 'build' })
    m.samples(5)
    const c = await m.call('c', 'POST /api/heavy/acquire', { kind: 'tsc' })
    expect(c.statusCode).toBe(202)

    const stranger = await m.call('c', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(stranger.body).toMatchObject({ state: 'queued', reason: expect.stringMatching(/starts again when its owner calls workspace\.heavy\.wait/) })
    await m.call('b', 'POST /api/heavy/release', { ticket: b.body.ticket })
    expect(m.broker.current().granted.map((t) => t.id)).toEqual([c.body.ticket]) // a is still waiting for its owner

    const mine = await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(mine.body).toMatchObject({ state: 'queued', position: 1 })
    expect(mine.body.reason).not.toMatch(/its owner/)
    const freed = await m.call('c', 'POST /api/heavy/release', { ticket: c.body.ticket })
    expect(freed.body.started).toEqual([a.body.ticket])
    const granted = await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(granted.statusCode).toBe(200)
  })

  it('with a free slot the owner’s wait is answered granted at once', async () => {
    const m = mount({ budget: 3 })
    m.samples(1)
    const a = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    m.samples(5)
    expect(m.broker.current().granted).toEqual([])
    const again = await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(again.statusCode).toBe(200)
    expect(again.body).toMatchObject({ state: 'granted', ticket: a.body.ticket })
  })

  it('capped: the second unused grant is reclaimed, and the reason says it had been put back once', async () => {
    const m = mount({ budget: 3 })
    m.samples(1)
    const a = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    m.samples(5)
    await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    m.samples(5)
    expect(m.reclaimed.map((t) => t.id)).toEqual([a.body.ticket])
    const gone = await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(gone.statusCode).toBe(404)
    expect(gone.body.error).toMatch(/reclaimed: no matching process observed within 1\d\d s after grant .*put back at the front of the queue once/)
  })

  it('unasked for twenty minutes: dropped, and a late wait is told why', async () => {
    const m = mount({ budget: 3 })
    m.samples(1)
    const a = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    m.samples(5 + 40)
    const gone = await m.call('a', 'POST /api/heavy/wait', { ticket: a.body.ticket, timeoutMs: 0 })
    expect(gone.statusCode).toBe(404)
    expect(gone.body.error).toMatch(/its owner did not ask for it again within 20 min/)
  })

  it('the notice names the ticket, that its place is kept, and the call that starts it', () => {
    const text = requeueNotice({ id: 'test-7', kind: 'test' })
    expect(text).toMatch(/^\[Workspace\] heavy slot: your ticket test-7 \(test\) was granted, but no run of yours was seen/)
    expect(text).toMatch(/keeps the front of the queue: call workspace\.heavy\.wait\(\{ ticket: "test-7" \}\)/)
    expect(text).toMatch(/dropped after 20 min/)
  })
})

describe('678 · a smaller run starting past a head too big for the machine is logged with the reason', () => {
  it('logs "<small> starts ahead of <big> (needs ~6 GB, …)"', async () => {
    const m = mount({ budget: 3 })
    const tight: HostReading = { ...OK, availableMem: 7 * GB }
    m.samples(1, tight)
    const big = await m.call('sim', 'POST /api/heavy/acquire', { kind: 'simulator' })
    expect(big.statusCode).toBe(202)
    m.samples(42, tight) // 21 min: past the twenty-minute reservation
    const small = await m.call('web', 'POST /api/heavy/acquire', { kind: 'browser' })
    expect(small.statusCode).toBe(200)
    expect(m.log.filter((l) => l.includes('starts ahead of'))).toEqual([
      expect.stringMatching(new RegExp(`^${small.body.ticket} starts ahead of ${big.body.ticket} \\(needs ~6 GB, 5 GB of memory headroom free`)),
    ])
  })
})

describe('678 · heavy.status and Health are told what drives a held admission', () => {
  const GBs = (n: number) => n * GB
  const warnLow: HostReading = { availableMem: GBs(9), totalMem: GBs(36), freeDisk: GBs(200), memPressure: 'warn', swapUsed: GBs(9), swapTotal: GBs(10), compressedMem: GBs(12) }

  it('held at warn: admission.heavy.cause names swap and compressed memory; open: no cause', async () => {
    const m = mount({ budget: 3 })
    m.samples(1, warnLow)
    const q = await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    expect(q.statusCode).toBe(202)
    const heldStatus = await m.call('a', 'GET /api/heavy')
    expect(heldStatus.body.admission.heavy).toMatchObject({
      open: false, holding: [{ signal: 'pressure-warn' }],
      cause: 'Memory pressure is raised: swap 9.0 GB of 10 GB used, 12 GB compressed. That is old memory of long-running apps, not the queued runs; it clears as those apps quit, or on a restart.',
      causeEvidence: expect.arrayContaining(['kernel memory pressure: warn', 'compressed memory: 12.0 GB']),
    })
    m.samples(1, OK)
    const open = await m.call('a', 'GET /api/heavy')
    expect(open.body.admission.heavy).toEqual({ open: true, holding: [] })
  })

  it('heldQueue (Health): null while open or nothing waits; counts from the request that first waited behind the hold (r2: no sample needed)', async () => {
    const m = mount({ budget: 3 })
    m.samples(1, warnLow)
    expect(m.broker.heldQueue()).toBeNull() // held, nobody waiting
    m.tick(5_000)
    await m.call('a', 'POST /api/heavy/acquire', { kind: 'test' })
    const since = m.broker.current().memory!.at + 5_000
    expect(m.broker.heldQueue()).toMatchObject({ queued: 1, since })
    m.samples(4, warnLow)
    expect(m.broker.heldQueue()).toMatchObject({ queued: 1, since, holding: [expect.stringMatching(/warn with 7 GB of RAM headroom/)], other: [], cause: { text: expect.stringMatching(/swap 9\.0 GB of 10 GB used/) } })
    m.samples(1, OK) // admission opens: the run starts, the wait is over
    expect(m.broker.heldQueue()).toBeNull()
  })

  it('a disk floor alone gets no memory story', async () => {
    const m = mount({ budget: 3 })
    m.samples(1, { ...OK, freeDisk: GBs(5), swapUsed: GBs(9), swapTotal: GBs(10) })
    const status = await m.call('a', 'GET /api/heavy')
    expect(status.body.blocked).toMatch(/free on disk/)
    expect(status.body.admission.heavy.cause).toBeUndefined()
  })
})
