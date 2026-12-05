import { describe, expect, it } from 'vitest'
import { graphHealth, type HealthSnapshot } from './invariants'

// 310 r2 (F1 ii): a schedule held by an earlier run's leftover panes for two due ticks is one Health finding naming the
// graph, the run and the pane; with no hold there is none (the scheduler drops the hold when the graph fires).
const snap = (over: Partial<HealthSnapshot> = {}): HealthSnapshot => ({ now: 1_000_000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, ...over })

describe('graph-health · schedule-held', () => {
  it('one amber finding per held graph, naming graph, run and pane', () => {
    const out = graphHealth(snap({ scheduleHolds: [{ root: '/w/BirdBite', graphId: 'founder-hourly-brief', graph: 'founder-hourly-brief', count: 2, since: 900_000, runId: 'r_abc', paneIds: ['pane-1'] }] }))
    const held = out.filter((f) => f.code === 'schedule-held')
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({
      id: 'graph-health:schedule-held:/w/BirdBite::founder-hourly-brief', severity: 'amber', since: 900_000,
      title: 'Scheduled graph "founder-hourly-brief" skipped 2 runs in a row',
      subject: { runId: 'r_abc', paneId: 'pane-1', label: 'founder-hourly-brief' },
    })
    expect(held[0].detail).toContain('Its earlier run r_abc is over but still holds live pane pane-1')
    expect(held[0].evidence).toEqual(expect.arrayContaining(['run r_abc', 'pane pane-1']))
  })

  it('no hold, no finding (cleared once the graph fires)', () => {
    expect(graphHealth(snap({ scheduleHolds: [] })).filter((f) => f.code === 'schedule-held')).toEqual([])
    expect(graphHealth(snap()).filter((f) => f.code === 'schedule-held')).toEqual([])
  })
})
