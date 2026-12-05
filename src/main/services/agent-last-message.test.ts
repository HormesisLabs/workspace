import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Exercise the real resolver with a test-owned provider root, never ~/.codex.
const providerRoot = vi.hoisted(() => ({ path: '' }))
vi.mock('./codex-discovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./codex-discovery')>()
  return { ...actual, resolveCodexRolloutPath: (path: string | undefined, id: string) => {
    if (!providerRoot.path) throw new Error('Test provider root was not initialized')
    return actual.resolveCodexRolloutPath(path, id, providerRoot.path)
  } }
})

vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))

/** Observes transcript reads. `vi.spyOn` cannot patch an ESM namespace, so the
 *  module is wrapped; `around` lets a test hold a read open. */
const tailHook = vi.hoisted(() => ({
  calls: 0,
  inFlight: 0,
  peak: 0,
  around: null as null | (() => Promise<void>),
  /** When set, reads resolve on a microtask with these lines — no I/O turn. */
  lines: null as null | string[],
}))
vi.mock('./conversation-tail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./conversation-tail')>()
  return {
    ...actual,
    readConversationTail: async (...args: Parameters<typeof actual.readConversationTail>) => {
      tailHook.calls++
      tailHook.inFlight++
      tailHook.peak = Math.max(tailHook.peak, tailHook.inFlight)
      try {
        if (tailHook.around) await tailHook.around()
        if (tailHook.lines) return { lines: tailHook.lines, omitted: false }
        return await actual.readConversationTail(...args)
      } finally {
        tailHook.inFlight--
      }
    },
  }
})

import {
  clampMaxChars,
  extractClaudeLastMessage,
  extractCodexLastMessage,
  readAgentLastMessage,
  clearLastMessageCacheForTest,
  setParseProbeForTest,
  LAST_MESSAGE_DEFAULT_CHARS,
  LAST_MESSAGE_MAX_CHARS,
} from './agent-last-message'

const at = (s: number) => new Date(Date.UTC(2026, 8, 14, 10, 0, s)).toISOString()
const ms = (s: number) => Date.parse(at(s))
const j = (rows: unknown[]) => rows.map((r) => JSON.stringify(r))

// ── Claude records, shaped like real session .jsonl entries ──────────────────
const prompt = (s: number, text: string) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })
const toolResult = (s: number) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } })
const assistant = (s: number, content: unknown[], stop: string | null, id = `msg-${s}`) =>
  ({ type: 'assistant', timestamp: at(s), message: { id, role: 'assistant', stop_reason: stop, content } })
const text = (t: string) => ({ type: 'text', text: t })
const toolUse = { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }
const system = (s: number, subtype: string) => ({ type: 'system', subtype, timestamp: at(s) })

describe('extractClaudeLastMessage', () => {
  it('569: retains the latest real model across a synthetic limit error', () => {
    expect(extractClaudeLastMessage(j([
      { type: 'assistant', message: { model: 'claude-opus-5-5[1m]', content: [text('Done')] } },
      { type: 'assistant', isApiErrorMessage: true, timestamp: at(2), message: { model: '<synthetic>', content: [text("You've reached your usage limit")] } },
    ]))).toMatchObject({ observedModel: 'claude-opus-5-5[1m]', limitStop: { kind: 'usage' } })
  })
  it('a turn that ended: final text, its time, turnEnded', () => {
    const r = extractClaudeLastMessage(j([
      prompt(1, 'review the patch'),
      assistant(2, [toolUse], 'tool_use'),
      toolResult(3),
      assistant(4, [text('Looks good.\n\nVERDICT: PASS')], 'end_turn'),
      system(5, 'stop_hook_summary'),
      system(5, 'turn_duration'),
    ]))
    expect(r).toEqual({ text: 'Looks good.\n\nVERDICT: PASS', timestamp: ms(4), turnEnded: true, turnStartedAt: ms(1), fromCurrentTurn: true })
  })

  it('mid-turn (last record is a tool call or its result): not ended, last prose still returned', () => {
    const rows = [prompt(1, 'go'), assistant(2, [text('Starting with the tests.')], 'tool_use'), assistant(3, [toolUse], 'tool_use', 'msg-2')]
    expect(extractClaudeLastMessage(j(rows))).toMatchObject({ text: 'Starting with the tests.', turnEnded: false, fromCurrentTurn: true })
    expect(extractClaudeLastMessage(j([...rows, toolResult(4)])).turnEnded).toBe(false)
  })

  it('a newer prompt with no reply yet: turn not ended and the text is from the previous turn', () => {
    const r = extractClaudeLastMessage(j([prompt(1, 'first'), assistant(2, [text('VERDICT: PASS')], 'end_turn'), system(3, 'turn_duration'), prompt(10, 'review round 2')]))
    expect(r).toMatchObject({ text: 'VERDICT: PASS', turnEnded: false, turnStartedAt: ms(10), fromCurrentTurn: false })
  })

  it('joins the text parts of one message split across records (shared message.id)', () => {
    const r = extractClaudeLastMessage(j([
      prompt(1, 'go'),
      assistant(2, [{ type: 'thinking', thinking: '…' }], null, 'm'),
      assistant(3, [text('Part one.')], null, 'm'),
      assistant(4, [text('Part two.')], 'end_turn', 'm'),
    ]))
    expect(r.text).toBe('Part one.\n\nPart two.')
    expect(r.turnEnded).toBe(true)
  })

  it('ignores sidechain (subagent) records, meta and local-command user records', () => {
    const r = extractClaudeLastMessage(j([
      prompt(1, 'go'),
      assistant(2, [text('Main answer.')], 'end_turn'),
      { ...assistant(3, [text('subagent chatter')], 'end_turn'), isSidechain: true },
      { ...prompt(4, 'Caveat: meta'), isMeta: true },
    ]))
    expect(r).toMatchObject({ text: 'Main answer.', turnEnded: true, turnStartedAt: ms(1) })
    const cmd = extractClaudeLastMessage(j([prompt(1, 'go'), assistant(2, [text('Done.')], 'end_turn'), prompt(3, '<command-name>/cost</command-name>')]))
    expect(cmd.turnStartedAt).toBe(ms(1))
  })

  it('a turn the human interrupted counts as ended', () => {
    const r = extractClaudeLastMessage(j([prompt(1, 'go'), assistant(2, [text('Working')], 'tool_use'), { type: 'user', timestamp: at(3), message: { content: [text('[Request interrupted by user for tool use]')] } }]))
    expect(r.turnEnded).toBe(true)
  })

  it('no conversation in the window → all null; partial JSON lines are skipped', () => {
    expect(extractClaudeLastMessage(['{"type":"mode"}', '{"type":"assist'])).toEqual({ text: null, timestamp: null, turnEnded: null, turnStartedAt: null, fromCurrentTurn: null })
  })
})

// ── Codex rollout records ────────────────────────────────────────────────────
const ev = (s: number, payload: Record<string, unknown>) => ({ timestamp: at(s), type: 'event_msg', payload })
const item = (s: number, payload: Record<string, unknown>) => ({ timestamp: at(s), type: 'response_item', payload })
const codexMsg = (s: number, role: string, t: string) => item(s, { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: t }] })

describe('extractCodexLastMessage', () => {
  it('task_complete ends the turn and its last_agent_message is the final text', () => {
    const r = extractCodexLastMessage(j([
      ev(1, { type: 'task_started', turn_id: 'a' }),
      codexMsg(1, 'user', 'review'),
      codexMsg(3, 'assistant', 'Checking.'),
      item(4, { type: 'custom_tool_call', name: 'exec' }),
      codexMsg(5, 'assistant', 'VERDICT: FAIL — fix the race'),
      ev(6, { type: 'task_complete', turn_id: 'a', last_agent_message: 'VERDICT: FAIL — fix the race' }),
    ]))
    expect(r).toEqual({ text: 'VERDICT: FAIL — fix the race', timestamp: ms(6), turnEnded: true, turnStartedAt: ms(1), fromCurrentTurn: true })
  })

  it('running turn: not ended; text from an earlier turn is flagged as not current', () => {
    const r = extractCodexLastMessage(j([
      ev(1, { type: 'task_started', turn_id: 'a' }),
      ev(2, { type: 'task_complete', turn_id: 'a', last_agent_message: 'Old report.' }),
      ev(10, { type: 'task_started', turn_id: 'b' }),
      item(11, { type: 'reasoning', encrypted_content: 'x' }),
    ]))
    expect(r).toMatchObject({ text: 'Old report.', turnEnded: false, turnStartedAt: ms(10), fromCurrentTurn: false })
  })

  it('an aborted turn is ended; a rollout with no turns is null', () => {
    expect(extractCodexLastMessage(j([ev(1, { type: 'task_started' }), codexMsg(2, 'assistant', 'Hm'), ev(3, { type: 'turn_aborted' })])).turnEnded).toBe(true)
    expect(extractCodexLastMessage(j([{ type: 'session_meta', payload: {} }])).text).toBeNull()
  })
})

describe('clampMaxChars', () => {
  it('defaults, floors and bounds', () => {
    expect(clampMaxChars(undefined)).toBe(LAST_MESSAGE_DEFAULT_CHARS)
    expect(clampMaxChars('abc')).toBe(LAST_MESSAGE_DEFAULT_CHARS)
    expect(clampMaxChars('250')).toBe(250)
    expect(clampMaxChars(0)).toBe(1)
    expect(clampMaxChars(10 ** 9)).toBe(LAST_MESSAGE_MAX_CHARS)
  })
})

describe('readAgentLastMessage (real files)', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-last-message-')); providerRoot.path = join(dir, 'provider-sessions') })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const write = (name: string, rows: unknown[]) => {
    const p = join(dir, name)
    writeFileSync(p, j(rows).join('\n') + '\n')
    return p
  }

  it('reads a Claude transcript and keeps the END of a long message', async () => {
    const long = `${'context '.repeat(1000)}VERDICT: PASS`
    const path = write('c.jsonl', [prompt(1, 'go'), assistant(2, [text(long)], 'end_turn')])
    const r = await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: 'c' }, 100, { resolvePath: async () => path })
    expect(r).toMatchObject({ found: true, conversationId: 'c', truncated: true, totalChars: long.length, turnEnded: true })
    if (!r.found) throw new Error('unreachable')
    expect(r.text).toHaveLength(100)
    expect(r.text!.endsWith('VERDICT: PASS')).toBe(true)
  })

  it('reaches past bulky tool output beyond the first tail window', async () => {
    const bulk = 'x'.repeat(1.5 * 1024 * 1024)
    const path = write('big.jsonl', [
      prompt(1, 'go'),
      assistant(2, [text('The final report.')], 'tool_use'),
      assistant(3, [toolUse], 'tool_use', 'msg-2'),
      { type: 'user', timestamp: at(4), message: { content: [{ type: 'tool_result', tool_use_id: 't', content: bulk }] } },
    ])
    const r = await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: 'c' }, 4000, { resolvePath: async () => path })
    expect(r).toMatchObject({ found: true, text: 'The final report.', turnEnded: false })
  })

  it('630: a stopped mid-turn rollout is unknown after restart, including a cached read', async () => {
    const path = write('interrupted.jsonl', [ev(1, { type: 'task_started', turn_id: 'old' }), codexMsg(2, 'assistant', 'Still working')])
    utimesSync(path, ms(2) / 1000, ms(2) / 1000)
    let startedAt = ms(0)
    const deps = { resolvePath: async () => path, codexRuntime: () => ({ startedAt, lastOutputAt: ms(2), absent: false, now: ms(2) + 17 * 3600_000 }) }
    expect(await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 100, deps)).toMatchObject({ codexTurn: { state: 'working' } })
    startedAt = ms(2) + 16 * 3600_000
    expect(await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 100, deps)).toMatchObject({ codexTurn: null, turnEnded: null, fromCurrentTurn: false })
  })

  it.each([
    [true, 0, true], [false, 0, false], [true, 599_000, false],
  ])('630: quiet rollout recovery requires confirmed absence and no recent output (%s, %s)', async (absent, outputOffset, stale) => {
    const path = write('quiet.jsonl', [ev(1, { type: 'task_started', turn_id: 'a' })])
    utimesSync(path, ms(1) / 1000, ms(1) / 1000)
    const deps = { resolvePath: async () => path, codexRuntime: () => ({ startedAt: ms(0), lastOutputAt: ms(1) + outputOffset, absent, now: ms(1) + 600_000 }) }
    const result = await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 100, deps)
    expect(result).toMatchObject({ codexTurn: stale ? null : { state: 'working' } })
    if (stale) expect(result).toMatchObject({ turnEnded: null })
  })

  it('630: new rollout activity survives an old working event and an absence observation', async () => {
    const path = write('heartbeat.jsonl', [ev(1, { type: 'task_started', turn_id: 'a' }), ev(600, { type: 'token_count' })])
    utimesSync(path, ms(600) / 1000, ms(600) / 1000)
    const deps = { resolvePath: async () => path, codexRuntime: () => ({ startedAt: ms(0), lastOutputAt: ms(1), absent: true, now: ms(601) }) }
    expect(await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 100, deps)).toMatchObject({ codexTurn: { state: 'working' } })
  })

  it('reads a Codex rollout', async () => {
    const path = write('rollout.jsonl', [ev(1, { type: 'task_started' }), ev(2, { type: 'task_complete', last_agent_message: 'Done.' })])
    const r = await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 4000, { resolvePath: async () => path })
    expect(r).toMatchObject({ found: true, conversationId: 'x', text: 'Done.', turnEnded: true, truncated: false, totalChars: 5 })
    expect(r).not.toHaveProperty('codexCompletedTurns')
    const internal = await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 1, { resolvePath: async () => path, includeCompletedTurns: true })
    expect(internal).toMatchObject({ text: '.', codexHistoryComplete: true, codexCompletedTurns: [{ text: 'Done.', startedAt: ms(1), at: ms(2) }] })
  })

  it('explains why nothing was found instead of throwing', async () => {
    expect(await readAgentLastMessage({ paneKind: 'claude' })).toEqual({ found: false, conversationId: null, reason: expect.stringMatching(/no conversation id/) })
    expect(await readAgentLastMessage({ paneKind: 'codex', codexSessionId: 'x' }, 10, { resolvePath: async () => null }))
      .toMatchObject({ found: false, conversationId: 'x', reason: 'transcript file not found' })
    expect(await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: 'c' }, 10, { resolvePath: async () => join(dir, 'vanished.jsonl') }))
      .toMatchObject({ found: false, reason: expect.stringMatching(/unreadable/) })
  })

  it.each(['missing-meta', 'guardian', 'wrong-session'])('rejects %s persisted transcripts instead of reading their answer', async kind => {
    const id = '00000000-0000-4000-8000-000000000186'
    const records: unknown[] = [ev(1, {type:'task_complete',last_agent_message:'untrusted fixture answer'})]
    if (kind !== 'missing-meta') records.unshift({type:'session_meta',payload:{
      id: kind === 'wrong-session' ? '00000000-0000-4000-8000-000000000187' : id,
      source: kind === 'guardian' ? {subagent:{other:'guardian'}} : 'cli',
    }})
    const path = write('rejected.jsonl', records)
    expect(await readAgentLastMessage({paneKind:'codex',codexSessionId:id,codexRolloutPath:path}))
      .toMatchObject({found:false,reason:'transcript file not found'})
  })

  it('uses the persisted Codex rollout path and the Claude cwd when resolving by default', async () => {
    const path = write('rollout-2026-09-14T10-00-00-00000000-0000-4000-8000-000000000186.jsonl', [{ type: 'session_meta', payload: { id: '00000000-0000-4000-8000-000000000186', source: 'cli', cwd: '/fixture' } }, ev(1, { type: 'task_started' }), ev(2, { type: 'task_complete', last_agent_message: 'Hi' })])
    const r = await readAgentLastMessage({ paneKind: 'codex', codexSessionId: '00000000-0000-4000-8000-000000000186', codexRolloutPath: path })
    expect(r).toMatchObject({ found: true, text: 'Hi' })
  })
})

describe('readAgentLastMessage under polling (bounded work)', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-last-message-poll-'))
    providerRoot.path = join(dir, 'provider-sessions')
    clearLastMessageCacheForTest()
    Object.assign(tailHook, { calls: 0, inFlight: 0, peak: 0, around: null, lines: null })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    Object.assign(tailHook, { around: null, lines: null })
    setParseProbeForTest(null)
  })

  const write = (name: string, rows: unknown[]) => {
    const p = join(dir, name)
    writeFileSync(p, j(rows).join('\n') + '\n')
    return p
  }

  it('256: polling a growing Codex rollout carries lifecycle evidence through the real bounded reader/cache', async () => {
    const rows = [ev(1, { type: 'task_started', turn_id: 'a' }), ev(2, { type: 'task_complete', turn_id: 'a' })]
    const path = write('codex.jsonl', rows)
    const pane = { paneKind: 'codex', codexSessionId: 'c' }
    const opts = { resolvePath: async () => path }
    expect(await readAgentLastMessage(pane, 1, opts)).toMatchObject({ codexTurn: { state: 'idle', at: Date.parse(at(2)) } })
    expect(await readAgentLastMessage(pane, 1, opts)).toMatchObject({ codexTurn: { state: 'idle' } })
    expect(tailHook.calls).toBe(1)
    rows.push(ev(3, { type: 'task_started', turn_id: 'b' }))
    writeFileSync(path, j(rows).join('\n') + '\n')
    expect(await readAgentLastMessage(pane, 1, opts)).toMatchObject({ codexTurn: { state: 'working', turnId: 'b' } })
    rows.push(ev(4, { type: 'turn_aborted', turn_id: 'b' }))
    writeFileSync(path, j(rows).join('\n') + '\n')
    expect(await readAgentLastMessage(pane, 1, opts)).toMatchObject({ codexTurn: { state: 'idle', at: Date.parse(at(4)) } })
    expect(tailHook.calls).toBe(3)
  })

  it('an unchanged transcript is answered from cache; a changed one is read again', async () => {
    const path = write('c.jsonl', [prompt(1, 'go'), assistant(2, [text('first')], 'end_turn')])
    const pane = { paneKind: 'claude', claudeSessionId: 'c' }
    const opts = { resolvePath: async () => path }
    expect(await readAgentLastMessage(pane, 4000, opts)).toMatchObject({ text: 'first' })
    expect(await readAgentLastMessage(pane, 4000, opts)).toMatchObject({ text: 'first' })
    expect(await readAgentLastMessage(pane, 4000, opts)).toMatchObject({ text: 'first' })
    expect(tailHook.calls).toBe(1)
    writeFileSync(path, j([prompt(1, 'go'), assistant(2, [text('first')], 'end_turn'), prompt(3, 'again'), assistant(4, [text('second, longer')], 'end_turn')]).join('\n') + '\n')
    expect(await readAgentLastMessage(pane, 4000, opts)).toMatchObject({ text: 'second, longer', turnEnded: true })
    expect(tailHook.calls).toBe(2)
  })

  it('488 a founder-sized unchanged fleet does not churn the cache, and larger requests retain exact lengths', async () => {
    const paths = Array.from({ length: 1200 }, (_, i) => write(`fleet${i}.jsonl`, [assistant(2, [text('x'.repeat(2000))], 'end_turn')]))
    for (let pass = 0; pass < 2; pass++) for (const [i, path] of paths.entries()) {
      expect(await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: `fleet${i}` }, 600, { resolvePath: async () => path })).toMatchObject({ text: 'x'.repeat(600), totalChars: 2000, truncated: true })
    }
    expect(tailHook.calls).toBe(1200)
    expect(await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: 'fleet0' }, 4000, { resolvePath: async () => paths[0] })).toMatchObject({ text: 'x'.repeat(2000), totalChars: 2000, truncated: false })
  })

  it('488 bounds cached message bytes and preserves UTF-16 suffixes on cache hits', async () => {
    const paths = Array.from({ length: 16 }, (_, i) => write(`large${i}.jsonl`, [assistant(2, [text('x'.repeat(300_000))], 'end_turn')]))
    for (const [i, path] of paths.entries()) await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: `large${i}` }, 400_000, { resolvePath: async () => path })
    expect(tailHook.calls).toBe(16)
    await readAgentLastMessage({ paneKind: 'claude', claudeSessionId: 'large0' }, 400_000, { resolvePath: async () => paths[0] })
    expect(tailHook.calls).toBe(17) // byte limit evicts before the entry-count limit
    const path = write('unicode.jsonl', [assistant(2, [text('💡')], 'end_turn')])
    const pane = { paneKind: 'claude' as const, claudeSessionId: 'unicode' }
    for (let n = 0; n < 2; n++) expect(await readAgentLastMessage(pane, 1, { resolvePath: async () => path })).toMatchObject({ text: '💡'.slice(-1), totalChars: 2, truncated: true })
  })

  it('a burst of polls reads at most two transcripts at a time', async () => {
    tailHook.around = () => new Promise((r) => setTimeout(r, 5))
    const paths = Array.from({ length: 12 }, (_, i) => write(`t${i}.jsonl`, [prompt(1, 'go'), assistant(2, [text(`report ${i}`)], 'end_turn')]))
    const results = await Promise.all(paths.map((p, i) => readAgentLastMessage({ paneKind: 'claude', claudeSessionId: `s${i}` }, 4000, { resolvePath: async () => p })))
    expect(results.map((r) => (r.found ? r.text : null))).toEqual(paths.map((_, i) => `report ${i}`))
    expect(tailHook.peak).toBeLessThanOrEqual(2)
    expect(tailHook.peak).toBeGreaterThan(0)
  })

  it('parses run in separate event-loop turns, so a burst never stacks into one task', async () => {
    // Reads that complete together (here: on the same microtask) used to parse
    // back to back in one task. Count event-loop turns with a setImmediate
    // spinner and record the turn each parse starts in.
    const paths = Array.from({ length: 4 }, (_, i) => write(`p${i}.jsonl`, []))
    tailHook.lines = j([prompt(1, 'go'), assistant(2, [text('r')], 'end_turn')])
    let turn = 0
    let spinning = true
    const spin = () => { turn++; if (spinning) setImmediate(spin) }
    setImmediate(spin)
    const turns: number[] = []
    setParseProbeForTest(() => turns.push(turn))
    await Promise.all(paths.map((p, i) => readAgentLastMessage({ paneKind: 'claude', claudeSessionId: `q${i}` }, 4000, { resolvePath: async () => p })))
    spinning = false
    expect(turns).toHaveLength(4)
    expect(new Set(turns).size).toBe(4)
  })
})


describe('256 Codex lifecycle metadata (independent of final text)', () => {
  const record = (type: string, at: number, payload: Record<string, unknown>) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), payload })
  const event = (type: string, at: number, turn_id = 'a') => record('event_msg', at, { type, turn_id })
  const turn = (rows: string[]) => extractCodexLastMessage(rows, true).codexTurn
  it('uses the measured Growth PM completion time, not the preceding final-answer time', () => {
    const end = Date.parse('2026-09-29T11:06:44.983Z')
    expect(turn([
      event('task_started', Date.parse('2026-09-29T10:58:37.331Z')),
      record('response_item', end - 41, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] }),
      event('task_complete', end),
    ])).toEqual({ state: 'idle', at: end, turnId: 'a' })
  })
  it.each(['task_complete', 'turn_aborted'])('%s with no final message is end evidence', type => {
    expect(turn([event('task_started', 100), event(type, 200)])).toEqual({ state: 'idle', at: 200, turnId: 'a' })
  })
  it('new start invalidates an old final; late completion for the old turn cannot end the new one', () => {
    expect(turn([event('task_complete', 100), event('task_started', 200, 'b'), event('task_complete', 300)])).toEqual({ state: 'working', at: 200, turnId: 'b' })
  })
  it.each(['reasoning','custom_tool_call','custom_tool_call_output','function_call','function_call_output'])('a bounded tail containing %s proves work without the start record', type => {
    expect(turn([record('turn_context', 100, { turn_id: 'b' }), record('response_item', 200, { type })])).toEqual({ state: 'working', at: 200, turnId: 'b' })
  })
  it('partial/invalid-timestamp/usage records never invent a completion', () => {
    expect(turn(['null', '42', '{"type":', record('event_msg', 100, { type: 'token_count' }), JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })])).toBeNull()
  })
})

it('retains each task_complete answer before a later turn, without borrowing commentary or aborted text', () => {
  const lines = [
    { timestamp: '2026-10-26T00:00:00Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'a' } },
    { timestamp: '2026-10-26T00:00:01Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'a', last_agent_message: 'answer A' } },
    { timestamp: '2026-10-26T00:00:02Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'b' } },
    { timestamp: '2026-10-26T00:00:03Z', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'b' } },
    { timestamp: '2026-10-26T00:00:04Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'c' } },
    { timestamp: '2026-10-26T00:00:05Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'c', last_agent_message: 'answer C' } },
  ].map(row => JSON.stringify(row))
  expect(extractCodexLastMessage(lines, true)).toMatchObject({ codexCompletedTurns: [
    { turnId: 'a', at: Date.parse('2026-10-26T00:00:01Z'), text: 'answer A' },
    { turnId: 'b', at: Date.parse('2026-10-26T00:00:03Z'), text: null, aborted: true },
    { turnId: 'c', at: Date.parse('2026-10-26T00:00:05Z'), text: 'answer C' },
  ] })
})
