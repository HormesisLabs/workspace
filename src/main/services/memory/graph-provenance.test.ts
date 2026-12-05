import { expect, it } from 'vitest'
import { dependsOn, verifiedOrigin, type MemoryRun } from './graph-provenance'
const run = (): MemoryRun => ({ runId: 'run', nodes: { work: { state: 'passed', attemptId: 'work#0.0', contextSnapshotId: 'context' }, review: { state: 'passed', attemptId: 'review#0.0' }, capture: { state: 'running', attemptId: 'capture#0.0' } }, verifies: { review: 'work' }, edges: { capture: ['review'], review: ['work'], work: [] } })
it('binds the source, exact attempt, context and independent verifier', () => {
  expect(verifiedOrigin(run(), 'work')).toEqual({ runId: 'run', nodeId: 'work', attemptId: 'work#0.0', contextSnapshotId: 'context', verifiedBy: [{ nodeId: 'review', attemptId: 'review#0.0' }] })
  expect(dependsOn(run(), 'capture', 'work')).toBe(true)
  expect(dependsOn(run(), 'work', 'capture')).toBe(false)
})
it('refuses missing, interrupted, unverified and rejected work', () => {
  expect(() => verifiedOrigin(null, 'work')).toThrow()
  expect(() => verifiedOrigin({ ...run(), interrupted: true }, 'work')).toThrow()
  expect(() => verifiedOrigin({ ...run(), verifies: {} }, 'work')).toThrow('verification')
  const rejected = run(); rejected.nodes.review.state = 'failed'
  expect(() => verifiedOrigin(rejected, 'work')).toThrow('verification')
})
