import { describe, expect, it } from 'vitest'
import { laneDebtOf } from '../agent-gc'
import { LaneService, type LaneGateRun, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneBranch } from './schema'

/** 449 s1, items 1+7 (BirdBite v411/gate-run, Roboshop auto/roboshop-codex-reviewer-f160be89, 20 Oct): a lane whose
 *  base went stale, or an automatic lane on a pane spawned by mistake, had no exit: the idle pull re-briefed its owner
 *  every 30 min and the lane kept the pane from archiving. lanes.drop(id, reason) and lanes.repoint(id, base, brief,
 *  target) are the exits: the lead's (or its integrator's, or the human's), never the owner's or the reviewer's. */
const NOW = 1_792_502_559_559
const MIN = 60_000

function rig() {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string; laneId: string; stillWanted?: () => boolean }> = []
  const gates: LaneGateRun[] = []
  const exists = new Set(['/wt/v411-c6016970', '/GATE_RUN_PLAN_c6016970.md', '/wt/v411-d00dfeed', '/GATE_RUN_PLAN_d00dfeed.md', '/StarchartAPI', '/auto/roboshop.md', '/scratchpad/imp-stop', '/BRIEF.md', '/R.md'])
  let target: string | null | undefined
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'birdbite', lastOutputAt: null }),
    brief: async (t, text, kind, laneId, stillWanted) => { briefs.push({ to: t.paneId, kind, text, laneId, stillWanted }); return { status: 'parked', detail: 'the agent is idle: waking it' } },
    runGate: async () => gates.shift() ?? { ok: true, summary: 'merges clean', durationMs: 1 },
    sha256: async () => null, fileExists: (p) => exists.has(p), escalate: () => {}, inbox: () => {},
    resolveBranch: async (lane) => { target = lane.target; return { ok: true, branch: { name: 'fix/imp', head: 'a'.repeat(40), main: '/BirdBite', baseBranch: lane.target ?? 'docs/master-plan-v33' } as LaneBranch } },
    now: () => clock.now, log: { info() {}, warn() {} },
  }
  const svc = new LaneService(ports)
  const settle = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)) }
  const gateRun = () => svc.create({ id: 'v411/gate-run', title: 'v41.1: 7-user Phase-0 gate run', owner: 'p-omar', reviewer: 'p-ada', integrator: 'p-jules', base: '/wt/v411-c6016970', baseSha: 'c6016970', brief: '/GATE_RUN_PLAN_c6016970.md' }, 'p-biglead')
  const autoLane = () => svc.createAuto({ id: 'auto/roboshop-codex-reviewer-f160be89', title: 'Roboshop Codex reviewer', owner: 'p-uma', lead: 'p-pm', base: '/StarchartAPI', brief: '/auto/roboshop.md', project: 'roboshop' })
  return { svc, ports, store, briefs, gates, clock, settle, gateRun, autoLane, target: () => target }
}

describe('449 s1: lanes.drop', () => {
  it('v411/gate-run: the lead drops it; the idle pull stops at once; the owner is told once, why; a brief parked before the drop is withdrawn', async () => {
    const r = rig()
    await r.gateRun()
    r.clock.now += 32 * MIN
    expect(await r.svc.idleTick([{ paneId: 'p-omar', idleForMs: 10 * MIN }])).toHaveLength(1)
    const parked = r.briefs.at(-1)!
    expect(parked).toMatchObject({ to: 'p-omar', kind: 'next' })
    expect(parked.stillWanted?.(), 'the idle pull passes stillWanted').toBe(true)
    const res = await r.svc.drop('v411/gate-run', 'p-biglead', 'base c6016970 failed an independent review; a new lane follows')
    expect(res).toMatchObject({ ok: true, lane: { state: 'dropped' } })
    expect(parked.stillWanted!(), 'a parked brief for a dropped lane is withdrawn').toBe(false)
    const told = r.briefs.filter((b) => b.to === 'p-omar' && b.kind === 'dropped')
    expect(told).toHaveLength(1)
    expect(told[0].text).toMatch(/^Lane v411\/gate-run was dropped by p-biglead: base c6016970 failed an independent review; a new lane follows\. Stop work on it: there is nothing to deliver\./)
    expect(told[0].stillWanted?.()).toBe(true)
    for (const at of [30, 60, 90]) { r.clock.now += 31 * MIN; expect(await r.svc.idleTick([{ paneId: 'p-omar', idleForMs: at * MIN }])).toEqual([]) }
    expect(r.svc.next('p-omar')).toBeNull()
    expect(r.store.get('v411/gate-run')!.dropped).toMatchObject({ by: 'p-biglead', reason: 'base c6016970 failed an independent review; a new lane follows' })
  })

  it('who: the lead, the integrator or the human; never the owner, the reviewer or another pane; an agent says why', async () => {
    const r = rig()
    await r.gateRun()
    for (const who of ['p-omar', 'p-ada', 'p-stranger']) expect(await r.svc.drop('v411/gate-run', who, 'x'), who).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.drop('v411/gate-run', 'p-biglead')).toMatchObject({ ok: false, code: 'bad-input', error: 'reason: required (one line: why the lane is dropped; its owner is told)' })
    expect(await r.svc.drop('v411/gate-run', 'p-jules', 'superseded')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
    const h = rig(); await h.gateRun()
    expect(await h.svc.drop('v411/gate-run', null)).toMatchObject({ ok: true, lane: { state: 'dropped' } })
  })

  it('an automatic lane (Roboshop, a pane spawned by mistake): its lead drops it; it no longer keeps the pane from archiving', async () => {
    const r = rig()
    await r.autoLane()
    const lane = () => r.store.get('auto/roboshop-codex-reviewer-f160be89')!
    const gc = () => laneDebtOf({ id: lane().id, state: lane().state, ownerPaneId: lane().owner.paneId, reviewerPaneId: lane().reviewer.paneId, integratorPaneId: lane().integrator?.paneId ?? null, leadPaneId: lane().lead?.paneId ?? null })
    expect(gc()).toEqual({ paneId: 'p-uma', role: 'owner' })
    expect(await r.svc.drop(lane().id, 'p-uma', 'mine by mistake')).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.drop(lane().id, 'p-pm', 'spawned by mistake')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
    expect(gc()).toBeNull()
    r.clock.now += 31 * MIN
    expect(await r.svc.idleTick([{ paneId: 'p-uma', idleForMs: 40 * MIN }])).toEqual([])
  })

  it('a lead\'s own lane replacing an automatic one still drops it silently (the owner gets the new lane\'s brief, not a "dropped")', async () => {
    const r = rig()
    await r.autoLane()
    await r.svc.create({ id: 'roboshop/own', title: 'Own', owner: 'p-uma', reviewer: 'p-rev', base: '/StarchartAPI', brief: '/BRIEF.md' }, 'p-pm')
    expect(r.store.get('auto/roboshop-codex-reviewer-f160be89')!.state).toBe('dropped')
    expect(r.briefs.filter((b) => b.kind === 'dropped')).toEqual([])
  })
})

describe('449 s1: lanes.repoint', () => {
  it('v411/gate-run: the lead re-points base + brief; the owner gets ONE brief with the new pointers; the old parked brief is withdrawn; the idle pull waits its 30 min', async () => {
    const r = rig()
    await r.gateRun()
    const old = r.briefs.find((b) => b.to === 'p-omar')!
    expect(old.stillWanted?.()).toBe(true)
    const res = await r.svc.repoint('v411/gate-run', { base: '/wt/v411-d00dfeed', baseSha: 'd00dfeed', brief: '/GATE_RUN_PLAN_d00dfeed.md' }, 'p-biglead')
    expect(res).toMatchObject({ ok: true, lane: { state: 'assigned', round: 1, base: '/wt/v411-d00dfeed', baseSha: 'd00dfeed', brief: '/GATE_RUN_PLAN_d00dfeed.md' } })
    expect(old.stillWanted!(), 'the brief with the stale pointers is withdrawn').toBe(false)
    const fresh = r.briefs.filter((b) => b.to === 'p-omar').slice(1)
    expect(fresh).toHaveLength(1)
    expect(fresh[0].kind).toBe('next')
    expect(fresh[0].text).toMatch(/^Lane v411\/gate-run was re-pointed by p-biglead\. Brief: \/GATE_RUN_PLAN_d00dfeed\.md\. Base: \/wt\/v411-d00dfeed\./)
    r.clock.now += 20 * MIN
    expect(await r.svc.idleTick([{ paneId: 'p-omar', idleForMs: 20 * MIN }])).toEqual([])
    expect(r.store.get('v411/gate-run')!.events.some((e) => e.kind === 'repointed')).toBe(true)
  })

  it('release/impersonation-stop: re-pointing the target after a rebase clears it, keeps round 1, and the next delivery merges into the new target', async () => {
    const r = rig()
    await r.svc.create({ id: 'release/impersonation-stop', title: 'Imp', owner: 'p-mila', reviewer: 'p-hana', base: '/scratchpad/imp-stop', brief: '/BRIEF.md' }, 'p-biglead')
    r.gates.push({ ok: false, summary: 'branch does not merge on docs/master-plan-v33 at 772ca85c1: conflicts in AuthContext.tsx', durationMs: 1, baseTip: '772ca85c1'.padEnd(40, '0') })
    await r.svc.deliver('release/impersonation-stop', { branch: 'fix/imp', report: '/R.md' }, 'p-mila'); await r.settle()
    expect(r.store.get('release/impersonation-stop')).toMatchObject({ state: 'failed', round: 1, rebase: { count: 1 } })
    const res = await r.svc.repoint('release/impersonation-stop', { target: 'origin/main' }, 'p-biglead')
    expect(res).toMatchObject({ ok: true, lane: { state: 'working', round: 1, target: 'origin/main', rebase: null, required: [] } })
    expect(r.briefs.at(-1)!.text).toMatch(/merges into origin\/main/)
    await r.svc.deliver('release/impersonation-stop', { branch: 'fix/imp', report: '/R.md' }, 'p-mila'); await r.settle()
    expect(r.target()).toBe('origin/main')
    expect(r.store.get('release/impersonation-stop')).toMatchObject({ state: 'reviewing', round: 1, artifacts: { branch: { baseBranch: 'origin/main' } } })
  })

  it('refused: by the owner or the reviewer; while a review is open; with nothing to change; a missing base or brief; a bad target', async () => {
    const r = rig()
    await r.gateRun()
    expect(await r.svc.repoint('v411/gate-run', { brief: '/GATE_RUN_PLAN_d00dfeed.md' }, 'p-omar')).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.repoint('v411/gate-run', { brief: '/GATE_RUN_PLAN_d00dfeed.md' }, 'p-ada')).toMatchObject({ ok: false, code: 'not-lead' })
    expect(await r.svc.repoint('v411/gate-run', {}, 'p-biglead')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.repoint('v411/gate-run', { base: '/nope' }, 'p-biglead')).toMatchObject({ ok: false, code: 'bad-input', error: 'base: /nope does not exist' })
    expect(await r.svc.repoint('v411/gate-run', { brief: '/nope.md' }, 'p-biglead')).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await r.svc.repoint('v411/gate-run', { target: 'a..b' }, 'p-biglead')).toMatchObject({ ok: false, code: 'bad-input' })
    r.gates.push({ ok: true, summary: 'green', durationMs: 1 })
    await r.svc.deliver('v411/gate-run', { branch: 'fix/imp', report: '/R.md' }, 'p-omar'); await r.settle()
    expect(r.store.get('v411/gate-run')!.state).toBe('reviewing')
    expect(await r.svc.repoint('v411/gate-run', { target: 'main' }, 'p-biglead')).toMatchObject({ ok: false, code: 'illegal-transition' })
  })
})

describe('449 s1: a remote-tracking target (origin/main) is checked, never merged by Workspace', () => {
  it('lanes.merge is refused before git (remote-target); the integrator stages it after the release flow merged it; its PASS brief says so', async () => {
    const r = rig()
    let merged = 0
    const svc = new LaneService({ ...r.ports, mergeBranch: async () => { merged++; return { ok: true, commit: 'c'.repeat(40) } }, resolveBranch: async () => ({ ok: true, branch: { name: 'fix/imp', head: 'a'.repeat(40), main: '/BirdBite', baseBranch: 'origin/main', baseRef: 'refs/remotes/origin/main' } }) })
    await svc.create({ id: 'release/x', title: 'X', owner: 'p-mila', reviewer: 'p-hana', integrator: 'p-jules', base: '/scratchpad/imp-stop', brief: '/BRIEF.md', target: 'origin/main' }, 'p-biglead')
    await svc.deliver('release/x', { branch: 'fix/imp', report: '/R.md' }, 'p-mila'); await r.settle()
    expect((await svc.review('release/x', { verdict: 'PASS', reviewPath: '/R.md' }, 'p-hana'))).toMatchObject({ ok: true, lane: { state: 'passed' } })
    const pass = r.briefs.filter((b) => b.to === 'p-jules').at(-1)!
    expect(pass.text).toMatch(/a remote branch: Workspace never pushes/)
    expect(pass.text).toMatch(/workspace\.lanes\.stage/)
    expect(await svc.merge('release/x', 'p-jules')).toMatchObject({ ok: false, code: 'remote-target' })
    expect(merged).toBe(0)
    expect(await svc.stage('release/x', 'p-jules')).toMatchObject({ ok: true, lane: { state: 'staged' } })
  })
})
