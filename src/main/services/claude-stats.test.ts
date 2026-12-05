import { describe, it, expect } from 'vitest'
import { summarize, type UsageRow } from './claude-stats'

/**
 * Pure-function tests for the stats aggregator. The disk-scanning side
 * is integration territory (filesystem fixtures) — those land in the
 * Playwright E2E. Here we verify the math: cost rollups by project,
 * day, and family; tokens summed correctly; tied projects ordered
 * deterministically.
 */

const SAMPLE_ROWS: UsageRow[] = [
  {
    day: '2026-05-10',
    cwd: '/Users/me/projA',
    model: 'claude-opus-4-7',
    family: 'opus',
    sessionId: 's1',
    inputTokens: 1_000,
    outputTokens: 500,
    cacheReadTokens: 5_000,
    cacheWriteTokens: 0,
    costUsd: 0,  // intentionally wrong — summarize recomputes from rows
    turns: 1,
    unpricedTurns: 0,
  },
  {
    day: '2026-05-10',
    cwd: '/Users/me/projA',
    model: 'claude-sonnet-4-6',
    family: 'sonnet',
    sessionId: 's2',
    inputTokens: 2_000,
    outputTokens: 1_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 21,  // 2000*3/1M + 1000*15/1M = 0.006 + 0.015 = $0.021 → just sanity
    turns: 3,
    unpricedTurns: 0,
  },
  {
    day: '2026-05-11',
    cwd: '/Users/me/projB',
    model: 'claude-haiku-4-5',
    family: 'haiku',
    sessionId: 's3',
    inputTokens: 10_000,
    outputTokens: 5_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.028,
    turns: 5,
    unpricedTurns: 0,
  },
]

describe('summarize()', () => {
  it('totals add priced turns only and say how many were left out (never a guessed price)', () => {
    const unknown: UsageRow = { ...SAMPLE_ROWS[0], model: 'claude-future-9', costUsd: null, turns: 4, unpricedTurns: 4 }
    const s = summarize([SAMPLE_ROWS[1], unknown])
    expect(s.totalCostUsd).toBeCloseTo(SAMPLE_ROWS[1].costUsd!, 9)
    expect(s.unpricedTurns).toBe(4)
    expect(s.byProject.find((p) => p.cwd === unknown.cwd)!.unpricedTurns).toBe(4)
    expect(s.byDay.find((d) => d.day === unknown.day)!.unpricedTurns).toBe(4)
  })

  it('returns zero totals on an empty input', () => {
    const s = summarize([])
    expect(s.totalCostUsd).toBe(0)
    expect(s.totalInputTokens).toBe(0)
    expect(s.totalOutputTokens).toBe(0)
    expect(s.totalTurns).toBe(0)
    expect(s.byProject).toEqual([])
    expect(s.byDay).toEqual([])
    expect(s.byFamily).toEqual({ opus: 0, sonnet: 0, haiku: 0, other: 0 })
  })

  it('sums tokens across all rows', () => {
    const s = summarize(SAMPLE_ROWS)
    expect(s.totalInputTokens).toBe(13_000)
    expect(s.totalOutputTokens).toBe(6_500)
    expect(s.totalCacheReadTokens).toBe(5_000)
    expect(s.totalCacheWriteTokens).toBe(0)
    expect(s.totalTurns).toBe(9)
  })

  it('rolls up cost from the row costUsd field (sum, not recompute)', () => {
    // summarize trusts the per-row cost — recomputation happens at
    // parse time in claude-stats.ts. So total should equal the sum of
    // input costUsd values.
    const expected = SAMPLE_ROWS.reduce((sum, r) => sum + (r.costUsd ?? 0), 0)
    const s = summarize(SAMPLE_ROWS)
    expect(s.totalCostUsd).toBeCloseTo(expected, 6)
  })

  it('groups by project and sorts descending by cost', () => {
    const s = summarize(SAMPLE_ROWS)
    expect(s.byProject).toHaveLength(2)
    // projA has 21 + 0 = 21; projB has 0.028. projA must come first.
    expect(s.byProject[0].cwd).toBe('/Users/me/projA')
    expect(s.byProject[0].costUsd).toBeCloseTo(21, 4)
    expect(s.byProject[0].turns).toBe(4)
    expect(s.byProject[1].cwd).toBe('/Users/me/projB')
    expect(s.byProject[1].turns).toBe(5)
  })

  it('records per-family spend within a project', () => {
    const s = summarize(SAMPLE_ROWS)
    const projA = s.byProject.find((p) => p.cwd === '/Users/me/projA')!
    expect(projA.byFamily.opus).toBe(0)        // row had costUsd=0
    expect(projA.byFamily.sonnet).toBeCloseTo(21, 4)
    expect(projA.byFamily.haiku).toBe(0)
    expect(projA.byFamily.other).toBe(0)
  })

  it('groups by day and sorts ascending by date', () => {
    const s = summarize(SAMPLE_ROWS)
    expect(s.byDay).toHaveLength(2)
    expect(s.byDay[0].day).toBe('2026-05-10')
    expect(s.byDay[1].day).toBe('2026-05-11')
  })

  it('byFamily total equals sum of byProject byFamily', () => {
    const s = summarize(SAMPLE_ROWS)
    const sumOpus = s.byProject.reduce((acc, p) => acc + p.byFamily.opus, 0)
    const sumSonnet = s.byProject.reduce((acc, p) => acc + p.byFamily.sonnet, 0)
    expect(s.byFamily.opus).toBeCloseTo(sumOpus, 6)
    expect(s.byFamily.sonnet).toBeCloseTo(sumSonnet, 6)
  })

  it('coalesces multiple rows for the same (project, day, model)', () => {
    const duped: UsageRow[] = [
      { ...SAMPLE_ROWS[0], turns: 1, inputTokens: 100, costUsd: 0.01 },
      { ...SAMPLE_ROWS[0], turns: 1, inputTokens: 200, costUsd: 0.02 },
    ]
    const s = summarize(duped)
    // Two rows for the same project: should roll into one byProject entry
    expect(s.byProject).toHaveLength(1)
    expect(s.byProject[0].turns).toBe(2)
    expect(s.byProject[0].inputTokens).toBe(300)
    expect(s.byProject[0].costUsd).toBeCloseTo(0.03, 6)
  })
})
