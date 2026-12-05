/**
 * Was this agent's last turn CUT OFF (D38)? Pure: transcript lines in, a
 * verdict out. Nothing here reads a file or a clock.
 *
 * A Workspace restart ends every agent's process mid-whatever. The provider
 * transcript is the only record of where the turn stood, and it says so in its
 * own markers — never terminal bytes:
 *
 *   Claude: the last conversation record is a tool call with no result, a
 *           tool result with no assistant reply, an assistant record whose
 *           stream never reached a stop reason, or a prompt with no reply at
 *           all. A turn that stopped (end_turn / stop_sequence), a turn_duration
 *           or stop_hook_summary marker after it, or a `[Request interrupted by
 *           user` record means the turn ENDED — the human or the model chose
 *           that, and nothing needs continuing.
 *   Codex:  the last lifecycle event is task_started with no task_complete or
 *           turn_aborted after it.
 *
 * `lastAt` is when the last record was written: the caller compares it with
 * the process start to tell "cut by the restart" from "still working".
 */

export interface TailVerdict {
  /** An unresolved provider tool call, not just the most recent tool name. */
  toolInFlight?: boolean
  /** The turn was cut off: the transcript ends mid-turn. */
  cut: boolean
  /** Wall-clock ms of the last record considered (null when the window holds none). */
  lastAt: number | null
  /** Why, in the words the Interrupted card shows. */
  reason: string
  /** The last tool the agent called before the cut, for the Continue line (154). */
  lastTool?: string
}

const NOT_CUT: TailVerdict = { cut: false, lastAt: null, reason: 'no turn recorded' }

const tsOf = (e: { timestamp?: unknown }): number | null => {
  const t = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
  return Number.isFinite(t) ? t : null
}

function parse(lines: string[]): any[] {
  const out: any[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      /* partial record at either edge of the window, or mid-write */
    }
  }
  return out
}

const blocks = (content: unknown): any[] => (Array.isArray(content) ? content : [])
const blocksText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : blocks(content).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n')

const INTERRUPTED_RE = /^\[Request interrupted by user/
const HARNESS_RE = /^<(?:command-name|local-command-stdout|local-command-stderr|command-message)>/

export function classifyClaudeTail(lines: string[]): TailVerdict {
  const rows = parse(lines).filter((e) => !e?.isSidechain)
  let lastConv = -1
  rows.forEach((e, i) => {
    if (e?.type === 'assistant' || (e?.type === 'user' && !e.isMeta && !e.isCompactSummary)) lastConv = i
  })
  if (lastConv < 0) return NOT_CUT
  const last = rows[lastConv]
  const lastAt = tsOf(last)
  const lastTool = lastClaudeTool(rows.slice(0, lastConv + 1))
  // Anything after the last conversation record that says the turn is over.
  const ended = rows.slice(lastConv + 1).some((e) => e?.type === 'system' && ['turn_duration', 'stop_hook_summary'].includes(e.subtype))
  if (ended) return { cut: false, lastAt, reason: 'turn ended' }

  if (last.type === 'assistant') {
    const stop = last.message?.stop_reason
    if (stop === 'end_turn' || stop === 'stop_sequence') return { cut: false, lastAt, reason: 'turn ended' }
    if (stop === 'tool_use' || blocks(last.message?.content).some((b) => b?.type === 'tool_use')) {
      return { cut: true, lastAt, reason: 'stopped at a tool call with no result', toolInFlight: blocks(last.message?.content).some((b) => b?.type === 'tool_use'), ...(lastTool ? { lastTool } : {}) }
    }
    if (stop == null) return { cut: true, lastAt, reason: 'reply cut off mid-stream', ...(lastTool ? { lastTool } : {}) }
    // max_tokens and other provider stops: the model stopped on its own.
    return { cut: false, lastAt, reason: `turn ended (${String(stop)})` }
  }
  // A user record.
  const content = last.message?.content
  const text = blocksText(content).trim()
  if (INTERRUPTED_RE.test(text)) return { cut: false, lastAt, reason: 'interrupted by the user' }
  if (blocks(content).some((b) => b?.type === 'tool_result')) return { cut: true, lastAt, reason: 'stopped after a tool result, before replying', ...(lastTool ? { lastTool } : {}) }
  if (!text || HARNESS_RE.test(text)) return { cut: false, lastAt, reason: 'no turn open' }
  return { cut: true, lastAt, reason: 'a prompt was never answered' }
}

/** The name of the most recent tool_use in these records (Claude). */
function lastClaudeTool(rows: any[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]?.type !== 'assistant') continue
    const uses = blocks(rows[i].message?.content).filter((b) => b?.type === 'tool_use' && typeof b.name === 'string')
    if (uses.length) return uses[uses.length - 1].name
  }
  return undefined
}

export function classifyCodexTail(lines: string[]): TailVerdict {
  let lifecycle: 'started' | 'ended' | null = null
  const pendingTools = new Set<string>()
  let lastAt: number | null = null
  let lastTool: string | undefined
  for (const e of parse(lines)) {
    const t = tsOf(e)
    const item = e?.type === 'response_item' ? e.payload : undefined
    const activity = item && ['message', 'reasoning', 'function_call', 'custom_tool_call', 'local_shell_call', 'function_call_output', 'custom_tool_call_output', 'local_shell_call_output'].includes(item.type)
      || e?.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted', 'user_message', 'agent_message', 'agent_reasoning'].includes(e.payload?.type)
    // Resume metadata and token counters cannot freshen an abandoned task.
    if (activity && t != null) lastAt = t
    if (item?.type === 'function_call' || item?.type === 'custom_tool_call' || item?.type === 'local_shell_call') {
      if (typeof (item.call_id ?? item.id) === 'string') pendingTools.add(item.call_id ?? item.id)
    } else if (item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output' || item?.type === 'local_shell_call_output') {
      pendingTools.delete(item.call_id ?? item.id)
    }
    if (item?.type === 'function_call' || item?.type === 'custom_tool_call') { if (typeof item.name === 'string') lastTool = item.name }
    else if (item?.type === 'local_shell_call') lastTool = 'shell'
    if (e?.type !== 'event_msg') continue
    const kind = e.payload?.type
    if (kind === 'task_started') { lifecycle = 'started'; pendingTools.clear() }
    else if (kind === 'task_complete' || kind === 'turn_aborted') lifecycle = 'ended'
  }
  if (lifecycle == null) return NOT_CUT
  return lifecycle === 'started'
    ? { cut: true, lastAt, reason: 'the task never completed', ...(pendingTools.size ? { toolInFlight: true } : {}), ...(lastTool ? { lastTool } : {}) }
    : { cut: false, lastAt, reason: 'turn ended' }
}

/**
 * Cut before the restart, recently enough to matter. A turn cut by an old
 * restart that nobody continued for a day is history, not a card. A last
 * record AFTER the boundary means the agent has worked since: not interrupted.
 */
export function cutByRestart(v: TailVerdict, bootAt: number, now: number, horizonMs: number): boolean {
  if (!v.cut) return false
  if (v.lastAt == null) return false
  if (v.lastAt >= bootAt) return false
  return now - v.lastAt <= horizonMs
}
