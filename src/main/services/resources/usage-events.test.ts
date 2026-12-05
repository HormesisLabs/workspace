import { describe, expect, it } from 'vitest'
import { usageEvents } from './usage-events'
import { ClaudeTranscriptParser, CodexRolloutParser } from './token-usage'
import type { LedgerPaneInput } from './ledger'

const pane = { paneId: 'pane', conversationId: 'sid', kind: 'claude', projectId: 'project', role: 'worker', state: 'idle' } as LedgerPaneInput
const line = (at: number, data: object) => JSON.stringify({ timestamp: new Date(at).toISOString(), ...data })

describe('600 scanner usage events', () => {
  it('deduplicates moved Claude messages, assigns original account and excludes cache writes from context twice', () => {
    const p = new ClaudeTranscriptParser()
    p.feed(line(2000, { type: 'assistant', message: { id: 'm', model: 'claude-sonnet-4-5', usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5 }, content: [{ type: 'tool_use', name: 'SECRET', input: { text: 'SECRET' } }] } }))
    p.feed(line(3000, { type: 'system', subtype: 'turn_duration', durationMs: 2000 }))
    const saved = JSON.stringify(p.result())
    expect(saved).not.toContain('SECRET')
    const restored = ClaudeTranscriptParser.from(JSON.parse(saved))!
    const events = usageEvents([{ provider: 'claude', conversationId: 'sid', claude: [
      { usage: restored.result(), accountProfileId: 'old', mtimeMs: 10 },
      { usage: p.result(), accountProfileId: 'new', mtimeMs: 20 },
    ] }], [pane], [], 0, 4000)
    expect(events.filter(e => e.tokens.turns)).toHaveLength(1)
    expect(events.find(e => e.tokens.turns)?.accountId).toBe('old')
    expect(events.find(e => e.providerTurn)).toMatchObject({ context: 60, noTool: false, activeMs: 2000 })
    expect(events.find(e => e.tokens.turns)?.usd).toBeCloseTo((10 * 3 + 20 * 3.75 + 30 * 0.3 + 5 * 15) / 1e6)
  })
  it('restores Codex tool evidence and computes deltas across a requested window boundary', () => {
    const p = new CodexRolloutParser()
    p.feed(line(1000, { type: 'turn_context', payload: { model: 'gpt-6-sol' } }))
    p.feed(line(1000, { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } }))
    p.feed(line(1500, { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 10 } } } }))
    p.feed(line(1700, { type: 'response_item', payload: { type: 'function_call', arguments: 'SECRET' } }))
    const saved = JSON.stringify(p.state())
    expect(saved).not.toContain('SECRET')
    const restored = CodexRolloutParser.from(JSON.parse(saved))!
    restored.feed(line(2500, { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 140, cached_input_tokens: 60, output_tokens: 15 } } } }))
    restored.feed(line(3000, { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't' } }))
    const events = usageEvents([{ provider: 'codex', conversationId: 'sid', codex: [restored.result()] }], [{ ...pane, kind: 'codex' }], [], 2000, 4000)
    expect(events.find(e => e.tokens.turns)?.tokens).toEqual({ freshIn: 30, cacheWrite: 0, cacheRead: 10, out: 5, turns: 1 })
    expect(events.reduce((n, e) => n + e.activeMs, 0)).toBe(1000)
    expect(events.some(e => e.providerTurn)).toBe(false)
  })
  it('does not invent price or context for unknown models', () => {
    const events = usageEvents([{ provider: 'codex', conversationId: 'sid', codex: [{ samples: [{ at: 150, input: 100, cached: 20, out: 10 }], turns: [], open: [], cwd: '/work/project' }] }], [], [{ id: 'project', path: '/work/project', name: 'Project' }], 0, 200)
    expect(events[0]).toMatchObject({ paneId: null, projectId: 'project', usd: null, context: null })
  })
})
