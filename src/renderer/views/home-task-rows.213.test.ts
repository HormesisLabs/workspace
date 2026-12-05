/** 213 B on the lead card (founder, 25 Sep: "HORMESIS workspace pm lead with 41 tasks, is this correct?"). Measured on the
 *  live ledger: all 42 of the PM's tasks were its own delegations/reviews, delivered, none ever closed — no lane or
 *  verifier sends a `reply` with `replyTo`. A recorded close now ends a hand-off: Done today until midnight, then gone. */
import { describe, expect, it } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import type { HomeAgent } from './home-map-model'
import { workRows, workTaskTitle } from './home-work-model'
import { hostedTaskRows, taskRows, taskSummary } from './home-task-rows'

const NOW = new Date(2026, 8, 25, 19, 40).getTime()
const MIDNIGHT = new Date(2026, 8, 25, 0, 0).getTime()
const agent = (paneId: string): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, title: paneId, state: 'idle' }) as HomeAgent
const verifiers = ['vd', 've', 'vf', 'mila', 'hana']
const agents = [agent('pm'), ...verifiers.map(agent)]
const review = (i: number, over: Partial<AgentInteraction> = {}): AgentInteraction => ({
  id: `r${i}`, kind: 'review', status: 'delivered', at: NOW - (12 - i * 0.25) * 3_600_000, updatedAt: 0, truncated: false,
  text: `Lena T. (PM): the swap gate is gone. Verify lane ${200 + i}.`,
  source: { paneId: 'pm', sessionId: 's-pm', title: 'Hormesis Workpace PM' },
  target: { paneId: verifiers[i % verifiers.length], sessionId: `s-${verifiers[i % verifiers.length]}`, title: 'Verifier' },
  ...over,
})
const pmTasks = (receipts: AgentInteraction[]) => {
  const { rows } = workRows({ runs: [], agents, receipts, now: NOW })
  return hostedTaskRows(taskRows({ rows, runs: [], agents, receipts, now: NOW }).rows, 'pm')
}

describe('213 B: the PM lead\'s Tasks close when the work does', () => {
  it('the founder\'s shape, unfixed: 41 delivered reviews, never answered by replyTo → 41 open tasks', () => {
    const tasks = pmTasks(Array.from({ length: 41 }, (_, i) => review(i)))
    expect(taskSummary(tasks)).toMatchObject({ count: 41, done: 0 })
  })

  it('closed today → listed as Done today (not open); closed before today → gone', () => {
    const receipts = Array.from({ length: 41 }, (_, i) => review(i, i < 30 ? { closed: { at: NOW - 60_000, by: 'delivered', evidence: 'turn: DELIVERED: …' } }
      : i < 35 ? { closed: { at: MIDNIGHT - 60_000, by: 'pane-closed' } } : {}))
    const tasks = pmTasks(receipts)
    const s = taskSummary(tasks)
    expect(s.count - s.done, 'open').toBe(6)
    expect(s.done, 'Done today').toBe(30)
    expect(s.count, 'yesterday\'s closes have dropped').toBe(36)
    expect(tasks.filter(t => t.state === 'Done today').every(t => t.direction === 'in')).toBe(true)
  })

  it('each way a hand-off closes reads in words on its row', () => {
    const rows = workRows({ runs: [], agents, now: NOW, receipts: [
      review(0, { closed: { at: NOW - 1, by: 'delivered', evidence: 'message: DELIVERED: patch' } }),
      review(1, { closed: { at: NOW - 1, by: 'pane-closed', evidence: 'assignee pane closed' } }),
      review(2, { closed: { at: NOW - 1, by: 'sender' } }),
    ] }).rows
    expect(rows.map(r => [r.group, r.state, r.reason])).toEqual([
      ['Done today', 'Delivered', 'message: DELIVERED: patch'],
      ['Done today', 'Pane closed', 'assignee pane closed'],
      ['Done today', 'Marked done', undefined],
    ])
  })

  it('a row is titled by its task, not by the sender\'s sign-off (every PM row read "Lena T. (PM)")', () => {
    expect(workTaskTitle('Lena T. (PM): the swap gate is gone. The rule now: HEAVY.lock')).toBe('The swap gate is gone')
    expect(workTaskTitle('Lena T. (PM): add to your queue, right after map-refresh: the project-header patch')).toBe('Add to your queue, right after map-refresh')
    // Addressing and all-caps prefixes still strip as before; a plain sentence is untouched.
    expect(workTaskTitle('Orchestrator → Ben G.: fix the build today')).toBe('Fix the build today')
    expect(workTaskTitle('Build the thing')).toBe('Build the thing')
  })
})
