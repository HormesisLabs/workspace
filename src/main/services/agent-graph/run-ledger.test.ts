import { describe, it, expect } from 'vitest'
import { computeRunLedger, type LedgerInput } from './run-ledger'

/**
 * F1 — cost per approved result (deck slide 8): "People, AI, tools and
 * retries, all counted, including the attempts that didn't work."
 */

const T0 = Date.parse('2026-09-25T09:00:00.000Z')
const MIN = 60_000

// One Opus 5.5 message: 1000 in, 2000 out, 100k cache read, 10k cache write (8k of it 1h), standard speed.
// 1000×4 + 2000×20 + 100000×0.20 + 2000×5 + 8000×8 = 138,000 → $0.138
const opus = (id: string, at: number, model: string | null = 'claude-opus-5-5') => ({
  id, at, freshIn: 1_000 + 10_000, cacheWrite: 10_000, cacheWrite1h: 8_000, cacheRead: 100_000, out: 2_000, ...(model ? { model } : {}),
})

function input(over: Partial<LedgerInput> = {}): LedgerInput {
  return {
    runId: 'r1',
    startedAt: T0,
    finishedAt: T0 + 30 * MIN,
    finishedOk: true,
    attempts: [
      // analyst attempt 1 (sent back by the checker), attempt 2 (passed)
      { nodeId: 'analyst', attemptId: 'analyst#1', agent: 'claude', sessionId: 's-analyst', from: T0, to: T0 + 5 * MIN, outcome: 'sent-back' },
      { nodeId: 'checker', attemptId: 'checker#1', agent: 'codex', sessionId: 'c-checker', from: T0 + 5 * MIN, to: T0 + 8 * MIN, outcome: 'passed' },
      { nodeId: 'analyst', attemptId: 'analyst#2', agent: 'claude', sessionId: 's-analyst', from: T0 + 8 * MIN, to: T0 + 12 * MIN, outcome: 'passed' },
    ],
    claudeBySession: {
      's-analyst': [opus('a', T0 + 1 * MIN), opus('b', T0 + 9 * MIN), opus('outside', T0 + 40 * MIN)],
    },
    codexBySession: {
      // cumulative: first sample is the delta from zero
      'c-checker': [{ at: T0 + 6 * MIN, input: 100_000, cached: 60_000, out: 2_000, model: 'gpt-6-astra' }],
    },
    judge: [{ cardId: 'j1', nodeId: 'officer-desk', createdAt: T0 + 13 * MIN, viewedAt: T0 + 14 * MIN, decidedAt: T0 + 16 * MIN }],
    peopleRateUsdPerHour: 60,
    tools: [{ label: 'screening calls', usd: 0.25 }],
    now: T0 + 60 * MIN,
    ...over,
  }
}

describe('computeRunLedger', () => {
  it('counts every attempt, including the one the checker sent back', () => {
    const l = computeRunLedger(input())
    expect(l.entries.map((e) => [e.attemptId, e.usd])).toEqual([
      ['analyst#1', expect.closeTo(0.138, 9)],
      ['checker#1', expect.closeTo(0.4 + 0.06 + 0.1, 9)], // 40k×$10 + 60k×$1 + 2k×$50 per M
      ['analyst#2', expect.closeTo(0.138, 9)],
    ])
    expect(l.totals.claudeUsd).toBeCloseTo(0.276, 9)
  })

  it('never counts a message outside its attempt window', () => {
    const l = computeRunLedger(input())
    expect(l.entries.find((e) => e.attemptId === 'analyst#2')!.tokens.turns).toBe(1)
  })

  it('labels Codex as an API-equivalent estimate, separate from metered Claude spend', () => {
    const l = computeRunLedger(input())
    const codex = l.entries.find((e) => e.agent === 'codex')!
    expect(codex.apiEquivalent).toBe(true)
    expect(l.totals.codexApiEquivalentUsd).toBeCloseTo(0.56, 9)
  })

  it('rework: attempts after the first per node, and their share of AI cost', () => {
    const l = computeRunLedger(input())
    expect(l.measures.attempts).toBe(3)
    expect(l.measures.reworkAttempts).toBe(1)
    expect(l.measures.reworkShare).toBeCloseTo(0.138 / (0.276 + 0.56), 9)
  })

  it('people: wait from the card being viewed to the decision, at the hourly rate, capped at 15 min', () => {
    const l = computeRunLedger(input())
    expect(l.judge[0].waitMs).toBe(2 * MIN)
    expect(l.totals.peopleUsd).toBeCloseTo(2, 9) // 2 min at $60/h
    const slow = computeRunLedger(input({ judge: [{ cardId: 'j', nodeId: null, createdAt: T0, viewedAt: null, decidedAt: T0 + 40 * MIN }] }))
    expect(slow.totals.peopleUsd).toBeCloseTo(15, 9) // capped at 15 min
    expect(slow.measures.waitingForPersonMs).toBe(40 * MIN) // the measure is not capped
  })

  it('people cost is unknown, not zero, when no rate is set', () => {
    const l = computeRunLedger(input({ peopleRateUsdPerHour: null }))
    expect(l.totals.peopleUsd).toBeNull()
    expect(l.notes).toContain('people rate not set')
  })

  it('an unknown model is reported unpriced, never guessed', () => {
    const l = computeRunLedger(input({ claudeBySession: { 's-analyst': [opus('a', T0 + MIN, 'claude-future-9'), opus('b', T0 + 9 * MIN, null)] } }))
    const a1 = l.entries.find((e) => e.attemptId === 'analyst#1')!
    expect(a1.usd).toBeNull()
    expect(a1.unpricedModels).toEqual(['claude-future-9'])
    expect(l.entries.find((e) => e.attemptId === 'analyst#2')!.unpricedModels).toEqual(['unknown'])
    expect(l.totals.unpricedTurns).toBe(2)
    expect(l.notes.join(' ')).toMatch(/excludes 2 unpriced turns/)
    expect(l.totals.claudeUsd).toBe(0) // nothing guessed
  })

  it('approved result: time from the request to the last signature', () => {
    const l = computeRunLedger(input())
    expect(l.measures.approved).toBe(true)
    expect(l.measures.timeToApprovalMs).toBe(30 * MIN) // run finished after the judge decision
    const late = computeRunLedger(input({ finishedAt: T0 + 15 * MIN, judge: [{ cardId: 'j', nodeId: null, createdAt: T0, viewedAt: null, decidedAt: T0 + 20 * MIN }] }))
    expect(late.measures.timeToApprovalMs).toBe(20 * MIN)
  })

  it('a failed or stopped run, or one with an undecided card, has cost but no approved result', () => {
    expect(computeRunLedger(input({ finishedOk: false })).measures.approved).toBe(false)
    expect(computeRunLedger(input({ finishedAt: null, finishedOk: null })).measures.approved).toBe(false)
    const pending = computeRunLedger(input({ judge: [{ cardId: 'j', nodeId: null, createdAt: T0, viewedAt: null, decidedAt: null }] }))
    expect(pending.measures.approved).toBe(false)
    expect(pending.measures.timeToApprovalMs).toBeNull()
    expect(pending.totals.totalUsd).toBeGreaterThan(0)
  })

  it('total = Claude + Codex (API-equivalent) + people + tools', () => {
    const l = computeRunLedger(input())
    expect(l.totals.toolsUsd).toBeCloseTo(0.25, 9)
    expect(l.totals.totalUsd).toBeCloseTo(0.276 + 0.56 + 2 + 0.25, 9)
  })

  it('a running attempt is counted up to now', () => {
    const l = computeRunLedger(input({ attempts: [{ nodeId: 'analyst', attemptId: 'analyst#1', agent: 'claude', sessionId: 's-analyst', from: T0, to: null, outcome: 'running' }], judge: [], finishedAt: null, finishedOk: null }))
    expect(l.entries[0].tokens.turns).toBe(3) // T0+1, T0+9 and T0+40 are all before now (T0+60)
  })
})
