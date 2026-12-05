import { expect, it } from 'vitest'
import { codexEmptyComposer, codexPromptHash } from './codex-delivery-evidence'
import { extractCodexLastMessage } from './agent-last-message'

it('641: only a visibly empty Codex composer can revalidate an invalidated completion', () => {
  const screen = { lines: ['done', '› ', ''], cursorY: 1, cursorX: 2 }
  expect(codexEmptyComposer(screen)).toBe(true)
  expect(codexEmptyComposer({ ...screen, lines: ['done', '› Ask Codex to do anything', '? for shortcuts'] })).toBe(true)
  for (const lines of [['done', '› human draft'], ['esc to interrupt', '› '], ['done', '› ', 'continuation of draft'], ['done', '› [Pasted text #1]']]) {
    expect(codexEmptyComposer({ ...screen, lines })).toBe(false)
  }
  expect(codexEmptyComposer({ ...screen, cursorX: 3 })).toBe(false)
  expect(codexEmptyComposer(null)).toBe(false)
})

const event = (at: number, payload: object) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload })
const prompt = (at: number, text: string) => JSON.stringify({ type: 'response_item', timestamp: new Date(at).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
it('641: receipt hashes belong only to the completed turn, including a missing start marker', () => {
  const result = extractCodexLastMessage([
    prompt(100, 'first'), event(200, { type: 'task_complete', turn_id: 'one' }),
    event(300, { type: 'task_started', turn_id: 'two' }),
    prompt(310, '<environment_context>synthetic</environment_context>'), prompt(320, 'second'),
    event(400, { type: 'task_complete', turn_id: 'two' }),
    prompt(500, 'still running'),
  ], true)
  expect(result.codexCompletedTurns?.map(t => t.receipts)).toEqual([
    [{ at: 100, hash: codexPromptHash('first') }], [{ at: 320, hash: codexPromptHash('second') }],
  ])
})

it('641: a completion for another turn cannot claim receipt, and later receipts cannot travel back in time', () => {
  const result = extractCodexLastMessage([
    event(100, { type: 'task_started', turn_id: 'one' }), prompt(150, 'first'),
    event(200, { type: 'task_complete', turn_id: 'other' }),
    prompt(500, 'future'), event(400, { type: 'task_complete', turn_id: 'one' }),
  ], true)
  expect(result.codexCompletedTurns?.flatMap(t => t.receipts ?? [])).toEqual([])
})
