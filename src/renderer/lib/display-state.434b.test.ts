import { describe, expect, it } from 'vitest'
import { displayStateOf } from './display-state'
import { stateIconItems } from '../components/sidebar/SidebarBadges'
import { tallyOf } from '../components/shared/StatusBar'
import { fleetCounts } from '../components/shared/statusbar-v2-model'
import { activityBucket, activityCounts, agentWorkState } from '../views/home-overview-model'
import type { HandoffWait } from '../../shared/handoff-wait'

/** 434 B: waiting is not idle. An idle pane whose hand-off to another agent is still out (main's `handoffWait` on the
 *  row) reads `waiting` on every surface that maps a pane, and nothing else changes. */
const wait: HandoffWait = { on: 'Ava V.', onPaneId: 'ada', since: 1, undelivered: false, more: 0, open: [] }
const row = (state: string, handoffWait?: HandoffWait) => ({ state, paneId: state, provider: 'claude', ...(handoffWait ? { handoffWait } : {}) }) as never

describe('434 B: an idle pane waiting on its hand-off reads waiting everywhere', () => {
  it('the one display state: idle → waiting; a row (needs you), asleep and queued still outrank it', () => {
    expect(displayStateOf({ state: 'idle' }, false)).toBe('idle')
    expect(displayStateOf({ state: 'idle', handoffWait: wait }, false)).toBe('waiting')
    expect(displayStateOf({ state: 'idle', handoffWait: true }, false)).toBe('waiting')
    expect(displayStateOf({ state: 'idle', handoffWait: wait }, true)).toBe('needs-you')
    expect(displayStateOf({ state: 'idle', availability: 'suspended', handoffWait: wait }, false)).toBe('asleep')
    expect(displayStateOf({ state: 'idle', availability: 'launch-deferred', handoffWait: wait }, false)).toBe('queued')
    // Only idle: a working or monitoring pane already says what it is doing.
    expect(displayStateOf({ state: 'working', handoffWait: wait }, false)).toBe('working')
    expect(displayStateOf({ state: 'monitoring', handoffWait: wait }, false)).toBe('monitoring')
    expect(displayStateOf({ state: 'no-agent', handoffWait: wait }, false)).toBe('idle')
  })
  it('the status bar tallies it "on hold" and the fleet chip as waiting on agents, never idle', () => {
    expect(tallyOf(row('idle', wait))).toBe('held')
    expect(tallyOf(row('idle'))).toBe('idle')
    expect(fleetCounts([row('idle', wait), row('idle')])).toMatchObject({ onAgents: 1, waiting: 0 })
  })
  it('the sidebar group row does not count it idle', () => {
    const items = Object.fromEntries(stateIconItems(['idle', 'idle', 'working'], 0, () => false, () => undefined, i => i === 0).map(i => [i.icon, i.n]))
    expect(items).toMatchObject({ idle: 1, working: 1 })
  })
  it("Home's card work state and group buckets agree", () => {
    expect(agentWorkState('idle', { kind: 'human' }, wait)).toBe('waiting')
    expect(agentWorkState('idle', { kind: 'human' })).toBe('idle')
    expect(agentWorkState('working', { kind: 'human' }, wait)).toBe('working')
    expect(activityBucket({ state: 'idle', handoffWait: wait })).toBe('waiting')
    expect(activityCounts([{ state: 'idle', handoffWait: wait }, { state: 'idle' }])).toMatchObject({ idle: 1, waiting: 1 })
  })
})
