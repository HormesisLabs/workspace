import { describe, it, expect } from 'vitest'
import { modelPrice, turnCostUsd, MODEL_PRICING, codexApiEquivalentUsd } from './model-pricing'

describe('modelPrice', () => {
  it('resolves ids as transcripts write them', () => {
    expect(modelPrice('claude-opus-5-5')).toBe(MODEL_PRICING['claude-opus-5-5'])
    expect(modelPrice('claude-opus-5-5[1m]')).toBe(MODEL_PRICING['claude-opus-5-5'])
    expect(modelPrice('claude-haiku-4-5-20251001')).toBe(MODEL_PRICING['claude-haiku-4-5'])
    expect(modelPrice('claude-3-5-haiku-20241022')).toBe(MODEL_PRICING['claude-3-5-haiku'])
  })

  it('never lets a shorter id swallow a longer one', () => {
    expect(modelPrice('claude-opus-4-1-20250805')).toBe(MODEL_PRICING['claude-opus-4-1'])
    expect(modelPrice('claude-opus-4-20250514')).toBe(MODEL_PRICING['claude-opus-4'])
    expect(modelPrice('claude-opus-5')).toBe(MODEL_PRICING['claude-opus-5'])
    expect(modelPrice('claude-opus-5-5')).not.toBe(MODEL_PRICING['claude-opus-5'])
  })

  it('never borrows a neighbour\'s price for an id the table does not list (Verifier F, VF-U)', () => {
    for (const id of ['claude-opus-4-9', 'claude-opus-5-6', 'claude-fable-5-3', 'claude-sonnet-4-7', 'claude-sonnet-5-1', 'claude-mythos-5-2', 'claude-opus-4-1-extra']) {
      expect(modelPrice(id)).toBeNull()
    }
  })

  it('returns null for a model it does not know, instead of guessing', () => {
    expect(modelPrice('claude-future-9')).toBeNull()
    expect(modelPrice('gpt-5')).toBeNull()
    expect(turnCostUsd('claude-future-9', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })).toBeNull()
  })

  it('carries the per-model cache-read rate (not a blanket 0.1x)', () => {
    expect(MODEL_PRICING['claude-opus-5-5'].cacheRead).toBe(0.2)   // 0.05x
    expect(MODEL_PRICING['claude-fable-5-1'].cacheRead).toBe(0.25) // 0.025x
    expect(MODEL_PRICING['claude-opus-5'].cacheRead).toBe(0.5)     // 0.1x
  })
})

describe('turnCostUsd', () => {
  it('splits cache writes by TTL and clamps a split larger than the total', () => {
    const u = { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 5_000_000 }
    expect(turnCostUsd('claude-opus-5-5', u)).toBeCloseTo(8, 9) // all of it 1h: $8
  })

  it('applies fast mode only where the model has it', () => {
    const u = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, speed: 'fast' }
    expect(turnCostUsd('claude-opus-5-5', u)).toBeCloseTo(8, 9)
    expect(turnCostUsd('claude-opus-4-7', u)).toBeCloseTo(5, 9)
  })
})

describe('own-property lookups only (Verifier F, F-1)', () => {
  const PROTO = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']
  it('an id naming an Object.prototype member never resolves to a price', () => {
    for (const id of PROTO) {
      expect(modelPrice(id)).toBeNull()
      expect(turnCostUsd(id, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })).toBeNull()
    }
  })
  it('the same holds for the Codex API-equivalent table', () => {
    for (const id of PROTO) expect(codexApiEquivalentUsd(id, { input: 1, cached: 0, out: 1 })).toBeNull()
  })
})

it('prices Fable 5.2 independently while retaining Fable 5.1', () => {
  expect(modelPrice('claude-fable-5-2[1m]')).toEqual({ input: 8, output: 40, cacheRead: 0.2, cacheWrite5m: 10, cacheWrite1h: 16 })
  expect(modelPrice('claude-fable-5-1')).toEqual({ input: 10, output: 50, cacheRead: 0.25, cacheWrite5m: 12.5, cacheWrite1h: 20 })
  expect(turnCostUsd('claude-fable-5-2', { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 2000000, cacheWrite1h: 1000000 })).toBeCloseTo(74.2)
})
