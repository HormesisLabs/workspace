import { describe, expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

/**
 * 652 item 3 (BirdBite, 18 Nov): at critical memory the lead closed 8 panes, then `lanes.reopen` and `repoint` were
 * refused for every lane whose lead pane was gone ("only its lead … or the human"). Now a lead of the lane's project may
 * take over an ORPHANED lane (its lead pane is gone, not just asleep) by acting on it: reopen, resolve, repoint, drop.
 * The takeover is recorded on the lane and the caller is its lead from then on. Never its owner or reviewer, never a
 * non-lead, never a lead of another project, never while the lead pane exists.
 */
const NOW = 1_794_980_000_000
const SHA = 'a'.repeat(64)
const ID = '640/limit-park'

function rig() {
  const store = new MemoryLaneStore()
  const gone = new Set<string>()
  const leads = new Set(['p-lena', 'p-big', 'p-other-lead'])
  const project: Record<string, string> = { 'p-other-lead': 'roboshop' }
  const briefs: Array<{ to: string; text: string }> = []
  const exists = new Set(['/base', '/base2', '/BRIEF.md', '/p.patch', '/R.md', '/REVIEW.md'])
  const ports: LaneServicePorts = {
    store,
    pane: (id) => (gone.has(id) ? null : { paneId: id, sessionId: `s-${id}`, name: id, projectId: project[id] ?? 'hw', lastOutputAt: null }),
    isProjectLead: (id) => leads.has(id),
    brief: async (t, text) => { briefs.push({ to: t.paneId, text }); return { status: 'delivered' as const, detail: '' } },
    runGate: async () => ({ ok: true, summary: 'tests passed', durationMs: 1 }),
    sha256: async () => SHA, fileExists: (p) => exists.has(p), inbox: () => {}, escalate: () => {},
    now: () => NOW, log: { info() {}, warn() {} },
  }
  const svc = new LaneService(ports)
  const passed = async () => {
    await svc.create({ id: ID, title: 'limit park', owner: 'p-leo', reviewer: 'p-rev', integrator: 'p-lena', base: '/base', brief: '/BRIEF.md', project: 'hw' }, 'p-lena')
    await svc.deliver(ID, { patch: '/p.patch', sha: SHA, report: '/R.md' }, 'p-leo')
    await svc.review(ID, { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-rev')
  }
  return { svc, store, gone, leads, briefs, passed, get: () => store.get(ID)! }
}

describe('652 item 3: a lead of the project takes over a lane whose lead pane is gone', () => {
  it('reopen by the project lead after the lead pane closed: allowed, recorded, and the caller is the lead (and integrator) from then on', async () => {
    const r = rig()
    await r.passed()
    expect(r.get()).toMatchObject({ state: 'passed', lead: { paneId: 'p-lena' }, integrator: { paneId: 'p-lena' } })
    r.gone.add('p-lena')
    const res = await r.svc.reopen(ID, 'p-big', 'follow-up for the limit menu')
    expect(res).toMatchObject({ ok: true, lane: { state: 'working', lead: { paneId: 'p-big' }, integrator: { paneId: 'p-big' } } })
    expect(r.get().events.find((e) => e.kind === 'lead-taken-over')?.detail).toBe('p-big (a lead of this project) took the lane over: its lead pane p-lena is gone')
    expect(r.get().decisions?.at(-1)).toMatchObject({ kind: 'reopen', by: 'p-big' })
    // From then on it is p-big's lane: the next ruling needs no second takeover.
    expect(r.get().events.filter((e) => e.kind === 'lead-taken-over')).toHaveLength(1)
  })

  it('repoint and drop by the project lead on an orphaned lane: allowed', async () => {
    const r = rig()
    await r.svc.create({ id: ID, title: 't', owner: 'p-leo', reviewer: 'p-rev', integrator: 'p-lena', base: '/base', brief: '/BRIEF.md', project: 'hw' }, 'p-lena')
    r.gone.add('p-lena')
    expect(await r.svc.repoint(ID, { base: '/base2' }, 'p-big')).toMatchObject({ ok: true, lane: { base: '/base2', lead: { paneId: 'p-big' } } })
    expect(await r.svc.drop(ID, 'p-big', 'the work moved to lane 652')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
  })

  it('the lead pane still exists (even asleep): no takeover, the usual refusal', async () => {
    const r = rig()
    await r.passed()
    expect(await r.svc.reopen(ID, 'p-big', 'x')).toMatchObject({ ok: false, code: 'not-lead' })
    expect(r.get().lead?.paneId).toBe('p-lena')
    expect(r.get().events.some((e) => e.kind === 'lead-taken-over')).toBe(false)
  })

  it.each([
    ['a pane that is not a lead', 'p-worker'],
    ['a lead of another project', 'p-other-lead'],
    ['the lane\'s own owner, even one marked lead', 'p-leo'],
    ['the lane\'s reviewer', 'p-rev'],
  ])('%s cannot take an orphaned lane over; the refusal says who can', async (_n, caller) => {
    const r = rig()
    r.leads.add('p-leo')
    await r.passed()
    r.gone.add('p-lena')
    const res = await r.svc.reopen(ID, caller, 'x')
    expect(res).toMatchObject({ ok: false, code: 'not-lead' })
    expect(!res.ok && res.error).toMatch(/its lead pane is gone: a lead of this project may take the lane over/)
    expect(await r.svc.repoint(ID, { base: '/base2' }, caller)).toMatchObject({ ok: false, code: 'not-lead' })
    expect(r.get().lead?.paneId).toBe('p-lena')
  })

  it('a closed lane is never taken over', async () => {
    const r = rig()
    await r.svc.create({ id: ID, title: 't', owner: 'p-leo', reviewer: 'p-rev', integrator: 'p-lena', base: '/base', brief: '/BRIEF.md', project: 'hw' }, 'p-lena')
    await r.svc.drop(ID, 'p-lena', 'not needed')
    r.gone.add('p-lena')
    await r.svc.reopen(ID, 'p-big', 'x')
    expect(r.get().lead?.paneId).toBe('p-lena')
  })
})
