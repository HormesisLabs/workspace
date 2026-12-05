import { describe, expect, it } from 'vitest'
import { extractClaudeLastMessage, extractCodexLastMessage } from './agent-last-message'

const at = '2026-10-25T17:47:00Z'
const claude = (text: string, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' }, ...extra })
const event = (payload: object) => JSON.stringify({ type: 'event_msg', timestamp: at, payload })
describe('501: current provider limit stops', () => {
  it('detects a Claude model stop without a Stop hook', () => {
    expect(extractClaudeLastMessage([claude("You've reached your Fable limit · resets 6am", { isApiErrorMessage: true, error: 'rate_limit' })])).toHaveProperty('limitStop', { kind: 'model', model: 'Fable', at: Date.parse(at) })
  })
  it('replays the real AudioPolis synthetic stop (25 Oct 14:41 UTC)', () => {
    const r = JSON.stringify({ type: 'assistant', timestamp: '2026-10-25T14:41:05.212Z', isApiErrorMessage: true, error: 'rate_limit', isSidechain: false,
      message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: "You've reached your Fable limit. Run /usage-credits to continue or switch models with /model." }] } })
    expect(extractClaudeLastMessage([r]).limitStop).toEqual({ kind: 'model', model: 'Fable', at: 1792939265212 })
  })
  it('detects Codex structured rollout errors without an assistant message', () => {
    expect(extractCodexLastMessage([event({ type: 'task_started', turn_id: 'a' }), event({ type: 'error', message: "You've hit your usage limit. Try again later.", codex_error_info: 'UsageLimitExceeded' })])).toHaveProperty('limitStop', { kind: 'usage', at: Date.parse(at) })
  })
  it.each(["You've reached your limit · resets 6am", 'Rate limit reached', 'API Error: 429 rate limit exceeded', "You're out of usage credits."])('recognizes a provider error: %s', text => {
    expect(extractClaudeLastMessage([claude(text, { isApiErrorMessage: true, error: 'rate_limit' })]).limitStop?.kind).toBe('usage')
    expect(extractClaudeLastMessage([claude(text)]).limitStop).toBeUndefined()
  })
  it('settles Codex current-turn evidence, without attributing a late error to a new turn', () => {
    const started = event({ type: 'task_started', turn_id: 'new' })
    const error = event({ type: 'error', message: "You've hit your usage limit.", turn_id: 'new' })
    expect(extractCodexLastMessage([started, error], true).codexTurn).toMatchObject({ state: 'idle', turnId: 'new' })
    const late = event({ type: 'error', message: "You've hit your usage limit.", turn_id: 'old' })
    expect(extractCodexLastMessage([started, late], true)).toMatchObject({ codexTurn: { state: 'working', turnId: 'new' } })
    expect(extractCodexLastMessage([started, late], true).limitStop).toBeUndefined()
  })
  it('uses bounded-tail turn context and ignores an older turn completion', () => {
    const context = JSON.stringify({ type: 'turn_context', timestamp: at, payload: { turn_id: 'new' } })
    const error = (turn_id: string) => event({ type: 'error', message: "You've hit your usage limit.", turn_id })
    expect(extractCodexLastMessage([context, error('old')]).limitStop).toBeUndefined()
    expect(extractCodexLastMessage([context, error('new'), event({ type: 'task_complete', turn_id: 'old', last_agent_message: 'Done' })]).limitStop?.kind).toBe('usage')
  })
  it.each(['We should increase the limit.', 'The error was "You\'ve reached your Fable limit".', "You've reached your Fable limit · resets 6am"] )('does not classify ordinary assistant text: %s', text => {
    expect(extractClaudeLastMessage([claude(text)]).limitStop).toBeUndefined()
  })
  it('clears on a later prompt or assistant work, ignores sidechains and transient server throttling', () => {
    const stop = claude("You've reached your Fable limit", { isApiErrorMessage: true, error: 'rate_limit' })
    for (const tail of [claude('Working now'), JSON.stringify({ type: 'user', timestamp: '2026-10-25T18:00:00Z', message: { content: 'continue' } })]) expect(extractClaudeLastMessage([stop, tail]).limitStop).toBeUndefined()
    expect(extractClaudeLastMessage([claude("You've reached your Fable limit", { isApiErrorMessage: true, isSidechain: true, error: 'rate_limit' })]).limitStop).toBeUndefined()
    expect(extractClaudeLastMessage([claude('API Error: Server is temporarily limiting requests (not your usage limit)', { isApiErrorMessage: true, error: 'rate_limit' })]).limitStop).toBeUndefined()
    expect(extractCodexLastMessage([event({ type: 'error', message: "You've hit your usage limit.", codex_error_info: 'UsageLimitExceeded' }), event({ type: 'task_started', turn_id: 'b' })]).limitStop).toBeUndefined()
  })
})
