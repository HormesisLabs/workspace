import { describe, expect, it } from 'vitest'
import { leadLine } from './lead-events'
import { LaneService, type LaneGateRun, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneBranch } from './schema'

/** 449 s1, items 2+8 (BirdBite release/impersonation-stop, 20 Oct): a rebase failure is never a review FAIL, never
 *  uses up a round, and its owner is told at most once per (lane, base tip, delivered head). On the live record the
 *  owner got one rebase brief at 15:23:58, then the idle pull re-sent "review FAIL (round 1 of 3). Review: (no path)."
 *  at 15:56, 16:26 and 16:56 with no reviewer verdict at all. */
const NOW = 1_792_502_567_283
const MIN = 60_000
const TIP = '772ca85c1f00000000000000000000000000000a'
const TIP2 = '6a91d43f0000000000000000000000000000000b'
const HEAD = 'aab3c6a4ee4f65b101f0b72fd9b345b1d03758d3'
const HEAD2 = 'bbb3c6a4ee4f65b101f0b72fd9b345b1d03758d3'
const conflict = (tip: string): LaneGateRun => ({ ok: false, summary: `branch does not merge on docs/master-plan-v33 at ${tip.slice(0, 9)}: conflicts in frontend/src/contexts/AuthContext.tsx, frontend/tests/AuthContext.cacheIsolation.test.tsx`, durationMs: 118, baseTip: tip })

function rig() {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string; laneId: string; wanted: () => boolean }> = []
  const gates: LaneGateRun[] = []
  let head = HEAD
  /** What the pane bus answers: a parked brief is still withdrawn by its `stillWanted`, a delivered one is in the pane. */
  const bus = { status: 'parked' as 'delivered' | 'parked' | 'failed' }
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id === 'p-mila' ? 'Mila Z. (2)' : id, projectId: 'birdbite', lastOutputAt: null }),
    brief: async (target, text, kind, laneId, stillWanted) => { briefs.push({ to: target.paneId, kind, text, laneId, wanted: bus.status === 'parked' && stillWanted ? stillWanted : () => bus.status === 'delivered' }); return { status: bus.status, detail: bus.status === 'parked' ? 'the agent is working' : '' } },
    runGate: async () => gates.shift() ?? { ok: true, summary: 'merges clean', durationMs: 1 },
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {},
    resolveBranch: async (): Promise<{ ok: true; branch: LaneBranch }> => ({ ok: true, branch: { name: 'fix/impersonation-stop-logout', head, main: '/BirdBite', baseBranch: 'docs/master-plan-v33' } }),
    now: () => clock.now, log: { info() {}, warn() {} },
  }
  const svc = new LaneService(ports)
  const settle = () => new Promise((r) => setTimeout(r, 0))
  const deliver = async (h = HEAD) => { head = h; const r = await svc.deliver('release/impersonation-stop', { branch: 'fix/impersonation-stop-logout', report: '/LANE-REPORT.md' }, 'p-mila'); await settle(); await settle(); return r }
  const create = () => svc.create({ id: 'release/impersonation-stop', title: 'Release: stopping impersonation no longer logs the admin out', owner: 'p-mila', reviewer: 'p-hana', base: '/scratchpad/imp-stop', baseSha: 'aab3c6a4', brief: '/DELIVERY-T-03HB7G-r2.md' }, 'p-biglead')
  const idle = [{ paneId: 'p-mila', idleForMs: 10 * MIN }]
  return { svc, store, briefs, gates, clock, bus, deliver, create, idle, lane: () => store.get('release/impersonation-stop')! }
}

describe('449 s1: a rebase failure is never a review FAIL and never loops (release/impersonation-stop)', () => {
  it('the live sequence: one rebase brief, then the idle pull sends nothing (it re-sent "review FAIL round 1 of 3" three times)', async () => {
    const r = rig()
    await r.create()
    r.gates.push(conflict(TIP))
    expect((await r.deliver()).ok).toBe(true)
    expect(r.lane()).toMatchObject({ state: 'failed', round: 1, rebase: { count: 1 } })
    const owner = () => r.briefs.filter((b) => b.to === 'p-mila' && b.kind !== 'next')
    expect(owner().map((b) => b.kind)).toEqual(['rebase'])
    expect(owner()[0].text).not.toMatch(/review FAIL/)
    // 15:56, 16:26, 16:56: the idle pull.
    for (const at of [32, 62, 92]) {
      r.clock.now = NOW + at * MIN
      expect(await r.svc.idleTick(r.idle)).toEqual([])
    }
    expect(owner().map((b) => b.kind)).toEqual(['rebase'])
    expect(r.briefs.some((b) => /review FAIL/.test(b.text))).toBe(false)
    expect(r.lane()).toMatchObject({ state: 'failed', round: 1 })
  })

  it('lanes.next for that owner says rebase, never "review FAIL", and spends no round', async () => {
    const r = rig()
    await r.create()
    r.gates.push(conflict(TIP))
    await r.deliver()
    const nxt = r.svc.next('p-mila')!
    expect(nxt.lane.id).toBe('release/impersonation-stop')
    expect(nxt.brief).not.toMatch(/review FAIL/)
    expect(nxt.brief).toMatch(/does not merge on docs\/master-plan-v33/)
    expect(nxt.brief).toMatch(/no (review )?round spent/)
  })

  it('at most once per (lane, base tip, head): the same head on the same tip again is not re-sent; a new head or a moved tip is', async () => {
    const r = rig()
    r.bus.status = 'delivered'
    await r.create()
    const rebases = () => r.briefs.filter((b) => b.to === 'p-mila' && b.kind === 'rebase').length
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(rebases()).toBe(1)
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(rebases(), 'the same delivery on the same tip: already told').toBe(1)
    expect(r.lane().events.some((e) => e.kind === 'note' && /not sent again/.test(e.detail ?? ''))).toBe(true)
    r.gates.push(conflict(TIP)); await r.deliver(HEAD2)
    expect(rebases(), 'a new head is a new answer the owner waits for').toBe(2)
    r.gates.push(conflict(TIP2)); await r.deliver(HEAD2)
    expect(rebases(), 'the base moved').toBe(3)
    // Four apply failures in a row: still round 1, still failed (never escalated), no reviewer brief.
    expect(r.lane()).toMatchObject({ state: 'failed', round: 1, rebase: { count: 4 } })
    expect(r.briefs.some((b) => b.to === 'p-hana' && b.kind === 'delivered')).toBe(false)
    // Then it merges: the reviewer is briefed for round 1 (a rebase of it), and a review FAIL is round 1's.
    r.gates.push({ ok: true, summary: 'merges clean on origin/main', durationMs: 1, baseTip: TIP2 })
    await r.deliver(HEAD2)
    expect(r.lane()).toMatchObject({ state: 'reviewing', round: 1 })
  })

  it('the lead hears a rebase as a rebase, not "FAIL r1"', async () => {
    const r = rig()
    await r.create()
    r.gates.push(conflict(TIP)); await r.deliver()
    const line = leadLine(r.lane(), 'failed')
    expect(line).not.toMatch(/FAIL/)
    expect(line).toMatch(/^release\/impersonation-stop rebase r1 \(no review round spent\): /)
  })

  // r2 (the agent's round-1 FAIL): a PARKED notice is told only while it can still land. An identical re-delivery
  // withdraws it (its stillWanted is bound to the delivery); the same failure must then be told again, once.
  const wantedRebases = (r: ReturnType<typeof rig>) => r.briefs.filter((b) => b.to === 'p-mila' && b.kind === 'rebase' && b.wanted()).length

  it('r2: a parked notice withdrawn by an identical re-delivery is replaced: the owner always holds exactly one deliverable notice, and the idle pull adds none', async () => {
    const r = rig()
    await r.create()
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(wantedRebases(r)).toBe(1)
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(r.lane()).toMatchObject({ state: 'failed', round: 1 })
    expect(wantedRebases(r), 'the first was withdrawn by the re-delivery: a new one replaces it').toBe(1)
    r.clock.now += 60 * MIN
    expect(await r.svc.idleTick([{ paneId: 'p-mila', idleForMs: 60 * MIN }])).toEqual([])
    expect(wantedRebases(r), 'still exactly one: the idle pull does not stack a second').toBe(1)
  })

  it('r2: a notice that could not be sent (failed) is retried once by the idle pull, then not again', async () => {
    const r = rig()
    await r.create()
    r.bus.status = 'failed'
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(wantedRebases(r)).toBe(0)
    r.bus.status = 'parked'
    r.clock.now += 31 * MIN
    expect(await r.svc.idleTick(r.idle)).toEqual([{ paneId: 'p-mila', laneId: 'release/impersonation-stop', status: 'parked' }])
    expect(r.briefs.at(-1)!.text).not.toMatch(/review FAIL/)
    expect(wantedRebases(r)).toBe(1)
    r.clock.now += 31 * MIN
    expect(await r.svc.idleTick(r.idle)).toEqual([])
    expect(wantedRebases(r)).toBe(1)
  })

  it('r2: a DELIVERED notice stays told across an identical re-delivery (no second notice for the same tip and head)', async () => {
    const r = rig()
    r.bus.status = 'delivered'
    await r.create()
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    r.gates.push(conflict(TIP)); await r.deliver(HEAD)
    expect(r.briefs.filter((b) => b.to === 'p-mila' && b.kind === 'rebase')).toHaveLength(1)
    r.clock.now += 60 * MIN
    expect(await r.svc.idleTick([{ paneId: 'p-mila', idleForMs: 60 * MIN }])).toEqual([])
  })
})
