import { describe, expect, it } from 'vitest'
import { classifyClaudeTail, classifyCodexTail, cutByRestart } from './transcript-tail'

const at = (s: number) => new Date(Date.UTC(2026, 8, 15, 6, 20, s)).toISOString()
const ms = (s: number) => Date.parse(at(s))
const j = (rows: unknown[]) => rows.map((r) => JSON.stringify(r))

// Claude records, shaped like real session .jsonl entries (see the 15 Sep dump).
const prompt = (s: number, text: string) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })
const toolResult = (s: number) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } })
const assistant = (s: number, content: unknown[], stop: string | null) => ({ type: 'assistant', timestamp: at(s), message: { id: `m${s}`, role: 'assistant', stop_reason: stop, content } })
const text = (t: string) => ({ type: 'text', text: t })
const thinking = { type: 'thinking', thinking: '…' }
const toolUse = { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }
const system = (s: number, subtype: string) => ({ type: 'system', subtype, timestamp: at(s) })
const attachment = (s: number) => ({ type: 'attachment', timestamp: at(s), attachment: { type: 'x' } })

describe('classifyClaudeTail (D38)', () => {
  it('a tool call with no result is cut', () => {
    const v = classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [thinking], 'tool_use'), assistant(3, [toolUse], 'tool_use')]))
    expect(v).toEqual({ cut: true, lastAt: ms(3), reason: 'stopped at a tool call with no result', lastTool: 'Bash', toolInFlight: true })
  })

  it('a tool result with no reply is cut, attachments after it notwithstanding', () => {
    const v = classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [toolUse], 'tool_use'), toolResult(3), attachment(3), attachment(3)]))
    expect(v).toMatchObject({ cut: true, lastAt: ms(3), reason: 'stopped after a tool result, before replying' })
  })

  it('a reply cut mid-stream (no stop reason yet) is cut', () => {
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [text('Starting')], null)]))).toMatchObject({ cut: true, reason: 'reply cut off mid-stream' })
  })

  it('a prompt never answered is cut', () => {
    expect(classifyClaudeTail(j([assistant(1, [text('Done.')], 'end_turn'), system(1, 'turn_duration'), prompt(2, 'and now this')]))).toMatchObject({ cut: true, lastAt: ms(2), reason: 'a prompt was never answered' })
  })

  it('a turn that ended is not cut: end_turn, or the turn_duration marker after a tool call', () => {
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [text('Looks good.')], 'end_turn'), system(3, 'stop_hook_summary'), system(3, 'turn_duration')]))).toMatchObject({ cut: false, lastAt: ms(2) })
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [toolUse], 'tool_use'), system(3, 'turn_duration')]))).toMatchObject({ cut: false })
  })

  it('a question handed back to the human (end_turn) is not cut', () => {
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [text('Which one?')], 'end_turn')])).cut).toBe(false)
  })

  it('a user interrupt is not cut', () => {
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [toolUse], 'tool_use'), prompt(3, '[Request interrupted by user for tool use]')])).cut).toBe(false)
  })

  it('harness records are not prompts: meta, compact summaries, command output, sidechains', () => {
    const meta = { type: 'user', isMeta: true, timestamp: at(5), message: { role: 'user', content: 'x' } }
    const cmd = prompt(5, '<command-name>/clear</command-name>')
    const side = { ...assistant(6, [toolUse], 'tool_use'), isSidechain: true }
    expect(classifyClaudeTail(j([prompt(1, 'go'), assistant(2, [text('ok')], 'end_turn'), meta, cmd, side])).cut).toBe(false)
  })

  it('an empty or garbage window has no turn', () => {
    expect(classifyClaudeTail([])).toEqual({ cut: false, lastAt: null, reason: 'no turn recorded' })
    expect(classifyClaudeTail(['{not json', ''])).toMatchObject({ cut: false, lastAt: null })
  })
})

const ev = (s: number, type: string, extra: Record<string, unknown> = {}) => ({ type: 'event_msg', timestamp: at(s), payload: { type, ...extra } })
const msg = (s: number, t: string) => ({ type: 'response_item', timestamp: at(s), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] } })

describe('classifyCodexTail (D38)', () => {
  it('task_started with no task_complete is cut', () => {
    expect(classifyCodexTail(j([ev(1, 'task_started'), msg(2, 'working…')]))).toEqual({ cut: true, lastAt: ms(2), reason: 'the task never completed' })
  })
  it('task_complete or turn_aborted ends the turn', () => {
    expect(classifyCodexTail(j([ev(1, 'task_started'), ev(2, 'task_complete', { last_agent_message: 'done' })])).cut).toBe(false)
    expect(classifyCodexTail(j([ev(1, 'task_started'), ev(2, 'turn_aborted')])).cut).toBe(false)
  })
  it('the latest lifecycle event wins', () => {
    expect(classifyCodexTail(j([ev(1, 'task_started'), ev(2, 'task_complete'), ev(3, 'task_started')])).cut).toBe(true)
  })
  it('no lifecycle event: no turn', () => {
    expect(classifyCodexTail(j([msg(1, 'hi')]))).toMatchObject({ cut: false, lastAt: null })
  })
})

describe('cutByRestart', () => {
  const boot = ms(30)
  it('only a cut before the boot, within the horizon', () => {
    expect(cutByRestart({ cut: true, lastAt: ms(3), reason: '' }, boot, ms(40), 60 * 60_000)).toBe(true)
    expect(cutByRestart({ cut: true, lastAt: ms(35), reason: '' }, boot, ms(40), 60 * 60_000)).toBe(false) // worked since the boot
    expect(cutByRestart({ cut: false, lastAt: ms(3), reason: '' }, boot, ms(40), 60 * 60_000)).toBe(false)
    expect(cutByRestart({ cut: true, lastAt: null, reason: '' }, boot, ms(40), 60 * 60_000)).toBe(false)
    expect(cutByRestart({ cut: true, lastAt: ms(3), reason: '' }, boot, ms(3) + 2 * 60 * 60_000, 60 * 60_000)).toBe(false) // history
  })
})

describe('last tool before the cut (154, for the Continue line)', () => {
  const ts = (n: number) => new Date(Date.UTC(2026, 8, 15, 6, 0, n)).toISOString()
  it('Claude: the tool whose result never got a reply, or the last one before a mid-stream cut', () => {
    const rows = [
      { type: 'user', timestamp: ts(1), message: { role: 'user', content: 'go' } },
      { type: 'assistant', timestamp: ts(2), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'Read', input: {} }, { type: 'tool_use', id: 'b', name: 'Edit', input: {} }] } },
      { type: 'user', timestamp: ts(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] } },
    ]
    expect(classifyClaudeTail(rows.map((r) => JSON.stringify(r))).lastTool).toBe('Edit')
    const midStream = [...rows, { type: 'assistant', timestamp: ts(4), message: { role: 'assistant', stop_reason: null, content: [{ type: 'text', text: 'Now' }] } }]
    expect(classifyClaudeTail(midStream.map((r) => JSON.stringify(r)))).toMatchObject({ cut: true, lastTool: 'Edit' })
    const prompt = [{ type: 'user', timestamp: ts(1), message: { role: 'user', content: 'go' } }]
    expect(classifyClaudeTail(prompt.map((r) => JSON.stringify(r))).lastTool).toBeUndefined()
  })
  it('Codex: the last function call (or shell call) of the open task', () => {
    const rows = [
      { type: 'event_msg', timestamp: ts(1), payload: { type: 'task_started' } },
      { type: 'response_item', timestamp: ts(2), payload: { type: 'function_call', name: 'apply_patch', arguments: '{}' } },
      { type: 'response_item', timestamp: ts(3), payload: { type: 'local_shell_call', action: {} } },
    ]
    expect(classifyCodexTail(rows.map((r) => JSON.stringify(r)))).toMatchObject({ cut: true, lastTool: 'shell' })
    expect(classifyCodexTail(rows.slice(0, 2).map((r) => JSON.stringify(r)))).toMatchObject({ cut: true, lastTool: 'apply_patch' })
  })
})


it('r2: Codex metadata cannot refresh old activity, and tool results/endings clear in-flight evidence', () => {
  const call = { type: 'response_item', timestamp: at(2), payload: { type: 'function_call', name: 'exec_command', call_id: 'c' } }
  const rows = [ev(1, 'task_started'), call, ev(25, 'token_count'), { type: 'turn_context', timestamp: at(26), payload: {} }]
  expect(classifyCodexTail(j(rows))).toMatchObject({ cut: true, lastAt: ms(2), toolInFlight: true })
  const result = { type: 'response_item', timestamp: at(27), payload: { type: 'function_call_output', call_id: 'c', output: 'done' } }
  expect(classifyCodexTail(j([...rows, result])).toolInFlight).not.toBe(true)
  expect(classifyCodexTail(j([...rows, ev(28, 'task_complete')])).cut).toBe(false)
  expect(classifyCodexTail(j([...rows, ev(28, 'task_started')])).toolInFlight).not.toBe(true)
  expect(classifyClaudeTail(j([assistant(2, [toolUse], 'tool_use'), toolResult(3)])).toolInFlight).not.toBe(true)
})
