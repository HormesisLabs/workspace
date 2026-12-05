import { canonicalJson } from './approval-class'

/**
 * Was a native permission prompt answered IN THE PANE? (193)
 *
 * Claude Code's PermissionRequest hook carries no tool_use_id, and answering a
 * prompt fires no hook. Measured on 2.1.281 (tmp/next191/193-approve-from-map/probe):
 * the prompted call's `tool_use` is in the transcript by the time the hook runs,
 * and its `tool_result` lands the moment the prompt is answered — the result
 * on Yes, `is_error` "The user doesn't want to proceed…" on No or Esc. So the
 * pair is the exact settlement signal: a sibling tool finishing has a different
 * tool_use_id and settles nothing.
 *
 * Pure over transcript lines (JSONL). The newest matching tool_use wins, so a
 * repeated identical command binds to its latest call.
 */
export interface TranscriptOutcome {
  toolUseId: string | null
  answered: boolean
  rejected: boolean
}

type Block = { type?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; is_error?: boolean }

function blocks(line: string): { role: 'assistant' | 'user' | null; content: Block[] } | null {
  let e: { type?: string; message?: { content?: unknown } }
  try { e = JSON.parse(line) } catch { return null }
  const content = e?.message?.content
  if (!Array.isArray(content)) return null
  return { role: e.type === 'assistant' || e.type === 'user' ? e.type : null, content: content as Block[] }
}

export function transcriptOutcome(lines: string[], tool: string, input: unknown, knownToolUseId?: string | null): TranscriptOutcome {
  const want = canonicalJson(input ?? {})
  let toolUseId = knownToolUseId ?? null
  if (!toolUseId) {
    for (let i = lines.length - 1; i >= 0 && !toolUseId; i--) {
      const b = blocks(lines[i])
      if (b?.role !== 'assistant') continue
      for (const block of b.content) {
        if (block.type === 'tool_use' && block.name === tool && typeof block.id === 'string' && canonicalJson(block.input ?? {}) === want) toolUseId = block.id
      }
    }
  }
  if (!toolUseId) return { toolUseId: null, answered: false, rejected: false }
  for (let i = lines.length - 1; i >= 0; i--) {
    const b = blocks(lines[i])
    if (b?.role !== 'user') continue
    for (const block of b.content) {
      if (block.type === 'tool_result' && block.tool_use_id === toolUseId) return { toolUseId, answered: true, rejected: block.is_error === true }
    }
  }
  return { toolUseId, answered: false, rejected: false }
}

/**
 * 226: why the agent wants the prompted call — what it SAID right before it (text blocks in the same assistant
 * message, else the nearest earlier assistant text), for the approval card. The newest matching tool_use binds, as
 * in `transcriptOutcome`. Only the last paragraph, capped: the card quotes the agent, it does not replay its turn.
 */
export const INTENT_MAX = 300
export function statedIntent(lines: string[], tool: string, input: unknown): string | null {
  const want = canonicalJson(input ?? {})
  const texts = (content: Block[], upTo = content.length) => content.slice(0, upTo).filter(b => b.type === 'text' && typeof (b as { text?: unknown }).text === 'string').map(b => (b as { text: string }).text)
  for (let i = lines.length - 1; i >= 0; i--) {
    const b = blocks(lines[i])
    if (b?.role !== 'assistant') continue
    const at = b.content.findIndex(block => block.type === 'tool_use' && block.name === tool && canonicalJson(block.input ?? {}) === want)
    if (at < 0) continue
    let said = texts(b.content, at)
    for (let j = i - 1; !said.length && j >= 0 && j >= i - 20; j--) {
      const prev = blocks(lines[j])
      if (prev?.role === 'user' && prev.content.some(block => block.type !== 'tool_result')) break // a human turn: the agent's reason is not older than it
      if (prev?.role === 'assistant') said = texts(prev.content)
    }
    const last = said.join('\n').trim().split(/\n\s*\n/).pop()?.trim()
    if (!last) return null
    return last.length > INTENT_MAX ? `${last.slice(0, INTENT_MAX - 1)}…` : last
  }
  return null
}

/**
 * 441 r2: every call of `tool` with this exact input, OLDEST first (Claude runs permissioned tools one at a time, so with
 * two identical calls queued the prompt is for the oldest), each with whether its tool_result is written. A watch claims
 * exactly one of them; which one is decided by the caller from what it can prove (permission-approvals `claims`).
 */
export interface TranscriptCall { id: string; answered: boolean; rejected: boolean }
export function matchingCalls(lines: string[], tool: string, input: unknown): TranscriptCall[] {
  const want = canonicalJson(input ?? {})
  const calls: string[] = []
  const results = new Map<string, boolean>()
  for (const line of lines) {
    const b = blocks(line)
    if (!b) continue
    for (const block of b.content) {
      if (b.role === 'assistant' && block.type === 'tool_use' && block.name === tool && typeof block.id === 'string' && canonicalJson(block.input ?? {}) === want) calls.push(block.id)
      else if (b.role === 'user' && block.type === 'tool_result' && typeof block.tool_use_id === 'string') results.set(block.tool_use_id, block.is_error === true)
    }
  }
  return calls.map((id) => ({ id, answered: results.has(id), rejected: results.get(id) === true }))
}

/** 441 r3: which of `ids` have their own tool_result in these lines. A call that is simply not there (a bounded tail
 *  lost it) is NOT answered: absence proves nothing. */
export function resultIds(lines: string[], ids: Iterable<string>): Set<string> {
  const want = new Set(ids)
  const found = new Set<string>()
  for (const line of lines) {
    const b = blocks(line)
    if (b?.role !== 'user') continue
    for (const block of b.content) if (block.type === 'tool_result' && typeof block.tool_use_id === 'string' && want.has(block.tool_use_id)) found.add(block.tool_use_id)
  }
  return found
}

/** 441 r2: the main thread's calls of the CURRENT turn with no tool_result yet (after the last real user message; a
 *  running Agent/Task is a subagent, never a prompt), oldest first — the calls a permission dialog can be for. */
export function pendingCallIds(lines: string[]): string[] {
  const calls: string[] = []
  const answered = new Set<string>()
  for (const line of lines) {
    let e: { type?: string; isSidechain?: boolean; isMeta?: boolean; message?: { content?: unknown } }
    try { e = JSON.parse(line) } catch { continue }
    if (!e || e.isSidechain === true) continue
    const content = e.message?.content
    if (e.type === 'user' && !e.isMeta && (typeof content === 'string' || (Array.isArray(content) && content.some((x: Block) => x?.type === 'text')))) { calls.length = 0; answered.clear(); continue }
    if (!Array.isArray(content)) continue
    for (const block of content as Block[]) {
      if (e.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string' && block.name !== 'Agent' && block.name !== 'Task') calls.push(block.id)
      else if (e.type === 'user' && block?.type === 'tool_result' && typeof block.tool_use_id === 'string') answered.add(block.tool_use_id)
    }
  }
  return calls.filter((id) => !answered.has(id))
}
