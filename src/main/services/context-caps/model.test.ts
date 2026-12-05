import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_CAPS, type AgentContextMetrics } from '../../../shared/context-caps'
import { capHandoffNote, evaluateCaps, proposeRotation, roleOf, rotationWhen, successorBrief, type AgentSituation } from './model'

/** Context caps (165, 191): a share of the REPORTED window, soft/hard, and the founder's rule — a breach proposes, never acts mid-work or while work is open. */
const M = 60_000, now = 1_800_000_000_000
const metrics = (over: Partial<AgentContextMetrics> = {}): AgentContextMetrics => ({ paneId: 'p1', sessionId: 's1', name: 'Norah Z.', role: 'worker', projectId: 'proj', contextPerTurn: 100_000, contextWindow: 1_000_000, contextWindowSource: 'claude-statusline', tokensPerHour: 5_000_000, freshPerHour: 50_000, outputPerHour: 20_000, turnsPerHour: 30, cacheHitShare: 0.99, lastTurnAt: now - M, ...over })
const situation = (over: Partial<AgentSituation> = {}): AgentSituation => ({ state: 'idle', lanes: [], idleSince: now - 15 * M, lastRotationAt: null, deferred: false, protectedPane: false, account: null, openWork: [], compactions: 0, compactPending: false, ...over })

describe('roleOf', () => {
  it('lead / reviewer / monitor / worker from role, group or title; never from a task', () => {
    expect(roleOf({ lead: true })).toBe('lead'); expect(roleOf({ title: 'Release Integrator' })).toBe('lead'); expect(roleOf({ group: 'Lead' })).toBe('lead')
    expect(roleOf({ role: 'Reviewer' })).toBe('reviewer'); expect(roleOf({ group: 'Testing' })).toBe('reviewer')
    expect(roleOf({ title: 'BirdBite daily monitor' })).toBe('monitor')
    expect(roleOf({ group: 'Backend', title: 'Fix the login card' })).toBe('worker')
  })
})

describe('evaluateCaps', () => {
  it('a share of the reported window, the lower share at watch+, hard = soft × 1.5 capped at 90 %, hourly budget; the numbers are in the reasons', () => {
    expect(evaluateCaps(metrics()).level).toBe('ok')
    // 165 retired a worker at 250k whatever its window; on 1M that is 25 %.
    expect(evaluateCaps(metrics({ contextPerTurn: 260_000 })).level).toBe('ok')
    expect(evaluateCaps(metrics({ contextPerTurn: 620_000 }))).toMatchObject({ level: 'soft', perTurnCap: 600_000, share: 0.6, reasons: ['context 620k/turn is 62 % of its 1.0M window (compacts at 60 % = 600k)'] })
    expect(evaluateCaps(metrics({ contextPerTurn: 620_000, role: 'lead' })).level).toBe('soft') // no role constants
    expect(evaluateCaps(metrics({ contextPerTurn: 360_000 }), DEFAULT_CONTEXT_CAPS, true)).toMatchObject({ level: 'soft', perTurnCap: 350_000, share: 0.35, reasons: [expect.stringContaining('account at watch or above')] })
    expect(evaluateCaps(metrics({ contextPerTurn: 910_000 })).level).toBe('hard')
    expect(evaluateCaps(metrics({ contextPerTurn: 530_000 }), DEFAULT_CONTEXT_CAPS, true).level).toBe('hard') // 0.35 × 1.5 = 52.5 %
    // Relative to the window the harness reports: 200k of a 258.4k Codex window is over, of a 1M window it is not.
    expect(evaluateCaps(metrics({ contextPerTurn: 200_000, contextWindow: 258_400, contextWindowSource: 'codex-rollout' })).level).toBe('soft')
    expect(evaluateCaps(metrics({ tokensPerHour: 96_000_000 }))).toMatchObject({ level: 'hard', reasons: [expect.stringMatching(/96\.0M input tokens\/h is over the hard hourly cap \(60\.0M\)/)] })
    expect(evaluateCaps(metrics({ contextPerTurn: null, tokensPerHour: null })).level).toBe('ok')
  })
  it('no reported window: no context threshold, never an estimate — only the hourly cost cap still applies', () => {
    expect(evaluateCaps(metrics({ contextPerTurn: 950_000, contextWindow: null, contextWindowSource: null }))).toMatchObject({ level: 'ok', perTurnCap: null, reasons: [] })
    expect(evaluateCaps(metrics({ contextPerTurn: 950_000, contextWindow: null, contextWindowSource: null, tokensPerHour: 50_000_000 })).level).toBe('soft')
  })
})

describe('rotationWhen (the founder\'s rule: never mid-work)', () => {
  it('working, blocked or starting → blocked-mid-work; a review in progress → blocked', () => {
    for (const state of ['working', 'blocked', 'starting']) expect(rotationWhen(situation({ state }), now).when).toBe('blocked-mid-work')
    expect(rotationWhen(situation({ lanes: [{ id: 'L1', state: 'reviewing', role: 'reviewer' }] }), now).when).toBe('blocked-mid-work')
  })
  it('an open lane as owner (assigned/working/delivered/reviewing/failed) → at-boundary; passed with nothing open → now', () => {
    for (const state of ['assigned', 'working', 'delivered', 'reviewing', 'failed']) expect(rotationWhen(situation({ lanes: [{ id: 'L1', state, role: 'owner' }] }), now)).toMatchObject({ when: 'at-boundary', why: expect.stringContaining('L1') })
    expect(rotationWhen(situation({ lanes: [{ id: 'L1', state: 'passed', role: 'owner' }] }), now).when).toBe('now')
  })
  it('open work is never idle (191): waiting on a reviewer, owing a reply, unreadable evidence → blocked; idle 11 min does not change that', () => {
    expect(rotationWhen(situation({ idleSince: now - 11 * M, openWork: [{ code: 'waiting-on-others', detail: 'Waiting on BIG LEAD' }] }), now)).toEqual({ when: 'blocked-mid-work', why: 'open work: Waiting on BIG LEAD' })
    expect(rotationWhen(situation({ idleSince: now - 60 * M, openWork: [{ code: 'unanswered-handoff', detail: 'review r1 from Priya Z. is still open' }, { code: 'open-obligation', detail: 'owes a report' }, { code: 'coordinator', detail: 'x' }] }), now).why).toBe('open work: review r1 from Priya Z. is still open; owes a report (+1)')
    expect(rotationWhen(situation({ openWork: null }), now).when).toBe('blocked-mid-work')
    expect(rotationWhen(situation({ lanes: [{ id: 'L1', state: 'passed', role: 'owner' }], openWork: [{ code: 'waiting-on-others', detail: 'Waiting on Zoe' }] }), now).when).toBe('blocked-mid-work')
  })
  it('no lane, no open work: idle ≥ 10 min → now; less → wait-idle; at the prompt but not idle → wait-idle', () => {
    expect(rotationWhen(situation({ idleSince: now - 10 * M }), now).when).toBe('now')
    expect(rotationWhen(situation({ idleSince: now - 3 * M }), now).when).toBe('wait-idle')
    expect(rotationWhen(situation({ state: 'awaiting', idleSince: null }), now).when).toBe('wait-idle')
  })
})

describe('proposeRotation', () => {
  // 236 made the A/B the default; the rotation proposals below are the `handoff` mode's, so it is set explicitly.
  const HANDOFF = { ...DEFAULT_CONTEXT_CAPS, atCap: 'handoff' as const }
  it('nothing under the caps; over: a proposal whose notice has the numbers, where to write the note, how to defer', () => {
    expect(proposeRotation(metrics(), evaluateCaps(metrics()), situation(), now)).toBeNull()
    const m = metrics({ contextPerTurn: 950_000 })
    const p = proposeRotation(m, evaluateCaps(m), situation({ state: 'working' }), now, HANDOFF)!
    expect(p).toMatchObject({ action: 'rotate', level: 'hard', when: 'blocked-mid-work', deferred: false, emergency: null, protectedPane: false, compactions: 0 })
    expect(p.notice).toMatch(/^\[context\] Norah Z\.: context 950k\/turn is 95 % of its 1\.0M window/)
    expect(p.notice).toMatch(/tmp\/handoff\/<your name>\.md/); expect(p.notice).toMatch(/workspace\.context\.defer/)
  })
  it('the action is a setting: handoff never compacts; compact compacts until compactAttempts, then rotation; an hourly-only breach is never "compacted"', () => {
    const m = metrics({ contextPerTurn: 700_000 }), v = evaluateCaps(m)
    expect(proposeRotation(m, v, situation(), now, HANDOFF)!.action).toBe('rotate')
    const compact = { ...DEFAULT_CONTEXT_CAPS, atCap: 'compact' as const }
    expect(proposeRotation(m, v, situation(), now, compact)).toMatchObject({ action: 'compact', when: 'now' })
    expect(proposeRotation(m, v, situation({ compactions: 1 }), now, compact)!.action).toBe('compact')
    expect(proposeRotation(m, v, situation({ compactions: 2 }), now, compact)).toMatchObject({ action: 'rotate', compactions: 2, notice: expect.stringContaining('2 compactions left it over') })
    expect(proposeRotation(m, v, situation({ compactPending: true }), now, compact)).toMatchObject({ action: 'compact', when: 'at-boundary', why: expect.stringContaining('compacted, its next turn shows') })
    // 682 (founder): an hourly-only breach compacts too; a lead keeps compacting and is never rotated.
    const hourly = metrics({ tokensPerHour: 50_000_000 })
    expect(proposeRotation(hourly, evaluateCaps(hourly), situation(), now, compact)!.action).toBe('compact')
    const lead = metrics({ tokensPerHour: 50_000_000, role: 'lead' })
    expect(proposeRotation(lead, evaluateCaps(lead), situation({ compactions: 5 }), now, compact)!.action).toBe('compact')
  })
  it('a deferral is honoured (held at the boundary, marked); one rotation per hour; protected panes are proposal-only', () => {
    const m = metrics({ contextPerTurn: 700_000 })
    expect(proposeRotation(m, evaluateCaps(m), situation({ deferred: true }), now, HANDOFF)).toMatchObject({ when: 'at-boundary', deferred: true, why: expect.stringContaining('deferred once') })
    expect(proposeRotation(m, evaluateCaps(m), situation({ lastRotationAt: now - 20 * M }), now, HANDOFF)).toMatchObject({ when: 'at-boundary', why: expect.stringContaining('rotated 20 min ago') })
    expect(proposeRotation(m, evaluateCaps(m), situation({ protectedPane: true }), now, HANDOFF)).toMatchObject({ when: 'at-boundary', protectedPane: true })
    expect(proposeRotation(m, evaluateCaps(m), situation({ protectedPane: true }), now, { ...HANDOFF, includeProtected: true })).toMatchObject({ when: 'now', protectedPane: false })
  })
  it('a hard breach that would exhaust the account before its reset is an emergency (a decision), not an action', () => {
    const m = metrics({ contextPerTurn: 950_000, tokensPerHour: 96_000_000 })
    const p = proposeRotation(m, evaluateCaps(m), situation({ state: 'working', account: { tokensLeft: 500_000_000, hoursToReset: 10 } }), now)!
    expect(p.emergency).toEqual({ tokensPerHour: 96_000_000, tokensLeft: 500_000_000, hoursToReset: 10 })
    expect(p.when).toBe('blocked-mid-work')
    expect(proposeRotation(m, evaluateCaps(m), situation({ state: 'working', account: { tokensLeft: 2_000_000_000, hoursToReset: 10 } }), now)!.emergency).toBeNull()
    const soft = metrics({ contextPerTurn: 700_000, tokensPerHour: 96_000_000 / 2 })
    expect(proposeRotation(soft, evaluateCaps(soft), situation({ account: { tokensLeft: 1, hoursToReset: 10 } }), now)!.emergency).toBeNull()
  })
})

describe('hand-off note and the successor brief', () => {
  it('the note is capped at 1 200 chars (≈ 300 tokens) and never dropped; the brief is pointers only under 2 k chars', () => {
    expect(capHandoffNote('  ')).toBeNull()
    expect(capHandoffNote('x'.repeat(2_000))!.length).toBe(1_200)
    const brief = successorBrief({ name: 'Norah Z.', roleLabel: 'accounts specialist', rolePackPath: '/p/roles/worker.md', lanes: [{ id: 'context-caps', role: 'owner', state: 'delivered', pointer: 'tmp/next165/context-caps/REPORT.md' }], handoffPath: '/p/tmp/handoff/Norah Z..md', handoff: 'lane delivered; next: Priya\'s verdict', recordPath: '/ud/retired/p1.json', transcriptPath: '/home/.claude/projects/x/s1.jsonl', died: ['Monitor (CI watch)'] })
    expect(brief).toMatch(/^You are Norah Z\. — accounts specialist\./)
    expect(brief).toContain('Lanes: context-caps (owner, delivered, tmp/next165/context-caps/REPORT.md)')
    expect(brief).toContain('read its tail on demand')
    expect(brief).toContain('Stopped with the old pane (restart what you still need): Monitor (CI watch)')
    expect(brief).toContain('messages to it now reach you')
    expect(brief.length).toBeLessThanOrEqual(2_000)
    const big = successorBrief({ name: 'X', roleLabel: 'r', rolePackPath: null, lanes: [...Array(40)].map((_, i) => ({ id: `lane-${i}`, role: 'owner', state: 'working', pointer: 'tmp/x/y/z/REPORT.md' })), handoffPath: null, handoff: 'h'.repeat(1_200), recordPath: '/r', transcriptPath: null })
    expect(big.length).toBeLessThanOrEqual(2_000)
    expect(big).not.toContain('Hand-off: hhhh')
  })
})
