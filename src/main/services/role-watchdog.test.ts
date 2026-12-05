import { describe, it, expect } from 'vitest'
import {
  announcement,
  newWatchdogState,
  pickVacancies,
  recordRespawn,
  successorBrief,
  WATCHDOG_DEFAULTS,
  type Vacancy,
  type WatchedRole,
} from './role-watchdog'

const NOW = 1_800_000_000_000
const MIN = 60_000

const role = (over: Partial<WatchedRole> = {}): WatchedRole => ({
  role: 'lane:example/calendar#integrator', scope: 'lane', laneId: 'example/calendar',
  holder: 'Yara C.', paneId: 'p-int', sessionId: 's-int', live: true, dormant: false,
  handoff: 'tmp/demo/HANDOFF.md', ...over,
})

const gone = (over: Partial<WatchedRole> = {}) => role({ live: false, sessionId: null, ...over })

describe('pickVacancies', () => {
  it('a held role is never a vacancy, and clears any vacancy it had', () => {
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies([gone()], s, NOW))
    expect(s.vacantSince.size).toBe(1)
    const { vacancies, state } = pickVacancies([role()], s, NOW + MIN)
    expect(vacancies).toEqual([])
    expect(state.vacantSince.size).toBe(0)
  })

  it('a DORMANT (archived) holder is held, not vacant — it wakes on delivery', () => {
    const { vacancies } = pickVacancies([gone({ dormant: true })], newWatchdogState(), NOW)
    expect(vacancies).toEqual([])
  })

  it('THE TEST FROM THE BRIEF: kill the integrator pane and within one sweep past the grace a successor is due', () => {
    let s = newWatchdogState()
    // Sweep 1, the moment it vanishes: noticed, not acted on.
    let out = pickVacancies([gone()], s, NOW)
    expect(out.vacancies).toEqual([])
    s = out.state
    // Sweep 2, still inside the grace window: still nothing.
    out = pickVacancies([gone()], s, NOW + 2 * MIN)
    expect(out.vacancies).toEqual([])
    s = out.state
    // Sweep 3, past the grace: a successor is due, and it knows what to read.
    out = pickVacancies([gone()], s, NOW + 4 * MIN)
    expect(out.vacancies).toMatchObject([{
      role: 'lane:example/calendar#integrator', scope: 'lane', laneId: 'example/calendar',
      lastHolder: 'Yara C.', lastPaneId: 'p-int', handoff: 'tmp/demo/HANDOFF.md', vacantForMs: 4 * MIN,
    }])
  })

  it('does NOT replace a pane that is merely restarting — the failure that would be worse than the bug', () => {
    // A respawn, a suspend→wake, a theme restart: the pane holds no live
    // session for a moment. Grace must outlast that, and the moment it is back
    // the clock is cleared rather than paused.
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies([gone()], s, NOW))
    ;({ state: s } = pickVacancies([role()], s, NOW + 30_000)) // back up
    const out = pickVacancies([gone()], s, NOW + 60_000)       // gone again, fresh clock
    expect(out.vacancies).toEqual([])
    // And still nothing until a FULL grace period from the second disappearance.
    expect(pickVacancies([gone()], out.state, NOW + 60_000 + WATCHDOG_DEFAULTS.graceMs - 1).vacancies).toEqual([])
    expect(pickVacancies([gone()], out.state, NOW + 60_000 + WATCHDOG_DEFAULTS.graceMs).vacancies).toHaveLength(1)
  })

  it('a flickering role does not restart its grace period every sweep', () => {
    // vacantSince is only cleared by being seen HELD. Sweeping repeatedly over
    // a role that stays gone must accumulate, not reset.
    let s = newWatchdogState()
    for (const t of [0, MIN, 2 * MIN]) ({ state: s } = pickVacancies([gone()], s, NOW + t))
    expect(pickVacancies([gone()], s, NOW + 3 * MIN).vacancies).toHaveLength(1)
  })

  it('is idempotent across sweeps: one successor, not one per tick', () => {
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies([gone()], s, NOW))
    const due = pickVacancies([gone()], s, NOW + 4 * MIN)
    expect(due.vacancies).toHaveLength(1)
    // The host records the respawn; the successor is not in the next snapshot yet.
    s = recordRespawn(due.state, due.vacancies[0].role, NOW + 4 * MIN)
    expect(pickVacancies([gone()], s, NOW + 5 * MIN).vacancies).toEqual([])
    expect(pickVacancies([gone()], s, NOW + 10 * MIN).vacancies).toEqual([])
    // After the cooldown it tries again — a spawn that never took is retried,
    // but slowly and never as a loop, and only after a FRESH grace period:
    // `recordRespawn` clears the vacancy clock, so the role must be observed
    // gone all over again before a second successor is spawned.
    const after = NOW + 4 * MIN + WATCHDOG_DEFAULTS.cooldownMs
    const reseen = pickVacancies([gone()], s, after)
    expect(reseen.vacancies).toEqual([])
    expect(pickVacancies([gone()], reseen.state, after + WATCHDOG_DEFAULTS.graceMs).vacancies).toHaveLength(1)
  })

  it('caps the sweep and takes the longest-vacant first', () => {
    // Distinct PANES: the cap counts successions, and five roles on one pane
    // are one succession (see the grouping test below).
    const ids = ['r0', 'r1', 'r2', 'r3', 'r4']
    const pane = (id: string) => `p-${id}`
    let s = newWatchdogState()
    // Stagger when each was first seen gone: at sweep i, roles 0..i are gone
    // and the rest are still held. Every role stays ON the roster throughout —
    // a role that leaves the roster is forgotten, which is a different test.
    for (let i = 0; i < ids.length; i++) {
      const snapshot = ids.map((id, j) => (j <= i ? gone({ role: id, scope: 'workspace', laneId: undefined, paneId: pane(id) }) : role({ role: id, scope: 'workspace', laneId: undefined, paneId: pane(id) })))
      ;({ state: s } = pickVacancies(snapshot, s, NOW + i * MIN))
    }
    const allGone = ids.map((id) => gone({ role: id, scope: 'workspace', laneId: undefined, paneId: pane(id) }))
    const out = pickVacancies(allGone, s, NOW + 30 * MIN)
    expect(out.vacancies).toHaveLength(WATCHDOG_DEFAULTS.maxPerSweep)
    expect(out.vacancies.map((v) => v.role)).toEqual(['r0', 'r1'])
  })

  it('REQUIRED FIX (Daniel Z., 21:0x): one pane holding roles on two lanes is ONE succession, not two', () => {
    // listRoster emits one row per lane x party, so the release integrator —
    // the integrator of every passed lane at once — produced N vacancies with
    // the same lastPaneId. rebindParty moves EVERY lane off that pane on the
    // first succession, so the second successor was a stray pane, briefed and
    // announced as holding a lane already bound to the first.
    const onTwoLanes = [
      gone({ role: 'lane:180/a#integrator', laneId: '180/a', handoff: 'tmp/a/BRIEF.md' }),
      gone({ role: 'lane:180/b#integrator', laneId: '180/b', handoff: 'tmp/b/BRIEF.md' }),
    ]
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies(onTwoLanes, s, NOW))
    const { vacancies } = pickVacancies(onTwoLanes, s, NOW + 4 * MIN)

    expect(vacancies).toHaveLength(1)
    expect(vacancies[0].lastPaneId).toBe('p-int')
    expect(vacancies[0].roles.map((r) => r.role)).toEqual(['lane:180/a#integrator', 'lane:180/b#integrator'])
  })

  it('groups by PANE, not by name — two different panes are two successions', () => {
    const two = [
      gone({ role: 'lane:180/a#integrator', laneId: '180/a', paneId: 'p-1', holder: 'Yara C.' }),
      gone({ role: 'lane:180/b#reviewer', laneId: '180/b', paneId: 'p-2', holder: 'Yara C.' }),
    ]
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies(two, s, NOW))
    expect(pickVacancies(two, s, NOW + 4 * MIN).vacancies).toHaveLength(2)
  })

  it('a role whose pane was never known stands alone rather than grouping with other unknowns', () => {
    const orphans = [
      gone({ role: 'release-integrator', scope: 'workspace', laneId: undefined, paneId: null }),
      gone({ role: 'pm', scope: 'workspace', laneId: undefined, paneId: null }),
    ]
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies(orphans, s, NOW))
    const { vacancies } = pickVacancies(orphans, s, NOW + 4 * MIN)
    expect(vacancies).toHaveLength(2)
  })

  it('the group leads with a role that HAS a handoff, so the successor is pointed somewhere', () => {
    const mixed = [
      gone({ role: 'lane:180/a#integrator', laneId: '180/a', handoff: null }),
      gone({ role: 'lane:180/b#integrator', laneId: '180/b', handoff: 'tmp/b/BRIEF.md' }),
    ]
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies(mixed, s, NOW))
    const { vacancies } = pickVacancies(mixed, s, NOW + 4 * MIN)
    expect(vacancies[0].handoff).toBe('tmp/b/BRIEF.md')
  })

  it('forgets a role that leaves the roster — a closed lane is over, not vacant', () => {
    let s = newWatchdogState()
    ;({ state: s } = pickVacancies([gone()], s, NOW))
    const { state } = pickVacancies([], s, NOW + MIN)
    expect(state.vacantSince.size).toBe(0)
    expect(state.respawnedAt.size).toBe(0)
  })
})

describe('what the successor and the fleet are told', () => {
  const vacancy = (over: Partial<Vacancy> = {}): Vacancy => {
    const base: Omit<Vacancy, 'roles'> = {
      role: 'lane:example/calendar#integrator', scope: 'lane', laneId: 'example/calendar',
      lastHolder: 'Yara C.', lastPaneId: 'p-int', handoff: 'tmp/demo/HANDOFF.md', vacantForMs: 4 * MIN,
      ...over,
    }
    return {
      ...base,
      roles: over.roles ?? [{ role: base.role, scope: base.scope, laneId: base.laneId, handoff: base.handoff, vacantForMs: base.vacantForMs }],
    }
  }

  it('briefs the successor with a POINTER, its predecessor, and how long the fleet waited', () => {
    const brief = successorBrief(vacancy(), 'Nora E.')
    expect(brief).toContain('integrator of lane example/calendar')
    expect(brief).toContain('Yara C. held it until their pane stopped existing 4m ago')
    expect(brief).toContain('Read tmp/demo/HANDOFF.md first')
    // A pointer, never the content: no pasted handoff, and short.
    expect(brief.length).toBeLessThan(700)
  })

  it('says plainly when there is NO handoff instead of pretending', () => {
    const brief = successorBrief(vacancy({ handoff: null }), 'Nora E.')
    expect(brief).toContain('There is NO handoff file')
    expect(brief).toContain('reconstruct from the lane record')
  })

  it('announces the succession in one line that names the predecessor — the part that was missing', () => {
    // The integrator vanished overnight and the INBOX said nothing. This line
    // is half the fix.
    const line = announcement(vacancy({ vacantForMs: 82 * MIN }), 'Nora E.', new Date(2001, 4, 10, 9, 12))
    expect(line).toBe(
      "## 09:12 role watchdog → Orchestrator: integrator of lane example/calendar was vacant 1h 22m (Yara C.'s pane is gone). Nora E. now holds it, briefed from tmp/demo/HANDOFF.md.",
    )
    expect(line.split('\n')).toHaveLength(1)
  })

  it('briefs and announces ALL the roles that moved together, in ONE brief and ONE line', () => {
    const many = vacancy({
      roles: [
        { role: 'lane:180/a#integrator', scope: 'lane', laneId: '180/a', handoff: 'tmp/a/BRIEF.md', vacantForMs: 4 * MIN },
        { role: 'lane:180/b#integrator', scope: 'lane', laneId: '180/b', handoff: null, vacantForMs: 4 * MIN },
      ],
    })
    const brief = successorBrief(many, 'Nora E.')
    // A role it does not know it holds is a role nobody answers for.
    expect(brief).toContain('2 roles that moved together')
    expect(brief).toContain('integrator of lane 180/a')
    expect(brief).toContain('integrator of lane 180/b')
    expect(brief).toContain('180/a, 180/b')

    const line = announcement(many, 'Nora E.', new Date(2001, 4, 10, 9, 12))
    // One incident, not two: five lines for one dead pane is its own silence.
    expect(line.split('\n')).toHaveLength(1)
    expect(line).toContain('2 roles held by one pane')
    expect(line).toContain('now holds them all')
  })

  it('announces a workspace role by its own name, and flags a missing handoff', () => {
    const line = announcement(
      vacancy({
        role: 'release-integrator', scope: 'workspace', laneId: undefined, lastHolder: null, lastPaneId: null,
        handoff: null, vacantForMs: 6 * MIN,
        roles: [{ role: 'release-integrator', scope: 'workspace', handoff: null, vacantForMs: 6 * MIN }],
      }),
      'Nora E.', new Date(2001, 4, 10, 20, 30),
    )
    expect(line).toContain('release-integrator was vacant 6m (its holder is gone)')
    expect(line).toContain('NO handoff file')
  })
})
