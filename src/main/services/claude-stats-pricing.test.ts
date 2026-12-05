import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * What the Usage overlay charges for real transcripts. Black-box through
 * scanClaudeStats over a fixture projects root, so it pins the numbers the
 * founder sees, not a helper's internals. Prices: platform.claude.com pricing
 * page, synced 2026-09-25.
 */

let root = ''
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => [root] }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))

import { scanClaudeStats } from './claude-stats'

function turn(model: string, usage: Record<string, unknown>, ts = '2026-09-25T08:00:00.000Z') {
  return JSON.stringify({ type: 'assistant', timestamp: ts, cwd: '/w/demo', message: { model, usage } })
}

const OPUS55_USAGE = {
  input_tokens: 1_000,
  output_tokens: 2_000,
  cache_read_input_tokens: 100_000,
  cache_creation_input_tokens: 10_000,
  cache_creation: { ephemeral_5m_input_tokens: 2_000, ephemeral_1h_input_tokens: 8_000 },
  speed: 'standard',
}
// 1000×4 + 2000×20 + 100000×0.20 + 2000×5 (5m write) + 8000×8 (1h write) = 138,000 → $0.138
const OPUS55_COST = 0.138

function costFor(sessionFile: string, lines: string[]): Promise<number> {
  const dir = join(root, `-w-${sessionFile}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${sessionFile}.jsonl`), lines.join('\n') + '\n')
  return scanClaudeStats().then((rows) => rows.filter((r) => r.sessionId === sessionFile).reduce((s, r) => s + (r.costUsd ?? 0), 0))
}

beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'hw-pricing-')) })
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

describe('Usage cost of real transcript turns', () => {
  it('prices Claude Opus 5.5 at its own rates, 1-hour cache writes at 2x input', async () => {
    expect(await costFor('opus55', [turn('claude-opus-5-5', OPUS55_USAGE)])).toBeCloseTo(OPUS55_COST, 9)
  })

  it('prices a fast-mode turn at the fast rate, even when it shares a row with a standard turn', async () => {
    const fast = { ...OPUS55_USAGE, speed: 'fast' }
    // Same day, cwd and model → one rolled-up row; fast is 2x every category.
    expect(await costFor('opus55fast', [turn('claude-opus-5-5', fast), turn('claude-opus-5-5', OPUS55_USAGE)]))
      .toBeCloseTo(OPUS55_COST * 2 + OPUS55_COST, 9)
  })

  it('prices Opus 4.7 at $5/$25, not the retired Opus 4.1 rate', async () => {
    expect(await costFor('opus47', [turn('claude-opus-4-7', { input_tokens: 1_000_000, output_tokens: 1_000_000 })])).toBeCloseTo(30, 9)
  })

  it('resolves a dated snapshot id: claude-haiku-4-5-20251001 at $1/$5', async () => {
    expect(await costFor('haiku', [turn('claude-haiku-4-5-20251001', { input_tokens: 1_000_000, output_tokens: 1_000_000 })])).toBeCloseTo(6, 9)
  })

  it('prices Claude Sonnet 5 at $2/$10 with $0.20 cache reads', async () => {
    expect(await costFor('sonnet5', [turn('claude-sonnet-5', { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 })])).toBeCloseTo(12.2, 9)
  })

  it('prices cache writes without a TTL split at the 5-minute rate', async () => {
    expect(await costFor('nosplit', [turn('claude-opus-5-5', { cache_creation_input_tokens: 1_000_000 })])).toBeCloseTo(5, 9)
  })

  it('an unknown model is "price unknown" (costUsd null), never priced as another model', async () => {
    await costFor('unknown', [turn('claude-future-9', { input_tokens: 1_000_000, output_tokens: 1_000_000 })])
    const row = (await scanClaudeStats()).find((r) => r.sessionId === 'unknown')!
    expect(row.costUsd).toBeNull()
    expect(row.unpricedTurns).toBe(1)
  })

  it('a neighbour id (claude-opus-4-9) is unknown too, not Opus 4 at the retired $15/$75', async () => {
    await costFor('neighbour', [turn('claude-opus-4-9', { input_tokens: 1_000_000 })])
    expect((await scanClaudeStats()).find((r) => r.sessionId === 'neighbour')!.costUsd).toBeNull()
  })
})
