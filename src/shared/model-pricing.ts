/**
 * Claude model prices — the one table every cost figure in the app reads.
 *
 * USD per million tokens, first-party Claude API, global inference, standard
 * speed. Source: https://platform.claude.com/docs/en/about-claude/pricing
 * (model pricing + prompt caching + fast mode tables), synced 2026-09-25.
 *
 * Cache reads are NOT a fixed 0.1x of input on every model: Opus 5.5 is 0.05x
 * and Fable 5.1 / Mythos 5.1 are 0.025x, so each row carries its own figure.
 * Cache writes are 1.25x input for the 5-minute TTL and 2x for the 1-hour TTL;
 * Claude Code writes the 1-hour cache, so pricing every write at the 5-minute
 * rate under-counts a session's cache spend by 1.6x.
 */

export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
  /** Fast mode (research preview) multiplies every category; absent = no fast mode. */
  fastMultiplier?: number
}

export const PRICING_SYNCED = '2026-09-25'

function row(input: number, output: number, cacheRead: number, fastMultiplier?: number): ModelPrice {
  return { input, output, cacheRead, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2, ...(fastMultiplier ? { fastMultiplier } : {}) }
}

export const MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  // Fable 5.2: pricing source above, verified 2026-11-11 (other rows retain their sync date).
  'claude-fable-5-2': row(8, 40, 0.2),
  'claude-fable-5-1': row(10, 50, 0.25),
  'claude-mythos-5-1': row(10, 50, 0.25),
  'claude-fable-5': row(10, 50, 1),
  'claude-mythos-5': row(10, 50, 1),
  'claude-opus-5-5': row(4, 20, 0.2, 2),
  'claude-opus-5': row(5, 25, 0.5, 2),
  'claude-opus-4-8': row(5, 25, 0.5, 2),
  'claude-opus-4-7': row(5, 25, 0.5),
  'claude-opus-4-6': row(5, 25, 0.5),
  'claude-opus-4-5': row(5, 25, 0.5),
  'claude-opus-4-1': row(15, 75, 1.5),
  'claude-opus-4': row(15, 75, 1.5),
  'claude-sonnet-5': row(2, 10, 0.2),
  'claude-sonnet-4-6': row(3, 15, 0.3),
  'claude-sonnet-4-5': row(3, 15, 0.3),
  'claude-sonnet-4': row(3, 15, 0.3),
  'claude-haiku-4-5': row(1, 5, 0.1),
  'claude-3-5-haiku': row(0.8, 4, 0.08),
}

/**
 * The table row for a model id as it appears in a transcript: EXACT id only,
 * after removing the two decorations transcripts add — a dated snapshot
 * suffix (`claude-haiku-4-5-20251001`) and a context suffix
 * (`claude-opus-5-5[1m]`). No prefix or family matching: an id the table does
 * not list (a new release) is null — "price unknown" — never a neighbour's
 * price. A prefix fallback priced `claude-opus-4-9` as Opus 4 at the retired
 * $15/$75 (Verifier F, VF-U): the very failure this table exists to end.
 */
export function modelPrice(model: string): ModelPrice | null {
  const id = model.trim().toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
  // Own properties only: an id like `constructor` or `__proto__` must never read Object.prototype (Verifier F, F-1).
  return Object.hasOwn(MODEL_PRICING, id) ? MODEL_PRICING[id] : null
}

export interface TurnUsage {
  input: number
  output: number
  cacheRead: number
  /** Total cache writes. When the TTL split is unknown they are priced at the 5-minute rate. */
  cacheWrite: number
  /** The part of cacheWrite written to the 1-hour cache, when the transcript reports it. */
  cacheWrite1h?: number
  speed?: string
}

/** USD for one assistant turn, or null when the model is not in the table. */
export function turnCostUsd(model: string, u: TurnUsage): number | null {
  const p = modelPrice(model)
  if (!p) return null
  const w1h = Math.min(Math.max(u.cacheWrite1h ?? 0, 0), u.cacheWrite)
  const w5m = u.cacheWrite - w1h
  const base = u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + w5m * p.cacheWrite5m + w1h * p.cacheWrite1h
  const fast = u.speed === 'fast' && p.fastMultiplier ? p.fastMultiplier : 1
  return (base * fast) / 1_000_000
}

/**
 * Codex runs on the human's OpenAI SUBSCRIPTION, not metered API calls, so
 * its "cost" is an API-EQUIVALENT estimate: what the same tokens would cost
 * on the OpenAI API, shown with that label and never summed silently into
 * real spend. USD per million tokens, standard processing.
 * Source: https://developers.openai.com/api/docs/pricing, synced 2026-09-25.
 * Long-context variants bill higher; the rollout does not say which applied,
 * so large-context turns are under-estimated — part of why it is an estimate.
 */
export interface OpenAiPrice { input: number; cachedInput: number; output: number }

export const OPENAI_PRICING_SYNCED = '2026-09-25'

export const OPENAI_API_PRICING: Readonly<Record<string, OpenAiPrice>> = {
  'gpt-6-astra': { input: 10, cachedInput: 1, output: 50 },
  'gpt-6-sol': { input: 2, cachedInput: 0.2, output: 10 },
  'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
  'gpt-5.6-sol': { input: 4, cachedInput: 0.4, output: 20 },
  'gpt-5.6-terra': { input: 2, cachedInput: 0.2, output: 12 },
  'gpt-5.6-luna': { input: 0.2, cachedInput: 0.02, output: 1.2 },
  'gpt-5.3-codex': { input: 1.75, cachedInput: 0.175, output: 14 },
}

/** API-equivalent USD for Codex usage (`input` INCLUDES `cached`), or null for an unknown model. */
export function codexApiEquivalentUsd(model: string | undefined, u: { input: number; cached: number; out: number }): number | null {
  const id = model?.trim().toLowerCase()
  const p = id && Object.hasOwn(OPENAI_API_PRICING, id) ? OPENAI_API_PRICING[id] : undefined
  if (!p) return null
  const cached = Math.min(Math.max(u.cached, 0), u.input)
  return ((u.input - cached) * p.input + cached * p.cachedInput + u.out * p.output) / 1_000_000
}
