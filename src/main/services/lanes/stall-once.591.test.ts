import { describe, expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { nudgesDue } from './open-work'
import { transition } from './machine'
import { clearStaleStall, stallEpisode, stallTold } from './stall'
import { deliveryGeneration, type LaneRecord } from './schema'
import type { LeadBus } from './lead-events'
import type { LanePaneInfo } from './service'
import { installLanesApi } from './routes'
import type { Express, Request } from 'express'

/**
 * 591 (7 Nov, PM Roboshop): `auto/compatibility-pages-ship-13b478aa`, a lane its lead had reopened as a hold ("PM hold …
 * waiting on the founder's read"), fired `stalled` every 60 s after the 330 restart, and each one woke the lead.
 * Measured on the live store: `tick()` re-flagged whenever the reason TEXT changed, and the text carries the age in
 * minutes ("working for 3267 min …", "… 3268 min …"), so every 30 s tick that crossed a minute was a new stall (eight
 * lanes show runs of 5–19 since 24 Oct). The restart began the episode: the owner's last output lived only in the pty
 * runtime, so a lane whose owner had answered the reopen read as "no owner output" again.
 * Fixed: one stall per episode (state + round + state start: the persisted `stalled` marker, which every state change
 * clears); the owner's output is kept on the lane once per state; a lead's `reopen({ hold: true })` is not a stall.
 */
const NOW = 1_794_000_000_000
const MIN = 60_000
const H = 60 * MIN
const SHA = 'a'.repeat(64)

function rig(store = new MemoryLaneStore()) {
  const clock = { now: NOW }
  const inbox: string[] = []
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const lead: Array<{ id: string; kind: string; reason?: string }> = []
  const panes = new Map<string, LanePaneInfo>()
  for (const id of ['p-owner', 'p-rev', 'p-lead']) panes.set(id, { paneId: id, sessionId: `s-${id}`, name: id, projectId: 'hw', lastOutputAt: null })
  const exists = new Set(['/base', '/BRIEF.md', '/p.patch', '/R.md', '/REVIEW.md'])
  const leadBus = { emit: (r: { id: string }, kind: string, extra?: { reason?: string }) => { lead.push({ id: r.id, kind, reason: extra?.reason }) }, note: () => {} } as unknown as LeadBus
  const ports: LaneServicePorts = {
    store,
    pane: (id) => panes.get(id) ?? null,
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered' as const, detail: '' } },
    runGate: async () => ({ ok: true, summary: 'tests passed', durationMs: 1 }),
    sha256: async () => SHA, fileExists: (p) => exists.has(p), inbox: (l) => { inbox.push(l) },
    escalate: () => {},
    now: () => clock.now, log: { info() {}, warn() {} },
    stall: { deliveredMs: 10 * MIN, reviewingMs: 45 * MIN, workingMs: 2 * H },
    leadBus,
  }
  const svc = new LaneService(ports)
  const stalls = () => lead.filter((e) => e.kind === 'stalled')
  const stalledEvents = (id: string) => store.get(id)!.events.filter((e) => e.kind === 'stalled')
  return { svc, store, clock, inbox, briefs, lead, stalls, stalledEvents, panes }
}

async function workingLane(r: ReturnType<typeof rig>, id = '591/held') {
  await r.svc.create({ id, title: 'held lane', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-lead', base: '/base', brief: '/BRIEF.md' }, 'p-lead')
  expect((await r.svc.start(id, 'p-owner')).ok).toBe(true)
}

async function passedLane(r: ReturnType<typeof rig>, id = '591/held') {
  await workingLane(r, id)
  await r.svc.deliver(id, { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')
  await new Promise((res) => setTimeout(res, 0))
  expect((await r.svc.review(id, { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-rev')).ok).toBe(true)
  expect(r.store.get(id)!.state).toBe('passed')
}

describe('591 · one stalled notice per stall episode, never one per minute', () => {
  it('a quiet working lane is flagged once, however many minute-crossing ticks follow', async () => {
    const r = rig()
    await workingLane(r)
    const since = r.store.get('591/held')!.stateSince
    for (let m = 0; m <= 10; m++) { r.clock.now = since + 2 * H + MIN + m * MIN; r.svc.tick(); r.clock.now += 30_000; r.svc.tick() }
    expect(r.stalls()).toHaveLength(1)
    expect(r.inbox).toHaveLength(1)
    expect(r.stalledEvents('591/held')).toHaveLength(1)
    expect(r.store.get('591/held')!.stalled).toMatch(/^working for 121 min with no owner output$/)
  })

  it('a delivered lane whose reviewer never starts is flagged once too (the reason text grows: "11 min", "12 min", …)', async () => {
    const r = rig()
    await workingLane(r)
    r.svc['p'].runGate = () => new Promise(() => {}) // a gate that never finishes
    await r.svc.deliver('591/held', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    const since = r.store.get('591/held')!.stateSince
    for (let m = 11; m <= 20; m++) { r.clock.now = since + m * MIN; r.svc.tick() }
    expect(r.stalls()).toHaveLength(1)
    expect(r.stalledEvents('591/held')).toHaveLength(1)
  })

  it('a new state is a new episode: flagged again once', async () => {
    const r = rig()
    await workingLane(r)
    r.svc['p'].runGate = () => new Promise(() => {})
    await r.svc.deliver('591/held', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    let since = r.store.get('591/held')!.stateSince
    for (let m = 11; m <= 14; m++) { r.clock.now = since + m * MIN; r.svc.tick() }
    expect(r.stalls()).toHaveLength(1)
    await r.svc.gateDone('591/held', { ok: true, summary: 'green', durationMs: 1 })
    expect(r.store.get('591/held')!.state).toBe('reviewing')
    expect(r.store.get('591/held')!.stalled).toBeNull()
    since = r.store.get('591/held')!.stateSince
    for (let m = 46; m <= 50; m++) { r.clock.now = since + m * MIN; r.svc.tick() }
    expect(r.stalls().map((s) => s.reason)).toEqual([expect.stringMatching(/^delivered/), expect.stringMatching(/^reviewing for 46 min/)])
  })

  it('a restart does not re-announce a lane that was already stalled (the marker is on the lane, not in memory)', async () => {
    const store = new MemoryLaneStore()
    const a = rig(store)
    await workingLane(a)
    const since = store.get('591/held')!.stateSince
    a.clock.now = since + 2 * H + MIN
    a.svc.tick()
    expect(a.stalls()).toHaveLength(1)
    const b = rig(store) // the app restarted: a new service on the same store
    for (let m = 0; m < 5; m++) { b.clock.now = since + 3 * H + m * MIN; b.svc.tick() }
    expect(b.stalls()).toHaveLength(0)
    expect(b.inbox).toHaveLength(0)
    expect(store.get('591/held')!.events.filter((e) => e.kind === 'stalled')).toHaveLength(1)
  })

  it('a restart that forgets the owner\'s output does not raise a stall the lane never had', async () => {
    const store = new MemoryLaneStore()
    const a = rig(store)
    await workingLane(a)
    const since = store.get('591/held')!.stateSince
    a.panes.set('p-owner', { ...a.panes.get('p-owner')!, lastOutputAt: since + 5 * MIN }) // the owner answered its brief
    a.clock.now = since + 10 * MIN
    a.svc.tick()
    a.clock.now = since + 50 * H
    a.svc.tick()
    expect(a.stalls()).toHaveLength(0)
    const b = rig(store) // restart: the pty runtime starts empty, lastOutputAt null
    for (let m = 0; m < 5; m++) { b.clock.now = since + 54 * H + m * MIN; b.svc.tick() }
    expect(b.stalls()).toHaveLength(0)
    expect(store.get('591/held')!.stalled).toBeNull()
  })
})

describe('591 · a lead\'s reopen as a hold is not a stall', () => {
  it('reopen({ hold: true }) records the hold; no stall and no no-delivery nudge while the lane stays in that state', async () => {
    const r = rig()
    await passedLane(r)
    const res = await (r.svc.reopen as (id: string, by: string | null, reason: string, opts?: { hold?: boolean }) => ReturnType<LaneService['reopen']>)(
      '591/held', 'p-lead', 'PM hold: waiting on the founder\'s read and `compat pages go`; no action for the owner.', { hold: true })
    expect(res).toMatchObject({ ok: true, lane: { state: 'working' } })
    const lane = r.store.get('591/held')!
    expect(lane.decisions?.at(-1)).toMatchObject({ kind: 'reopen', hold: true })
    for (let m = 0; m < 10; m++) { r.clock.now = lane.stateSince + 54 * H + m * MIN; r.svc.tick() }
    expect(r.stalls()).toHaveLength(0)
    expect(r.store.get('591/held')!.stalled).toBeNull()
    expect(nudgesDue(r.store.get('591/held')!, lane.stateSince + 54 * H).map((n) => n.key)).not.toContainEqual(expect.stringMatching(/^no-delivery@/))
    expect(r.lead.filter((e) => e.kind === 'nudge' && /no delivery/.test(e.reason ?? ''))).toHaveLength(0)
    // The owner is told to wait for its lead, not to make a change and deliver.
    const told = r.briefs.filter((b) => b.to === 'p-owner').at(-1)!
    expect(told.text).toMatch(/^Lane 591\/held is on hold \(reopened by p-lead\): PM hold: waiting on the founder's read.*Nothing to do until your lead says go/)
    expect(told.text).not.toMatch(/Make that change/)
  })

  it('POST /api/lanes/:id/reopen passes `hold` through (only a literal true holds)', async () => {
    for (const [hold, expected] of [[true, true], ['true', undefined], [undefined, undefined]] as const) {
      const r = rig()
      await passedLane(r)
      const routes = new Map<string, (req: Request, res: unknown) => Promise<void>>()
      const app = { get: () => {}, post: (path: string, _a: unknown, h: (req: Request, res: unknown) => Promise<void>) => routes.set(path, h) } as unknown as Express
      installLanesApi(app, (() => {}) as never, { service: () => r.svc, callerPaneId: () => 'p-lead' })
      let out: any
      const res = { status: () => res, json: (b: unknown) => { out = b } }
      await routes.get('/api/lanes/:id/reopen')!({ params: { id: '591/held' }, body: { reason: 'PM hold: founder read', ...(hold !== undefined ? { hold } : {}) }, header: () => 'p-lead' } as unknown as Request, res)
      expect(out).toMatchObject({ ok: true })
      expect(r.store.get('591/held')!.decisions?.at(-1)?.hold, String(hold)).toBe(expected)
    }
  })

  it('the hold ends at the lane\'s next state: the delivery after it is clocked as usual', async () => {
    const r = rig()
    await passedLane(r)
    await (r.svc.reopen as (id: string, by: string | null, reason: string, opts?: { hold?: boolean }) => ReturnType<LaneService['reopen']>)('591/held', 'p-lead', 'PM hold: waiting on the founder', { hold: true })
    r.svc['p'].runGate = () => new Promise(() => {})
    r.clock.now += 3 * H
    expect((await r.svc.deliver('591/held', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')).ok).toBe(true)
    expect(r.store.get('591/held')!.state).toBe('delivered')
    r.clock.now = r.store.get('591/held')!.stateSince + 11 * MIN
    r.svc.tick()
    expect(r.stalls()).toHaveLength(1)
  })

  it('a plain reopen (no hold) is still clocked: a quiet owner stalls once after 2 h', async () => {
    const r = rig()
    await passedLane(r)
    await r.svc.reopen('591/held', 'p-lead', 'one more fix: the footer link')
    expect(r.store.get('591/held')!.decisions?.at(-1)?.hold).toBeUndefined()
    const since = r.store.get('591/held')!.stateSince
    for (let m = 0; m < 5; m++) { r.clock.now = since + 2 * H + MIN + m * MIN; r.svc.tick() }
    expect(r.stalls()).toHaveLength(1)
  })
})

describe('591 r2 (Codex FAIL) · a marker from the previous episode never suppresses a new stall', () => {
  it('review-unavailable moves delivered → reviewing without move(): after a reload, the reviewing stall is told once', async () => {
    const store = new MemoryLaneStore()
    const a = rig(store)
    await workingLane(a)
    a.svc['p'].runGate = () => new Promise(() => {})
    await a.svc.deliver('591/held', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    const T = store.get('591/held')!.stateSince
    a.clock.now = T + 11 * MIN
    a.svc.tick()
    expect(a.stalls().map((s) => s.reason)).toEqual([expect.stringMatching(/^delivered 11 min ago/)])
    const lane = store.get('591/held')!
    const t = transition(lane, { type: 'review-unavailable', paneId: 'p-rev', reason: 'reviewer pane is gone', generation: deliveryGeneration(lane) }, T + 12 * MIN)
    expect(t.ok).toBe(true)
    const moved = (t as { record: LaneRecord }).record
    expect(moved).toMatchObject({ state: 'reviewing', stateSince: T + 12 * MIN, stalled: null, stalledKey: null })
    store.put(moved)
    const b = rig(store) // restart, no tick in between
    for (let m = 0; m < 5; m++) { b.clock.now = T + 70 * MIN + m * MIN; b.svc.tick() }
    expect(b.stalls().map((s) => s.reason)).toEqual([expect.stringMatching(/^reviewing for 58 min/)])
    expect(store.get('591/held')!.stalledKey).toBe(`reviewing@${T + 12 * MIN}#r1`)
  })

  it('the marker is scoped to (state, start, round) even when a write forgets to clear it', () => {
    const base = { state: 'reviewing' as const, stateSince: 1000, round: 1 }
    expect(stallTold({ ...base, stalled: 'reviewing for 46 min without a verdict', stalledKey: stallEpisode(base) })).toBe(true)
    for (const other of [{ stateSince: 2000 }, { round: 2 }, { state: 'delivered' as const }]) {
      expect(stallTold({ ...base, ...other, stalled: 'reviewing for 46 min without a verdict', stalledKey: stallEpisode(base) }), JSON.stringify(other)).toBe(false)
    }
    expect(clearStaleStall(base, { ...base, stateSince: 2000, stalled: 'x', stalledKey: stallEpisode(base) })).toMatchObject({ stalled: null, stalledKey: null })
    expect(clearStaleStall(base, { ...base, stalled: 'x', stalledKey: stallEpisode(base) })).toMatchObject({ stalled: 'x' })
  })

  it('a marker saved before r2 (no key) counts for its own state only: the 330 store is not re-announced, a moved lane is', async () => {
    const store = new MemoryLaneStore()
    const a = rig(store)
    await workingLane(a, '591/legacy-working')
    const w = store.get('591/legacy-working')!
    store.put({ ...w, stalled: 'working for 3267 min with no owner output', stalledKey: undefined })
    await workingLane(a, '591/legacy-moved')
    const m = store.get('591/legacy-moved')!
    store.put({ ...m, state: 'reviewing', stalled: 'delivered 11 min ago and the reviewer is not reviewing yet', stalledKey: undefined })
    a.clock.now = w.stateSince + 54 * H
    a.svc.tick()
    expect(a.stalls().map((s) => s.id)).toEqual(['591/legacy-moved'])
    expect(store.get('591/legacy-working')!.stalled).toBe('working for 3267 min with no owner output')
  })

  it('the reviewer-unavailable notice (service write, delivered → reviewing) drops the delivered marker too', async () => {
    const r = rig()
    await workingLane(r)
    r.svc['p'].runGate = () => new Promise(() => {})
    await r.svc.deliver('591/held', { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    const lane = r.store.get('591/held')!
    r.store.put({ ...lane, stalled: 'delivered 11 min ago', stalledKey: stallEpisode(lane), reviewStart: { at: lane.stateSince, reached: [] } })
    r.clock.now = lane.stateSince + 3 * H
    r.svc.tick()
    const after = r.store.get('591/held')!
    expect(after.reviewStart?.notified).toBe(true)
    expect(after).toMatchObject({ state: 'reviewing', stalled: null, stalledKey: null })
  })
})
