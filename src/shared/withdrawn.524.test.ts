/** 524: a withdrawn hand-off never reached its target. Like a failed one, it is not open work, not an assignment and
 *  nothing anyone waits on: the open set every surface counts (`openHandoffs`/`openTasks`), auto-retire, "waiting on".
 *  Unlike a failed one it raises no failure (agent-interactions l.59, Health invariants l.966 stay `failed` only). */
import { describe, expect, it } from 'vitest'
import { neverReached, type AgentInteraction } from './agent-interactions'
import { openHandoffs, openTasks } from './delegation-close'
import { handoffsFor, retireDecision, RETIRE_DEFAULTS, type RetireInput } from './retire-policy'

const NOW = 1_800_000_000_000, MIN = 60_000
const rx = (id: string, status: AgentInteraction['status'], over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id, at: NOW - 60 * MIN, updatedAt: NOW - 59 * MIN, kind: 'delegation', status, text: 'brief', truncated: false,
  source: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's-w', paneId: 'w', title: 'Worker' }, ...over,
})

describe('524 · a withdrawn hand-off is settled without reaching anyone', () => {
  it('neverReached: failed and withdrawn; pending, delivered and uncertain did or may have', () => {
    expect((['pending', 'delivered', 'failed', 'uncertain', 'withdrawn'] as const).filter(neverReached)).toEqual(['failed', 'withdrawn'])
  })

  it('is not in the open set (Work rail, top chips, agent cards, Tasks drawer), and a task\'s earlier live brief stays its row', () => {
    expect(openHandoffs([rx('a', 'withdrawn')])).toEqual([])
    const live = rx('t1', 'delivered', { taskId: 'T-1', at: NOW - 90 * MIN })
    expect(openTasks([live, rx('t2', 'withdrawn', { taskId: 'T-1' })]).map(r => r.id)).toEqual(['t1'])
  })

  it('keeps no pane from retiring as an open delegation', () => {
    const input: RetireInput = { paneId: 'w', name: 'Worker', group: 'Backend', lead: false, state: 'idle', lastAgentOutputAt: NOW - 50 * MIN, lastHumanInputAt: null, parkedMessages: 0, handoffs: handoffsFor('w', [rx('a', 'withdrawn')]), lanes: undefined, monitor: false, draft: false }
    expect(retireDecision({ ...input, handoffs: handoffsFor('w', [rx('a', 'delivered')]) }, NOW, RETIRE_DEFAULTS).keeps.map(k => k.code)).toContain('open-delegation')
    expect(retireDecision(input, NOW, RETIRE_DEFAULTS).keeps.map(k => k.code)).not.toContain('open-delegation')
  })
})
