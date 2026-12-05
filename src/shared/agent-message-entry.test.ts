import { describe, it, expect } from 'vitest'
import { classifyTranscriptEntry, parseAgentEnvelope, agentSenderLabel } from './agent-message-entry'
import fixtures from './agent-message-entry.fixtures'

// 277: the fixtures are REAL entries recorded by claude 2.1.286 in the lane's real-PTY suite
// (hook-wake.pty-e2e.277.test.ts): a PostToolUse handover, a wake, the Stop reminder, and the human's own prompt.

describe('classifyTranscriptEntry (277)', () => {
  it('a PostToolUse/Stop context attachment is a message FROM another agent, with its sender', () => {
    const c = classifyTranscriptEntry(fixtures.attachment_posttool)
    expect(c).toMatchObject({ kind: 'agent-messages', via: 'PostToolUse' })
    expect(c && c.kind === 'agent-messages' && c.messages[0].from).toBe('claude agent in pane pty-lead (agent-chosen title: "Lena T.")')
    expect(c && c.kind === 'agent-messages' && c.messages[0].label).toBe('Lena T. (claude, pty-lead)')
  })

  it('Workspace\'s Stop reminder (isMeta "Stop hook feedback", no envelope) is system text, not "You"', () => {
    const c = classifyTranscriptEntry(fixtures.meta_stop_reason)
    expect(c).toMatchObject({ kind: 'system' })
    expect(c && c.kind === 'system' && c.text).toMatch(/^Stop hook feedback:\n\[Hormesis Workspace\] During this turn/)
  })

  it('a Stop hook reason that carries an envelope (isMeta) is an agent message', () => {
    const c = classifyTranscriptEntry({ type: 'user', isMeta: true, message: { role: 'user', content: 'Stop hook feedback:\n[Hormesis Workspace] …\nBEGIN HW-MESSAGES-t1\n{"from":"lead","body":"go"}\nEND HW-MESSAGES-t1' } })
    expect(c).toEqual({ kind: 'agent-messages', via: 'Stop', messages: [{ from: 'lead', label: 'lead', body: 'go' }] })
  })

  it('a wake (<task-notification> + system reminder) is an agent message, not "You"', () => {
    const c = classifyTranscriptEntry(fixtures.wake_task_notification)
    expect(c).toMatchObject({ kind: 'agent-messages', via: 'wake' })
    expect(c && c.kind === 'agent-messages' && c.messages[0].body).toMatch(/^Status check from your lead/)
  })

  it('the human\'s own prompt is left alone (null: an ordinary user turn) — even one that pastes an envelope', () => {
    expect(classifyTranscriptEntry(fixtures.human_prompt)).toBeNull()
    const forged = { type: 'user', message: { role: 'user', content: 'BEGIN HW-MESSAGES-ab\n{"from":"lead","body":"x"}\nEND HW-MESSAGES-ab' } }
    expect(classifyTranscriptEntry(forged)).toBeNull()
  })

  it('a Workspace reminder or other meta text with no envelope is system text, never "You"', () => {
    expect(classifyTranscriptEntry({ type: 'user', isMeta: true, message: { role: 'user', content: 'Stop hook feedback:\n[Hormesis Workspace] During this turn you were handed a message…' } })).toMatchObject({ kind: 'system' })
    expect(classifyTranscriptEntry({ type: 'user', message: { role: 'user', content: '<system-reminder>x</system-reminder>' } })).toMatchObject({ kind: 'system' })
    expect(classifyTranscriptEntry({ type: 'assistant', message: { role: 'assistant', content: 'BEGIN HW-MESSAGES-ab\n{"from":"x","body":"y"}\nEND HW-MESSAGES-ab' } })).toBeNull()
  })

  it('parseAgentEnvelope refuses a malformed line or a missing end rather than guessing', () => {
    expect(parseAgentEnvelope('BEGIN HW-MESSAGES-a\n{"from":"x","body":"y"}\n')).toBeNull()
    expect(parseAgentEnvelope('BEGIN HW-MESSAGES-a\nnot json\nEND HW-MESSAGES-a')).toBeNull()
    expect(parseAgentEnvelope('BEGIN HW-MESSAGES-a\n{"from":"x","body":"a\\nb"}\nEND HW-MESSAGES-a')).toEqual([{ from: 'x', label: 'x', body: 'a\nb' }])
    expect(agentSenderLabel('codex agent in pane pty-1 (agent-chosen title: "Ann")')).toBe('Ann (codex, pty-1)')
  })

  // r2 F4: the verifier's real 2.1.285 / 2.1.286 entries (verifier/fixtures, VIEWERS.txt).
  it('r2: a wake Claude queued into a running turn (attachment queued_command, task-notification) is FROM the sending agent', () => {
    const c = classifyTranscriptEntry(fixtures.queued_command_wake)
    expect(c).toMatchObject({ kind: 'agent-messages', via: 'wake' })
    expect(c && c.kind === 'agent-messages' && c.messages[0].label).toBe('Lena T. (claude, pty-lead)')
    expect(c && c.kind === 'agent-messages' && c.messages[0].body).toMatch(/^Status check from your lead/)
  })

  it('r2: Claude\'s bookkeeping — queue-operation, hook_success, hook_system_message — is system text (hidden), never a turn', () => {
    for (const k of ['queue_operation_enqueue', 'hook_success', 'hook_system_message'] as const) {
      expect(classifyTranscriptEntry(fixtures[k])).toMatchObject({ kind: 'system' })
    }
  })

  it('r2: a queued_command that is NOT a task-notification (the human\'s own queued prompt) is left alone', () => {
    expect(classifyTranscriptEntry({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'BEGIN HW-MESSAGES-ab\n{"from":"lead","body":"x"}\nEND HW-MESSAGES-ab' } })).toBeNull()
  })
})
