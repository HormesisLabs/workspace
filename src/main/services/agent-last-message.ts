import { antigravityTranscriptPath, extractAntigravityMessage } from './antigravity'
import { codexPromptsFromRolloutLine } from './agent-receipt'
import { codexPromptHash } from './codex-delivery-evidence'
import { stat } from 'fs/promises'
import { readConversationTail, resolveConversationPath } from './conversation-tail'
import { resolveCodexRolloutPath } from './codex-discovery'
import { limitStopOf, type LimitStop } from '../../shared/limit-stop'
import { isLoginSuccess, loginStopOf, type LoginStop } from '../../shared/login-stop'

/**
 * What a pane SAID LAST (D5): `workspace.agents.lastMessage` and
 * `GET /api/agents/last-message`.
 *
 * Coordinators read verdicts and "done" reports by parsing transcript JSONL by
 * hand. This reads the same files — Claude's session .jsonl, Codex's rollout —
 * through a bounded tail, and answers three things: the last assistant text,
 * when it was written, and whether the turn is over.
 *
 * `turnEnded` comes from the transcript's own markers, never from terminal
 * bytes:
 *   Claude: the last conversation record is an assistant entry that stopped
 *           (stop_reason end_turn / stop_sequence), or a turn_duration /
 *           stop_hook_summary system record follows it, or the human
 *           interrupted the turn.
 *   Codex:  the last lifecycle event is task_complete or turn_aborted.
 * null when the read window holds no turn at all. `fromCurrentTurn` says
 * whether the text answers the latest prompt — a previous turn's
 * "VERDICT: PASS" is not the verdict of a review queued since.
 */

/** Runtime facts read AFTER rollout IO; an unknown process census never means absent. */
export interface CodexRuntimeFacts { startedAt: number; lastOutputAt: number; absent: boolean; now: number }
export const CODEX_STALE_TURN_MS = 5 * 60_000

export interface CodexTurnEvidence { state: 'working' | 'idle'; at: number; turnId: string | null }

export interface CodexCompletedTurn { turnId: string | null; at: number; text: string | null; startedAt?: number; aborted?: boolean; receipts?: Array<{ at: number; hash: string }> }

export interface LastMessage {
  observedModel?: string
  limitStop?: LimitStop
  /** 685: the conversation ends in Claude's "Please run /login" error: this pane's FOLDER sign-in stopped working. */
  loginStop?: LoginStop
  /** 685: the newest proof in the read window that the folder's sign-in worked (a real model reply, or `/login`'s
   *  "Login successful"). Wall-clock ms. */
  loginOkAt?: number
  /** 726: the newest "Please run /login" error in the read window, even when a proof came after it (the pane where
   *  `/login` was typed shows "Login successful" after its own stop, yet its task still waits). */
  loginError?: LoginStop
  /** 726: the newest real model reply in the read window (never `/login`'s output): a pane that replied after its
   *  sign-in error carried on by itself. Wall-clock ms. */
  replyAt?: number
  /** 726 review r1: the newest "[Request interrupted by user]" in the read window: a human who stopped the pane after
   *  its sign-in error keeps it stopped when the folder works again. Wall-clock ms. */
  interruptAt?: number
  /** Historical completions remain available after a queued prompt starts the next turn. */
  codexCompletedTurns?: CodexCompletedTurn[]
  codexTurnStarts?: number[]
  codexRevision?: string
  codexHistoryComplete?: boolean
  codexHistoryReadable?: boolean
  codexHistoryFrom?: number
  /** Internal lifecycle evidence, independent of the last assistant text. */
  codexTurn?: CodexTurnEvidence | null
  codexTurnStale?: 'prior-process' | 'inactive-process'
  /** A Codex interruption is idle evidence, but its commentary is not a final answer. */
  turnAborted?: boolean
  text: string | null
  /** Wall-clock ms the message was written. */
  timestamp: number | null
  turnEnded: boolean | null
  /** Wall-clock ms the latest turn started (Claude: the human/agent prompt; Codex: task_started). */
  turnStartedAt: number | null
  fromCurrentTurn: boolean | null
}

const EMPTY: LastMessage = { text: null, timestamp: null, turnEnded: null, turnStartedAt: null, fromCurrentTurn: null }

const tsOf = (e: { timestamp?: unknown }): number | null => {
  const t = typeof e?.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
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

const blocksText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n\n')
      : ''

/** Harness-injected user records that are not someone asking for a turn. */
function isClaudePrompt(e: any): boolean {
  if (e?.type !== 'user' || e.isMeta || e.isCompactSummary) return false
  const text = blocksText(e.message?.content).trim()
  if (!text) return false // tool_result-only: the agent's own turn continuing
  return !/^<(?:command-name|local-command-stdout|local-command-stderr|command-message)>/.test(text)
}

const INTERRUPTED_RE = /^\[Request interrupted by user/

export function extractClaudeLastMessage(lines: string[], parsed?: any[]): LastMessage {
  const rows = (parsed ?? parse(lines)).filter((e) => !e?.isSidechain)
  let promptAt: number | null = null
  let lastConv = -1
  let lastText = -1
  rows.forEach((e, i) => {
    if (e?.type === 'assistant' || e?.type === 'user') {
      if (e.type === 'user' && e.isMeta) return
      lastConv = i
      if (isClaudePrompt(e)) promptAt = tsOf(e)
      if (e.type === 'assistant' && blocksText(e.message?.content).trim()) lastText = i
    }
  })
  if (lastConv < 0) return EMPTY

  let text: string | null = null
  let timestamp: number | null = null
  if (lastText >= 0) {
    // One assistant message is written as several records (thinking, text,
    // tool_use) sharing message.id. Keep every text part of that message.
    const id = rows[lastText].message?.id
    const parts = id
      ? rows.filter((e) => e?.type === 'assistant' && e.message?.id === id).map((e) => blocksText(e.message?.content).trim()).filter(Boolean)
      : [blocksText(rows[lastText].message?.content).trim()]
    text = parts.join('\n\n')
    timestamp = tsOf(rows[lastText])
  }

  const observedModel = [...rows].reverse().find(e => e?.type === 'assistant' && typeof e.message?.model === 'string' && e.message.model !== '<synthetic>')?.message.model
  const last = rows[lastConv]
  const stopped = last.type === 'assistant' && ['end_turn', 'stop_sequence'].includes(last.message?.stop_reason)
  const marker = rows.slice(lastConv + 1).some((e) => e?.type === 'system' && ['turn_duration', 'stop_hook_summary'].includes(e.subtype))
  const interrupted = last.type === 'user' && INTERRUPTED_RE.test(blocksText(last.message?.content).trim())
  const turnEnded = stopped || marker || interrupted
  const limitStop = last.type === 'assistant' && last.isApiErrorMessage === true
    ? limitStopOf(blocksText(last.message?.content), tsOf(last)) : undefined
  // 685: the newest proof the folder's sign-in worked, and the newest "Please run /login" error. The error is a stop
  // unless a proof came after it: a cancelled /login, another local command or an unanswered prompt after the error
  // leave the pane stopped (review r1 item 2), a "Login successful" or a real reply does not.
  let loginOkAt: number | undefined
  let lastLoginError: ReturnType<typeof loginStopOf>
  let replyAt: number | undefined
  let interruptAt: number | undefined
  for (const e of rows) {
    const at = tsOf(e)
    if (at === null) continue
    if (e?.type === 'assistant' && e.isApiErrorMessage === true) {
      const s = loginStopOf(blocksText(e.message?.content), at)
      if (s && (!lastLoginError || s.at >= lastLoginError.at)) lastLoginError = s
      continue
    }
    const real = e?.type === 'assistant' && typeof e.message?.model === 'string' && e.message.model !== '<synthetic>'
    if (real && (replyAt === undefined || at > replyAt)) replyAt = at
    if (e?.type === 'user' && INTERRUPTED_RE.test(blocksText(e.message?.content).trim()) && (interruptAt === undefined || at > interruptAt)) interruptAt = at
    if (loginOkAt !== undefined && at <= loginOkAt) continue
    if (real || (e?.type === 'user' && isLoginSuccess(blocksText(e.message?.content)))) loginOkAt = at
  }
  const loginStop = lastLoginError && (loginOkAt === undefined || lastLoginError.at > loginOkAt) ? lastLoginError : undefined
  return {
    ...(limitStop ? { limitStop } : {}),
    ...(loginStop ? { loginStop } : {}),
    ...(loginOkAt !== undefined ? { loginOkAt } : {}),
    ...(lastLoginError ? { loginError: lastLoginError } : {}),
    ...(replyAt !== undefined ? { replyAt } : {}),
    ...(interruptAt !== undefined ? { interruptAt } : {}),
    ...(observedModel ? { observedModel } : {}),
    text,
    timestamp,
    turnEnded,
    turnStartedAt: promptAt,
    fromCurrentTurn: timestamp == null ? null : promptAt == null ? true : timestamp >= promptAt,
  }
}

/** A bounded tail can begin midway through a turn: reasoning/tool records are
 * positive work evidence too. Completion belongs to its own turn, never a newer
 * one. Text timestamps are deliberately not used as completion timestamps. */
function codexTurnOf(rows: any[]): CodexTurnEvidence | null {
  let turn: CodexTurnEvidence | null = null
  let contextId: string | null = null
  for (const e of rows) {
    const p = e?.payload, at = tsOf(e)
    if (at === null || (turn && at < turn.at)) continue
    if (e?.type === 'turn_context' && typeof p?.turn_id === 'string') contextId = p.turn_id
    if (e.type === 'event_msg' && p?.type === 'task_started') {
      contextId = typeof p.turn_id === 'string' ? p.turn_id : null
      turn = { state: 'working', at, turnId: contextId }
    } else if (e.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(p?.type)) {
      const id = typeof p.turn_id === 'string' ? p.turn_id : null
      if (contextId && id && contextId !== id) continue
      turn = { state: 'idle', at, turnId: id ?? contextId }
    } else if (e.type === 'event_msg' && p?.type === 'error' && typeof p.message === 'string' && limitStopOf(p.message, at)) {
      const id = typeof p.turn_id === 'string' ? p.turn_id : null
      if (contextId && id && contextId !== id) continue
      turn = { state: 'idle', at, turnId: id ?? contextId }
    } else if (e.type === 'response_item' && (
      ['reasoning', 'function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output'].includes(p?.type)
      || (p?.type === 'message' && p.role === 'assistant')
    )) {
      turn = { state: 'working', at, turnId: contextId }
    }
  }
  return turn
}

export function extractCodexLastMessage(lines: string[], includeTurnEvidence = false, parsed?: any[], records?: number): LastMessage {
  const rows = parsed ?? parse(lines)
  // release325 (500 on 324's chunked parse): `records` is how many non-empty lines `parsed` came from.
  const readable = rows.length === (records ?? lines.filter(line => line.trim()).length)
  let text: string | null = null
  let timestamp: number | null = null
  let turnStartedAt: number | null = null
  let lifecycle: 'started' | 'ended' | null = null
  let limitStop: LimitStop | undefined
  let turnId: string | null = null
  let aborted = false
  for (const e of rows) {
    const p = e?.payload
    if (e?.type === 'turn_context' && typeof p?.turn_id === 'string') {
      if (turnId !== p.turn_id) limitStop = undefined
      turnId = p.turn_id
    }
    if (e?.type === 'event_msg' && p?.type !== 'task_started' && turnId && typeof p?.turn_id === 'string' && p.turn_id !== turnId) continue
    if (e?.type === 'response_item') limitStop = undefined
    if (e?.type === 'response_item' && p?.type === 'message' && p.role === 'assistant') {
      const t = (Array.isArray(p.content) ? p.content : [])
        .filter((b: any) => b?.type === 'output_text' && typeof b.text === 'string')
        .map((b: any) => b.text).join('\n').trim()
      if (t) { text = t; timestamp = tsOf(e) }
    } else if (e?.type === 'event_msg') {
      if (p?.type === 'task_started') { limitStop = undefined; lifecycle = 'started'; turnStartedAt = tsOf(e); turnId = typeof p.turn_id === 'string' ? p.turn_id : null; aborted = false }
      else if (p?.type === 'error') {
        if (turnId && typeof p.turn_id === 'string' && p.turn_id !== turnId) continue
        limitStop = typeof p.message === 'string' ? limitStopOf(p.message, tsOf(e)) : undefined
        if (limitStop) lifecycle = 'ended'
      }
      else if (p?.type === 'turn_aborted') { lifecycle = 'ended'; aborted = true }
      else if (p?.type === 'task_complete') {
        aborted = false
        lifecycle = 'ended'
        // The turn's authoritative final message; a completed turn may also
        // have ended on a tool call with no message record of its own.
        const t = typeof p.last_agent_message === 'string' ? p.last_agent_message.trim() : ''
        if (t) { limitStop = undefined; text = t; timestamp = tsOf(e) }
      }
    }
  }
  const codexCompletedTurns: CodexCompletedTurn[] = []
  const codexTurnStarts: number[] = []
  const starts = new Map<string | null, number>()
  let receipts: Array<{ at: number; hash: string }> = []
  let receiptTurn: string | null = null
  for (const e of rows) {
    const p = e?.payload, at = tsOf(e)
    if (e?.type === 'turn_context' && typeof p?.turn_id === 'string') {
      if (receiptTurn && receiptTurn !== p.turn_id) receipts = []
      receiptTurn = p.turn_id
    }
    if ((e?.type === 'response_item' && p?.role === 'user') || (e?.type === 'event_msg' && p?.type === 'item_completed')) {
      for (const prompt of codexPromptsFromRolloutLine(JSON.stringify(e))) if (prompt.at != null) {
        receipts.push({ at: prompt.at, hash: codexPromptHash(prompt.text) })
        if (receipts.length > 32) receipts.shift()
      }
    }
    if (e?.type !== 'event_msg' || at == null) continue
    const turnId = typeof p?.turn_id === 'string' ? p.turn_id : null
    if (p?.type === 'task_started') { codexTurnStarts.push(at); starts.set(turnId, at); receipts = []; receiptTurn = turnId }
    if (p?.type === 'task_complete' || p?.type === 'turn_aborted') {
      codexCompletedTurns.push({
        turnId, at, text: typeof p.last_agent_message === 'string' ? p.last_agent_message : null,
        startedAt: starts.get(turnId), ...(p.type === 'turn_aborted' ? { aborted: true } : {}),
        ...((!receiptTurn || receiptTurn === turnId) && receipts.length ? { receipts: receipts.filter(r => r.at <= at) } : {}),
      })
      receipts = []; receiptTurn = null
    }
  }
  const evidence = includeTurnEvidence ? { codexTurn: codexTurnOf(rows), codexCompletedTurns, codexTurnStarts,
    codexHistoryReadable: readable, codexHistoryComplete: readable, codexHistoryFrom: rows.map(tsOf).find(at => at != null) ?? undefined, ...(aborted ? { turnAborted: true } : {}) } : {}
  if (text == null && lifecycle == null) return { ...EMPTY, ...evidence }
  return {
    ...evidence,
    ...(limitStop ? { limitStop } : {}),
    text,
    timestamp,
    turnEnded: lifecycle == null ? null : lifecycle === 'ended',
    turnStartedAt,
    fromCurrentTurn: timestamp == null ? null : turnStartedAt == null ? true : timestamp >= turnStartedAt,
  }
}

export const LAST_MESSAGE_DEFAULT_CHARS = 4000
export const LAST_MESSAGE_MAX_CHARS = 100_000

export function clampMaxChars(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  if (!Number.isFinite(n)) return LAST_MESSAGE_DEFAULT_CHARS
  return Math.min(LAST_MESSAGE_MAX_CHARS, Math.max(1, Math.floor(n)))
}

/** The pane fields the reader needs — a tab-store leaf satisfies it. */
export interface LastMessagePane {
  paneKind?: string
  claudeSessionId?: string
  antigravitySessionId?: string
  antigravityTranscriptPath?: string
  codexSessionId?: string
  codexRolloutPath?: string
  cwd?: string
}

export type LastMessageResult =
  | (LastMessage & {
      found: true
      conversationId: string
      /** The tail is kept: verdicts and sign-offs sit at the end. */
      truncated: boolean
      totalChars: number
    })
  | { found: false; conversationId: string | null; reason: string }

/** Windows read from the end of the transcript. The small one covers almost
 *  every turn; the large one catches a final message behind bulky tool output. */
const TAIL_WINDOWS = [1024 * 1024, 8 * 1024 * 1024]

/**
 * Polled readers (Home's Work rail every 5 s, for every open handoff at once;
 * the archive policy) must not turn transcript parsing into main-process
 * stalls. Measured on real transcripts: JSON-parsing a 1 MB window costs a
 * median 3.4 ms and an 8 MB window up to 43 ms, and a `Promise.all` over N
 * targets lands all their read completions in one event-loop phase, so the
 * parses ran back to back — 20 targets × a few ms each, or several 8 MB
 * windows, is a 100–250 ms stall in the loop that also carries keystrokes.
 *
 * Three bounds, each cheap on its own:
 *   - a transcript that has not changed (same inode, size and mtime) returns
 *     the previous answer for the cost of one stat;
 *   - at most READ_CONCURRENCY transcripts are read at a time;
 *   - each window is parsed in its own event-loop turn, one at a time, so a
 *     queue of parses interleaves with input instead of stacking.
 */
const READ_CONCURRENCY = 2
const CACHE_MAX = 2048
const CACHE_BYTES = 8 * 1024 * 1024
let cacheBytes = 0

interface CachedMessage { ino: number; size: number; mtimeMs: number; msg: LastMessage; totalChars: number; bytes: number }
const cache = new Map<string, CachedMessage>()

let slotsFree = READ_CONCURRENCY
const slotWaiters: Array<() => void> = []
async function withReadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (slotsFree > 0) slotsFree--
  else await new Promise<void>((resolve) => slotWaiters.push(resolve))
  try {
    return await fn()
  } finally {
    const next = slotWaiters.shift()
    if (next) next() // hand the slot straight over
    else slotsFree++
  }
}

let parseTurn: Promise<unknown> = Promise.resolve()
/** Run `fn` in a fresh event-loop turn, after every parse queued before it. */
function onOwnTurn<T>(fn: () => T): Promise<T> {
  const run = parseTurn.then(() => new Promise<T>((resolve, reject) => {
    setImmediate(() => {
      try { resolve(fn()) } catch (err) { reject(err) }
    })
  }))
  parseTurn = run.catch(() => undefined)
  return run
}

let parseProbe: (() => void) | null = null

/** Test seams: forget cached answers; observe each window parse as it starts. */
export function clearLastMessageCacheForTest(): void {
  cache.clear()
  cacheBytes = 0
}
export function setParseProbeForTest(probe: (() => void) | null): void {
  parseProbe = probe
}

export async function readAgentLastMessage(
  pane: LastMessagePane,
  maxChars: number = LAST_MESSAGE_DEFAULT_CHARS,
  deps: { resolvePath?: (pane: LastMessagePane) => Promise<string | null>; includeCompletedTurns?: boolean; codexRuntime?: () => CodexRuntimeFacts | undefined } = {},
): Promise<LastMessageResult> {
  const isCodex = pane.paneKind === 'codex'
  const conversationId = (pane.paneKind === 'antigravity' ? pane.antigravitySessionId : isCodex ? pane.codexSessionId : pane.claudeSessionId) ?? null
  if (!conversationId) return { found: false, conversationId: null, reason: 'no conversation id recorded for this pane yet' }
  const resolvePath = deps.resolvePath ?? defaultResolvePath
  const path = await resolvePath(pane)
  if (!path) return { found: false, conversationId, reason: 'transcript file not found' }
  const extract = (rows: any[], records: number) => pane.paneKind === 'antigravity' ? extractAntigravityMessage(rows) : isCodex ? extractCodexLastMessage([], true, rows, records) : extractClaudeLastMessage([], rows)
  let msg: LastMessage = EMPTY
  let totalChars = 0
  let revision: string | undefined
  let modifiedAt = Infinity
  try {
    const st = await stat(path)
    modifiedAt = st.mtimeMs
    const key = `${pane.paneKind}:${path}`
    revision = `${key}:${st.ino}:${st.size}:${st.mtimeMs}`
    const hit = cache.get(key)
    if (hit && hit.ino === st.ino && hit.size === st.size && hit.mtimeMs === st.mtimeMs && (hit.totalChars <= (hit.msg.text?.length ?? 0) || maxChars <= (hit.msg.text?.length ?? 0))) {
      msg = hit.msg
      totalChars = hit.totalChars
      cache.delete(key)
      cache.set(key, hit) // most recently used
    } else {
      msg = await withReadSlot(async () => {
        let found: LastMessage = EMPTY
        for (const bytes of TAIL_WINDOWS) {
          const tail = await readConversationTail(path, bytes)
          // A whole 8 MiB window can exceed a turn's budget. Parse records in
          // small turns, globally serialized with every other last-message reader.
          const rows: any[] = []
          let index = 0, records = 0
          await onOwnTurn(() => { parseProbe?.() })
          while (index < tail.lines.length) await onOwnTurn(() => {
            const until = performance.now() + 2
            do {
              const line = tail.lines[index++]
              if (line.trim()) { records++; try { rows.push(JSON.parse(line)) } catch { /* partial record */ } }
            } while (index < tail.lines.length && performance.now() < until)
          })
          found = await onOwnTurn(() => {
            const result = extract(rows, records)
            if (isCodex) result.codexHistoryComplete = result.codexHistoryComplete && !tail.omitted
            return result
          })
          if (found.limitStop || (found.text != null && (!isCodex || found.codexTurn != null)) || !tail.omitted) break
        }
        return found
      })
      // Keyed by the stat taken BEFORE the read: if the file grew meanwhile the
      // next call sees a new size and reads again, so a stale answer can't stick.
      totalChars = msg.text?.length ?? 0
      // Copy the requested suffix: a sliced string must not retain an 8 MiB
      // transcript backing store. Keep totalChars separately for API semantics.
      const cached = { ...msg, text: msg.text == null ? null : JSON.parse(JSON.stringify(msg.text.slice(-Math.max(1, maxChars)))) as string }
      // release325: 500's completed-turn answers ride in the cached message too; they count against the same budget.
      const historyChars = (msg.codexCompletedTurns ?? []).reduce((n, t) => n + (t.text?.length ?? 0) + (t.receipts?.length ?? 0) * 80 + 32, 0) + (msg.codexTurnStarts?.length ?? 0) * 4
      const bytes = ((cached.text?.length ?? 0) + historyChars) * 2 + 256
      const previous = cache.get(key)
      if (previous) cacheBytes -= previous.bytes
      cache.delete(key)
      if (bytes <= CACHE_BYTES) {
        cache.set(key, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, msg: cached, totalChars, bytes })
        cacheBytes += bytes
      }
      while (cache.size > CACHE_MAX || cacheBytes > CACHE_BYTES) {
        const oldest = cache.keys().next().value!
        cacheBytes -= cache.get(oldest)!.bytes
        cache.delete(oldest)
      }
    }
  } catch (err) {
    return { found: false, conversationId, reason: `transcript unreadable: ${err instanceof Error ? err.message : String(err)}` }
  }
  // 630: a cached rollout is historical evidence, not proof that its old process still runs.
  // Never manufacture a completion/answer: unknown lets the live readiness gates decide.
  const runtime = isCodex ? deps.codexRuntime?.() : undefined
  if (runtime && msg.codexTurn?.state === 'working') {
    const lastEvent = Math.max(msg.codexTurn.at, modifiedAt)
    const priorRun = lastEvent < runtime.startedAt
    const stopped = runtime.absent && runtime.now - Math.max(lastEvent, runtime.lastOutputAt) >= CODEX_STALE_TURN_MS
    if (priorRun || stopped) msg = { ...msg, codexTurn: null, codexTurnStale: priorRun ? 'prior-process' : 'inactive-process', turnEnded: null, fromCurrentTurn: false }
  }
  // Historical full answers are internal routing evidence, not part of the bounded lastMessage response.
  const { codexCompletedTurns, codexTurnStarts, codexHistoryComplete, codexHistoryReadable, codexHistoryFrom, ...last } = msg
  const history = deps.includeCompletedTurns ? { codexRevision: revision, codexCompletedTurns, codexTurnStarts, codexHistoryComplete, codexHistoryReadable, codexHistoryFrom } : {}
  const full = msg.text
  const truncated = full != null && totalChars > maxChars
  return {
    found: true,
    conversationId,
    ...last,
    ...history,
    text: truncated ? full!.slice(full!.length - maxChars) : full,
    truncated,
    totalChars,
  }
}

async function defaultResolvePath(pane: LastMessagePane): Promise<string | null> {
  if (pane.paneKind === 'antigravity') return pane.antigravitySessionId ? antigravityTranscriptPath(pane.antigravitySessionId) : null
  if (pane.paneKind === 'codex') {
    return pane.codexSessionId ? resolveCodexRolloutPath(pane.codexRolloutPath, pane.codexSessionId) : null
  }
  return pane.claudeSessionId ? resolveConversationPath({ sessionId: pane.claudeSessionId, cwd: pane.cwd }) : null
}
