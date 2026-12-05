import { describe, expect, it } from 'vitest'
import { evaluatePane, selectPruneCandidates, type GcPane, type GcRun, type GcSnapshot } from './agent-gc'

// 310 (a): a graph node keeps its pane only while its run is LIVE. Measured 3 Oct on the founder's history: 17
// abandoned, 10 orphaned and 10 failed runs each still held their node panes through `graph-node-open`, because the
// keep looked at the NODE's last state (running / awaiting-verify / undelivered), never at whether the run was live.

const H = 3_600_000
const NOW = 100 * H
const pane = (id: string, over: Partial<GcPane> = {}): GcPane => ({
  paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: 'Backend', state: 'idle',
  suspended: false, visible: false, pinned: false, conversationId: `c-${id}`,
  lastAgentOutputAt: NOW - 3 * H, lastHumanInputAt: NOW - 30 * H, lastOutputAt: NOW - 3 * H, ...over,
})
const snap = (runs: GcRun[], panes = [pane('a')]): GcSnapshot => ({ now: NOW, panes, runs, interactions: [], assignments: [], isResumable: () => true })
const node = (state: GcRun['nodes'][number]['state'], undelivered = false) => [{ nodeId: 'n', state, paneId: 'a', undelivered }]
const codes = (s: GcSnapshot) => evaluatePane(s, s.panes[0], { action: 'suspend', olderThanMs: 2 * H }).exclusions.map((e) => e.code)

describe('graph-node-open holds a pane only while its run is live', () => {
  for (const outcome of ['abandoned', 'failed', 'stopped', 'interrupted, orphaned']) {
    for (const [state, undelivered] of [['running', false], ['awaiting-verify', false], ['pending', false], ['running', true]] as const) {
      it(`a ${outcome} run whose node still reads ${state}${undelivered ? ' (undelivered)' : ''} releases the pane`, () => {
        const s = snap([{ runId: 'r_x', graph: 'founder-hourly-brief', active: false, outcome, nodes: node(state, undelivered) }])
        expect(codes(s)).not.toContain('graph-node-open')
        const p = selectPruneCandidates(s, { action: 'suspend', olderThanMs: 2 * H })
        expect(p.candidates.map((c) => c.paneId)).toEqual(['a'])
        expect(p.candidates[0].category).toBe('finished-run')
      })
    }
  }

  it('a failed reviewer of a non-live run no longer holds its pane for a re-review', () => {
    const r: GcRun = { runId: 'r_y', graph: 'g', active: false, outcome: 'failed', nodes: [
      { nodeId: 'build', state: 'awaiting-verify', paneId: 'b', undelivered: false },
      { nodeId: 'review', state: 'failed', paneId: 'a', undelivered: false, verifies: 'build' }] }
    expect(codes(snap([r], [pane('a'), pane('b')]))).not.toContain('graph-node-open')
  })

  it('a LIVE run (unfinished, or interrupted and still recoverable) keeps every node pane, as before', () => {
    for (const state of ['running', 'awaiting-verify', 'pending', 'passed'] as const) {
      expect(codes(snap([{ runId: 'r_z', graph: 'g', active: true, nodes: node(state) }]))).toContain('graph-node-open')
    }
  })

  it('every other keep still holds a released pane (here: live-state, the pane is working)', () => {
    const s = snap([{ runId: 'r_x', graph: 'g', active: false, outcome: 'abandoned', nodes: node('running') }], [pane('a', { state: 'working' })])
    expect(codes(s)).not.toContain('graph-node-open')
    expect(selectPruneCandidates(s, { action: 'suspend', olderThanMs: 2 * H }).candidates).toEqual([])
  })
})
