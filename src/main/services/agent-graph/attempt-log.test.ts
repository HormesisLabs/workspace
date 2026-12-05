import { describe, it, expect } from 'vitest'
import { appendAttempt, restoredAttemptLog, attemptSpans, type AttemptLog } from './attempt-log'
import type { NodeRun } from './engine'

const node = (over: Partial<NodeRun>): NodeRun => ({ state: 'pending', attempts: 0, reviewAttempts: 0, ...over })

describe('attempt log', () => {
  it('a re-delivery of the same attempt is not a new attempt', () => {
    let log = appendAttempt(undefined, 'a', { attemptId: 'a#0', at: 1, agent: 'claude' })
    log = appendAttempt(log, 'a', { attemptId: 'a#0', at: 2, agent: 'claude' })
    log = appendAttempt(log, 'a', { attemptId: 'a#1', at: 3, agent: 'claude' })
    expect(log.a.map((s) => s.attemptId)).toEqual(['a#0', 'a#1'])
  })

  it('restores only well-formed entries from a run file', () => {
    expect(restoredAttemptLog({ a: [{ attemptId: 'x', at: 1, agent: 'claude' }, { attemptId: 2 }, null], b: 'nope' })).toEqual({ a: [{ attemptId: 'x', at: 1, agent: 'claude' }] })
    expect(restoredAttemptLog(undefined)).toBeUndefined()
  })

  it('an attempt ends where the next starts (sent back), the last at the report; a running one is open', () => {
    const log: AttemptLog = {
      analyst: [{ attemptId: 'a#0', at: 10, agent: 'claude', claudeSessionId: 'c1' }, { attemptId: 'a#1', at: 50, agent: 'claude', claudeSessionId: 'c1' }],
      checker: [{ attemptId: 'k#0', at: 30, agent: 'codex', codexSessionId: 'x1' }],
      desk: [{ attemptId: 'd#0', at: 70, agent: 'claude' }],
    }
    const spans = attemptSpans(
      log,
      { analyst: node({ state: 'passed', reportAt: 60 }), checker: node({ state: 'passed', reportAt: 40 }), desk: node({ state: 'running' }) },
      undefined,
      (s) => s.claudeSessionId ?? s.codexSessionId ?? null,
    )
    expect(spans.map((s) => [s.attemptId, s.from, s.to, s.outcome, s.sessionId])).toEqual([
      ['a#0', 10, 50, 'sent-back', 'c1'],
      ['k#0', 30, 40, 'passed', 'x1'],
      ['a#1', 50, 60, 'passed', 'c1'],
      ['d#0', 70, null, 'running', null],
    ])
  })

  it('an unfinished node of a finished run was stopped at the run end', () => {
    const spans = attemptSpans({ a: [{ attemptId: 'a#0', at: 5, agent: 'claude' }] }, { a: node({ state: 'running' }) }, { ok: false, at: 9 }, () => null)
    expect(spans[0]).toMatchObject({ to: 9, outcome: 'stopped' })
  })
})
