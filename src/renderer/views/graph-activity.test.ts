import { expect, it } from 'vitest'
import { runActivity, activityLabel, type GraphRunView } from './graph-model'
const run = (): GraphRunView => ({ root: '/test', runId: 'r', graph: 'G', edges: {}, verifies: {}, activityCheckedAt: Date.now(), finished: { ok: false, at: 1, reason: 'stopped' }, nodes: { worker: { state: 'running', attempts: 0, paneId: 'pane', liveAgentState: 'working' } } })
it('shows continuing work independently of stopped scheduling', () => {
  expect(activityLabel(run())).toBe('1 agent working')
})
it('never treats historical running state as current activity', () => {
  const r = run(); r.nodes.worker.liveAgentState = undefined
  expect(runActivity(r).working).toHaveLength(0)
  expect(activityLabel(r)).toBe('1 activity unknown')
})
it('expires observations and separates questions from active work', () => {
  const r = run(); r.nodes.worker.liveAgentState = 'awaiting'
  expect(runActivity(r).waiting).toHaveLength(1)
  expect(runActivity(r, r.activityCheckedAt! + 30_001)).toMatchObject({ working: [], waiting: [], unknown: 1 })
})
