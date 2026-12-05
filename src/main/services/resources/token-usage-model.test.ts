import { describe, it, expect } from 'vitest'
import { parseClaudeTranscript, parseCodexRollout, mergeMax } from './token-usage'

/**
 * F1 prices each message by its model, its cache-write TTL and its speed, so
 * the parsers must keep them (they used to drop all three: counts alone).
 */

const at = '2026-09-25T08:00:00.000Z'

describe('token-usage keeps what pricing needs', () => {
  it('Claude: model, 1-hour cache writes and speed per message', () => {
    const line = JSON.stringify({
      type: 'assistant', timestamp: at,
      message: { id: 'm1', model: 'claude-opus-5-5', usage: {
        input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40,
        cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 25 }, speed: 'fast',
      } },
    })
    const [m] = parseClaudeTranscript([line]).messages
    expect(m).toMatchObject({ model: 'claude-opus-5-5', cacheWrite: 40, cacheWrite1h: 25, speed: 'fast' })
  })

  it('Claude: a partial record of the same message never loses the model or the TTL split', () => {
    const merged = mergeMax(
      { id: 'm', at: 2, freshIn: 5, cacheWrite: 0, cacheRead: 0, out: 1, model: 'claude-opus-5-5', cacheWrite1h: 0 },
      { id: 'm', at: 1, freshIn: 9, cacheWrite: 4, cacheRead: 0, out: 3, cacheWrite1h: 4, speed: 'standard' },
    )
    expect(merged).toMatchObject({ model: 'claude-opus-5-5', cacheWrite1h: 4, speed: 'standard', at: 1, freshIn: 9 })
  })

  it('Codex: each token_count sample carries the model of the turn it belongs to', () => {
    const lines = [
      JSON.stringify({ timestamp: at, type: 'turn_context', payload: { model: 'gpt-6-astra' } }),
      JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } } } }),
    ]
    expect(parseCodexRollout(lines).samples).toEqual([{ at: Date.parse(at), input: 100, cached: 60, out: 7, model: 'gpt-6-astra' }])
  })
})
