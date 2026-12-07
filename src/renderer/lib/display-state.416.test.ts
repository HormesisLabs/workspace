import { describe, expect, it } from 'vitest'
import { DISPLAY_STATES, displayStateOf } from './display-state'
import { stateIconItems } from '../components/sidebar/SidebarBadges'
import { tallyOf } from '../components/shared/StatusBar'
import { fleetCounts } from '../components/shared/statusbar-v2-model'
import { agentWorkState } from '../views/home-overview-model'

/** 416: the one mapping from a pane to what every surface shows (the rendered guard is views/home/one-set.416.test.tsx). */
describe('416: one display state per pane (lib/display-state.ts)', () => {
  it('maps every fixture pane to the state the founder should see', () => {
    const cases: Array<[string, boolean, string]> = [['monitoring', false, 'monitoring'], ['working', false, 'working'], ['starting', false, 'starting'], ['idle', false, 'idle'],
      ['awaiting', true, 'needs-you'], ['blocked', true, 'needs-you'], ['awaiting', false, 'waiting'], ['blocked', false, 'waiting'], ['working', true, 'needs-you'], ['gone', false, 'gone'], ['unknown', false, 'unknown']]
    for (const [state, row, want] of cases) expect([state, row, displayStateOf({ state: state as never }, row)]).toEqual([state, row, want])
    expect(DISPLAY_STATES).toHaveLength(10)
  })
  it('monitoring and starting are never working; no row is never "needs you"; a row outranks asleep and queued (298)', () => {
    expect(displayStateOf({ state: 'monitoring' }, false)).toBe('monitoring')
    expect(displayStateOf({ state: 'starting' }, false)).toBe('starting')
    expect(displayStateOf({ state: 'awaiting' }, false)).toBe('waiting')
    expect(displayStateOf({ state: 'blocked' }, false)).toBe('waiting')
    expect(displayStateOf({ state: 'awaiting', availability: 'suspended' }, true)).toBe('needs-you')
    expect(displayStateOf({ state: 'awaiting', availability: 'suspended' }, false)).toBe('asleep')
    expect(displayStateOf({ state: 'queued' }, false)).toBe('queued')
  })
  it('the sidebar group row counts monitoring and starting apart from working', () => {
    const items = Object.fromEntries(stateIconItems(['working', 'monitoring', 'monitoring', 'starting', 'idle']).map(i => [i.icon, i.n]))
    expect(items).toMatchObject({ working: 1, monitoring: 2, starting: 1, idle: 1 })
  })
})


describe('416: every counter reads the same mapping', () => {
  const r = (state: string, paneId = state) => ({ state, paneId, provider: 'claude' }) as never
  it('the status-bar tally: needs-you only with a row, a stopped pane with no row is "held", monitoring is its own', () => {
    expect(tallyOf(r('awaiting'), true)).toBe('awaiting')
    expect(tallyOf(r('blocked'), true)).toBe('blocked')
    expect(tallyOf(r('awaiting'), false)).toBe('held')
    expect(tallyOf(r('blocked'), false)).toBe('held')
    expect(tallyOf(r('monitoring'), false)).toBe('monitoring')
    expect(tallyOf(r('starting'), false)).toBe('starting')
    expect(tallyOf(r('working'), false)).toBe('running')
  })
  it('the fleet chip: working, monitoring, waiting on you (a row) and stopped on an ask with no row', () => {
    const rows = [r('working'), r('monitoring', 'm1'), r('monitoring', 'm2'), r('starting'), r('awaiting', 'a1'), r('awaiting', 'a2'), r('blocked', 'b1')]
    expect(fleetCounts(rows, (x: { paneId: string }) => x.paneId === 'a1')).toEqual({ working: 1, monitoring: 2, waiting: 1, onAgents: 2, claude: 7, codex: 0, antigravity: 0 })
  })
  it('the map card: monitoring is its own work state, never working', () => {
    expect(agentWorkState('monitoring')).toBe('monitoring')
    expect(agentWorkState('working')).toBe('working')
  })
})
