import { describe, it, expect, beforeEach } from 'vitest'
import { buildStatusBoard } from './board'
import { briefFor, isPointerOnly } from './events'
import { newLane, transition } from './machine'
import { approxTokens, pointerProblem, type LaneRecord } from './schema'
import { LaneService, type LanePaneInfo, type LaneServicePorts } from './service'
import { detectStall } from './stall'
import { MemoryLaneStore, parseLaneRecord } from './store'

const NOW = 1_800_000_000_000
const MIN = 60_000
const SHA = 'a'.repeat(64)

function lane(over: Partial<LaneRecord> = {}): LaneRecord {
  const r = newLane({
    id: '153/lanes-v1', title: 'Lanes v1', project: 'hw', release: 153,
    owner: { paneId: 'p-owner', sessionId: 's-owner', name: 'Nils Y.' },
    reviewer: { paneId: 'p-rev', sessionId: 's-rev', name: 'Priya Z.' },
    integrator: { paneId: 'p-int', sessionId: 's-int', name: 'Sam' },
    base: '/private/tmp/hormesis-founder-152-x', baseSha: 'b'.repeat(64), brief: 'tmp/next153/lanes-v1/BRIEF.md',
    gate: 'npx tsc --noEmit', maxRounds: 3,
  }, NOW)
  return { ...r, ...over }
}

// ── state machine ─────────────────────────────────────────────────────────

describe('lane state machine', () => {
  const deliver = (r: LaneRecord, at = NOW) => transition(r, { type: 'deliver', by: 'p-owner', patch: '/p.patch', sha: SHA, report: '/R.md' }, at)
  const gate = (r: LaneRecord, ok: boolean, at = NOW) => transition(r, { type: 'gate', ok, summary: ok ? 'all green' : 'tsc: 3 errors\nmore', durationMs: 90_000 }, at)
  const review = (r: LaneRecord, verdict: 'PASS' | 'FAIL', by = 'p-rev', at = NOW) => transition(r, { type: 'review', by, verdict, reviewPath: '/REVIEW.md', required: verdict === 'FAIL' ? ['fix the toast'] : undefined }, at)
  const ok = (t: ReturnType<typeof transition>) => { if (!t.ok) throw new Error(t.error); return t }

  it('happy path: assigned → working → delivered → (gate) reviewing → passed → staged → shipped, with the plan\'s effects', () => {
    let r = lane()
    let t = ok(transition(r, { type: 'start', by: 'p-owner' }, NOW)); r = t.record; expect(r.state).toBe('working')
    t = ok(deliver(r)); r = t.record
    expect(r.state).toBe('delivered'); expect(t.effects).toEqual([{ kind: 'run-gate' }]); expect(r.artifacts).toMatchObject({ patch: '/p.patch', sha: SHA, report: '/R.md', review: null })
    t = ok(gate(r, true)); r = t.record
    expect(r.state).toBe('reviewing'); expect(r.gateResult).toMatchObject({ ok: true }); expect(t.effects).toEqual([{ kind: 'brief-reviewer-delivered' }])
    t = ok(review(r, 'PASS')); r = t.record
    expect(r.state).toBe('passed'); expect(t.effects).toEqual([{ kind: 'brief-integrator-passed' }]); expect(r.artifacts.review).toBe('/REVIEW.md')
    t = ok(transition(r, { type: 'stage', by: 'p-int' }, NOW)); r = t.record; expect(r.state).toBe('staged')
    t = ok(transition(r, { type: 'ship', by: 'p-int' }, NOW)); r = t.record; expect(r.state).toBe('shipped')
    expect(r.events.map((e) => e.kind)).toEqual(['created', 'assigned', 'working', 'delivered', 'gate-passed', 'reviewing', 'passed', 'staged', 'shipped'])
  })

  it('a lane without a gate briefs the reviewer straight from delivered, and PASS unlocks on its own', () => {
    let r = lane({ gate: '' })
    let t = ok(deliver(r)); r = t.record
    expect(t.effects).toEqual([{ kind: 'brief-reviewer-delivered' }])
    t = ok(review(r, 'PASS')); expect(t.record.state).toBe('passed')
  })

  it('only the reviewer pane can close a review; a human cannot either', () => {
    let r = ok(gate(ok(deliver(lane())).record, true)).record
    expect(review(r, 'PASS', 'p-owner')).toMatchObject({ ok: false, code: 'not-reviewer' })
    expect(review(r, 'PASS', '')).toMatchObject({ ok: false, code: 'not-reviewer' })
    expect(review(r, 'FAIL', 'p-int')).toMatchObject({ ok: false, code: 'not-reviewer' })
    r = ok(review(r, 'PASS')).record
    expect(r.state).toBe('passed')
  })

  it('a PASS verdict on a red gate is recorded as failed with the reason "gate"; on a pending gate it is refused', () => {
    const delivered = ok(deliver(lane())).record
    expect(review(delivered, 'PASS')).toMatchObject({ ok: false, code: 'gate-pending' })
    const red = ok(gate(delivered, false)).record
    const t = ok(review(red, 'PASS'))
    expect(t.record.state).toBe('failed')
    expect(t.record.required).toEqual(['gate: tsc: 3 errors'])
    expect(t.effects).toEqual([{ kind: 'brief-owner-failed' }])
  })

  it('FAIL rounds: round increments on the next deliver; round > maxRounds → escalated with the escalate effect', () => {
    let r = lane({ maxRounds: 2 })
    r = ok(gate(ok(deliver(r)).record, true)).record
    let t = ok(review(r, 'FAIL')); r = t.record
    expect(r).toMatchObject({ state: 'failed', round: 1, required: ['fix the toast'] })
    expect(t.effects).toEqual([{ kind: 'brief-owner-failed' }])
    t = ok(deliver(r)); r = t.record
    expect(r).toMatchObject({ state: 'delivered', round: 2 }); expect(r.artifacts.review).toBeNull(); expect(r.required).toEqual([])
    r = ok(gate(r, true)).record
    t = ok(review(r, 'FAIL')); r = t.record
    expect(r.state).toBe('escalated')
    expect(t.effects).toEqual([{ kind: 'brief-owner-failed' }, { kind: 'escalate' }])
    expect(deliver(r)).toMatchObject({ ok: false, code: 'illegal-transition' })
  })

  it('illegal transitions are refused: deliver while a review is open, review with no review open, stage before pass, ship before stage, start from delivered', () => {
    const delivered = ok(deliver(lane())).record
    expect(deliver(delivered)).toMatchObject({ ok: false, code: 'illegal-transition' })
    expect(review(lane(), 'PASS')).toMatchObject({ ok: false, code: 'illegal-transition' })
    expect(transition(lane(), { type: 'stage', by: 'p-int' }, NOW)).toMatchObject({ ok: false, code: 'illegal-transition' })
    expect(transition(lane(), { type: 'ship', by: 'p-int' }, NOW)).toMatchObject({ ok: false, code: 'illegal-transition' })
    expect(transition(delivered, { type: 'start', by: 'p-owner' }, NOW)).toMatchObject({ ok: false, code: 'illegal-transition' })
    const passed = ok(review(ok(gate(delivered, true)).record, 'PASS')).record
    expect(transition(passed, { type: 'stage', by: 'p-owner' }, NOW)).toMatchObject({ ok: false, code: 'not-integrator' })
    expect(ok(transition(passed, { type: 'stage', by: 'human', human: true }, NOW)).record.state).toBe('staged')
    expect(transition(ok(transition(passed, { type: 'stage', by: 'p-int' }, NOW)).record, { type: 'drop', by: 'x' }, NOW).ok).toBe(true)
    expect(transition({ ...passed, state: 'shipped' }, { type: 'drop', by: 'x' }, NOW)).toMatchObject({ ok: false })
  })

  it('a gate result arriving in the wrong state is ignored; stall flags clear on the next transition', () => {
    expect(gate(lane(), true)).toMatchObject({ ok: false })
    let r = ok(deliver(lane())).record
    r = ok(transition(r, { type: 'stall', reason: 'delivered 12 min ago' }, NOW)).record
    expect(r.stalled).toBe('delivered 12 min ago')
    expect(r.events.at(-1)).toMatchObject({ kind: 'stalled' })
    r = ok(gate(r, true)).record
    expect(r.stalled).toBeNull()
  })
})

// ── briefs ────────────────────────────────────────────────────────────────

describe('event → brief table', () => {
  const HW = '/Users/alexmorgan/Work/HormesisWorkspace/tmp/next153/lanes-v1'
  const real = (): LaneRecord => ({ ...lane({ id: '152/scratch-hygiene-r2#round-2', base: '/private/tmp/hormesis-founder-152-alXaS9IV' }),
    brief: `${HW}/BRIEF.md#2-mcp-and-http-one-implementation`,
    artifacts: { patch: `${HW}/lanes-v1-s1.patch`, sha: '3ce9781a5f9c3f0f542b2b4aa6bf95b40e9a890058d833a52736cbc6145394e5', report: `${HW}/REPORT.md#slice-1-lanes-v1-s1`, review: `${HW}/REVIEW-s1.md#required-fix` } })
  const delivered = () => ({ ...real(), state: 'reviewing' as const, gateResult: { ok: false, summary: 'src/renderer/views/home/Inspector.tsx(12,3): error TS2322: Type string is not assignable to number\nsecond line', at: NOW, durationMs: 123_000, clone: '/private/tmp/hw-lane-gate-152__scratch-hygiene-r2__round-2-101530' } })
  const failed = () => ({ ...delivered(), state: 'failed' as const, required: ['Undo toast must leave after 5 s (§9.3), paused on hover', 'Find Esc restores camera + selection (§8.5)', 'no PTY writes from the panel — Approve only via judge.decide', 'group rows keep name + counts at the reference width'] })

  it('every brief with long real paths and a full sha is delivered — degraded to fit, never dropped', () => {
    const cases = [
      [real(), { kind: 'brief-reviewer-assigned' }],
      [delivered(), { kind: 'brief-reviewer-delivered' }],
      [failed(), { kind: 'brief-owner-failed' }],
      [{ ...failed(), state: 'escalated' as const }, { kind: 'brief-owner-failed' }],
      [{ ...delivered(), state: 'passed' as const, artifacts: failed().artifacts }, { kind: 'brief-integrator-passed' }],
    ] as const
    for (const [r, e] of cases) {
      const b = briefFor(r as LaneRecord, e as never)
      expect(b, e.kind).not.toBeNull()
      expect(b!.overBudget, `${e.kind}: ${b!.tokens} tokens at level ${b!.degraded} (budget ${b!.budgetTokens})`).toBe(false)
      expect(approxTokens(b!.text)).toBeLessThanOrEqual(400)
      expect(isPointerOnly(b!.text)).toBe(true)
      expect(b!.text).not.toMatch(/second line/)
      expect(b!.text).toContain(r.id)
      // the pointer each recipient needs: the brief (assigned), the patch (delivered / passed), the review (failed)
      expect(b!.text).toContain(e.kind === 'brief-reviewer-assigned' ? r.brief : e.kind === 'brief-owner-failed' ? r.artifacts.review! : r.artifacts.patch!)
    }
    // the passed brief carries the sha even when degraded (short form) and always the stage verb
    const passed = briefFor({ ...delivered(), state: 'passed' } as LaneRecord, { kind: 'brief-integrator-passed' })!
    expect(passed.text).toMatch(/3ce9781a/)
    expect(passed.text).toMatch(/workspace\.lanes\.stage/)
    expect(briefFor(lane(), { kind: 'run-gate' })).toBeNull()
  })

  it('the full templates are used when they fit; a short lane keeps the full 64-char sha for the integrator', () => {
    const short = { ...lane({ id: '153/x' }), state: 'passed' as const, artifacts: { patch: '/p.patch', sha: SHA, report: '/R.md', review: '/REV.md' } }
    const b = briefFor(short as LaneRecord, { kind: 'brief-integrator-passed' })!
    expect(b.degraded).toBe(0)
    expect(b.text).toContain(SHA)
    const d = briefFor({ ...lane(), state: 'reviewing', artifacts: { patch: '/p.patch', sha: SHA, report: '/R.md', review: null }, gateResult: { ok: false, summary: 'tsc: 3 errors\nmore', at: NOW, durationMs: 123_000, clone: '/private/tmp/hw-lane-gate-x' } } as LaneRecord, { kind: 'brief-reviewer-delivered' })!
    expect(d.degraded).toBe(0)
    expect(d.text).toMatch(/Gate: RED \(123s\).*tsc: 3 errors.*clone kept at/)
    expect(briefFor(failed() as LaneRecord, { kind: 'brief-owner-failed' })!.text).toMatch(/Required:\n- Undo toast/)
    expect(briefFor({ ...failed(), state: 'escalated' } as LaneRecord, { kind: 'brief-owner-failed' })!.text).toMatch(/[Ee]scalated to the human/)
  })

  it('a brief that cannot fit even fully degraded is still returned, flagged overBudget', () => {
    const huge = { ...real(), id: 'x'.repeat(80), state: 'passed' as const, artifacts: { ...real().artifacts, patch: `/${'p'.repeat(300)}.patch`, review: `/${'r'.repeat(300)}.md` } }
    const b = briefFor(huge as LaneRecord, { kind: 'brief-integrator-passed' })!
    expect(b).not.toBeNull()
    expect(b.overBudget).toBe(true)
    expect(b.degraded).toBe(2)
    expect(b.text).toContain(huge.artifacts.patch)
  })

  it('pointer rules refuse pasted diffs and long content', () => {
    expect(pointerProblem('brief', 'tmp/x/BRIEF.md#3', { required: true })).toBeNull()
    expect(pointerProblem('brief', '', { required: true })).toMatch(/required/)
    expect(pointerProblem('brief', 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@')).toMatch(/pasted diff/)
    expect(pointerProblem('brief', 'x'.repeat(2_001))).toMatch(/over 2000 chars/)
    expect(pointerProblem('brief', 'a\nb\nc\nd\ne\nf\ng\nh')).toMatch(/multi-line/)
  })
})

// ── stall ─────────────────────────────────────────────────────────────────

describe('stall detector', () => {
  it('delivered > 10 min, reviewing > 45 min, working > 2 h with no owner output; nothing else', () => {
    const at = (state: LaneRecord['state']) => ({ ...lane(), state, stateSince: NOW })
    expect(detectStall(at('delivered'), NOW + 9 * MIN, null)).toBeNull()
    expect(detectStall(at('delivered'), NOW + 11 * MIN, null)).toMatch(/delivered 11 min ago.*gate still running/)
    expect(detectStall({ ...at('delivered'), gate: '' }, NOW + 11 * MIN, null)).toMatch(/not reviewing yet$/)
    expect(detectStall(at('reviewing'), NOW + 44 * MIN, null)).toBeNull()
    expect(detectStall(at('reviewing'), NOW + 46 * MIN, null)).toMatch(/reviewing for 46 min/)
    expect(detectStall(at('working'), NOW + 121 * MIN, null)).toMatch(/no owner output/)
    expect(detectStall(at('working'), NOW + 121 * MIN, NOW + 60 * MIN)).toBeNull()
    expect(detectStall(at('working'), NOW + 121 * MIN, NOW - MIN)).toMatch(/no owner output/)
    for (const s of ['assigned', 'passed', 'failed', 'staged', 'shipped', 'escalated', 'dropped'] as const) expect(detectStall(at(s), NOW + 999 * MIN, null), s).toBeNull()
    expect(detectStall(at('delivered'), NOW + 3 * MIN, null, { deliveredMs: 2 * MIN, reviewingMs: 1, workingMs: 1 })).toMatch(/delivered 3 min/)
  })
})

// ── store ─────────────────────────────────────────────────────────────────

describe('lane record parsing', () => {
  it('round-trips and rejects junk', () => {
    const r = lane()
    expect(parseLaneRecord(JSON.stringify(r))).toEqual(r)
    expect(parseLaneRecord('{')).toBeNull()
    expect(parseLaneRecord(JSON.stringify({ id: 'x', state: 'flying' }))).toBeNull()
    const sparse = parseLaneRecord(JSON.stringify({ id: 'x', state: 'assigned', owner: r.owner, reviewer: r.reviewer, base: '/b' }))!
    expect(sparse).toMatchObject({ round: 1, maxRounds: 2, tier: 1, artifacts: { patch: null }, gate: '', events: [], required: [] })
  })
})

// ── service end to end with fake ports ────────────────────────────────────

interface Bus {
  briefs: Array<{ to: string; kind: string; text: string; laneId: string }>
  panes: Map<string, LanePaneInfo>
  gate: (r: LaneRecord) => Promise<{ ok: boolean; summary: string; durationMs: number; clone?: string }>
  files: Map<string, string> // path → sha
  escalations: string[]
  inbox: string[]
  clock: { now: number }
  ports: LaneServicePorts
}

function bus(): Bus {
  const b: Bus = {
    briefs: [], panes: new Map(), gate: async () => ({ ok: true, summary: 'green', durationMs: 60_000 }),
    files: new Map([['/p1.patch', SHA], ['/p2.patch', 'c'.repeat(64)], ['/R.md', 'x'], ['/REVIEW.md', 'x'], ['/BRIEF.md', 'x'], ['/base', 'x']]),
    escalations: [], inbox: [], clock: { now: NOW }, ports: null as unknown as LaneServicePorts,
  }
  for (const [id, name] of [['p-owner', 'Nils Y.'], ['p-rev', 'Priya Z.'], ['p-int', 'Sam']]) b.panes.set(id, { paneId: id, sessionId: `s-${id}`, name, projectId: 'hw', lastOutputAt: null })
  b.ports = {
    store: new MemoryLaneStore(),
    pane: (id) => b.panes.get(id) ?? null,
    brief: async (target, text, kind, laneId) => { b.briefs.push({ to: target.paneId, kind, text, laneId }); return { status: 'delivered', detail: 'transcript' } },
    runGate: (r) => b.gate(r),
    sha256: async (p) => b.files.get(p) ?? null,
    fileExists: (p) => b.files.has(p),
    escalate: (_r, title) => { b.escalations.push(title) },
    inbox: (line) => { b.inbox.push(line) },
    now: () => b.clock.now,
    stall: { deliveredMs: 10 * MIN, reviewingMs: 45 * MIN, workingMs: 120 * MIN },
    log: { info: () => {}, warn: () => {} },
  }
  return b
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('LaneService end to end', () => {
  let b: Bus
  let svc: LaneService
  const create = (maxRounds?: number) => svc.create({ id: '153/lanes-v1', title: 'Lanes v1', maxRounds, release: 153, owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: '/base', baseSha: 'b'.repeat(64), brief: '/BRIEF.md#3', gate: 'npx tsc --noEmit' }, 'p-lead')
  beforeEach(() => { b = bus(); svc = new LaneService(b.ports) })

  it('600 stores token measurements without changing workflow or activity age', async () => {
    await create()
    const before = svc.list()[0]
    svc.recordUsage(before.id, { owner: 10, reviewer: 20 })
    const after = svc.list()[0]
    expect(after.tokens).toEqual({ owner: 10, reviewer: 20 })
    expect(after.updatedAt).toBe(before.updatedAt)
    expect(after.events).toEqual(before.events)
    svc.recordUsage(before.id, { owner: NaN, reviewer: 0 })
    expect(svc.list()[0].tokens).toEqual(after.tokens)
  })

  it('defaults to two rounds and carries explicit tiers through storage and the board', async () => {
    const c = await create()
    expect(c.ok && c.lane.maxRounds).toBe(2)
    expect(c.ok && c.lane.tier).toBe(1)
    for (const tier of [0, 1, 2, 3] as const) {
      const result = await svc.create({ id: `459/t${tier}`, title: 'Tier', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', tier }, null)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      const saved = parseLaneRecord(JSON.stringify(result.lane))!
      expect(saved.tier).toBe(tier)
      const board = buildStatusBoard({ lanes: [saved], lead: null, project: null, release: null, now: NOW })
      expect(board.rows[0].tier).toBe(tier)
    }
    expect(parseLaneRecord(JSON.stringify({ ...lane(), base: '/repo/docs', tier: undefined }))?.tier).toBe(0)
    const legacy = { ...lane(), tier: undefined, maxRounds: undefined }
    expect(parseLaneRecord(JSON.stringify(legacy))).toMatchObject({ tier: 1, maxRounds: 2 })
    expect(parseLaneRecord(JSON.stringify(lane({ maxRounds: 3 })))).toMatchObject({ maxRounds: 3 })
  })

  it('rejects invalid tiers instead of silently downgrading review', async () => {
    for (const tier of [-1, 4, 1.5, '1', null]) {
      expect(await svc.create({ id: '459/invalid', title: 'Tier', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', tier } as never, null)).toMatchObject({ ok: false, code: 'bad-input' })
    }
  })

  it('create → deliver → gate → review(FAIL) → deliver → review(PASS) → stage, briefing exactly whom the plan says, pointers only, within budget', async () => {
    const c = await create(3)
    expect(c.ok).toBe(true)
    expect(b.briefs.map((x) => [x.to, x.kind])).toEqual([['p-owner', 'next'], ['p-rev', 'assigned']]) // s3: the owner is briefed at creation

    // wrong caller / wrong sha / missing file
    expect(await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-rev')).toMatchObject({ ok: false, code: 'not-owner' })
    expect(await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: 'c'.repeat(64), report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, code: 'sha-mismatch' })
    expect(await svc.deliver('153/lanes-v1', { patch: '/missing.patch', sha: SHA, report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, code: 'bad-input' })

    const d = await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA.toUpperCase(), report: '/R.md#s1' }, 'p-owner')
    // The gate runs in the background; a fast fake gate may already have finished by the time deliver returns.
    expect(d.ok && ['delivered', 'reviewing'].includes(d.lane.state)).toBe(true)
    expect(d.ok && d.lane.events.some((e) => e.kind === 'delivered')).toBe(true)
    await flush()
    let r = svc.get('153/lanes-v1')!
    expect(r.state).toBe('reviewing'); expect(r.gateResult?.ok).toBe(true)
    expect(b.briefs.at(-1)).toMatchObject({ to: 'p-rev', kind: 'delivered' })
    expect(b.briefs.at(-1)!.text).toMatch(/Gate: GREEN/)

    // the reviewer cannot be impersonated
    expect(await svc.review('153/lanes-v1', { verdict: 'FAIL', reviewPath: '/REVIEW.md', required: ['x'] }, 'p-owner')).toMatchObject({ ok: false, code: 'not-reviewer' })
    expect(await svc.review('153/lanes-v1', { verdict: 'FAIL', reviewPath: '/REVIEW.md' }, 'p-rev')).toMatchObject({ ok: false, code: 'bad-input' })
    const f = await svc.review('153/lanes-v1', { verdict: 'fail', reviewPath: '/REVIEW.md', required: ['Undo toast 5 s', 'Find Esc restores'] }, 'p-rev')
    expect(f.ok && f.lane.state).toBe('failed')
    expect(b.briefs.at(-1)).toMatchObject({ to: 'p-owner', kind: 'failed' })
    expect(b.briefs.at(-1)!.text).toMatch(/Required:\n- Undo toast 5 s\n- Find Esc restores/)

    // round 2, red gate this time → PASS is recorded as failed(gate) and the owner is told
    b.gate = async () => ({ ok: false, summary: 'vitest: 2 failed\n…', durationMs: 30_000, clone: '/private/tmp/hw-lane-gate-x' })
    const d2 = await svc.deliver('153/lanes-v1', { patch: '/p2.patch', sha: 'c'.repeat(64), report: '/R.md#s1-r2' }, 'p-owner')
    expect(d2.ok && d2.lane.round).toBe(2)
    await flush()
    expect(b.briefs.at(-1)!.text).toMatch(/Gate: RED.*vitest: 2 failed.*clone kept/)
    const p = await svc.review('153/lanes-v1', { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-rev')
    expect(p.ok && p.lane.state).toBe('escalated')
    expect(p.ok && p.lane.required).toEqual(['gate: vitest: 2 failed'])

    await svc.repoint('153/lanes-v1', { extraRoundReason: 'Gate failure reproduced; one focused fix' }, 'p-int')
    // round 3, green: PASS → integrator briefed → stage by the integrator
    b.gate = async () => ({ ok: true, summary: 'green', durationMs: 5_000 })
    await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md#s1-r3' }, 'p-owner')
    await flush()
    const ok = await svc.review('153/lanes-v1', { verdict: 'PASS', reviewPath: '/REVIEW.md' }, 'p-rev')
    expect(ok.ok && ok.lane.state).toBe('passed')
    expect(b.briefs.at(-1)).toMatchObject({ to: 'p-int', kind: 'passed' })
    expect(await svc.stage('153/lanes-v1', 'p-owner')).toMatchObject({ ok: false, code: 'not-integrator' })
    const s = await svc.stage('153/lanes-v1', 'p-int')
    expect(s.ok && s.lane.state).toBe('staged')

    // every brief: ≤ 400 tokens, pointers only, to the right pane
    for (const x of b.briefs) { expect(approxTokens(x.text)).toBeLessThanOrEqual(400); expect(isPointerOnly(x.text)).toBe(true); expect(x.laneId).toBe('153/lanes-v1') }
    expect(b.briefs.map((x) => `${x.kind}→${x.to}`)).toEqual(['next→p-owner', 'assigned→p-rev', 'delivered→p-rev', 'failed→p-owner', 'delivered→p-rev', 'failed→p-owner', 'next→p-owner', 'delivered→p-rev', 'passed→p-int'])
    expect(b.escalations).toHaveLength(1)
    r = svc.get('153/lanes-v1')!
    expect(r.events.filter((e) => e.kind === 'briefed')).toHaveLength(9)
  })

  it('a passed brief with real paths and a 64-char sha is delivered to the integrator (never skipped)', async () => {
    const HW = '/Users/alexmorgan/Work/HormesisWorkspace/tmp/next153/lanes-v1'
    for (const [path, sha] of [[`${HW}/lanes-v1-s1.patch`, '3ce9781a5f9c3f0f542b2b4aa6bf95b40e9a890058d833a52736cbc6145394e5'], [`${HW}/REPORT.md`, 'x'], [`${HW}/REVIEW-s1.md`, 'x'], [`${HW}/BRIEF.md`, 'x']]) b.files.set(path, sha)
    await svc.create({ id: '153/lanes-v1-s1-realistic-path-case', title: 'Lanes v1 s1', release: 153, owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: '/base', brief: `${HW}/BRIEF.md#2-mcp-and-http`, gate: '' }, 'p-lead')
    await svc.deliver('153/lanes-v1-s1-realistic-path-case', { patch: `${HW}/lanes-v1-s1.patch`, sha: '3ce9781a5f9c3f0f542b2b4aa6bf95b40e9a890058d833a52736cbc6145394e5', report: `${HW}/REPORT.md#slice-1` }, 'p-owner')
    const p = await svc.review('153/lanes-v1-s1-realistic-path-case', { verdict: 'PASS', reviewPath: `${HW}/REVIEW-s1.md#round-1` }, 'p-rev')
    expect(p.ok && p.lane.state).toBe('passed')
    const passed = b.briefs.at(-1)!
    expect(passed).toMatchObject({ to: 'p-int', kind: 'passed' })
    expect(passed.text).toMatch(/3ce9781a/)
    expect(approxTokens(passed.text)).toBeLessThanOrEqual(100)
    const events = svc.get('153/lanes-v1-s1-realistic-path-case')!.events
    expect(events.some((e) => /skipped/.test(e.detail ?? ''))).toBe(false)
    expect(events.filter((e) => e.kind === 'briefed').at(-1)!.detail).toMatch(/passed brief → integrator Sam: delivered/)
  })

  it('an over-budget brief is sent anyway, flagged on the event and reported to the inbox', async () => {
    b.files.set('/BRIEF.md', 'x')
    const id = 'x'.repeat(80)
    await svc.create({ id, title: 'x', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: '/base', brief: '/BRIEF.md', gate: '' }, null)
    b.files.set(`/${'p'.repeat(300)}.patch`, SHA); b.files.set(`/${'r'.repeat(300)}.md`, 'x')
    await svc.deliver(id, { patch: `/${'p'.repeat(300)}.patch`, sha: SHA, report: `/${'r'.repeat(300)}.md` }, 'p-owner')
    await svc.review(id, { verdict: 'PASS', reviewPath: `/${'r'.repeat(300)}.md` }, 'p-rev')
    expect(b.briefs.at(-1)).toMatchObject({ to: 'p-int', kind: 'passed' })
    expect(svc.get(id)!.events.filter((e) => e.kind === 'briefed').at(-1)!.detail).toMatch(/OVER BUDGET/)
    expect(b.inbox.some((l) => /passed brief is over budget/.test(l))).toBe(true)
  })

  it('round > maxRounds escalates through the port and the owner is told not to deliver again', async () => {
    await svc.create({ id: '153/x', title: 'x', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: '', maxRounds: 1 }, null)
    await svc.deliver('153/x', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    const f = await svc.review('153/x', { verdict: 'FAIL', reviewPath: '/REVIEW.md', required: ['x'] }, 'p-rev')
    expect(f.ok && f.lane.state).toBe('escalated')
    expect(b.escalations).toEqual(['Lane 153/x failed 1 rounds'])
    expect(b.briefs.at(-1)!.text).toMatch(/escalated to the human/)
    expect(await svc.deliver('153/x', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, code: 'illegal-transition' })
  })

  it('create validation: pointers, existing files, distinct panes, unknown panes', async () => {
    const base = { id: '153/v', title: 'v', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: '' }
    expect(await svc.create({ ...base, id: 'bad id!' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.create({ ...base, brief: '/nope.md' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.create({ ...base, brief: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.create({ ...base, reviewer: 'p-owner' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.create({ ...base, reviewer: 'p-ghost' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(await svc.create({ ...base, base: '/gone' }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect((await svc.create(base, null)).ok).toBe(true)
    expect(await svc.create(base, null)).toMatchObject({ ok: false, code: 'exists' })
  })

  it('a gate that cannot run (clone/apply failure) is a red gate, not a hang', async () => {
    b.gate = async () => { throw new Error('patch does not apply on the clone') }
    await create()
    await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    await flush()
    const r = svc.get('153/lanes-v1')!
    expect(r.state).toBe('reviewing')
    expect(r.gateResult).toMatchObject({ ok: false, summary: 'gate could not run: patch does not apply on the clone' })
    expect(b.briefs.at(-1)!.text).toMatch(/Gate: RED.*patch does not apply/)
  })

  it('context caps: briefs over 2 k chars are refused at create and deliver (pointers only)', async () => {
    const base = { id: '153/v', title: 'v', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: '' }
    expect(await svc.create({ ...base, brief: `/BRIEF.md#${'x'.repeat(2_001)}` }, null)).toMatchObject({ ok: false, code: 'bad-input', error: expect.stringMatching(/over 2000 chars/) })
    await create()
    expect(await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: `/R.md#${'y'.repeat(2_001)}` }, 'p-owner')).toMatchObject({ ok: false, code: 'bad-input', error: expect.stringMatching(/report: over 2000 chars/) })
  })

  it('capacity tight (PLAN-CAPACITY-ALERTS): no new lane starts for an owner on a held account; running lanes go on', async () => {
    const held = new LaneService({ ...b.ports, capacityHold: (owner) => owner === 'p-owner' ? 'Default Claude is tight: 120 % projected; running lanes finish, no new lane starts on it' : null })
    const base = { id: '153/v', title: 'v', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: '' }
    expect(await held.create(base, null)).toMatchObject({ ok: false, code: 'capacity-hold', error: expect.stringMatching(/^capacity: Default Claude is tight/) })
    expect((await held.create({ ...base, owner: 'p-rev', reviewer: 'p-owner' }, null)).ok).toBe(true)
  })

  it('525 r1 recheck R3b: the capacity check comes last (it may reserve room), and a store that throws gives it back', async () => {
    const asked: string[] = [], released: string[] = []
    const ports = { ...b.ports, capacityHold: (owner: string) => { asked.push(owner); return null }, capacityRelease: (owner: string) => { released.push(owner) } }
    const svc525 = new LaneService(ports)
    const base = { id: '153/v', title: 'v', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: '' }
    for (const bad of [{ title: '' }, { brief: '' }, { reviewer: 'p-owner' }, { reviewer: 'p-gone' }]) expect(await svc525.create({ ...base, ...bad }, null)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(asked).toEqual([])
    const put = ports.store.put.bind(ports.store)
    ports.store.put = () => { throw new Error('disk full') }
    await expect(svc525.create(base, null)).rejects.toThrow('disk full')
    expect([asked, released]).toEqual([['p-owner'], ['p-owner']])
    ports.store.put = put
    expect((await svc525.create(base, null)).ok).toBe(true)
    expect([asked.length, released.length]).toEqual([2, 1])
  })

  it('context caps: a rotated agent\'s successor takes its open lanes (owner and reviewer), same name, new pane', async () => {
    await create()
    b.panes.set('p-owner-2', { paneId: 'p-owner-2', sessionId: 's-owner-2', name: 'Owner', projectId: null, lastOutputAt: null })
    expect(svc.rebindParty('p-owner', { paneId: 'p-owner-2', sessionId: 's-owner-2', name: 'Owner' })).toEqual(['153/lanes-v1'])
    const r = svc.get('153/lanes-v1')!
    expect(r.owner).toMatchObject({ paneId: 'p-owner-2', sessionId: 's-owner-2', name: 'Owner' })
    expect(r.reviewer.paneId).toBe('p-rev')
    // Only the successor can now deliver; the old pane id is refused.
    expect(await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')).toMatchObject({ ok: false, code: 'not-owner' })
    expect((await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner-2')).ok).toBe(true)
    expect(svc.rebindParty('p-nobody', { paneId: 'x', sessionId: null, name: 'x' })).toEqual([])
  })

  it('a gone pane gets no brief and the inbox hears about it; cached session ids follow the pane', async () => {
    await create()
    b.panes.delete('p-rev')
    await svc.deliver('153/lanes-v1', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    await flush()
    expect(b.briefs.map((x) => x.kind)).toEqual(['next', 'assigned'])
    expect(svc.get('153/lanes-v1')!.state).toBe('reviewing')
    expect(svc.get('153/lanes-v1')!.events.some(e => e.detail?.includes('reviewer pane is gone'))).toBe(true)
    b.panes.set('p-owner', { ...b.panes.get('p-owner')!, sessionId: 's-owner-after-restart' })
    expect(svc.get('153/lanes-v1')!.owner.sessionId).toBe('s-owner-after-restart')
  })

  it('stall detector: flags with one inbox line, clears on the next transition, honours injected thresholds', async () => {
    await svc.create({ id: '153/s', title: 's', owner: 'p-owner', reviewer: 'p-rev', base: '/base', brief: '/BRIEF.md', gate: 'x' }, null)
    b.gate = () => new Promise(() => {}) // a gate that never finishes
    await svc.deliver('153/s', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    b.clock.now = NOW + 9 * MIN
    expect(svc.tick()).toEqual([])
    b.clock.now = NOW + 11 * MIN
    expect(svc.tick()).toEqual([{ id: '153/s', stalled: expect.stringMatching(/delivered 11 min ago.*gate still running/) }])
    expect(b.inbox).toEqual([expect.stringMatching(/lane 153\/s stalled: delivered 11 min ago/)])
    expect(svc.tick()).toEqual([]) // same reason: no second line
    expect(b.inbox).toHaveLength(1)
    await svc.gateDone('153/s', { ok: true, summary: 'green', durationMs: 1 })
    expect(svc.get('153/s')!.stalled).toBeNull()
    b.clock.now = NOW + 60 * MIN
    expect(svc.tick()).toEqual([{ id: '153/s', stalled: expect.stringMatching(/reviewing for 49 min/) }])
  })
})

describe('patch does not apply → rebase, no review round (PLAN-TRAIN-LEAD s1)', () => {
  const APPLY = 'patch does not apply on hormesis-founder-155-x: error: src/a.ts: patch does not apply'
  const ok = (t: ReturnType<typeof transition>) => { if (!t.ok) throw new Error(t.error); return t }
  const deliver = (r: LaneRecord) => ok(transition(r, { type: 'deliver', by: 'p-owner', patch: '/p.patch', sha: SHA, report: '/R.md' }, NOW)).record

  it('machine: failed with a rebase line and the owner rebase brief; the next delivery keeps the round; two in a row are flagged for the lead; a review clears it', () => {
    let r = deliver(lane({ round: 2 }))
    let t = ok(transition(r, { type: 'gate', ok: false, summary: `${APPLY}\nmore`, durationMs: 1_000 }, NOW))
    expect(t.to).toBe('failed'); expect(t.effects).toEqual([{ kind: 'brief-owner-rebase' }])
    expect(t.record.rebase).toMatchObject({ count: 1, base: '/private/tmp/hormesis-founder-152-x', round: 2 })
    expect(t.record.required).toEqual([`rebase: ${APPLY}`])
    r = deliver(t.record)
    expect(r.round).toBe(2)
    t = ok(transition(r, { type: 'gate', ok: false, summary: APPLY, durationMs: 1_000 }, NOW))
    expect(t.record.rebase?.count).toBe(2)
    expect(t.record.required[0]).toContain("2 in a row: lead, check the lane's base")
    expect(ok(transition(t.record, { type: 'start', by: 'p-owner' }, NOW)).record.round).toBe(2)
    r = deliver(t.record)
    t = ok(transition(r, { type: 'gate', ok: true, summary: 'green', durationMs: 1_000 }, NOW))
    expect(t.to).toBe('reviewing'); expect(t.record.rebase?.count).toBe(2)
    const reviewer = briefFor(t.record, { kind: 'brief-reviewer-delivered' })!
    expect(reviewer.text).toContain('rebase of round 2')
    const closed = ok(transition(t.record, { type: 'review', by: 'p-rev', verdict: 'FAIL', reviewPath: '/REV.md', required: ['x'] }, NOW)).record
    expect(closed.rebase).toBeNull()
    expect(closed.state).toBe('escalated')
    const authorized = ok(transition(closed, { type: 'repoint', by: 'lead', extraRoundReason: 'One focused correction' }, NOW)).record
    expect(deliver(authorized).round).toBe(3)
  })

  it('an ordinary red gate is still a review matter, and a gate result outside delivered is not a rebase', () => {
    const r = deliver(lane())
    expect(ok(transition(r, { type: 'gate', ok: false, summary: 'vitest: 2 failed', durationMs: 1 }, NOW)).to).toBe('reviewing')
    const reviewing = ok(transition(r, { type: 'gate', ok: true, summary: 'green', durationMs: 1 }, NOW)).record
    expect(ok(transition(reviewing, { type: 'gate', ok: false, summary: APPLY, durationMs: 1 }, NOW)).to).toBe('reviewing')
  })

  it('the rebase brief is delivered within budget with real paths, and says no round is spent', () => {
    const long = lane({ id: '156/a-long-lane-identifier-for-rebase', base: '/private/tmp/hormesis-founder-155-YEwy8CXM-with-a-longer-suffix', gateResult: { ok: false, summary: `${APPLY}`, at: NOW, durationMs: 1 }, rebase: { count: 2, base: '/b', round: 1 } })
    const b = briefFor(long, { kind: 'brief-owner-rebase' })!
    expect(b).toMatchObject({ to: 'owner', kind: 'rebase', overBudget: false })
    expect(b.text).toMatch(/no (review )?round spent/)
    expect(isPointerOnly(b.text)).toBe(true)
  })

  it('service: the reviewer is not briefed for an apply failure; the owner is; the lead hears the failed line; nothing escalates', async () => {
    const b = bus()
    const svc = new LaneService(b.ports)
    await svc.create({ id: '156/r', title: 'R', owner: 'p-owner', reviewer: 'p-rev', integrator: 'p-int', base: '/base', brief: '/BRIEF.md', gate: 'npx tsc', maxRounds: 1 }, 'p-lead')
    b.gate = async () => ({ ok: false, summary: APPLY, durationMs: 2_000 })
    await svc.deliver('156/r', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    await flush()
    expect(svc.get('156/r')).toMatchObject({ state: 'failed', round: 1 })
    expect(b.briefs.map((x) => `${x.kind}→${x.to}`)).toEqual(['next→p-owner', 'assigned→p-rev', 'rebase→p-owner'])
    expect(b.escalations).toEqual([])
    b.gate = async () => ({ ok: true, summary: 'green', durationMs: 2_000 })
    await svc.deliver('156/r', { patch: '/p1.patch', sha: SHA, report: '/R.md' }, 'p-owner')
    await flush()
    expect(svc.get('156/r')).toMatchObject({ state: 'reviewing', round: 1 })
    expect(b.briefs.at(-1)!.text).toContain('rebase of round 1')
  })
})


describe('456 r2: open-lane revalidation without projecting the fleet', () => {
  it('detects completion, reassignment, pointer and ordering changes without reading any pane', () => {
    const b = bus(), svc = new LaneService(b.ports)
    let r = lane({ state: 'working' })
    b.ports.store.put(r)
    b.ports.pane = () => { throw new Error('revalidation must not project a pane') }
    let key = svc.openFactsKey()
    expect(svc.openFactsKey()).toBe(key)
    for (const change of [
      { owner: { ...r.owner, paneId: 'successor' } },
      { artifacts: { ...r.artifacts, report: '/new-report' } },
      { updatedAt: NOW + 1 },
      { state: 'shipped' as const },
    ]) {
      r = { ...r, ...change }; b.ports.store.put(r)
      const next = svc.openFactsKey(); expect(next).not.toBe(key); key = next
    }
    expect(svc.openFactsKey()).toBe('[]')
  })

  it('party session refreshes and closed-lane edits leave the relevant facts unchanged', () => {
    const b = bus(), svc = new LaneService(b.ports)
    const open = lane({ state: 'working' }), closed = lane({ id: 'closed', state: 'shipped' })
    b.ports.store.put(open); b.ports.store.put(closed)
    const key = svc.openFactsKey()
    svc.list({ open: true }) // refreshParties writes the new PTY session IDs to the store
    b.ports.store.put({ ...closed, updatedAt: NOW + 5000, brief: 'new closed brief' })
    expect(svc.openFactsKey()).toBe(key)
  })
})
