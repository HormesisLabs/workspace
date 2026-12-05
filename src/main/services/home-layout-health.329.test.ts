/** 329 (audit 325-layout 3): a refused map layout save reaches Health as one finding, cleared by the first save that lands. */
import { afterEach, describe, expect, it } from 'vitest'
import { homeLayoutSaveState, setHomeLayoutSaveState } from './home-layout-health'
import { INVARIANTS } from './workspace-health/invariants'

const snap = () => ({ now: 2_000, bootAt: 0, panes: [], mapLayout: homeLayoutSaveState() }) as unknown as Parameters<typeof INVARIANTS['map-layout']>[0]
afterEach(() => setHomeLayoutSaveState({ failing: false }))

describe('329: map-layout Health finding', () => {
  it('a refused save is red until a write lands', () => {
    setHomeLayoutSaveState({ failing: true, attempts: 1, since: 1_000, error: 'QuotaExceededError: quota', bytes: 2048 })
    const [f] = INVARIANTS['map-layout'](snap())
    expect(f).toMatchObject({ invariant: 'map-layout', code: 'save-refused', severity: 'red' })
    expect(f.detail).toContain('QuotaExceededError')
    setHomeLayoutSaveState({ failing: false, attempts: 0 })
    expect(INVARIANTS['map-layout'](snap())).toEqual([])
  })
  it('anchors saved without the geometry is amber', () => {
    setHomeLayoutSaveState({ failing: true, attempts: 1, since: 1_000, bytes: 1_950_000, geometryDropped: true })
    expect(INVARIANTS['map-layout'](snap())[0]).toMatchObject({ code: 'geometry-dropped', severity: 'amber' })
  })
  it('the IPC payload is sanitised', () => {
    setHomeLayoutSaveState({ failing: true, attempts: -3, since: 'x', error: 'e'.repeat(1_000), bytes: Infinity, extra: 1 })
    expect(homeLayoutSaveState()).toEqual({ failing: true, attempts: 1, since: expect.any(Number), error: 'e'.repeat(200) })
    setHomeLayoutSaveState(null)
    expect(homeLayoutSaveState()).toBeNull()
  })
})
