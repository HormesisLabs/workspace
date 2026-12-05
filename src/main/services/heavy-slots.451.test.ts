import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { HostProcess } from '../../shared/host-governor'

/**
 * 451 (PM ruling A): the live broker as callers meet it. A ticket is waited on, never failed; a queued spawn's pane
 * exists with its command held, and the broker types the command when the ticket's turn comes (or hands the slot
 * back when the pane is gone). Founder-asked is the host's word, from the calling pane's own keys.
 */
const releaseHeavyHold = vi.fn((_id: string) => true)
vi.mock('./pty-manager', () => ({ ptyManager: { releaseHeavyHold: (id: string) => releaseHeavyHold(id) } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))

import { HeavySlotsBroker, FOUNDER_ASKED_WINDOW_MS, founderAsked, heavySlots, heavySpawn, resetHeavySlots, setHeavyCaller, ticketView } from './heavy-slots'
import { RELEASE_STALE_SAMPLES, spawnKind } from '../../shared/heavy-slots'

const GB = 1024 ** 3
// Ruling (c): the heavy gate closes on swap > 85 % AND RAM < 2 GB.
const RED = { availableMem: 1.5 * GB, freeDisk: 200 * GB, swapUsed: 21.9 * GB, swapTotal: 23 * GB }
const AMBER = { availableMem: 9 * GB, freeDisk: 200 * GB, swapUsed: 16.5 * GB, swapTotal: 23 * GB }
const owner = (role: string) => ({ role, paneId: null, title: role })
const hp = (p: Partial<HostProcess> & { pid: number }): HostProcess => ({
  ppid: 1, cpu: 50, rss: 1 * GB, ageSec: 10, cls: 'vitest', command: 'node vitest run', owner: null, ...p,
})

function makeBroker() {
  let clock = 0
  const broker = new HeavySlotsBroker({ now: () => clock, cores: () => 12, log: () => {} })
  return { broker, tick: (ms = 30_000) => { clock += ms } }
}

describe('451 · waiting on a ticket', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a wait returns the fresh position and ETA on timeout, and "granted" the moment memory allows', async () => {
    const { broker, tick } = makeBroker()
    broker.feedSample([], RED)
    const t = broker.take({ kind: 'vitest', owner: owner('lane-451') })
    expect(t.granted).toBe(false)

    const first = broker.waitFor(t.ticket.id, 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toMatchObject({ state: 'queued', position: 1, etaMs: null })
    expect(ticketView((await first)!).message).toMatch(/^queued for the heavy slot: 0 ahead, start time unknown \(memory is red/)

    const second = broker.waitFor(t.ticket.id, 50_000)
    tick(); broker.feedSample([], AMBER)
    expect(await second).toMatchObject({ state: 'granted' })
  })

  it('a ticket given back while waiting answers null at once (the caller takes a new one if it still needs to run)', async () => {
    const { broker } = makeBroker()
    broker.feedSample([], RED)
    const t = broker.take({ kind: 'tsc', owner: owner('a') })
    const w = broker.waitFor(t.ticket.id, 50_000)
    broker.give(t.ticket.id)
    expect(await w).toBeNull()
  })

  it('a granted ticket answers at once, without waiting', async () => {
    const { broker } = makeBroker()
    broker.feedSample([], AMBER)
    const t = broker.take({ kind: 'vitest', owner: owner('a') })
    expect(t.granted).toBe(true)
    expect(await broker.waitFor(t.ticket.id, 50_000)).toMatchObject({ state: 'granted' })
  })
})

describe('451 · a queued spawn: pane now, command when its turn comes', () => {
  beforeEach(() => { resetHeavySlots(); releaseHeavyHold.mockClear(); releaseHeavyHold.mockImplementation(() => true) })

  it('queued → held fields (202) → attached to its pane → typed by the broker when memory allows', async () => {
    setHeavyCaller(() => ({ owner: { role: 'pane:p-lead', paneId: 'p-lead', title: 'Lena T.' }, founder: false, paneId: 'p-lead' }))
    heavySlots().feedSample([], RED)
    const spawn = heavySpawn.take('vitest', 'npx vitest run src/x', 'pty-lead')
    expect(spawn.held).toBe(true)
    expect(spawn.fields).toMatchObject({ queued: true, state: 'queued', code: 'heavy-queued', heavy: { state: 'queued', position: 1, kind: 'vitest' } })
    expect(String(spawn.fields.queuedReason)).toMatch(/^queued for the heavy slot \(position 1, start time unknown\): not a failure/)
    heavySpawn.attach(spawn, { paneId: 'p-new', sessionId: 'pty-new', title: 'vitest' })
    expect(heavySlots().current().queue[0].owner).toMatchObject({ role: 'pane:p-lead', paneId: 'p-new' })

    heavySlots().feedSample([], AMBER)
    await vi.waitFor(() => expect(releaseHeavyHold).toHaveBeenCalledWith('pty-new'))
    expect(heavySlots().current().granted.map((t) => t.id)).toEqual([spawn.ticketId])
  })

  it('the pane closed while it waited: the started ticket is handed straight back', async () => {
    releaseHeavyHold.mockImplementation(() => false)
    heavySlots().feedSample([], RED)
    const spawn = heavySpawn.take('tsc', 'npx tsc --noEmit', null)
    heavySpawn.attach(spawn, { paneId: 'p-gone', sessionId: 'pty-gone' })
    heavySlots().feedSample([], AMBER)
    await vi.waitFor(() => expect(releaseHeavyHold).toHaveBeenCalledWith('pty-gone'))
    await vi.waitFor(() => expect(heavySlots().current().granted).toHaveLength(0))
  })

  it('granted at once: no hold, and the run in the new pane is adopted by its ticket', () => {
    heavySlots().feedSample([], AMBER)
    const spawn = heavySpawn.take('vitest', 'npx vitest run', null)
    expect(spawn.held).toBe(false)
    expect(spawn.fields).toEqual({ heavy: expect.objectContaining({ state: 'granted' }) })
    heavySpawn.attach(spawn, { paneId: 'p-new', sessionId: 'pty-new' })
    heavySlots().feedSample([hp({ pid: 77, owner: { paneId: 'p-new', tabId: 't', title: 'x' } })], AMBER)
    expect(heavySlots().current().granted[0]).toMatchObject({ pid: 77, rss: 1 * GB })
  })

  it('a spawn that fails after its ticket was taken hands the ticket back', () => {
    heavySlots().feedSample([], RED)
    const spawn = heavySpawn.take('build', 'npm run dist:founder', null)
    heavySpawn.cancel(spawn)
    expect(heavySlots().status(spawn.ticketId)).toBeNull()
  })
})

describe('451 · founder-asked is the host\'s word (Q4)', () => {
  it('the human typed into the calling pane within 30 min', () => {
    expect(founderAsked(undefined, 1_000_000)).toBe(false)
    expect(founderAsked(1_000_000 - FOUNDER_ASKED_WINDOW_MS, 1_000_000)).toBe(true)
    expect(founderAsked(1_000_000 - FOUNDER_ASKED_WINDOW_MS - 1, 1_000_000)).toBe(false)
  })

  it('a founder-asked spawn goes ahead of earlier queued work', () => {
    resetHeavySlots()
    heavySlots().feedSample([], RED)
    setHeavyCaller((s) => ({ owner: { role: `pane:${s}`, paneId: s, title: s }, founder: s === 'pty-founder', paneId: s }))
    const a = heavySpawn.take('vitest', 'npx vitest run', 'pty-worker')
    const f = heavySpawn.take('vitest', 'npx vitest run', 'pty-founder')
    expect(heavySlots().current().queue.map((t) => t.id)).toEqual([f.ticketId, a.ticketId])
  })
})

describe('451 r2 · a release spawn ends with its pane (review FAIL r1, Ben F. (2))', () => {
  beforeEach(() => { resetHeavySlots(); releaseHeavyHold.mockClear(); releaseHeavyHold.mockImplementation(() => true) })
  const OPEN = { availableMem: 20 * GB, freeDisk: 200 * GB, swapUsed: 0, swapTotal: 0 }
  const shell = hp({ pid: 10, ppid: 1, cls: 'other', command: '-zsh', owner: { paneId: 'p-rel', tabId: 't', title: 'release' } })
  const build = hp({ pid: 11, ppid: 10, cls: 'node', command: 'npm run dist:founder', owner: { paneId: 'p-rel', tabId: 't', title: 'release' } })

  it('the reviewer\'s probe: a candidate-tree spawn whose processes are gone leaves no barrier', () => {
    heavySlots().feedSample([], OPEN)
    const s = heavySpawn.take(spawnKind('npx vitest run', true)!, 'npx vitest run', null)
    heavySpawn.attach(s, { paneId: 'finished', sessionId: 'finished' })
    for (let i = 0; i < 10; i++) heavySlots().feedSample([], OPEN)
    expect(heavySpawn.take('vitest', 'npx vitest run', null).held).toBe(false)
  })

  it('a spawn queued behind a release build starts by itself once the build ends', async () => {
    heavySlots().feedSample([], OPEN)
    const rel = heavySpawn.take('release', 'npm run dist:founder', null)
    heavySpawn.attach(rel, { paneId: 'p-rel', sessionId: 'pty-rel' })
    const queued = heavySpawn.take('vitest', 'npx vitest run src/x', null)
    expect(queued.held).toBe(true)
    heavySpawn.attach(queued, { paneId: 'p-test', sessionId: 'pty-test' })
    for (let i = 0; i < 6; i++) heavySlots().feedSample([shell, build], OPEN)
    expect(releaseHeavyHold).not.toHaveBeenCalled()
    for (let i = 0; i < RELEASE_STALE_SAMPLES; i++) heavySlots().feedSample([shell], OPEN)
    await vi.waitFor(() => expect(releaseHeavyHold).toHaveBeenCalledWith('pty-test'))
    expect(heavySlots().current().granted.map((t) => t.kind)).toEqual(['vitest'])
  })
})

