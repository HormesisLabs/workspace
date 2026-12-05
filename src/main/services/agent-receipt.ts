import { open, stat } from 'fs/promises'
import { resolveCodexRolloutPath } from './codex-discovery'
import {
  matchSubmittedPrompt,
  watchClaudeTranscript,
  type CodexRolloutTarget,
  type SubmitConfirmation,
  type TranscriptWatch,
  type TranscriptWatchTarget,
} from './queue-input-confirm'

/**
 * Did a queued brief reach a CODEX agent? (Codex delivery lane)
 *
 * `watchClaudeTranscript` gave Claude panes a receipt; Codex panes got
 * `watch = null` at every call site, so `queueInputOutcome` answered
 * `ok: true, confirmation: 'unsupported'` — "submitted" with nothing behind it.
 * Two review assignments stalled ~95 minutes each on that answer, and the
 * sender was told they had landed.
 *
 * Codex has the same receipt Claude has. Its rollout JSONL records every
 * submitted prompt as an `item_completed` event carrying a `UserMessage`:
 *
 *   {"type":"event_msg","payload":{"type":"item_completed","item":{
 *      "type":"UserMessage","content":[{"type":"text","text":"<the prompt>"}]}}}
 *
 * (verified on codex-cli 0.155.1 rollouts from both the TUI and `codex exec`).
 * Older/other builds write the same prompt as a `response_item` user message
 * with `input_text` blocks, so both are read.
 *
 * The comparison is `matchSubmittedPrompt` — the SAME matcher Claude uses — so
 * a truncated brief reports `mismatch` (502, resend) on a Codex pane exactly as
 * it does on a Claude one, rather than being invisible.
 */

/** Upper bound on rollout bytes read per poll. */
const MAX_READ_BYTES = 4 * 1024 * 1024
/** How long the queue-input response waits for the receipt. Codex writes the
 *  record as it accepts the turn, but its TUI can be mid-render on a loaded
 *  host, so this is the more generous of the two Claude windows. */
const CODEX_CONFIRM_TIMEOUT_MS = 6_000
const CODEX_CONFIRM_NO_ROLLOUT_MS = 3_000
/** Clock slack allowed when rejecting records older than the watch. */
const REPLAY_SKEW_MS = 2_000

/** Codex prepends synthetic role=user records (`<environment_context>`,
 *  `<skills_instructions>`, `<recommended_plugins>`…). The convention this
 *  codebase already uses for them (codex-discovery.firstCodexPrompt) is to skip
 *  user texts that open with an angle bracket, and it is kept here: a synthetic
 *  record must never be able to confirm — or contradict — a real brief. */
function isSyntheticPrompt(text: string): boolean {
  return /^<[A-Za-z_][\w-]*>/.test(text.trimStart())
}

const textBlocks = (content: unknown, types: readonly string[]): string =>
  Array.isArray(content)
    ? (content as Array<{ type?: string; text?: unknown }>)
        .filter((b) => b?.type !== undefined && types.includes(b.type) && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('')
    : ''

/**
 * A rollout record's own time, in epoch ms, or null when it has none we can read.
 *
 * The `response_item` branch below exists for builds other than the one on this
 * machine, and those are exactly the builds most likely to spell the timestamp
 * as a number rather than an ISO string. Parsing only ISO would widen the
 * PARSER for them while leaving the replay GUARD narrow — a record we happily
 * read but cannot date, which is the gap the agent found. Seconds and
 * milliseconds are told apart by magnitude: 1e12 ms is 2001, and no rollout
 * predates that.
 */
function parseRecordTime(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? (raw < 1e12 ? raw * 1000 : raw) : null
  if (typeof raw !== 'string') return null
  const parsed = Date.parse(raw)
  if (Number.isFinite(parsed)) return parsed
  // A numeric epoch written as a string still dates the record.
  if (!/^\d+$/.test(raw.trim())) return null
  const n = Number(raw.trim())
  return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : null
}

/** Submitted-prompt texts one rollout line records, if any, with the record's
 *  own timestamp so a resume replay cannot be mistaken for a fresh receipt. */
export function codexPromptsFromRolloutLine(line: string): Array<{ text: string; at: number | null }> {
  if (!line.trim()) return []
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  if (!entry || typeof entry !== 'object') return []
  const e = entry as { type?: string; timestamp?: unknown; payload?: Record<string, unknown> }
  const p = e.payload
  if (!p) return []
  const at = parseRecordTime(e.timestamp)
  const texts: string[] = []
  if (e.type === 'event_msg' && p.type === 'item_completed') {
    const item = p.item as { type?: string; content?: unknown } | undefined
    if (item?.type === 'UserMessage') texts.push(textBlocks(item.content, ['text', 'input_text']))
  } else if (e.type === 'response_item' && p.type === 'message' && p.role === 'user') {
    texts.push(textBlocks(p.content, ['input_text', 'text']))
  }
  return texts
    .map((t) => t.trim())
    .filter((t) => t && !isSyntheticPrompt(t))
    .map((text) => ({ text, at }))
}

/**
 * Open a watch on a Codex pane's rollout, anchored at its current end.
 *
 * Two things differ from the Claude watch and both are deliberate:
 *  - the rollout PATH can move under us (`codex resume` writes a new file, and
 *    the persisted path goes stale), so it is re-resolved whenever it stops
 *    existing or stops growing;
 *  - because a re-resolve reads a file from byte 0, records are additionally
 *    rejected when their own timestamp predates the watch. A replayed prompt
 *    must never confirm a brief the agent has not seen. A record we cannot
 *    date at all gets the same treatment while the read is UNANCHORED — i.e.
 *    while it is returning bytes that were already on disk before we started
 *    reading. Once the read has caught up with the end of the file, every
 *    later byte is something the agent wrote after we asked, so an undated
 *    record there is a genuine receipt again.
 */
export async function watchCodexRollout(target: CodexRolloutTarget): Promise<TranscriptWatch> {
  const openedAt = Date.now() - REPLAY_SKEW_MS
  const resolve = (): string | null => {
    try {
      return resolveCodexRolloutPath(target.rolloutPath, target.codexSessionId)
    } catch {
      return null
    }
  }
  let path = resolve()
  const foundAtStart = path != null
  // Does the read position descend unbroken from where the watch anchored?
  // False while we are re-reading a file from byte 0 — a re-resolve, a rollout
  // that appeared late, or one replaced in place — because those bytes may
  // predate us. It costs nothing when records carry a timestamp; it is the only
  // guard left when they do not.
  let anchored = foundAtStart
  let offset = 0
  if (path) {
    try {
      offset = (await stat(path)).size
    } catch {
      offset = 0
    }
  }

  const readNewLines = async (): Promise<{ lines: string[]; anchored: boolean }> => {
    if (!path) {
      path = resolve()
      if (!path) return { lines: [], anchored }
      offset = 0 // a rollout that appeared after the watch opened counts whole
      anchored = false
    }
    const file = await open(path, 'r').catch(() => null)
    if (!file) {
      path = null // it moved; re-resolve next poll
      return { lines: [], anchored }
    }
    try {
      const { size } = await file.stat()
      if (size < offset) {
        offset = 0 // truncated or replaced in place
        anchored = false
      }
      const wasAnchored = anchored
      const length = Math.min(size - offset, MAX_READ_BYTES)
      if (length <= 0) return { lines: [], anchored: wasAnchored }
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await file.read(buffer, 0, length, offset)
      const chunk = buffer.subarray(0, bytesRead)
      // Only consume whole lines; a record still being written is re-read.
      const lastNewline = chunk.lastIndexOf(0x0a)
      if (lastNewline < 0) return { lines: [], anchored: wasAnchored }
      offset += lastNewline + 1
      // Caught up with the end: from here on the file only grows with writes
      // that happened after we asked, so undated records are trustworthy again.
      if (offset >= size) anchored = true
      return { lines: chunk.subarray(0, lastNewline).toString('utf8').split('\n'), anchored: wasAnchored }
    } finally {
      await file.close()
    }
  }

  // 517: what the watch has read belongs to the watch, not to one confirm call. A confirm its caller stopped waiting on
  // keeps polling to its deadline and takes lines off `offset`; per call, a receipt it read was lost to the next confirm
  // (typed:true submitted:false on a brief Codex had taken). Reads are chained, so overlapping confirms never read the
  // same bytes twice.
  const recorded: string[] = []
  let reading: Promise<void> = Promise.resolve()
  const readMore = (): Promise<void> => (reading = reading.then(async () => {
    const { lines, anchored: trusted } = await readNewLines()
    for (const line of lines) {
      for (const { text, at } of codexPromptsFromRolloutLine(line)) {
        if (at !== null && at < openedAt) continue // replay, not a receipt
        // Undated, and from bytes that were already there: it may be a
        // replay of an identical brief, so it cannot be our receipt.
        if (at === null && !trusted) continue
        recorded.push(text)
      }
    }
  }).catch(() => {
    /* transient read failure — retry until the deadline */
  }))

  return {
    async confirm(sent, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? (foundAtStart ? CODEX_CONFIRM_TIMEOUT_MS : CODEX_CONFIRM_NO_ROLLOUT_MS)
      const pollMs = opts.pollMs ?? 150
      const deadline = Date.now() + timeoutMs
      for (;;) {
        await readMore()
        const match = matchSubmittedPrompt(recorded, sent)
        if (match?.status === 'confirmed') return match
        if (Date.now() >= deadline) {
          if (match) return match
          return {
            status: 'unconfirmed',
            reason: path
              ? 'the brief did not appear in the Codex rollout in time'
              : 'the Codex rollout for this pane was not found',
          } satisfies SubmitConfirmation
        }
        await new Promise((r) => setTimeout(r, pollMs))
      }
    },
  }
}

/** A pane, as every queue-input call site already has it. */
export interface ReceiptPane {
  kind?: 'claude' | 'codex' | string
  claudeSessionId?: string | null
  codexSessionId?: string | null
  codexRolloutPath?: string | null
  cwd?: string
}

/**
 * Where this pane's receipt lives, or null when it has none.
 *
 * This replaces the `kind === 'claude' ? … : null` written out at each of the
 * four delivery call sites. That shape is exactly how Codex ended up with no
 * receipt anywhere: the provider test was duplicated per site, so adding a
 * provider meant finding all four. There is one test now.
 */
export function transcriptTargetForPane(
  pane: ReceiptPane | null | undefined,
  fallbackClaudeSessionId?: string | null,
  /** Conversations other panes own; see ClaudeTranscriptTarget.claimedElsewhere. */
  claimedElsewhere?: (claudeSessionId: string) => boolean,
): TranscriptWatchTarget | null {
  if (pane?.kind === 'codex') {
    return pane.codexSessionId ? { codexSessionId: pane.codexSessionId, rolloutPath: pane.codexRolloutPath ?? undefined, cwd: pane.cwd } : null
  }
  // A shell or ssh pane records nothing.
  if (pane && pane.kind !== 'claude') return null
  // Claude, or a pane tab-store could not resolve: pty-manager's assignment is
  // the remaining evidence, and it exists only for a Claude session.
  const id = pane?.claudeSessionId ?? fallbackClaudeSessionId ?? null
  return id ? { claudeSessionId: id, cwd: pane?.cwd, ...(claimedElsewhere ? { claimedElsewhere } : {}) } : null
}

/** Open the right watch for a target. The port `brief-delivery` and the
 *  queue-input routes hand their target to. */
export function watchAgentTranscript(target: TranscriptWatchTarget, opts: { since?: number } = {}): Promise<TranscriptWatch> {
  // 669 r2: `since` reads what a Claude conversation recorded after that moment too (a restart's reconciliation). A Codex
  // rollout watch stays anchored at its end: its briefs keep their own journal (532/582), and no caller reconciles one.
  return 'codexSessionId' in target ? watchCodexRollout(target) : watchClaudeTranscript(target, opts)
}
