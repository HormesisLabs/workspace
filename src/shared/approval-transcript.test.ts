import { describe, expect, it } from 'vitest'
import { transcriptOutcome } from './approval-transcript'

// Line shapes copied from a real Claude Code 2.1.281 transcript (193 probe F:
// the human pressed "No" on the in-pane prompt), trimmed to the fields read.
const CMD = 'mkdir probe-dir && rmdir probe-dir && echo probe-done'
const INPUT = { command: CMD, description: 'Run probe test command' }
const USE = JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT', name: 'Bash', input: INPUT }] } })
const REJECTED = JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.", is_error: true, tool_use_id: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT' }] } })
const RAN = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'probe-done', is_error: false, tool_use_id: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT' }] } })

describe('transcriptOutcome', () => {
  it('prompt still open: the tool_use is found, no result yet', () => {
    expect(transcriptOutcome([USE], 'Bash', INPUT)).toEqual({ toolUseId: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT', answered: false, rejected: false })
  })
  it('No / Esc in the pane: answered, rejected', () => {
    expect(transcriptOutcome([USE, REJECTED], 'Bash', INPUT)).toEqual({ toolUseId: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT', answered: true, rejected: true })
  })
  it('Yes in the pane: answered', () => {
    expect(transcriptOutcome([USE, RAN], 'Bash', INPUT).answered).toBe(true)
  })
  it('input key order does not matter (hook stdin vs transcript)', () => {
    expect(transcriptOutcome([USE], 'Bash', { description: 'Run probe test command', command: CMD }).toolUseId).toBe('toolu_01KyTMGzoSfWj5u5aCq1JTVT')
  })
  it('a different command with a result settles nothing', () => {
    expect(transcriptOutcome([USE, RAN], 'Bash', { command: 'ls', description: 'x' })).toEqual({ toolUseId: null, answered: false, rejected: false })
  })
  it('a SIBLING call\'s result (parallel tools) does not answer this prompt', () => {
    const sibling = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_sib', name: 'Read', input: { file_path: '/w/a' } }] } })
    const sibResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_sib', content: 'x' }] } })
    expect(transcriptOutcome([USE, sibling, sibResult], 'Bash', INPUT)).toEqual({ toolUseId: 'toolu_01KyTMGzoSfWj5u5aCq1JTVT', answered: false, rejected: false })
  })
  it('the newest identical call wins (a repeated command binds to its latest prompt)', () => {
    const second = USE.replace(/toolu_01KyTMGzoSfWj5u5aCq1JTVT/g, 'toolu_second')
    expect(transcriptOutcome([USE, RAN, second], 'Bash', INPUT)).toEqual({ toolUseId: 'toolu_second', answered: false, rejected: false })
  })
  it('unparseable and partial lines are skipped', () => {
    expect(transcriptOutcome(['{"type":"assis', 'not json', USE, REJECTED], 'Bash', INPUT).answered).toBe(true)
  })
})
