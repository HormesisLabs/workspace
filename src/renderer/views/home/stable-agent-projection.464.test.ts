import { describe, expect, it } from 'vitest'
import { foldAsleep, type FoldFacts } from './fold-rule'
import { retainAgentProjection, type AgentProjection } from './stable-agent-projection'
import type { HomeAgent } from '../home-map-model'

const live = { paneId: 'live', sessionId: 's', title: 'Live', state: 'working' } as HomeAgent
const sleeper = { paneId: 'asleep', sessionId: 'z', title: 'Sleeper', state: 'idle', asleep: true } as HomeAgent
const pool = [live, sleeper]
function project(open: string[], previous?: AgentProjection, agents = pool) {
  const facts: FoldFacts = { now: 1_000_000, windowMs: 1000, open: new Set(open) }
  const { shown, folded, foldedIdle, foldedAgents, archivedTier } = foldAsleep(agents, facts)
  return retainAgentProjection(previous, { mapAgents: shown, asleepFolded: folded, asleepIdle: foldedIdle, foldedAgents, archivedTier })
}
describe('464 inspection and map membership', () => {
  it('selecting an already drawn live agent retains model inputs', () => {
    const before = project([])
    expect(before.mapAgents).toContain(live)
    expect(before.foldedAgents).toContain(sleeper)
    const after = project(['live'], before)
    expect(after.mapAgents).toBe(before.mapAgents)
    expect(after.foldedAgents).toBe(before.foldedAgents)
    expect(after.asleepFolded).toBe(before.asleepFolded)
  })
  it('selecting a folded sleeper reveals it; leaving folds it again', () => {
    const before = project([])
    const selected = project(['asleep'], before)
    expect(selected.mapAgents).not.toBe(before.mapAgents)
    expect(selected.mapAgents).toContain(sleeper)
    expect(project([], selected).mapAgents).not.toContain(sleeper)
  })
  it('a changed live agent is never held stale', () => {
    const before = project([])
    const changed = { ...live, title: 'New title' }
    const after = project(['live'], before, [changed, sleeper])
    expect(after.mapAgents).not.toBe(before.mapAgents)
    expect(after.mapAgents[0]).toBe(changed)
  })
})
