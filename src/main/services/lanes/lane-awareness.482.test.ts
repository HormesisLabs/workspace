import { describe, expect, it } from 'vitest'
import { briefFor } from './events'
import { LeadBus, WAKE_DIGEST_EVERY_MS } from './lead-events'
import { newLane } from './machine'
import { NUDGE_DUE_PASSED_MS, NUDGE_NO_BRIEF_MS, NUDGE_NO_DELIVERY_MS, NUDGE_PASSED_MS, openWork, wakeDigest, WAKE_DIGEST_MAX_LINES } from './open-work'
import { deliveryLines, LaneService, type LaneServicePorts } from './service'
import type { LaneWorkFacts } from './ship-proof'
import { MemoryLaneStore } from './store'
import type { LaneBranch, LaneRecord } from './schema'

/** 482: drops that never lose work, Open work, lead nudges, the queued pane's brief at start, "My lanes" at a lead's
 *  wake, and the delivery's docs/skill lines. Fake ports; git is ship-proof's. 694 5a r4 (the agent's ruling): lanes no
 *  longer close themselves on a proof; the close-on-ship tests became "nothing closes on its own". */
const NOW = Date.parse('2026-10-24T12:00:00Z')
const H = 3_600_000
const B: LaneBranch = { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' }
const clean = (over: Partial<LaneWorkFacts> = {}): LaneWorkFacts => ({ repo: '/repo', branch: 'hw/w', tip: B.head, baseRef: 'refs/heads/main', tree: '/wt', unreleased: [], uncommitted: [], shipped: null, ...over })

function rig(over: Partial<LaneServicePorts> = {}) {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const lead: Array<{ kind: string; line: string }> = []
  const queued = new Set<string>()
  let work = clean()
  const leadBus = { emit: (r: LaneRecord, kind: string, extra?: { reason?: string }) => { lead.push({ kind, line: extra?.reason ?? r.id }); return null }, note() {}, watch: () => ({ events: [], cursor: 0 }) } as unknown as LeadBus
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered', detail: 'typed' } },
    runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
    sha256: async () => 'a'.repeat(64), fileExists: () => true, escalate: () => {}, inbox: () => {},
    resolveBranch: async () => ({ ok: true, branch: B }),
    laneWork: async () => work,
    keepWork: async (_r, f) => ({ ok: true, kept: { branch: f.branch, head: f.tip, bundle: '/kept/482.bundle', wip: f.uncommitted.length ? 'd'.repeat(40) : null, commits: f.unreleased.length, uncommitted: f.uncommitted.length, at: clock.now } }),
    paneQueued: (id) => queued.has(id),
    docsFacts: () => ({ status: { path: '/p/STATUS.md', ageMs: 3 * H }, index: '/p/docs/INDEX.md' }),
    leadBus, now: () => clock.now, log: { info() {}, warn() {} },
    ...over,
  }
  const svc = new LaneService(ports)
  const put = (id: string, o: Partial<LaneRecord> = {}): LaneRecord => {
    const l = newLane({ id, title: id, project: 'p', release: null, owner: { paneId: `o-${id}`, sessionId: null, name: `Owner ${id}` }, reviewer: { paneId: 'rv', sessionId: null, name: 'Rev' }, integrator: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, lead: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, base: '/repo', baseSha: null, brief: '/B.md', gate: '' }, clock.now)
    const r = { ...l, ...o }
    store.put(r)
    return r
  }
  const passed = (id: string, o: Partial<LaneRecord> = {}) => put(id, { state: 'passed', artifacts: { patch: null, sha: B.head, report: '/R.md', review: '/V.md', branch: B }, ...o })
  return { svc, store, briefs, lead, clock, queued, put, passed, setWork: (f: LaneWorkFacts) => { work = f } }
}

describe('482 item 1 (694 5a r4): nothing closes on its own; a lane ships when its integrator or the human ships it', () => {
  it('no tick closes a passed, staged or assigned lane, however long it waits (there is no ship tick)', async () => {
    const r = rig()
    r.passed('472/prune'); r.put('324/st', { state: 'staged', artifacts: { patch: null, sha: B.head, report: '/R.md', review: '/V.md', branch: B } }); r.put('477/map')
    for (let i = 0; i < 3; i++) { r.svc.tick(); r.svc.nudgeTick(); await r.svc.startTick(); r.clock.now += 10 * 60_000 }
    expect(['472/prune', '324/st', '477/map'].map((id) => r.store.get(id)!.state)).toEqual(['passed', 'staged', 'assigned'])
    expect('shipTick' in r.svc).toBe(false)
    expect(r.lead.filter((l) => l.kind === 'shipped')).toHaveLength(0)
  })

  it("ship (the integrator's or the human's) is refused while work would be lost", async () => {
    const r = rig()
    r.put('324/s', { state: 'staged', artifacts: { patch: null, sha: B.head, report: '/R.md', review: '/V.md', branch: B } })
    r.setWork(clean({ uncommitted: [' M a.ts'] }))
    expect(await r.svc.ship('324/s', null)).toMatchObject({ ok: false, code: 'unreleased-work', error: expect.stringMatching(/1 uncommitted change in \/wt/) })
    r.setWork(clean())
    expect(await r.svc.ship('324/s', null)).toMatchObject({ ok: true, lane: { state: 'shipped' } })
  })
})

describe('482 item 2: drops never lose work', () => {
  it('refused with the list; keepWork: true records the branch and the bundle and drops', async () => {
    const r = rig()
    r.put('483/audit')
    r.setWork(clean({ unreleased: [{ sha: 'abcdef012345', subject: 'audit draft' }], uncommitted: ['?? notes.md'] }))
    const refused = await r.svc.drop('483/audit', 'pm', 'moved elsewhere')
    expect(refused).toMatchObject({ ok: false, code: 'unreleased-work' })
    if (!refused.ok) expect(refused.error).toMatch(/1 unreleased commit on hw\/w \(abcdef012 audit draft\) and 1 uncommitted change in \/wt \(\?\? notes\.md\)\. Ship it, or drop with keepWork: true/)
    expect(r.store.get('483/audit')!.state).toBe('assigned')
    const kept = await r.svc.drop('483/audit', 'pm', 'moved elsewhere', { keepWork: true })
    expect(kept).toMatchObject({ ok: true, lane: { state: 'dropped', keptWork: { branch: 'hw/w', bundle: '/kept/482.bundle', commits: 1, uncommitted: 1 } } })
  })

  it('an unreadable work check refuses (fail closed), even with keepWork', async () => {
    const r = rig()
    r.put('x/1'); r.setWork(clean({ error: 'the worktree list could not be read' }))
    expect(await r.svc.drop('x/1', null, undefined, { keepWork: true })).toMatchObject({ ok: false, code: 'unreleased-work' })
  })

  it('nothing to lose: the drop goes through as before', async () => {
    const r = rig()
    r.put('x/2')
    expect(await r.svc.drop('x/2', 'pm', 'opened by mistake')).toMatchObject({ ok: true, lane: { state: 'dropped' } })
  })
})

describe('482 items 3–4: open work and nudges', () => {
  it('every lane not shipped, queued panes, branches with unreleased commits: each names who owes the next move and its age', () => {
    const r = rig()
    const lanes = [
      r.passed('472/prune', { stateSince: NOW - 7 * H }),
      r.put('477/map', { stateSince: NOW - 7 * H }),
      r.put('done/1', { state: 'shipped' }),
      r.put('drop/1', { state: 'dropped' }),
      r.put('drop/kept', { state: 'dropped', keptWork: { branch: 'hw/k', head: 'k', bundle: '/b', wip: null, commits: 2, uncommitted: 0, at: NOW } }),
      r.put('rev/1', { state: 'reviewing', stateSince: NOW - H }),
    ]
    const rows = openWork({ lanes, now: NOW, project: 'p',
      queuedPanes: [{ paneId: 'q1', name: 'Ada K. (2)', project: 'p', since: NOW - 2 * H, leadName: 'Lena T.' }],
      branches: [{ project: 'p', branch: 'hw/orphan', unreleased: 3, laneId: null, at: NOW - 30 * H }, { project: 'p', branch: 'hw/w', unreleased: 1, laneId: '472/prune', at: NOW }] })
    const by = Object.fromEntries(rows.map((x) => [x.id, x]))
    expect(Object.keys(by).sort()).toEqual(['477/map', '472/prune', 'drop/kept', 'hw/orphan', 'q1', 'rev/1'].sort())
    expect(by['472/prune']).toMatchObject({ owes: 'integrator', owesName: 'Lena T.', note: 'passed, not shipped', ageMs: 7 * H })
    expect(by['477/map']).toMatchObject({ owes: 'lead', note: 'no brief delivered to its owner' })
    // A judge card its owner posted means the owner has the work (477 on 24 Oct: cards posted, no lane brief).
    const carded = openWork({ lanes: [{ ...lanes[1], events: [...lanes[1].events, { at: NOW, kind: 'judge-posted', round: 1 }] }], now: NOW })
    expect(carded[0]).toMatchObject({ owes: 'owner', note: 'assigned' })
    expect(by['rev/1']).toMatchObject({ owes: 'reviewer', owesName: 'Rev' })
    expect(by['drop/kept']).toMatchObject({ owes: 'lead', state: 'dropped' })
    expect(by['q1']).toMatchObject({ kind: 'queued-pane', owes: 'lead', ageMs: 2 * H })
    expect(by['hw/orphan']).toMatchObject({ kind: 'branch', note: '3 unreleased commits: ship, keep or drop it on purpose' })
    expect(rows[0].owes === 'lead' || rows[0].owes === 'human').toBe(true)
  })

  it('one nudge per rule per state: passed > 12 h, assigned > 6 h with no brief, 24 h with no delivery', () => {
    const r = rig()
    r.passed('p/1', { stateSince: NOW - NUDGE_PASSED_MS + H })
    r.put('a/1', { stateSince: NOW - NUDGE_NO_BRIEF_MS + H })
    r.put('w/1', { state: 'working', stateSince: NOW - NUDGE_NO_DELIVERY_MS + H })
    expect(r.svc.nudgeTick()).toEqual([])
    r.clock.now += 2 * H
    // 694 5a r2 (review fix 5): a passed lane has ONE nudge per passed episode, at 48 h; the 12 h line is gone.
    expect(r.svc.nudgeTick().map((x) => x.id).sort()).toEqual(['a/1', 'w/1'])
    expect(r.svc.nudgeTick(), 'never twice for the same state').toEqual([])
    r.clock.now += 48 * H
    // 656: 48 h after the PASS with no hold, its one nudge, the due one (it wakes the lead, its integrator here).
    expect(r.svc.tick() && r.svc.nudgeTick()).toEqual([])
    expect(r.store.get('p/1')!.nudged!.map((k) => k.split('@')[0])).toEqual(['passed-due'])
    const lines = r.lead.filter((l) => l.kind === 'nudge').map((l) => l.line)
    expect(lines).toHaveLength(3)
    expect(lines.find((l) => l.startsWith('p/1'))).toMatch(/^p\/1 passed \d+ h ago and is still not shipped: merge, stage or drop it/)
    expect(lines.find((l) => l.startsWith('a/1'))).toMatch(/no brief reached Owner a\/1/)
    // A new state is a new nudge: back to passed after a fix round, 48 h on.
    const p = r.store.get('p/1')!
    r.store.put({ ...p, state: 'passed', stateSince: r.clock.now - NUDGE_DUE_PASSED_MS - 1 })
    expect(r.svc.nudgeTick()).toHaveLength(1)
  })

  it('a queued pane gets its brief once its agent starts: not while queued, never twice; an automatic lane only with a task brief', async () => {
    const r = rig()
    r.put('481/skill'); r.queued.add('o-481/skill')
    r.put('auto/bare', { auto: true })
    r.put('auto/task', { auto: true, taskBrief: '/tasks/482.md', brief: '/tasks/482.md' })
    expect((await r.svc.startTick()).map((x) => x.id)).toEqual(['auto/task'])
    r.queued.delete('o-481/skill')
    expect((await r.svc.startTick()).map((x) => x.id)).toEqual(['481/skill'])
    expect(await r.svc.startTick()).toEqual([])
    const sent = r.briefs.find((b) => b.to === 'o-auto/task')!
    expect(sent.text).toMatch(/^Lane auto\/task is yours: auto\/task\. Brief: \/tasks\/482\.md\./)
    expect(r.store.get('481/skill')!.events.at(-1)!.detail).toMatch(/next brief → owner o-481\/skill: delivered \(at start\)/)
  })
})

describe('482 item 5: "My lanes" at the lead\'s wake', () => {
  it('≤ 15 lines however many rows, with STATUS.md\'s age and the docs index', () => {
    const r = rig()
    const lanes = Array.from({ length: 40 }, (_, i) => r.put(`l/${i}`, { stateSince: NOW - i * H }))
    const text = wakeDigest({ rows: openWork({ lanes, now: NOW }), status: { path: '/p/STATUS.md', ageMs: 50 * H }, index: null, now: NOW })
    const lines = text.split('\n')
    expect(lines.length).toBeLessThanOrEqual(WAKE_DIGEST_MAX_LINES)
    expect(lines[0]).toBe('[my lanes] 40 open, oldest 39 h:')
    expect(lines).toContain('- … 30 more: workspace.lanes.status({ openWork: true })')
    expect(lines.at(-2)).toBe('STATUS.md: 2 d old (/p/STATUS.md)')
    expect(lines.at(-1)).toBe('docs/INDEX.md: missing')
  })

  it('the service builds it for the lead of the lanes; the lead bus adds it to a wake message at most every 30 min', async () => {
    const r = rig()
    r.passed('472/prune', { stateSince: NOW - 2 * H })
    expect(r.svc.wakeDigestFor('pm')?.text).toMatch(/^\[my lanes\] 1 open, oldest 2 h:\n- 472\/prune passed 2 h · integrator Lena T\. · passed, not shipped\nSTATUS\.md: 3 h old \(\/p\/STATUS\.md\)\ndocs index: \/p\/docs\/INDEX\.md$/)
    expect(r.svc.wakeDigestFor('nobody')).toBeNull()
    const sent: string[] = []
    let now = NOW
    const timers: Array<() => void> = []
    const bus = new LeadBus({ leadPane: () => ({ sessionId: 's-pm', archived: false, name: 'Lena T.' }), send: async (_s, text) => { sent.push(text); return { status: 'delivered', detail: 'typed' } }, now: () => now, setTimer: (fn) => { timers.push(fn); return fn }, clearTimer: () => {}, wakeDigest: () => '[my lanes] 1 open' })
    const lane = r.store.get('472/prune')!
    const fire = async () => { while (timers.length) timers.shift()!(); await new Promise((res) => setTimeout(res, 0)) }
    bus.emit(lane, 'passed'); await fire()
    bus.emit(lane, 'staged'); await fire()
    now += WAKE_DIGEST_EVERY_MS + 1
    bus.emit(lane, 'shipped'); await fire()
    expect(sent.map((t) => t.includes('[my lanes]'))).toEqual([true, false, true])
  })
})

describe('482 item 6: docs and skill on delivery', () => {
  it('validation: paths or "none — why"; skill created/updated <path> or "none — why"; a missing docs line is noted', async () => {
    expect(deliveryLines({ docs: 'src/main/services/lanes/CLAUDE.md, STATUS.md' })).toMatchObject({ ok: true, docs: 'src/main/services/lanes/CLAUDE.md, STATUS.md' })
    expect(deliveryLines({ docs: 'docs: none — a test-only change' })).toMatchObject({ ok: true, docs: 'none — a test-only change' })
    expect(deliveryLines({ docs: 'none' })).toMatchObject({ ok: false })
    expect(deliveryLines({ docs: 'updated stuff' })).toMatchObject({ ok: false })
    expect(deliveryLines({ skill: 'created ~/.claude/skills/lane-ship/SKILL.md' })).toMatchObject({ ok: true })
    expect(deliveryLines({ skill: 'maybe later' })).toMatchObject({ ok: false })
    const r = rig()
    r.put('d/1')
    expect(await r.svc.deliver('d/1', { branch: 'hw/w', report: '/R.md', docs: 'none' }, 'o-d/1')).toMatchObject({ ok: false, code: 'bad-input' })
    const noDocs = await r.svc.deliver('d/1', { branch: 'hw/w', report: '/R.md' }, 'o-d/1')
    expect(noDocs).toMatchObject({ ok: true, note: expect.stringMatching(/^docs: not stated/) })
  })

  it('the reviewer is shown the docs and skill lines (or that docs were not stated)', () => {
    const r = rig()
    const l = r.put('d/2', { state: 'reviewing', gateResult: { ok: true, summary: 'merges clean', at: NOW, durationMs: 1 }, artifacts: { patch: null, sha: B.head, report: '/R.md', review: null, branch: B, docs: 'src/main/services/lanes/CLAUDE.md', skill: 'none — nothing polished' } })
    expect(briefFor(l, { kind: 'brief-reviewer-delivered' })!.text).toContain('Docs: src/main/services/lanes/CLAUDE.md. Skill: none — nothing polished.')
    const bare = { ...l, artifacts: { ...l.artifacts, docs: null, skill: null } }
    expect(briefFor(bare, { kind: 'brief-reviewer-delivered' })!.text).toContain('Docs: NOT STATED')
  })
})

describe('482 item 4: an automatic lane records its task brief', () => {
  it('createAuto({ taskBrief }) makes it the lane brief, so the brief at start carries the task', async () => {
    const r = rig()
    const res = await r.svc.createAuto({ id: 'auto/482-x', title: '482', owner: 'o-w', lead: 'pm', base: '/repo', brief: '/ud/lanes/auto/482-x.md', taskBrief: '/main/tmp/482/BRIEF.md' })
    expect(res).toMatchObject({ ok: true, lane: { brief: '/main/tmp/482/BRIEF.md', taskBrief: '/main/tmp/482/BRIEF.md', auto: true } })
    const plain = await r.svc.createAuto({ id: 'auto/482-y', title: '482', owner: 'o-v', lead: 'pm', base: '/repo', brief: '/ud/lanes/auto/482-y.md' })
    expect(plain).toMatchObject({ ok: true, lane: { brief: '/ud/lanes/auto/482-y.md' } })
    if (plain.ok) expect(plain.lane.taskBrief).toBeUndefined()
  })
})

describe('482 rulings (Lena T., 24 Oct)', () => {
  // 694 5a r4: ruling 1 (copy uncommitted tmp/ evidence, then close on ship) went with the ship tick.

  it('ruling 2: with requireDocs (the live app) a delivery without docs is refused, naming the field', async () => {
    const r = rig({ requireDocs: true })
    r.put('d/3')
    expect(await r.svc.deliver('d/3', { branch: 'hw/w', report: '/R.md' }, 'o-d/3')).toMatchObject({ ok: false, code: 'docs-required', error: expect.stringMatching(/^docs: required\. Pass docs: '<the doc paths you updated>'.* or docs: 'none — why'; nothing was delivered\.$/) })
    expect(r.store.get('d/3')!.state).toBe('assigned')
    expect(await r.svc.deliver('d/3', { branch: 'hw/w', report: '/R.md', docs: 'none — config only' }, 'o-d/3')).toMatchObject({ ok: true })
  })

  it('ruling 3: the SessionStart digest and the lane message share one 30 min limit (wakeDigestNow)', () => {
    let now = NOW
    const bus = new LeadBus({ leadPane: () => null, send: async () => ({ status: 'delivered', detail: '' }), now: () => now, setTimer: () => 0, clearTimer: () => {}, wakeDigest: (id) => (id === 'pm' ? '[my lanes] 2 open' : null) })
    expect(bus.wakeDigestNow('pm')).toBe('[my lanes] 2 open')
    expect(bus.wakeDigestNow('pm')).toBeNull()
    expect(bus.wakeDigestNow('worker')).toBeNull()
    now += WAKE_DIGEST_EVERY_MS
    expect(bus.wakeDigestNow('pm')).toBe('[my lanes] 2 open')
  })
})
