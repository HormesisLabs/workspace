import { readConversationTail, resolveConversationPath } from './conversation-tail'
import { resolveCodexRolloutPath } from './codex-discovery'

/**
 * What a blocked agent is waiting to run, read from its own transcript (196).
 *
 * A native permission prompt does not always say what it is for: Claude's
 * Notification hook can carry only "Claude needs your permission", and Codex's
 * hook falls back to "Review the native permission prompt in this agent" when
 * its tool_input has no command (code-mode `exec`). The call itself is in the
 * pane's transcript, among the calls with no result yet.
 *
 * Which one is asking is not always knowable (r2, verifier C): Claude Code runs
 * permissioned tools one at a time, so with two queued the prompt is for the
 * OLDEST, and the newest is the wrong one to name. A card names a call only when
 * it cannot be the wrong one: the exact call id when the hook carries it (Codex),
 * or the only pending call that fits. Otherwise it names nothing (the neutral
 * line), never a guess.
 *
 * Only the CURRENT turn can be asking (r3, verifier C's R9): a call from an
 * earlier turn that never got a result (interrupted) is not pending, it is
 * abandoned, and while the real asker is still in flight to disk it would be
 * the only candidate. So calls count only after the last real user message
 * (Claude) or turn start (Codex).
 *
 * The transcript lags the hook: in a live probe (193 probe/hook-transcript-tx-yes.log)
 * the tool_use was not on disk when the hook started and was there ~0.5s later,
 * so a miss is retried briefly. Subagents write their own transcript files, so
 * a pending Agent/Task call in the main one is a running subagent, not the asker.
 */

export interface PendingToolCall { id: string; tool: string; target?: string }

export interface PendingToolPane {
  paneKind?: string
  claudeSessionId?: string
  codexSessionId?: string
  codexRolloutPath?: string
  cwd?: string
}

/** Delays between reads while the transcript catches up with the hook (ms). */
export const PENDING_TOOL_RETRY_MS = [250, 250, 500, 500]
const TAIL_BYTES = 256 * 1024
const TARGET_CHARS = 300
const SUBAGENT_TOOLS = new Set(['Agent', 'Task'])
/** The transcript was read and no call can be named for certain (none in this turn, or several). */
export const UNNAMEABLE = Symbol('no pending call in this turn can be named for certain')

const parse = (line: string): any => { try { return line ? JSON.parse(line) : undefined } catch { return undefined } }
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, TARGET_CHARS)

/** The argument that says what a call does: its command, else the file or URL it touches. */
function targetOf(input: any): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const cmd = input.command ?? input.cmd
  if (Array.isArray(cmd) && cmd.every(p => typeof p === 'string')) {
    // Codex shell argv: ["bash", "-lc", "<script>"] is the script.
    const wrapped = cmd.length === 3 && /(?:^|\/)(?:ba|z)?sh$/.test(cmd[0]) && /^-l?c$/.test(cmd[1])
    return oneLine(wrapped ? cmd[2] : cmd.join(' ')) || undefined
  }
  for (const v of [cmd, input.file_path, input.notebook_path, input.path, input.url]) {
    if (typeof v === 'string' && v.trim()) return oneLine(v)
  }
  return undefined
}

/** Every unanswered main-thread call, oldest first (a running subagent is not a caller). */
export function pendingClaudeToolCalls(lines: string[]): PendingToolCall[] {
  const calls: { id: string; tool: string; input: unknown }[] = []
  const answered = new Set<string>()
  for (const line of lines) {
    const e = parse(line)
    if (!e || e.isSidechain === true) continue
    // A real user message starts a turn: a plain string, or a text part (not a tool_result, not a meta injection).
    if (e.type === 'user' && !e.isMeta && (typeof e.message?.content === 'string' ||
      (Array.isArray(e.message?.content) && e.message.content.some((b: any) => b?.type === 'text')))) { calls.length = 0; answered.clear(); continue }
    if (!Array.isArray(e.message?.content)) continue
    for (const b of e.message.content) {
      if (e.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') calls.push({ id: b.id, tool: b.name, input: b.input })
      else if (e.type === 'user' && b?.type === 'tool_result' && typeof b.tool_use_id === 'string') answered.add(b.tool_use_id)
    }
  }
  return calls.filter(c => !answered.has(c.id) && !SUBAGENT_TOOLS.has(c.tool)).map(c => ({ id: c.id, tool: c.tool, target: targetOf(c.input) }))
}

/** Code-mode `exec` wraps the real tool in JS: `tools.exec_command({cmd:"…"})`. */
function codexCodeCall(code: string): Omit<PendingToolCall, 'id'> {
  const tool = /\btools\.([A-Za-z_][\w]*)\s*\(/.exec(code)?.[1]
  const quoted = /\b(?:cmd|command)\s*:\s*("(?:[^"\\]|\\.)*")/.exec(code)?.[1]
  let target: string | undefined
  if (quoted) { try { target = oneLine(JSON.parse(quoted)) } catch { /* not a JSON string literal */ } }
  return { tool: tool ?? 'exec', target: target || oneLine(code.split('\n')[0]) || undefined }
}

/** Every unanswered call, oldest first. */
export function pendingCodexToolCalls(lines: string[]): PendingToolCall[] {
  const calls: { id: string; call: Omit<PendingToolCall, 'id'> }[] = []
  const answered = new Set<string>()
  for (const line of lines) {
    const e = parse(line)
    // A turn starts at task_started or a user message; nothing before it is pending.
    if ((e?.type === 'event_msg' && e.payload?.type === 'task_started') ||
      (e?.type === 'response_item' && e.payload?.type === 'message' && e.payload.role === 'user')) { calls.length = 0; answered.clear(); continue }
    const p = e?.type === 'response_item' ? e.payload : undefined
    if (!p || typeof p.call_id !== 'string') continue
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') answered.add(p.call_id)
    else if (p.type === 'function_call' && typeof p.name === 'string') {
      calls.push({ id: p.call_id, call: { tool: p.name, target: targetOf(parse(typeof p.arguments === 'string' ? p.arguments : '')) } })
    } else if (p.type === 'custom_tool_call' && typeof p.name === 'string') {
      const input = typeof p.input === 'string' ? p.input : ''
      calls.push({ id: p.call_id, call: p.name === 'exec' ? codexCodeCall(input) : { tool: p.name, target: oneLine(input.split('\n')[0]) || undefined } })
    }
  }
  return calls.filter(c => !answered.has(c.id)).map(c => ({ id: c.id, ...c.call }))
}

/**
 * The one call the prompt can only be about: the exact `callId` when known, else
 * the only pending call (of `tool`, when named). Several candidates = unknown.
 */
export function askingCall(pending: PendingToolCall[], hint: { tool?: string; callId?: string } = {}): PendingToolCall | 'none' | 'ambiguous' {
  if (hint.callId) return pending.find(c => c.id === hint.callId) ?? 'none'
  const fits = hint.tool ? pending.filter(c => c.tool === hint.tool) : pending
  return fits.length === 1 ? fits[0] : fits.length ? 'ambiguous' : 'none'
}

/** "Bash: git push origin main", or just the tool when it has no command/file/URL. */
export function describePendingToolCall(call: Omit<PendingToolCall, 'id'>): string {
  return call.target ? `${call.tool}: ${call.target}` : call.tool
}

/**
 * The pane's pending tool call as card text; UNNAMEABLE when the transcript
 * was read and names none for certain (none in this turn after the retries, or
 * several), and the card then names nothing; undefined when there is no
 * transcript to read. `tool` (Claude's "…to use Bash") and `callId` (Codex's
 * hook) narrow it; see `askingCall`. A miss is retried while the transcript
 * catches up; an ambiguity is final.
 */
export async function lookupPendingToolCall(
  pane: PendingToolPane,
  hint: { tool?: string; callId?: string } = {},
  deps: { wait?: (ms: number) => Promise<void> } = {},
): Promise<string | typeof UNNAMEABLE | undefined> {
  const codex = pane.paneKind === 'codex'
  let path: string | null = null
  try {
    path = codex
      ? pane.codexSessionId ? resolveCodexRolloutPath(pane.codexRolloutPath, pane.codexSessionId) : null
      : pane.claudeSessionId ? await resolveConversationPath({ sessionId: pane.claudeSessionId, cwd: pane.cwd }) : null
  } catch { return undefined }
  if (!path) return undefined
  const wait = deps.wait ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  for (let attempt = 0; ; attempt++) {
    try {
      const { lines } = await readConversationTail(path, TAIL_BYTES)
      const call = askingCall(codex ? pendingCodexToolCalls(lines) : pendingClaudeToolCalls(lines), hint)
      if (call === 'ambiguous') return UNNAMEABLE
      if (call !== 'none') return describePendingToolCall(call)
    } catch { return undefined }
    if (attempt >= PENDING_TOOL_RETRY_MS.length) return UNNAMEABLE
    await wait(PENDING_TOOL_RETRY_MS[attempt])
  }
}
