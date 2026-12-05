import { afterEach, describe, expect, it } from 'vitest'
import { idleClockShadow, idleNotSleeping, idleNotSleepingNow, idleShadowLine, shadowPolicyScope, SHADOW_HEALTH_MAX_AGE_MS, type PolicyKeeps } from './idle-clock-shadow'
import type { SuspensionRow } from './agent-suspension'
import { agentActivityAt, agentActivityAtLegacy, agentWorkClockAt } from '../../shared/work-activity'
import { FEATURES } from '../../shared/feature-flags'
import { evaluateInvariants, idleNotSleepingHealth, type HealthPane, type HealthSnapshot } from './workspace-health/invariants'

// L1 H (lifecycle consults, 3 Dec): the old and the new idle clock side by side. The fixture is the founder's fleet at
// ~07:40Z (LIFECYCLE-FABLE §1, §2.1; CRITIQUE-FABLE §4): seven panes read "idle 0–4 min" with output 1–5 h old, because a
// SessionStart wake poll re-posted every 230 s stamps the old clock. the agent ended a turn (a Stop poll): it reads the same
// on both clocks and is the control.

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 3, 7, 40)
const TIMER = 20 * MIN

/** A pane whose last hook is a SessionStart re-posted every 230 s: old clock fresh, work clock `workAgoMin` old. */
function fresh(sessionId: string, workAgoMin: number, over: Partial<SuspensionRow> = {}): SuspensionRow {
  return {
    sessionId, kind: 'claude', visible: false, lastVisibleAt: 0, busy: false, suspended: false, resumable: true, obligations: [],
    lastOutputAt: NOW - 3 * MIN, lastHumanInputAt: 0,
    idleClocks: { legacy: NOW - 3 * MIN, work: NOW - workAgoMin * MIN }, ...over,
  }
}

const FLEET: SuspensionRow[] = [
  fresh('secretary', 300), // AudioPolis Secretary: Lead group, perma on-demand
  fresh('launch', 300), // LogRaven Launch: Lead group
  fresh('amira-w', 95),
  fresh('grace-x', 140),
  fresh('elena-y', 180, { obligations: ['open-lane: 719 reviewer'] }),
  fresh('prod-lead', 75),
  fresh('nils-z', 64, { lastHumanInputAt: NOW - 40 * MIN }),
  // the agent: ended a turn 1239 min ago, a Stop poll since: both clocks agree.
  { sessionId: 'will-l', kind: 'claude', visible: false, lastVisibleAt: 0, busy: false, suspended: false, resumable: true, obligations: [], lastOutputAt: NOW - 1239 * MIN, idleClocks: { legacy: NOW - 1239 * MIN, work: NOW - 1239 * MIN } },
  // Working, and asleep: never in the comparison.
  { sessionId: 'busy', kind: 'claude', visible: false, lastVisibleAt: 0, busy: true, suspended: false, resumable: true, obligations: [], lastOutputAt: NOW, idleClocks: { legacy: NOW, work: NOW } },
  { sessionId: 'asleep', kind: 'claude', visible: false, lastVisibleAt: 0, busy: false, suspended: true, resumable: true, obligations: [], lastOutputAt: NOW - 600 * MIN, idleClocks: { legacy: NOW - 600 * MIN, work: NOW - 600 * MIN } },
]
const NAMES: Record<string, string> = { secretary: 'AudioPolis Secretary', launch: 'LogRaven Launch', 'amira-w': 'Amira W.', 'grace-x': 'Grace X.', 'elena-y': 'Elena Y.', 'prod-lead': 'PROD Lead', 'nils-z': 'Nils W.', 'will-l': 'Will G.' }
// The archive policy's dry judgement per clock (`idleShadowPolicyKeeps`), as it reads for this fleet: lead / last-used for
// the Lead-group panes; under the old clock every fresh pane is also kept by recent-activity.
const POLICY: Record<string, { work: string[] }> = {
  secretary: { work: ['lead', 'last-used-in-project'] },
  launch: { work: ['lead'] },
  'prod-lead': { work: ['lead'] },
  'will-l': { work: ['lead'] },
}
const judgedAll = (id: string): PolicyKeeps => ({ work: POLICY[id]?.work ?? [], legacy: [...(POLICY[id]?.work ?? []), ...(id === 'will-l' ? [] : ['recent-activity'])] })

const shadow = (policy: (id: string) => PolicyKeeps | undefined = judgedAll) => idleClockShadow({ rows: FLEET, timerMs: TIMER, now: NOW, v2: false, nameOf: (id) => NAMES[id] ?? id, policyKeeps: policy })

describe('L1 H · idle-clock shadow on the 3 Dec fleet', () => {
  it('lists the seven falsely fresh panes as newly due, each with what still keeps it; the old clock offers none of them', () => {
    const s = shadow()
    expect(s.newlyDue.map((p) => p.name)).toEqual(['AudioPolis Secretary', 'LogRaven Launch', 'Amira W.', 'Grace X.', 'Elena Y.', 'PROD Lead', 'Nils W.'])
    const keeps = Object.fromEntries(s.newlyDue.map((p) => [p.name, p.keeps]))
    expect(keeps).toEqual({
      'AudioPolis Secretary': ['lead', 'last-used-in-project'], 'LogRaven Launch': ['lead'], 'Amira W.': [], 'Grace X.': [],
      'Elena Y.': ['open-lane'], 'PROD Lead': ['lead'], 'Nils W.': ['recent-human-input'],
    })
    // Old clock: only the agent is past the timer, and the archiver keeps him (lead). New clock: the agent and the agent
    expect(s.oldWouldSleep).toEqual([])
    expect(s.newWouldSleep).toEqual(['amira-w', 'grace-x'])
  })

  it('a pane that ended a turn reads the same on both clocks: no false difference', () => {
    const will = shadow().panes.find((p) => p.sessionId === 'will-l')!
    expect(will.oldIdleMs).toBe(will.newIdleMs)
    expect(shadow().newlyDue.some((p) => p.sessionId === 'will-l')).toBe(false)
  })

  it('a busy pane is kept by busy; an asleep pane is not compared', () => {
    expect(shadow().panes.find((p) => p.sessionId === 'busy')?.keeps).toEqual(['busy'])
    expect(shadow().panes.map((p) => p.sessionId)).not.toContain('asleep')
  })

  it('the sweep line names the newly due panes, their ages on both clocks and their keeps', () => {
    const line = idleShadowLine(shadow())
    expect(line).toMatch(/^\[budget\] idle-clock shadow v2=off timer=20m old=0 new=2 newly-due=7: /)
    expect(line).toContain('AudioPolis Secretary (old 3m, new 300m: kept by lead, last-used-in-project)')
    expect(line).toContain('Amira W. (old 3m, new 95m: candidate)')
    expect(line).toContain('· new would sleep: Amira W.; Grace X.')
  })

  it('Health idle-not-sleeping: past twice the timer with no keep (Amira W. 95m, Grace X. 140m); a kept pane is not raised', () => {
    const s = shadow()
    expect(idleNotSleeping(s).map((p) => p.name)).toEqual(['Amira W.', 'Grace X.'])
    const pane = (sessionId: string, title: string): HealthPane => ({ paneId: `leaf-${sessionId}`, sessionId, tabId: 't', projectId: 'p', group: null, title, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 0, lastHumanInputAt: 0, blockedSince: null, stateSince: null })
    const snap: HealthSnapshot = {
      now: NOW, bootAt: 0, runs: [], interactions: [], terminals: null, notifications: null,
      panes: [pane('amira-w', 'Amira W.'), pane('grace-x', 'Grace X.'), pane('secretary', 'AudioPolis Secretary')],
      idleNotSleeping: { timerMs: TIMER, v2: false, at: NOW, panes: idleNotSleeping(s).map(({ sessionId, name, oldIdleMs, newIdleMs }) => ({ sessionId, name, oldIdleMs, newIdleMs })) },
    }
    const found = idleNotSleepingHealth(snap)
    expect(found.map((f) => f.id)).toEqual(['stuck-state:idle-not-sleeping:amira-w', 'stuck-state:idle-not-sleeping:grace-x'])
    expect(found[0]).toMatchObject({ severity: 'amber', title: 'Amira W. has been idle 1h 35m and nothing keeps it awake' })
    expect(found[0].detail).toMatch(/current idle clock reads 3m/)
    expect(found[0].plain).toBeUndefined() // founder tools only: publicHealthReport drops a finding with no plain wording
    expect(evaluateInvariants(snap).some((f) => f.code === 'idle-not-sleeping')).toBe(true)
  })

  it('r2: a pane the archive policy did not judge is UNKNOWN: in neither would-sleep list and never in Health (review r1 item 2)', () => {
    const s = shadow((id) => (id === 'amira-w' ? null : judgedAll(id)))
    const amira = s.panes.find((p) => p.sessionId === 'amira-w')!
    expect(amira.policyKnown).toBe(false)
    expect(s.newWouldSleep).toEqual(['grace-x'])
    expect(idleNotSleeping(s).map((p) => p.sessionId)).toEqual(['grace-x'])
    expect(idleShadowLine(s)).toContain('Amira W. (old 3m, new 95m: archive policy unknown)')
    // No judgement at all (none installed, or it failed): nothing is forecast, nothing is raised.
    const none = shadow(() => undefined)
    expect(none.newWouldSleep).toEqual([])
    expect(idleNotSleeping(none)).toEqual([])
  })

  it('r2: a monitor the archive policy keeps (monitor-or-loop) is not forecast and not raised; a genuinely eligible pane is', () => {
    const s = shadow((id) => (id === 'grace-x' ? { work: ['monitor-or-loop'], legacy: ['monitor-or-loop', 'recent-activity'] } : judgedAll(id)))
    expect(s.newWouldSleep).toEqual(['amira-w'])
    expect(s.panes.find((p) => p.sessionId === 'grace-x')?.keeps).toEqual(['monitor-or-loop'])
    expect(idleNotSleeping(s).map((p) => p.sessionId)).toEqual(['amira-w'])
  })

  it('r2: Health re-reads the live rows: a pane that has since slept, closed, gone busy or worked is dropped; a stale shadow raises nothing', () => {
    const s = shadow()
    const later = NOW + 2 * MIN
    expect(idleNotSleepingNow(s, FLEET, later).map((p) => p.sessionId)).toEqual(['amira-w', 'grace-x'])
    const slept = FLEET.map((r) => (r.sessionId === 'amira-w' ? { ...r, suspended: true } : r))
    expect(idleNotSleepingNow(s, slept, later).map((p) => p.sessionId)).toEqual(['grace-x'])
    expect(idleNotSleepingNow(s, FLEET.filter((r) => r.sessionId !== 'grace-x'), later).map((p) => p.sessionId)).toEqual(['amira-w'])
    const worked = FLEET.map((r) => (r.sessionId === 'grace-x' ? { ...r, idleClocks: { legacy: later, work: later - 1000 } } : r))
    expect(idleNotSleepingNow(s, worked, later).map((p) => p.sessionId)).toEqual(['amira-w'])
    const busy = FLEET.map((r) => (r.sessionId === 'amira-w' ? { ...r, busy: true } : r))
    expect(idleNotSleepingNow(s, busy, later).map((p) => p.sessionId)).toEqual(['grace-x'])
    expect(idleNotSleepingNow(s, FLEET, NOW + SHADOW_HEALTH_MAX_AGE_MS + 1)).toEqual([])
  })

  it('r2: the dry judgement is asked only for live, awake panes past the timer on either clock', () => {
    expect([...shadowPolicyScope(FLEET, TIMER, NOW).keys()]).toEqual(['secretary', 'launch', 'amira-w', 'grace-x', 'elena-y', 'prod-lead', 'nils-z', 'will-l'])
    expect(shadowPolicyScope(FLEET, 0, NOW).size).toBe(0)
  })

  it('no timer, no finding', () => {
    expect(idleNotSleeping(idleClockShadow({ rows: FLEET, timerMs: 0, now: NOW, v2: false, nameOf: (id) => id }))).toEqual([])
  })
})

describe('L1 A/B · agentActivityAt follows idleClockV2', () => {
  afterEach(() => { (FEATURES as { idleClockV2: boolean }).idleClockV2 = false })
  const resumedNoTurn = { kind: 'claude', lastOutputAt: NOW - 5 * MIN, startedAt: NOW - 300 * MIN, sessionStartAt: NOW - 2 * MIN, lastWorkEvidenceAt: 0 }
  const hookless = { kind: 'claude', lastOutputAt: NOW - 4 * MIN, startedAt: NOW - 90 * MIN, lastWorkEvidenceAt: NOW - 120 * MIN }

  it('ships OFF: the 618 clock (SessionStart restamps, hookless reads output)', () => {
    expect(FEATURES.idleClockV2).toBe(false)
    expect(agentActivityAt(resumedNoTurn)).toBe(NOW - 2 * MIN)
    expect(agentActivityAt(hookless)).toBe(NOW - 4 * MIN)
  })

  it('on: SessionStart is no input (A); a hookless run reads output until its rest is proven (B r2); launch, turns and keys still count', () => {
    ;(FEATURES as { idleClockV2: boolean }).idleClockV2 = true
    expect(agentActivityAt(resumedNoTurn)).toBe(NOW - 300 * MIN)
    expect(agentActivityAt(hookless)).toBe(NOW - 4 * MIN) // no proof of rest: a silent tool must not read idle
    expect(agentActivityAt({ ...hookless, restProven: true })).toBe(NOW - 90 * MIN)
    expect(agentActivityAt({ ...resumedNoTurn, turnSeenAt: NOW - 30 * MIN })).toBe(NOW - 30 * MIN)
    expect(agentActivityAt({ ...resumedNoTurn, lastWorkEvidenceAt: NOW - 10 * MIN })).toBe(NOW - 10 * MIN)
    expect(agentActivityAt({ kind: 'codex', lastOutputAt: NOW - MIN, startedAt: NOW - 90 * MIN })).toBe(NOW - MIN) // Codex unchanged
  })

  it('both clocks are available whatever the flag says (the shadow reads them)', () => {
    expect(agentActivityAtLegacy(resumedNoTurn)).toBe(NOW - 2 * MIN)
    expect(agentWorkClockAt(resumedNoTurn)).toBe(NOW - 300 * MIN)
  })
})
