/**
 * 277: which Claude transcript entries are NOT the human's turn.
 *
 * Workspace hands other agents' messages to a Claude agent through hooks, never through its composer
 * (main/services/hook-envelope.ts). Claude records them as:
 *  - `attachment` { type: 'hook_additional_context', hookEvent, content }  — PostToolUse / Stop context;
 *  - `user` + isMeta, content "Stop hook feedback:\n…"                    — a Stop hook's `reason` (the reminder);
 *  - `user`, content "<task-notification>…<system-reminder>…"              — a wake (asyncRewake stderr);
 *  - `attachment` { type: 'queued_command', commandMode: 'task-notification', prompt } — a wake Claude queued into a
 *    running turn and handed to the model there (2.1.285/2.1.286, 277 r2 F4).
 * Claude's bookkeeping beside them — `queue-operation`, `attachment` hook_success / hook_system_message (a hook's raw
 * output, and the one-line ✉ notice the terminal already showed) — is system text: viewers hide it.
 * Every viewer used to label the last two "You" (and show the first as raw JSON). This reads them as what they are: a
 * message FROM another agent, with its sender, or Workspace/system text. Since 531, a trusted per-row founder
 * marker distinguishes messages the user sent from the app; mixed batches keep each row’s own origin.
 *
 * Only these hook-made shapes are parsed. A human who types an HW-MESSAGES block into the composer produces a plain
 * user string, which stays the human's own turn: nobody can make their own text pass for another agent's, or the reverse.
 */

export interface AgentMessage {
  /** 531: trusted provenance emitted by the app, distinct from the sender's displayed name. */
  origin?: 'founder'
  /** The sender as Workspace identified it (hook-envelope `from`). */
  from: string
  /** A short label for one line on screen (the agent-chosen title, kind and pane), else `from`. */
  label: string
  body: string
}

export type ClassifiedEntry =
  | { kind: 'agent-messages'; via: 'PostToolUse' | 'Stop' | 'wake' | 'UserPromptSubmit' | 'hook'; messages: AgentMessage[] }
  /** Hook or harness text that is neither the human nor another agent (a Workspace reminder, a system reminder). */
  | { kind: 'system'; text: string }

interface EntryLike {
  type?: unknown
  isMeta?: unknown
  message?: { role?: unknown; content?: unknown }
  attachment?: { type?: unknown; hookEvent?: unknown; content?: unknown; prompt?: unknown; commandMode?: unknown }
}

/** Attachment types that are Claude's own record of hook runs, never a turn of anyone's. */
const HOOK_RECORDS = new Set(['hook_success', 'hook_system_message'])

const BEGIN = /^BEGIN HW-MESSAGES-([0-9A-Za-z]+)$/m

/** The same short sender as hook-envelope.senderLabel (shared/ cannot import main/). */
export function agentSenderLabel(from: string): string {
  const m = /^(claude|codex) agent in pane (\S+) \(agent-chosen title: ("(?:[^"\\]|\\.)*")\)$/.exec(from)
  if (m) {
    try { return `${JSON.parse(m[3]) as string} (${m[1]}, ${m[2]})` } catch { /* fall through */ }
  }
  return from
}

/** The messages inside one HW-MESSAGES envelope, or null when the text holds none (or a malformed one). */
export function parseAgentEnvelope(text: string): AgentMessage[] | null {
  const begin = BEGIN.exec(text)
  if (!begin) return null
  const token = begin[1]
  const start = begin.index + begin[0].length
  const end = text.indexOf(`\nEND HW-MESSAGES-${token}`, start)
  if (end < 0) return null
  const out: AgentMessage[] = []
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.trim()) continue
    try {
      const m = JSON.parse(line) as { from?: unknown; body?: unknown; origin?: unknown }
      if (typeof m.from !== 'string' || typeof m.body !== 'string') return null
      out.push({ from: m.from, label: m.origin === 'founder' ? 'You' : agentSenderLabel(m.from), body: m.body, ...(m.origin === 'founder' ? { origin: 'founder' as const } : {}) })
    } catch {
      return null
    }
  }
  return out.length ? out : null
}

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts = content.filter((b): b is { type: string; text: string } => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    return texts.length ? texts.map((b) => b.text).join('\n') : null
  }
  return null
}

/** How a viewer should show this transcript entry, when it is not an ordinary human/assistant/tool entry; else null. */
export function classifyTranscriptEntry(entry: unknown): ClassifiedEntry | null {
  if (!entry || typeof entry !== 'object') return null
  const e = entry as EntryLike
  if (e.type === 'queue-operation') return { kind: 'system', text: '' }
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && e.attachment.commandMode === 'task-notification' && typeof e.attachment.prompt === 'string') {
    const messages = parseAgentEnvelope(e.attachment.prompt)
    return messages ? { kind: 'agent-messages', via: 'wake', messages } : { kind: 'system', text: e.attachment.prompt }
  }
  if (e.type === 'attachment' && typeof e.attachment?.type === 'string' && HOOK_RECORDS.has(e.attachment.type)) {
    return { kind: 'system', text: typeof e.attachment.content === 'string' ? e.attachment.content : '' }
  }
  if (e.type === 'attachment' && e.attachment?.type === 'hook_additional_context') {
    // Claude 2.1.286 records it as an array of strings (one per hook); a string is accepted too.
    const c = e.attachment.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string').join('\n') : ''
    const messages = parseAgentEnvelope(text)
    const ev = e.attachment.hookEvent
    const via = ev === 'PostToolUse' || ev === 'Stop' || ev === 'UserPromptSubmit' ? ev : 'hook'
    return messages ? { kind: 'agent-messages', via, messages } : { kind: 'system', text }
  }
  if (e.type !== 'user' || (e.message?.role !== undefined && e.message.role !== 'user')) return null
  const text = textOf(e.message?.content)
  if (text === null) return null
  const wake = text.startsWith('<task-notification>')
  if (e.isMeta === true || wake || text.startsWith('<system-reminder>')) {
    const messages = parseAgentEnvelope(text)
    if (messages) return { kind: 'agent-messages', via: wake ? 'wake' : 'Stop', messages }
    return { kind: 'system', text }
  }
  return null
}
