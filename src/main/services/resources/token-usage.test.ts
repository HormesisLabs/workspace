import { describe, it, expect } from 'vitest'
import {
  ClaudeTranscriptParser, CodexRolloutParser, claudeCountsInWindow, codexCountsInWindow, parseClaudeTranscript, parseCodexRollout, splitLines, workingMsInWindow,
} from './token-usage'

const T0 = Date.parse('2026-09-15T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const W = { start: T0, end: T0 + 3600_000 }

const claudeLine = (id: string, at: number, usage: Record<string, number>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), cwd: '/w/p', message: { id, model: 'claude-opus-5', usage }, ...extra })

describe('parseClaudeTranscript', () => {
  it('counts one API message once, keeping the largest counters across its records', () => {
    const lines = [
      claudeLine('msg_1', T0 + 1000, { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 10 }),
      claudeLine('msg_1', T0 + 1500, { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 85 }),
      claudeLine('msg_2', T0 + 2000, { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 5100, output_tokens: 20 }),
    ]
    const r = parseClaudeTranscript(lines)
    expect(r.messages).toHaveLength(2)
    expect(r.cwd).toBe('/w/p')
    const c = claudeCountsInWindow(r.messages, W)
    expect(c).toEqual({ freshIn: 103, cacheWrite: 100, cacheRead: 10100, out: 105, turns: 2 })
  })

  it('ignores records without usage, without an id, malformed lines and non-assistant types', () => {
    const lines = [
      '{"type":"user","timestamp":"2026-09-15T10:00:01.000Z","message":{"role":"user","content":"usage?"}}',
      JSON.stringify({ type: 'assistant', timestamp: iso(T0), message: { id: 'msg_x' } }),
      JSON.stringify({ type: 'assistant', timestamp: iso(T0), message: { usage: { output_tokens: 5 } } }),
      '{not json "usage"',
      '',
    ]
    expect(parseClaudeTranscript(lines).messages).toHaveLength(0)
  })

  it('windows by message timestamp, start inclusive and end exclusive', () => {
    const lines = [
      claudeLine('a', T0 - 1, { output_tokens: 1 }),
      claudeLine('b', T0, { output_tokens: 2 }),
      claudeLine('c', W.end - 1, { output_tokens: 4 }),
      claudeLine('d', W.end, { output_tokens: 8 }),
    ]
    expect(claudeCountsInWindow(parseClaudeTranscript(lines).messages, W).out).toBe(6)
  })

  it('reads working time from turn_duration records and clips to the window', () => {
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 120_000, timestamp: iso(T0 + 60_000) }),
      JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 30_000, timestamp: iso(T0 + 600_000) }),
    ]
    const r = parseClaudeTranscript(lines)
    expect(r.turns).toHaveLength(2)
    // First turn ran T0-60s..T0+60s: only 60s inside the window.
    expect(workingMsInWindow(r.turns, W)).toBe(90_000)
  })
})

const codexEvent = (type: string, at: number, payload: Record<string, unknown>): string =>
  JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload: { type, ...payload } })
const tokenCount = (at: number, input: number, cached: number, out: number, extra: Record<string, unknown> = {}): string =>
  codexEvent('token_count', at, { info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: out }, last_token_usage: {} }, ...extra })

describe('parseCodexRollout', () => {
  it('takes the session cwd from session_meta and totals as cumulative samples', () => {
    const lines = [
      JSON.stringify({ timestamp: iso(T0), type: 'session_meta', payload: { id: 'x', cwd: '/w/billy' } }),
      tokenCount(T0 + 1000, 1000, 800, 50),
      tokenCount(T0 + 2000, 2500, 2100, 120),
    ]
    const r = parseCodexRollout(lines)
    expect(r.cwd).toBe('/w/billy')
    expect(r.samples).toHaveLength(2)
    const c = codexCountsInWindow(r.samples, W)
    // fresh = input - cached; the first sample's whole total counts (no prior).
    expect(c).toEqual({ freshIn: 200 + 200, cacheWrite: 0, cacheRead: 800 + 1300, out: 120, turns: 2 })
  })

  it('charges only the delta inside the window, with the pre-window total as the baseline', () => {
    const lines = [tokenCount(T0 - 5000, 10_000, 9_000, 400), tokenCount(T0 + 5000, 10_600, 9_500, 450), tokenCount(T0 + 6000, 10_600, 9_500, 450)]
    const c = codexCountsInWindow(parseCodexRollout(lines).samples, W)
    expect(c).toEqual({ freshIn: 100, cacheWrite: 0, cacheRead: 500, out: 50, turns: 1 })
  })

  it('treats a decreasing total as a restarted process counted from zero', () => {
    const lines = [tokenCount(T0 + 1000, 5000, 4000, 100), tokenCount(T0 + 2000, 300, 100, 10)]
    const c = codexCountsInWindow(parseCodexRollout(lines).samples, W)
    expect(c).toEqual({ freshIn: 1000 + 200, cacheWrite: 0, cacheRead: 4000 + 100, out: 110, turns: 2 })
  })

  it('skips token_count events without usage info (rate-limit-only updates)', () => {
    const lines = [codexEvent('token_count', T0 + 1000, { info: null, rate_limits: { primary: { used_percent: 12 } } })]
    expect(parseCodexRollout(lines).samples).toHaveLength(0)
  })

  it('pairs task_started with task_complete or turn_aborted and reports open turns', () => {
    const lines = [
      codexEvent('task_started', T0 + 1000, { turn_id: 't1' }),
      codexEvent('task_complete', T0 + 31_000, { turn_id: 't1' }),
      codexEvent('task_started', T0 + 40_000, { turn_id: 't2' }),
      codexEvent('turn_aborted', T0 + 45_000, { turn_id: 't2' }),
      codexEvent('task_started', T0 + 50_000, { turn_id: 't3' }),
      codexEvent('task_complete', T0 + 60_000, { turn_id: 'never-started' }),
    ]
    const r = parseCodexRollout(lines)
    expect(r.turns).toEqual([{ start: T0 + 1000, end: T0 + 31_000 }, { start: T0 + 40_000, end: T0 + 45_000 }])
    expect(r.open).toEqual([T0 + 50_000])
  })
})

describe('workingMsInWindow', () => {
  it('merges overlapping intervals so an agent never exceeds wall-clock time', () => {
    const turns = [
      { start: T0, end: T0 + 100_000 },
      { start: T0 + 50_000, end: T0 + 150_000 },
      { start: T0 + 200_000, end: T0 + 210_000 },
    ]
    expect(workingMsInWindow(turns, W)).toBe(160_000)
  })

  it('drops intervals entirely outside the window', () => {
    expect(workingMsInWindow([{ start: T0 - 20, end: T0 - 10 }, { start: W.end, end: W.end + 5 }], W)).toBe(0)
  })
})

describe('splitLines', () => {
  it('yields each line without a trailing empty line', () => {
    expect([...splitLines('a\nb\n')]).toEqual(['a', 'b'])
    expect([...splitLines('a\nb')]).toEqual(['a', 'b'])
    expect([...splitLines('')]).toEqual([])
  })
})

describe('523 · a parser saved mid-file and restored ends where one fed the whole file does', () => {
  /** JSON round trip, as the ledger's file store keeps it. */
  const disk = <T>(x: T): unknown => JSON.parse(JSON.stringify(x))

  it('Claude: messages split across the save (one id on both sides), turns and cwd', () => {
    const lines = [
      claudeLine('msg_1', T0 + 1000, { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 10 }),
      JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 30_000, timestamp: iso(T0 + 31_000) }),
      claudeLine('msg_1', T0 + 1500, { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 85 }),
      claudeLine('msg_2', T0 + 2000, { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 5100, output_tokens: 20 }),
    ]
    const first = new ClaudeTranscriptParser()
    lines.slice(0, 2).forEach((l) => first.feed(l))
    const resumed = ClaudeTranscriptParser.from(disk(first.result()))!
    lines.slice(2).forEach((l) => resumed.feed(l))
    expect(resumed.result()).toEqual(parseClaudeTranscript(lines))
    expect(ClaudeTranscriptParser.from({ messages: 'no' })).toBeNull()
  })

  it('Codex: a turn open at the save closes after it, and the model carries over', () => {
    const lines = [
      JSON.stringify({ timestamp: iso(T0), type: 'session_meta', payload: { cwd: '/w/c' } }),
      JSON.stringify({ timestamp: iso(T0), type: 'turn_context', payload: { model: 'gpt-5.5' } }),
      codexEvent('task_started', T0 + 1000, { turn_id: 't1' }),
      tokenCount(T0 + 2000, 100, 50, 10),
      tokenCount(T0 + 3000, 200, 150, 30),
      codexEvent('task_complete', T0 + 31_000, { turn_id: 't1' }),
    ]
    const first = new CodexRolloutParser()
    lines.slice(0, 4).forEach((l) => first.feed(l))
    const resumed = CodexRolloutParser.from(disk(first.state()))!
    lines.slice(4).forEach((l) => resumed.feed(l))
    expect(resumed.result()).toEqual(parseCodexRollout(lines))
    expect(resumed.result().samples.every((s) => s.model === 'gpt-5.5')).toBe(true)
    expect(CodexRolloutParser.from({ samples: [], turns: [], open: [], cwd: 7, model: null })).toBeNull()
  })
})
