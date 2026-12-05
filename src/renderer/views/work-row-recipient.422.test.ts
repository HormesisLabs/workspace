import { describe, expect, it } from 'vitest'
import { workRows } from './home-work-model'
import { workStateWord } from '../components/workpanel/work-panel-model'
import { stateCounts } from './home/inspector-model'
import type { AgentInteraction } from '../../shared/agent-interactions'

/**
 * 422 (the agent, 12 Oct; the founder: "is working on agents that are not doing anything"): after 416 the card of a
 * pane at its prompt with a background waiter says Monitoring, but the Work row of the brief it was sent still sat
 * under "Working" and said "Working", and the group inspector counted it under the working icon.
 */
const now = new Date('2026-10-12T18:00:00Z').getTime()
const pane = (state: string) => ({ paneId: 'w', sessionId: 's-w', title: 'Worker', state, projectId: 'p' })
const brief = (kind: 'delegation' | 'review' = 'delegation'): AgentInteraction => ({ id: 'b1', kind, status: 'delivered', at: now - 60_000, updatedAt: now - 60_000,
  source: { sessionId: 'lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's-w', paneId: 'w', title: 'Worker', projectId: 'p' }, text: 'Fix the gate.', truncated: false })
const rowFor = (state: string, kind: 'delegation' | 'review' = 'delegation') =>
  workRows({ runs: [], receipts: [brief(kind)], agents: [pane(state)] as never, now }).rows.find(r => r.id === 'delivery:b1')!

describe('422: a delivered brief\'s Work row follows its recipient\'s display state', () => {
  it('working: under Working, says Working (unchanged)', () => {
    const r = rowFor('working')
    expect([r.group, r.glyph, workStateWord(r)]).toEqual(['Working', 'working', 'Working'])
  })
  it.each([
    ['monitoring', 'monitoring', 'Monitoring'],
    ['blocked', 'waiting', 'Waiting'],
    ['awaiting', 'waiting', 'Waiting'],
    ['starting', 'pending', 'Starting'],
  ])('%s: under Waiting, never Working', (state, glyph, word) => {
    const r = rowFor(state)
    expect([r.group, r.glyph, workStateWord(r)]).toEqual(['Waiting', glyph, word])
    expect(r.state).not.toMatch(/working/i)
  })
  it('idle and a closed pane are unchanged: Sent / Not opened yet', () => {
    expect([rowFor('idle').group, rowFor('idle').state]).toEqual(['Waiting', 'Sent'])
    expect(rowFor('gone').state).toBe('Not opened yet')
  })
  it('a review brief stays In review whatever its reviewer does', () => {
    for (const s of ['working', 'monitoring', 'awaiting', 'idle']) expect(rowFor(s, 'review').group, s).toBe('In review')
    expect(workStateWord(rowFor('monitoring', 'review'))).toBe('In review')
  })
})

describe('422: the inspector counts monitoring and starting apart from working', () => {
  it('one count per display state; zero counts are kept only for working, idle and no updates', () => {
    expect(stateCounts(['working', 'monitoring', 'monitoring', 'starting', 'idle', 'gone', 'blocked'])).toEqual([
      { icon: 'working', n: 1 }, { icon: 'monitoring', n: 2 }, { icon: 'starting', n: 1 }, { icon: 'idle', n: 1 }, { icon: 'no-updates', n: 1 }])
    expect(stateCounts(['working', 'idle', 'idle', 'gone', 'blocked'])).toEqual([{ icon: 'working', n: 1 }, { icon: 'idle', n: 2 }, { icon: 'no-updates', n: 1 }])
    expect(stateCounts(['monitoring'])).toEqual([{ icon: 'working', n: 0 }, { icon: 'monitoring', n: 1 }, { icon: 'idle', n: 0 }, { icon: 'no-updates', n: 0 }])
  })
})

import { MONITORING_ON, monitoringSubject, statusLine } from './home/status-line'
describe('422: a Monitoring card names what it waits on, from a fixed table', () => {
  const at = now - 4 * 60_000
  it('two kinds, two fixed phrases', () => {
    expect(MONITORING_ON).toEqual({ 'background-task': 'background task', 'scheduled-check': 'scheduled check' })
    expect(statusLine({ work: 'monitoring', what: monitoringSubject('scheduled-check'), since: at }, now).full).toBe('Monitoring · scheduled check · 4m')
    expect(statusLine({ work: 'monitoring', what: monitoringSubject('background-task'), since: at }, now).full).toBe('Monitoring · background task · 4m')
  })
  it('anything else from main (free text, an unknown kind, nothing) adds no words', () => {
    for (const on of [undefined, null, '', 'tail -f /Users/x/secret.log', 'toString', 'constructor']) {
      expect(monitoringSubject(on), String(on)).toBeUndefined()
      expect(statusLine({ work: 'monitoring', what: monitoringSubject(on), since: at }, now).full).toBe('Monitoring · 4m')
    }
  })
})
