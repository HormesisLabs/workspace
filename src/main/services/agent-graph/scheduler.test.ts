import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The scheduler decides when agents start WITHOUT anyone asking. The two
 * policies the human chose — skip missed runs, queue overlapping ones — are the
 * whole point, so they are driven here with a fixed clock and a fake runner.
 */

const USER_DATA = mkdtempSync(join(tmpdir(), 'hw-sched-ud-'))
const ROOT = mkdtempSync(join(tmpdir(), 'hw-sched-root-'))

vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../logger', () => ({
  getLogger: () => ({ info: (m: string) => { logged.push(m) }, warn: (m: string) => { warned.push(m) }, error: () => {}, debug: () => {} }),
}))

/** 518: the notices the scheduler raises for a due tick that did not become a run. */
type Notice = { severity?: string; title: string; detail?: string; agentNotice?: { scope?: string; runId?: string; kind?: string; incidentId?: string } }
const toasts: Notice[] = []
vi.mock('../toast', () => ({ pushToast: (p: Notice) => { toasts.push(p); return `toast-${toasts.length}` } }))

// Fake runner: records starts, lets a test mark a run finished.
const started: string[] = []
const finished = new Set<string>()
let failStart = false
let occupied = false
let historyFails = false
let historyRead = false
let occupancyFails = false
const cleanupCalls: boolean[] = []
/** 269: what the reaper was asked (the interval it got for each graph) and whether it frees the slot. */
const reaps: Array<number | undefined> = []
let reapFrees = false
/** 310: earlier, over runs still holding live panes (scheduledRunPaneHolders). */
let holders: Array<{ runId: string; paneIds: string[] }> = []
const logged: string[] = []
const warned: string[] = []
/** 446: the tick's steps in the order they ran; the reaper may abandon a run whose panes the cleanup then releases. */
const order: string[] = []
let reapAbandons = false
let abandonedNow = false
/** 518: a graph whose start never settles (its first brief parked in the pane's inbox), and the hand that settles it. */
let hangStart: string | null = null
let releaseStart: ((r: { runId?: string; errors?: string[] }) => void) | null = null
vi.mock('./runner', () => ({
  scheduledRunArchivableHolders: async () => holders,
  scheduledRunPaneHolders: () => holders, // r1's name, so a RED run of r1's scheduler sees the same leftovers
  cleanupScheduledRunPanes: async (dryRun: boolean) => { cleanupCalls.push(dryRun); order.push('cleanup'); if (abandonedNow) holders = []; return [] },
  reconcileEndedTurns: async () => { order.push('reconcile'); return [] },
  // 516 C: the over runs' node panes are released before obsolete runs leave the list.
  releaseOverRunPanes: async () => { order.push('release'); return [] },
  restoreRunHistory: async () => { historyRead = true; if (historyFails) throw new Error('history unreadable') },
  scheduledRunOccupants: () => { if (occupancyFails) throw new Error('scheduled dispatch held: unreadable run history'); return occupied ? ['persisted-run'] : [] },
  startRun: async ({ graph }: { graph: string }) => {
    if (failStart) return { errors: ['temporary startup failure'] }
    if (graph === hangStart) {
      started.push(graph)
      return new Promise<{ runId?: string; errors?: string[] }>(r => { releaseStart = r })
    }
    const runId = `run-${started.length + 1}`
    started.push(graph)
    return { runId }
  },
  getRunStatus: (runId: string) => ({ runId, finished: finished.has(runId) ? { ok: true } : undefined }),
  // 269: the real reaper is covered in runner.test.ts; here only its place in the tick.
  reapStaleRuns: (_now: number, intervalOf: (g: { schedule?: string }) => number | undefined) => {
    reaps.push(intervalOf({ schedule: '5 7-22 * * *' }))
    order.push('reap')
    if (reapAbandons) abandonedNow = true
    if (reapFrees) { occupied = false; for (let i = 1; i <= started.length; i++) finished.add(`run-${i}`) }
    return []
  },
}))

type Sched = typeof import('./scheduler')
let sched: Sched

function writeGraph(id: string, extra: Record<string, unknown>): void {
  const dir = join(ROOT, '.hormesis', 'graphs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({ name: id, nodes: { a: { agent: 'claude', brief: 'A' } }, ...extra }),
  )
}

const roots = () => [{ root: ROOT, domainId: null }]
const T = (iso: string) => new Date(iso)

beforeEach(async () => {
  failStart = false
  occupied = false
  historyFails = false
  historyRead = false
  occupancyFails = false
  cleanupCalls.length = 0
  started.length = 0
  finished.clear()
  holders = []
  logged.length = 0
  warned.length = 0
  toasts.length = 0
  order.length = 0
  reapAbandons = false
  abandonedNow = false
  hangStart = null
  releaseStart = null
  rmSync(join(ROOT, '.hormesis'), { recursive: true, force: true })
  rmSync(join(USER_DATA, 'graph-runs'), { recursive: true, force: true })
  vi.resetModules()
  sched = await import('./scheduler')
  sched.__resetScheduler(roots)
})

afterAll(() => {
  rmSync(USER_DATA, { recursive: true, force: true })
  rmSync(ROOT, { recursive: true, force: true })
})

describe('firing', () => {
  it('starts a graph when its cron matches, and only then', async () => {
    writeGraph('nightly', { schedule: '0 2 * * *' })
    await sched.tick(T('2026-09-04T01:59:00'))
    expect(started).toEqual([])
    await sched.tick(T('2026-09-04T02:00:00'))
    expect(started).toEqual(['nightly'])
  })

  it('fires once per matching minute, even if ticked twice inside it', async () => {
    writeGraph('nightly', { schedule: '0 2 * * *' })
    await sched.tick(T('2026-09-04T02:00:05'))
    await sched.tick(T('2026-09-04T02:00:50'))
    expect(started).toHaveLength(1)
  })

  it('ignores graphs with no schedule', async () => {
    writeGraph('manual', {})
    await sched.tick(T('2026-09-04T02:00:00'))
    expect(started).toEqual([])
  })

  it('walks every project root', async () => {
    const other = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-sched-root2-')))
    mkdirSync(join(other, '.hormesis', 'graphs'), { recursive: true })
    writeFileSync(
      join(other, '.hormesis', 'graphs', 'b.json'),
      JSON.stringify({ name: 'b', schedule: '* * * * *', nodes: { a: { agent: 'claude', brief: 'A' } } }),
    )
    writeGraph('a', { schedule: '* * * * *' })
    sched.__resetScheduler(() => [{ root: ROOT, domainId: null }, { root: other, domainId: null }])
    await sched.tick(T('2026-09-04T10:00:00'))
    expect(started.sort()).toEqual(['a', 'b'])
    rmSync(other, { recursive: true, force: true })
  })
})

describe('missed runs', () => {
  it('SKIPS a run missed while the app was closed', async () => {
    // Fired at 02:00 one day; the app was closed through the next 02:00.
    // Opening at 09:00 must not start anything.
    writeGraph('nightly', { schedule: '0 2 * * *' })
    await sched.tick(T('2026-09-04T02:00:00'))
    expect(started).toHaveLength(1)
    finished.add('run-1')
    await sched.tick(T('2026-09-06T09:00:00'))
    expect(started).toHaveLength(1)
    // Skipped, not parked behind something: nothing is waiting to fire.
    expect(sched.scheduleStatus(ROOT, 'nightly').queued).toBe(false)
  })

  it('catchUp fires a missed run ONCE, however many were missed', async () => {
    writeGraph('nightly', { schedule: '0 2 * * *', catchUp: true })
    await sched.tick(T('2026-09-04T02:00:00'))
    finished.add('run-1') // the previous run completed before the app closed
    // three nights missed
    await sched.tick(T('2026-09-07T09:00:00'))
    expect(started).toHaveLength(2)
    await sched.tick(T('2026-09-07T09:01:00'))
    expect(started).toHaveLength(2)
  })

  it('catchUp does not fire on the very first launch — nothing was missed', async () => {
    writeGraph('nightly', { schedule: '0 2 * * *', catchUp: true })
    await sched.tick(T('2026-09-04T09:00:00'))
    expect(started).toEqual([])
  })
})

describe('overlap', () => {
  it('QUEUES a due run while the previous one is still going, then starts it', async () => {
    writeGraph('every', { schedule: '* * * * *' })
    await sched.tick(T('2026-09-04T10:00:00'))
    expect(started).toHaveLength(1)
    // run-1 still active; next minute is due
    await sched.tick(T('2026-09-04T10:01:00'))
    expect(started).toHaveLength(1)
    expect(sched.scheduleStatus(ROOT, 'every').queued).toBe(true)
    // run-1 finishes; the queued run starts on the next tick
    finished.add('run-1')
    await sched.tick(T('2026-09-04T10:01:30'))
    expect(started).toHaveLength(2)
    expect(sched.scheduleStatus(ROOT, 'every').queued).toBe(false)
  })

  it('a backlog never exceeds one — many due ticks collapse to one queued run', async () => {
    writeGraph('every', { schedule: '* * * * *' })
    await sched.tick(T('2026-09-04T10:00:00'))
    for (let m = 1; m <= 5; m++) await sched.tick(T(`2026-09-04T10:0${m}:00`))
    expect(started).toHaveLength(1)
    finished.add('run-1')
    await sched.tick(T('2026-09-04T10:06:00'))
    finished.add('run-2')
    await sched.tick(T('2026-09-04T10:06:30'))
    // 10:06 was itself due, so at most: run-1, the one queued run, then 10:06's
    expect(started.length).toBeLessThanOrEqual(3)
  })
})

describe('persistence', () => {
  it('a restart in the same minute does not double-fire', async () => {
    writeGraph('nightly', { schedule: '0 2 * * *' })
    await sched.tick(T('2026-09-04T02:00:00'))
    // simulate a restart: fresh module, same on-disk state
    vi.resetModules()
    const fresh: Sched = await import('./scheduler')
    fresh.startGraphScheduler(roots)
    fresh.stopGraphScheduler()
    await fresh.tick(T('2026-09-04T02:00:40'))
    expect(started).toHaveLength(1)
  })
})

it('coalesces concurrent ticks before the first start has resolved', async () => {
  writeGraph('every', { schedule: '* * * * *' })
  await Promise.all([sched.tick(T('2026-09-04T10:00:00')), sched.tick(T('2026-09-04T10:00:30'))])
  expect(started).toHaveLength(1)
})

it('retains a queued run after startup fails outside its scheduled minute', async () => {
  writeGraph('hourly', { schedule: '0 * * * *' })
  await sched.tick(T('2026-09-04T10:00:00'))
  await sched.tick(T('2026-09-04T11:00:00'))
  finished.add('run-1')
  failStart = true
  await sched.tick(T('2026-09-04T11:01:00'))
  expect(sched.scheduleStatus(ROOT, 'hourly').queued).toBe(true)
  failStart = false
  occupied = false
  historyFails = false
  historyRead = false
  occupancyFails = false
  cleanupCalls.length = 0
  await sched.tick(T('2026-09-04T11:02:00'))
  expect(started).toHaveLength(2)
  expect(sched.scheduleStatus(ROOT, 'hourly').queued).toBe(false)
})


it('restores history and refuses a new scheduled run when an older persisted run still occupies the graph', async () => {
  writeGraph('nightly', { schedule: '* * * * *' })
  occupied = true
  await sched.tick(T('2026-09-04T10:00:00'))
  expect(started).toEqual([])
  expect(historyRead).toBe(true)
  expect(sched.scheduleStatus(ROOT, 'nightly').queued).toBe(true)
  occupied = false
  await sched.tick(T('2026-09-04T10:01:00'))
  expect(started).toEqual(['nightly'])
})

it('unreadable run history cannot silently allow a scheduled launch', async () => {
  writeGraph('nightly', { schedule: '* * * * *' })
  historyFails = true
  await sched.tick(T('2026-09-04T10:00:00')).catch(() => {})
  expect(started).toEqual([])
})


it('calls bounded scheduled cleanup before dispatching the next tick', async () => {
  writeGraph('nightly', { schedule: '* * * * *' })
  await sched.tick(T('2026-09-04T10:00:00'))
  expect(cleanupCalls).toEqual([false])
})


it('holds dispatch when restored metadata cannot establish identity or terminal outcome', async () => {
  writeGraph('nightly', { schedule: '* * * * *' })
  occupancyFails = true
  await expect(sched.tick(T('2026-09-04T10:00:00'))).rejects.toThrow(/scheduled dispatch held/)
  expect(historyRead).toBe(true)
  expect(started).toEqual([])
})

// 269 (#134): the tick reaps stale runs BEFORE reading occupancy, so a queued run fires on the tick that frees it.
describe('269 · stale-run reaping on the tick', () => {
  it('a slot held by a stuck run is released by the reaper and the queued run starts on that same tick', async () => {
    writeGraph('hourly-brief', { schedule: '5 7-22 * * *' })
    await sched.tick(T('2026-09-04T10:05:00'))
    expect(started).toHaveLength(1)
    await sched.tick(T('2026-09-04T11:05:00')) // run-1 stuck: queued
    expect(sched.scheduleStatus(ROOT, 'hourly-brief').queued).toBe(true)
    expect(started).toHaveLength(1)
    reapFrees = true
    await sched.tick(T('2026-09-04T11:06:00'))
    expect(started).toHaveLength(2)
    expect(sched.scheduleStatus(ROOT, 'hourly-brief').queued).toBe(false)
    expect(reaps.at(-1)).toBe(60) // the hourly schedule's interval caps its runs' limit
    reapFrees = false
  })

  it('scheduleIntervalMinutes is the shortest gap between firings', () => {
    expect(sched.scheduleIntervalMinutes('5 7-22 * * *')).toBe(60)
    expect(sched.scheduleIntervalMinutes('7 7 * * *')).toBe(1440)
    expect(sched.scheduleIntervalMinutes('37 7,19 * * *')).toBe(720)
    expect(sched.scheduleIntervalMinutes('*/15 * * * *')).toBe(15)
    expect(sched.scheduleIntervalMinutes('not a cron')).toBeUndefined()
  })
})

describe('310 · leftover live panes skip the tick', () => {
  it('a due tick is skipped (and logged) while an earlier, over run still holds live panes; it fires once they are gone', async () => {
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    holders = [{ runId: 'r_abandoned', paneIds: ['pane-brief'] }]
    await sched.tick(T('2026-09-04T08:05:00'))
    expect(started).toEqual([])
    expect(sched.scheduleStatus(ROOT, 'hourly').queued).toBe(false) // skipped, not queued: nothing stacks up behind it
    expect(logged.some(m => /"hourly" skipped tick: earlier run r_abandoned \(pane pane-brief\) still holds live panes/.test(m))).toBe(true)
    // The archive policy archived the pane: the next due tick runs.
    holders = []
    await sched.tick(T('2026-09-04T09:05:00'))
    expect(started).toEqual(['hourly'])
  })

  it('a queued run (earned while the previous run was going) also waits for the leftover panes', async () => {
    writeGraph('every', { schedule: '* * * * *' })
    await sched.tick(T('2026-09-04T10:00:00'))
    await sched.tick(T('2026-09-04T10:01:00'))
    expect(sched.scheduleStatus(ROOT, 'every').queued).toBe(true)
    finished.add('run-1')
    holders = [{ runId: 'run-1', paneIds: ['p1'] }]
    await sched.tick(T('2026-09-04T10:01:30'))
    expect(started).toHaveLength(1)
    expect(sched.scheduleStatus(ROOT, 'every').queued).toBe(true)
    holders = []
    await sched.tick(T('2026-09-04T10:01:45'))
    expect(started).toHaveLength(2)
  })
})

describe('446 · an abandoned run does not hold the next tick', () => {
  it('the transcript backstop, then the reaper, then the pane cleanup, all before the tick reads its leftovers', async () => {
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    // An over run's idle pane would hold the tick; the reaper abandons its run this tick and the cleanup releases it.
    holders = [{ runId: 'r_abandoned', paneIds: ['pane-capture'] }]
    reapAbandons = true
    await sched.tick(T('2026-09-04T08:05:00'))
    expect(order).toEqual(['reconcile', 'release', 'reap', 'cleanup'])
    expect(started).toEqual(['hourly'])
  })
})

describe('310 r2 · a held schedule is never silent', () => {
  it('two skipped due ticks in a row make one Health hold naming graph, run and pane; it clears when the graph fires', async () => {
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    holders = [{ runId: 'r_abandoned', paneIds: ['pane-brief'] }]
    await sched.tick(T('2026-09-04T08:05:00'))
    expect(sched.scheduleHolds()).toEqual([]) // one skip: the normal, bounded case (archived within the hour)
    await sched.tick(T('2026-09-04T08:30:00')) // not due: neither a skip nor a reset
    await sched.tick(T('2026-09-04T09:05:00'))
    expect(sched.scheduleHolds()).toEqual([expect.objectContaining({ graphId: 'hourly', graph: 'hourly', count: 2, runId: 'r_abandoned', paneIds: ['pane-brief'], since: T('2026-09-04T08:05:00').getTime() })])
    await sched.tick(T('2026-09-04T10:05:00'))
    expect(sched.scheduleHolds()[0].count).toBe(3) // still one hold, its count grows
    holders = []
    await sched.tick(T('2026-09-04T11:05:00'))
    expect(started).toEqual(['hourly'])
    expect(sched.scheduleHolds()).toEqual([])
  })

  it('a queued run re-checking every minute does not count as skipped ticks', async () => {
    writeGraph('every', { schedule: '* * * * *' })
    await sched.tick(T('2026-09-04T10:00:00'))
    await sched.tick(T('2026-09-04T10:01:00')) // due while run-1 goes: queued
    finished.add('run-1')
    holders = [{ runId: 'run-1', paneIds: ['p1'] }]
    await sched.tick(T('2026-09-04T10:01:20'))
    await sched.tick(T('2026-09-04T10:01:40'))
    expect(sched.scheduleHolds()).toEqual([])
  })
})

describe('518 · a start that does not settle never holds the tick', () => {
  // BirdBite 27 Oct 17:51Z: customer-health-evening's first brief was parked by a capacity-wall pause, so its startRun
  // never returned; the tick awaited it, every later tick shared that pending pass, and no graph anywhere fired for 14 h.
  const within = <T,>(p: Promise<T>, ms = 1_000) => Promise.race([p.then(() => 'settled' as const), new Promise<'held'>(r => setTimeout(() => r('held'), ms))])

  it('other graphs still fire on that tick and the next; the stuck graph counts as running and is not started twice', async () => {
    if (sched.SCHEDULE_FIRE) sched.SCHEDULE_FIRE.waitMs = 30 // guarded only so the base (no knob) shows the behaviour, not a TypeError
    writeGraph('a-stuck', { schedule: '* * * * *' })
    writeGraph('b-other', { schedule: '* * * * *' })
    hangStart = 'a-stuck'
    expect(await within(sched.tick(T('2026-09-04T10:00:00')))).toBe('settled')
    expect(started).toEqual(['a-stuck', 'b-other'])
    expect(warned.some(m => /"a-stuck".*still starting/.test(m))).toBe(true)
    finished.add('run-2') // b-other's run (the fake's second start) ends; a-stuck's start is still in flight
    expect(await within(sched.tick(T('2026-09-04T10:01:00')))).toBe('settled')
    expect(started).toEqual(['a-stuck', 'b-other', 'b-other'])
    expect(sched.scheduleStatus(ROOT, 'a-stuck').queued).toBe(true)
    // The start settles late: the run is owned like any other, and its queued tick waits for it to finish.
    releaseStart!({ runId: 'run-late' })
    await new Promise(r => setTimeout(r, 0))
    expect(sched.scheduleStatus(ROOT, 'a-stuck').lastFiredMinute).toBeDefined()
    await sched.tick(T('2026-09-04T10:02:00'))
    expect(started.filter(g => g === 'a-stuck')).toHaveLength(1)
  })

  it('its node pane is closed while the brief is parked: the tick has already gone on, and the run the close ends frees the graph', async () => {
    // BirdBite 28 Oct: closing the node pane settled the parked brief at 17:41:38Z; until then every tick was held.
    if (sched.SCHEDULE_FIRE) sched.SCHEDULE_FIRE.waitMs = 30
    writeGraph('parked-close', { schedule: '* * * * *' })
    hangStart = 'parked-close'
    expect(await within(sched.tick(T('2026-09-04T10:00:00')))).toBe('settled') // the brief is still parked
    releaseStart!({ runId: 'run-closed' }) // the pane closes: the brief is dropped, its node fails, the run ends
    finished.add('run-closed')
    await new Promise(r => setTimeout(r, 0))
    hangStart = null
    expect(await within(sched.tick(T('2026-09-04T10:01:00')))).toBe('settled')
    expect(started).toEqual(['parked-close', 'parked-close'])
  })
})

describe('518 · a due tick that does not become a run is never silent', () => {
  const settle = () => new Promise(r => setTimeout(r, 0))

  it('leftover panes: one notice to the owner and lead of the graph, with the reason and the next try; once per streak', async () => {
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    holders = [{ runId: 'r_abandoned', paneIds: ['pane-brief'] }]
    await sched.tick(T('2026-09-04T08:05:00'))
    await settle()
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({ severity: 'warn', agentNotice: { scope: 'graph', runId: 'r_abandoned', kind: 'failure' } })
    expect(toasts[0].title).toMatch(/"hourly" did not run at 08:05/)
    expect(toasts[0].detail).toMatch(/earlier run r_abandoned still holds live pane pane-brief/)
    expect(toasts[0].detail).toMatch(/Next try: 09:05/)
    await sched.tick(T('2026-09-04T09:05:00'))
    await settle()
    expect(toasts).toHaveLength(1) // the same hold: no second notice
    holders = []
    await sched.tick(T('2026-09-04T10:05:00'))
    expect(started).toEqual(['hourly'])
    finished.add('run-1')
    holders = [{ runId: 'run-1', paneIds: ['p9'] }]
    await sched.tick(T('2026-09-04T11:05:00'))
    await settle()
    expect(toasts).toHaveLength(2) // a new streak after it fired notifies again
  })

  it('a start that fails: a notice with the error and the next try', async () => {
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    failStart = true
    await sched.tick(T('2026-09-04T08:05:00'))
    await settle()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].title).toMatch(/"hourly" did not run at 08:05/)
    expect(toasts[0].detail).toMatch(/could not start: temporary startup failure/)
    expect(toasts[0].detail).toMatch(/Next try: 09:05/)
  })

  it('a start still pending after the wait: a notice that it is held, naming what it waits for when known', async () => {
    if (sched.SCHEDULE_FIRE) sched.SCHEDULE_FIRE.waitMs = 30
    writeGraph('hourly', { schedule: '5 7-22 * * *' })
    hangStart = 'hourly'
    await sched.tick(T('2026-09-04T08:05:00'))
    await settle()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].title).toMatch(/"hourly" is still starting/)
    expect(toasts[0].detail).toMatch(/counts as running until its start settles/)
  })
})
