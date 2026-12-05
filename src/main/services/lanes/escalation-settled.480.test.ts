import { describe, expect, it } from 'vitest'
import { LaneService, type LanePaneInfo, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneRecord } from './schema'

/**
 * 480 case 2 (23 Oct): lane 463/review-by-complexity-r2 escalated at 10:54:44 (round 2 of 2 failed) and its lead
 * dropped it at 10:56:52. The escalation card on its owner's pane (Norah A. (2), idle from 10:57) stood in Needs you
 * until the founder marked it "not a question" at 08:38 the next morning: nothing retired it when the lane moved on.
 * A lane that leaves `escalated` (drop, an extra round, …) now settles its card through `escalationSettled`.
 */
const NOW = 1_792_740_769_117
const MIN = 60_000
const SHA = 'a'.repeat(64)

function rig() {
  const clock = { now: NOW }
  const escalated: string[] = []
  const settled: Array<{ id: string; owner: string; state: string }> = []
  const files = new Map([['/p1.patch', SHA], ['/p2.patch', 'c'.repeat(64)], ['/R.md', 'x'], ['/REVIEW.md', 'x'], ['/BRIEF.md', 'x'], ['/base', 'x']])
  const panes = new Map<string, LanePaneInfo>([['p-norah', 'Norah A. (2)'], ['p-sara', 'Sara A. (2)'], ['p-pm', 'Hormesis Workspace PM']]
    .map(([id, name]) => [id, { paneId: id, sessionId: `s-${id}`, name, projectId: 'hw', lastOutputAt: null }]))
  const ports: LaneServicePorts = {
    store: new MemoryLaneStore(),
    pane: (id) => panes.get(id) ?? null,
    brief: async () => ({ status: 'delivered', detail: 'typed' }),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    sha256: async (p) => files.get(p) ?? null,
    fileExists: (p) => files.has(p),
    escalate: (r) => { escalated.push(r.id) },
    escalationSettled: (r: LaneRecord) => { settled.push({ id: r.id, owner: r.owner.paneId, state: r.state }) },
    inbox: () => {},
    now: () => clock.now,
    log: { info() {}, warn() {} },
  }
  const svc = new LaneService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 0))
  const escalate = async () => {
    await svc.create({ id: '463/review-by-complexity-r2', title: '463 review by complexity r2', owner: 'p-norah', reviewer: 'p-sara', integrator: 'p-pm', base: '/base', brief: '/BRIEF.md', gate: '' }, 'p-pm')
    for (const [patch, sha] of [['/p1.patch', SHA], ['/p2.patch', 'c'.repeat(64)]]) {
      await svc.deliver('463/review-by-complexity-r2', { patch, sha, report: '/R.md' }, 'p-norah')
      await flush()
      await svc.review('463/review-by-complexity-r2', { verdict: 'FAIL', reviewPath: '/REVIEW.md', required: ['green merge check'] }, 'p-sara')
    }
    expect(svc.get('463/review-by-complexity-r2')!.state).toBe('escalated')
    expect(escalated).toEqual(['463/review-by-complexity-r2'])
  }
  return { svc, clock, escalated, settled, escalate }
}

describe('480: a lane leaving escalated settles its escalation card', () => {
  it('463 r2: dropped by its lead two minutes after it escalated → the card on Norah\'s pane is settled, once', async () => {
    const r = rig()
    await r.escalate()
    expect(r.settled, 'still escalated: the card stays').toEqual([])
    r.clock.now += 2 * MIN
    expect(await r.svc.drop('463/review-by-complexity-r2', 'p-pm', 'Lead decision after 2 rounds: accepted, integrated from the branch')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
    expect(r.settled).toEqual([{ id: '463/review-by-complexity-r2', owner: 'p-norah', state: 'dropped' }])
  })

  it('an extra round (repoint with a reason) also settles it: the lane is back with its owner, not the human', async () => {
    const r = rig()
    await r.escalate()
    expect(await r.svc.repoint('463/review-by-complexity-r2', { extraRoundReason: 'merge-check index fault; one more round' }, 'p-pm')).toMatchObject({ ok: true, lane: { state: 'failed' } })
    expect(r.settled).toEqual([{ id: '463/review-by-complexity-r2', owner: 'p-norah', state: 'failed' }])
  })

  it('transitions that never were escalated settle nothing; a port that throws loses no transition', async () => {
    const r = rig()
    await r.svc.create({ id: '480/x', title: 'x', owner: 'p-norah', reviewer: 'p-sara', base: '/base', brief: '/BRIEF.md', gate: '' }, 'p-pm')
    await r.svc.drop('480/x', 'p-pm', 'not needed')
    expect(r.settled).toEqual([])
    const t = rig()
    await t.escalate()
    ;(t.svc as unknown as { p: LaneServicePorts }).p.escalationSettled = () => { throw new Error('toast gone') }
    expect(await t.svc.drop('463/review-by-complexity-r2', 'p-pm', 'accepted')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
  })
})

describe('480: the live port clears the card the live escalate pushed', () => {
  it('host.ts: escalationSettled resolves [pane:<owner>, lane:<id>:escalated], the key escalate pushed it under', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('src/main/services/lanes/host.ts', 'utf8')
    expect(src).toMatch(/agentNotice: \{ kind: 'question', incidentId: `lane:\$\{r\.id\}:escalated`, paneId: r\.owner\.paneId,/)
    expect(src).toMatch(/escalationSettled: \(r\) => resolveIncidentNotice\(r\.owner\.paneId, `lane:\$\{r\.id\}:escalated`\)/)
  })
})
