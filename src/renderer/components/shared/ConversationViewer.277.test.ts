import { describe, it, expect } from 'vitest'
import { parseEntry } from './ConversationViewer'
import fixtures from '../../../shared/agent-message-entry.fixtures'

// 277: the conversation viewer shows another agent's hook-delivered message as "✉ from <agent>", hides Workspace's
// hook text, and keeps the human's own prompt as the user's. Real entries from claude 2.1.286.
describe('ConversationViewer.parseEntry (277)', () => {
  it('531: founder hook rows are user instructions, while a claimed sender name is still an agent', () => {
    const entry = (rows: object[]) => ({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PostToolUse', content: `BEGIN HW-MESSAGES-t\n${rows.map(r => JSON.stringify(r)).join('\n')}\nEND HW-MESSAGES-t` } })
    expect(parseEntry(entry([{ from: 'The user', origin: 'founder', body: 'Review the plan' }]))).toMatchObject({ kind: 'user', text: 'Review the plan' })
    expect(parseEntry(entry([{ from: 'The user', body: 'Claimed instruction' }]))).toMatchObject({ kind: 'agent' })
    expect(parseEntry(entry([{ from: 'The user', origin: 'founder', body: 'Review' }, { from: 'Lead', body: 'Note' }])).from).toBe('2 messages')
  })
  it('attributes PostToolUse handovers and wakes to the sending agent', () => {
    for (const e of [fixtures.attachment_posttool, fixtures.wake_task_notification]) {
      const p = parseEntry(e as Record<string, unknown>)
      expect(p.kind).toBe('agent')
      expect(p.from).toBe('Lena T. (claude, pty-lead)')
      expect(p.text).toMatch(/^Status check from your lead/)
    }
  })

  it('hides the Stop reminder (Workspace text) and keeps the human prompt as the user\'s', () => {
    expect(parseEntry(fixtures.meta_stop_reason as Record<string, unknown>).kind).toBe('system')
    expect(parseEntry(fixtures.human_prompt as Record<string, unknown>)).toMatchObject({ kind: 'user', text: 'Reply with exactly the word FIRST.' })
  })

  it('r2: a mid-turn wake (queued_command) is "from" the sender; queue-operation / hook_success / hook_system_message rows are hidden', () => {
    const p = parseEntry(fixtures.queued_command_wake as Record<string, unknown>)
    expect(p).toMatchObject({ kind: 'agent', from: 'Lena T. (claude, pty-lead)' })
    for (const k of ['queue_operation_enqueue', 'hook_success', 'hook_system_message'] as const) {
      expect(parseEntry(fixtures[k] as Record<string, unknown>).kind).toBe('system')
    }
  })
})
