import { classifyTranscriptEntry } from './agent-message-entry'

/**
 * Render a Claude session `.jsonl` into readable transcript text.
 *
 * This exists because a Claude pane's terminal scrollback cannot answer "what
 * happened earlier". Claude's TUI runs on the ALTERNATE screen buffer, which
 * has no scrollback by design, and it redraws by carriage-return rather than
 * by emitting new lines. Measured on real panes: a 59.3 MB journal holds 2 line
 * feeds and 25,260 carriage returns, and enters the alt screen 1,647 bytes in —
 * so replaying it yields ~20 lines of reachable history no matter how large the
 * journal or the configured cap. The bytes never contained a conversation; they
 * contained the last frame, drawn a quarter of a million times.
 *
 * The transcript does contain it, in full, already on disk. That is what this
 * renders.
 *
 * Only `user` and `assistant` entries carry conversation. The file also holds
 * bookkeeping (mode, permission-mode, bridge-session, file-history-*,
 * attachment, last-prompt, ai-title, queue-operation, system) which is noise
 * here. Within a message we keep prose and a one-line trace of each tool call,
 * and drop `thinking` (internal) and `tool_result` payloads (bulk — 1,223 of
 * them in the 560-message session this was built against, most of them file
 * contents already visible in the pane at the time).
 */

interface Block {
  type?: string
  text?: string
  name?: string
  input?: unknown
}

interface Entry {
  type?: string
  isSidechain?: boolean
  isMeta?: boolean
  message?: { role?: string; content?: string | Block[] }
}

/** One-line summary of a tool call: the tool plus its most identifying argument. */
function describeToolUse(b: Block): string {
  const name = typeof b.name === 'string' ? b.name : 'tool'
  const input = b.input
  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>
    // Whichever of these is present is the thing a human scanning history is
    // actually looking for — the path, the command, the pattern.
    for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt']) {
      const v = rec[key]
      if (typeof v === 'string' && v.trim()) {
        const flat = v.replace(/\s+/g, ' ').trim()
        return `${name}(${flat.length > 100 ? `${flat.slice(0, 100)}…` : flat})`
      }
    }
  }
  return `${name}(…)`
}

function renderBlocks(content: string | Block[] | undefined): string[] {
  if (typeof content === 'string') return content.trim() ? [content.trim()] : []
  if (!Array.isArray(content)) return []
  const out: string[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      out.push(b.text.trim())
    } else if (b.type === 'tool_use') {
      out.push(`  ⚙ ${describeToolUse(b)}`)
    } else if (b.type === 'image') {
      out.push('  [image]')
    }
    // thinking / tool_result: deliberately dropped, see file header.
  }
  return out
}

/**
 * @param lines Raw JSONL lines, as returned by `conversation.read`.
 * @returns Plain text, newest last — the same ordering a terminal scrollback
 *          has, so the overlay's existing "land at the bottom" behaviour is
 *          still correct.
 */
export function formatTranscript(lines: string[]): string {
  const chunks: string[] = []
  // One assistant "turn" is many JSONL entries — prose, then a tool call, then
  // more prose, each its own line in the file. Giving every entry its own
  // header produced 1,837 "• Claude" banners against 80 real user turns on the
  // session this was built against, which reads as stutter rather than history.
  // Consecutive entries from the same speaker are one turn.
  let openRole: string | null = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let entry: Entry
    try {
      entry = JSON.parse(trimmed) as Entry
    } catch {
      continue // a partial trailing line while the agent is mid-write
    }
    // Sub-agent turns belong to their own thread; interleaving them here reads
    // as the main conversation contradicting itself.
    if (entry.isSidechain) continue
    // 277: another agent's message handed over by a hook is shown as FROM that agent; hook/system text is not shown.
    // Neither is ever "› You".
    const hooked = classifyTranscriptEntry(entry)
    if (hooked?.kind === 'system') continue
    if (hooked?.kind === 'agent-messages') {
      for (const m of hooked.messages) chunks.push(`✉ From ${m.label} (another agent, to this one)\n${m.body}`)
      openRole = null
      continue
    }
    if (entry.type !== 'user' && entry.type !== 'assistant') continue
    const body = renderBlocks(entry.message?.content)
    if (body.length === 0) continue
    const text = body.join('\n\n')
    if (entry.type === openRole) {
      chunks.push(text)
    } else {
      chunks.push(`${entry.type === 'user' ? '› You' : '• Claude'}\n${text}`)
      openRole = entry.type
    }
  }
  return chunks.join('\n\n')
}

/** Codex stores messages and tool calls as response_item records. */
export function formatCodexTranscript(lines: string[]): string {
  const chunks: string[] = []
  for (const line of lines) {
    try {
      const entry = JSON.parse(line)
      if (entry.type !== 'response_item') continue
      const item = entry.payload
      if (item?.type === 'message' && (item.role === 'user' || item.role === 'assistant')) {
        const text = (Array.isArray(item.content) ? item.content : [])
          .filter((b: { type?: string; text?: unknown }) =>
            (b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string')
          .map((b: { text: string }) => b.text).join('\n')
        if (text) chunks.push(`${item.role === 'user' ? '› You' : '• Codex'}\n${text}`)
      } else if (item?.type === 'function_call') {
        chunks.push(`[tool: ${item.name}] ${String(item.arguments ?? '').slice(0, 1000)}`)
      }
    } catch {
      // A live rollout may end in a partial record.
    }
  }
  return chunks.join('\n\n')
}
