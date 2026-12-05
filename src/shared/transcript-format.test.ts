import { expect, it } from 'vitest'
import { formatCodexTranscript } from './transcript-format'

it('reads Codex response messages and tool calls, without duplicating event records', () => {
  const lines = [
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the bug' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: 'npm test' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Tests pass' }] } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Tests pass' } },
  ].map(x => JSON.stringify(x))
  const text = formatCodexTranscript([...lines, '{partial'])
  expect(text).toContain('› You\nFix the bug')
  expect(text).toContain('[tool: exec_command] npm test')
  expect(text.match(/Tests pass/g)).toHaveLength(1)
})

// 277: another agent's message handed over by a hook reads as FROM that agent; Workspace's own hook text is not shown;
// neither is ever "› You". Real entries recorded by claude 2.1.286 (agent-message-entry.fixtures.ts).
it('277: hook-delivered agent messages are attributed, never "› You"; the human\'s own prompt still is', async () => {
  const fixtures = (await import('./agent-message-entry.fixtures')).default
  const { formatTranscript } = await import('./transcript-format')
  const text = formatTranscript([fixtures.human_prompt, fixtures.attachment_posttool, fixtures.meta_stop_reason, fixtures.wake_task_notification].map((x) => JSON.stringify(x)))
  expect(text.match(/› You/g)).toHaveLength(1)
  expect(text).toContain('› You\nReply with exactly the word FIRST.')
  expect(text.match(/✉ From Lena T\. \(claude, pty-lead\) \(another agent, to this one\)\nStatus check from your lead/g)).toHaveLength(2)
  expect(text).not.toContain('During this turn') // the reminder is Workspace's text for the agent, not history
  expect(text).not.toContain('HW-MESSAGES')
})

it('277 r2: the pane history shows a mid-turn wake (queued_command) as from its sender, and none of Claude\'s hook bookkeeping', async () => {
  const fixtures = (await import('./agent-message-entry.fixtures')).default
  const { formatTranscript } = await import('./transcript-format')
  const text = formatTranscript([fixtures.queue_operation_enqueue, fixtures.queued_command_wake, fixtures.hook_success, fixtures.hook_system_message].map((x) => JSON.stringify(x)))
  expect(text).toMatch(/^✉ From Lena T\. \(claude, pty-lead\) \(another agent, to this one\)\nStatus check from your lead \(ref N1c283e3c\)/)
  expect(text.match(/✉ From/g)).toHaveLength(1)
  expect(text).not.toContain('› You')
  expect(text).not.toContain('HW-MESSAGES')
})
