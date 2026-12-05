import { open, readdir, stat } from 'fs/promises'
import { basename, join } from 'path'
import { claudeProjectDirsForCwd, resolveConversationPath } from './conversation-tail'
import { withoutCover } from './brief-cover'
import { CODEX_WORKING_HOLD, QUEUED_FOR_SLOT } from './draft-inbox'

/**
 * Did a queued brief reach a Claude agent INTACT? (WS-023)
 *
 * typeSubmit can only say the bytes and the Enter went into the pty. The agent's
 * transcript is the receipt: Claude appends the submitted prompt the moment it
 * accepts it — as a `user` entry when idle, or a `queue-operation` enqueue plus
 * a `queued_command` attachment when it is mid-turn. Comparing that text with
 * what was sent is what catches a brief that arrived as its last clause.
 *
 * The watch is opened BEFORE typing so only entries written after it count.
 */

export type SubmitConfirmation =
  | { status: 'confirmed'; receivedChars: number }
  | { status: 'mismatch'; receivedChars: number; sentChars: number }
  | { status: 'unconfirmed'; reason: string }

/** Upper bound on transcript bytes read per poll: the receipt is written right
 *  after submit, so it sits near the start of the new region. */
const MAX_READ_BYTES = 4 * 1024 * 1024
/** How long the queue-input response waits for the receipt. */
const CONFIRM_TIMEOUT_MS = 4_000
const CONFIRM_TIMEOUT_NO_TRANSCRIPT_MS = 2_500
/** How long a receipt that missed the response keeps being watched for, so
 *  the ledger can still say 'transcript'. Lane 201 measured records landing up
 *  to ~3 min after the 4 s window on a loaded host (busy agent, late flush). */
export const LATE_RECEIPT_WINDOW_MS = 180_000
/** Clock slack when dating a record against the moment the watch opened. */
const RECORD_SKEW_MS = 2_000

/** The prompt text as Claude stores it: CRLF/CR as LF, tabs as four spaces
 *  (its paste handler's own rewrite), outer whitespace trimmed. */
export function normalizePromptText(text: string): string {
  return text.replace(/\r\n|\r/g, '\n').replaceAll('\t', '    ').trim()
}

/** Submitted-prompt texts one transcript line records, if any. Tool results,
 *  meta entries and everything else yield nothing. */
export function promptTextsFromTranscriptLine(line: string): string[] {
  if (!line.trim()) return []
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  if (!entry || typeof entry !== 'object') return []
  const e = entry as {
    type?: string
    isMeta?: boolean
    operation?: string
    content?: unknown
    message?: { role?: string; content?: unknown }
    attachment?: { type?: string; prompt?: unknown }
  }
  if (e.type === 'user' && !e.isMeta) {
    const content = e.message?.content
    if (typeof content === 'string') return [content]
    if (!Array.isArray(content)) return []
    const blocks = content as Array<{ type?: string; text?: unknown }>
    // A tool_result turn is the agent's own loop, not a prompt.
    if (blocks.some((b) => b?.type === 'tool_result')) return []
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('')
    return text ? [text] : []
  }
  if (e.type === 'queue-operation' && e.operation === 'enqueue' && typeof e.content === 'string') {
    return [e.content]
  }
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && typeof e.attachment.prompt === 'string') {
    return [e.attachment.prompt]
  }
  return []
}

/** Claude Code records a bracketed paste wrapped in
 *  `<pasted_content id="…">…</pasted_content id="…">`, and a paste the pty
 *  delivered in more than one chunk as several such blocks with the join
 *  mid-word (lane 201: 115 of 150 "unconfirmed" receipts were these, intact).
 *  The markers — and the newlines they bring — are the harness's, not the
 *  sender's. */
const PASTE_OPEN = /\n*<pasted_content id="[^"]*">\n?/g
const PASTE_CLOSE = /\n?<\/pasted_content id="[^"]*">\n*/g
export function unwrapPastedContent(text: string): { text: string; wrapped: boolean } {
  const wrapped = /<pasted_content id="[^"]*">/.test(text)
  return { text: wrapped ? text.replace(PASTE_CLOSE, '').replace(PASTE_OPEN, '') : text, wrapped }
}

const withoutWhitespace = (text: string): string => text.replace(/\s+/g, '')

/** Match recorded prompts against the sent brief. An exact match confirms. A
 *  recorded prompt that is a strict FRAGMENT of the brief (or still carries a
 *  paste placeholder) is the truncation this exists to catch. Anything else is
 *  someone else's prompt and is ignored. */
export function matchSubmittedPrompt(
  recorded: string[],
  sent: string,
): Extract<SubmitConfirmation, { status: 'confirmed' | 'mismatch' }> | null {
  const want = normalizePromptText(sent)
  // Claude drops a leading mode character ("!" bash, "#" memory) when a paste
  // opens an empty composer with one.
  const wantWithoutMode = /^[!#]/.test(want) ? want.slice(1).trim() : null
  let mismatch: Extract<SubmitConfirmation, { status: 'mismatch' }> | null = null
  for (const raw of recorded) {
    const { text, wrapped } = unwrapPastedContent(raw)
    // 387: the line Workspace typed before a pasted brief is not part of what was sent (unless the sender sent one).
    const got = normalizePromptText(want.startsWith('[Hormesis Workspace] Typed by Workspace') ? text : withoutCover(text.trimStart()))
    if (!got) continue
    if (got === want || (wantWithoutMode !== null && got === wantWithoutMode)) {
      return { status: 'confirmed', receivedChars: got.length }
    }
    // Where a split paste rejoins, only whitespace can differ: every visible
    // character arrived, in order.
    if (wrapped && withoutWhitespace(got) === withoutWhitespace(want)) {
      return { status: 'confirmed', receivedChars: got.length }
    }
    // A busy agent merges the prompts queued during its turn into one user
    // message: the whole brief is there, beside others. Long enough that it
    // cannot be a coincidence.
    if (want.length >= 32 && got.length > want.length && got.includes(want)) {
      return { status: 'confirmed', receivedChars: want.length }
    }
    // A fragment must be long enough not to be a coincidental short reply
    // ("yes", "ok") that happens to occur inside the brief.
    const fragment = got.length < want.length && got.length >= Math.min(32, want.length) && want.includes(got)
    if (fragment || /\[Pasted text #\d+/.test(got)) {
      mismatch = { status: 'mismatch', receivedChars: got.length, sentChars: want.length }
    }
  }
  return mismatch
}

/** How far typeSubmit got; mirrors pty-manager's TypeSubmitResult. */
export interface QueueInputDelivery {
  reason?: 'brief not taken' | 'unverifiable'
  queuedForAgent?: boolean
  confirmed?: boolean
  typed: boolean
  submitted: boolean
  method: 'bracketed-paste' | 'raw' | 'hook'
  /** 414, with `hook`: the boundary the message was handed over at (draft-inbox). */
  boundary?: 'PostToolUse' | 'Stop' | 'wake' | 'read'
  /** WS-027: the human started typing before the Enter; it was left unsent. */
  interruptedByHuman?: boolean
  /** WS-027: inserted without an Enter because the human clicked to deliver it
   *  while their composer may hold a draft; they send it. */
  leftInComposer?: boolean
  /** 278: typed, Enter withheld on a pane that is still open, and why. */
  enterWithheld?: 'dialog' | 'prompt' | 'no-composer' | 'not-agent' | 'input-not-settled'
  /** 524: taken back before it reached the agent (draft-inbox `withdraw`, `stillWanted`, a newer keyed copy). */
  withdrawn?: boolean
  withdrawnBy?: 'sender' | 'human' | 'workspace'
  /** 524 R2: Workspace quit while it waited; the journal keeps it and the restarted Workspace delivers it. */
  retained?: boolean
}

/** The queue-input API's answer when a human is at the pane (WS-027): nothing
 *  was typed, the message waits in the pane's inbox, and resending would only
 *  queue a duplicate. 202, ledger pending. */
/** 366: when a parked message WILL reach the agent. Leads read "parked" as "lost" and routed around it, so the answer
 *  says plainly that it is delivered and on which events: a Claude agent takes every waiting message at its next tool
 *  call or turn end (hook context, nothing typed, even past a draft or "Keep parked"), and an idle one through its wake
 *  hook; any pane gets it on the human's click, and on the quiet countdown when one runs. */
export type ParkedDeliveryEvent = 'next-tool' | 'turn-end' | 'wake' | 'countdown' | 'draft-cleared' | 'agent-start' | 'click'
export function parkedDelivery(
  target: { kind?: string | null; paneId?: string | null } | undefined,
  item?: { redeliverAt?: number; draft?: boolean; kept?: boolean; reason?: string },
): { deliverOn: ParkedDeliveryEvent[]; text: string; inbox: string } {
  const claude = target?.kind === 'claude'
  const deliverOn: ParkedDeliveryEvent[] = claude ? ['next-tool', 'turn-end', 'wake'] : []
  const automatic = !item?.kept && !item?.draft && item?.redeliverAt === undefined
    ? item?.reason === QUEUED_FOR_SLOT ? 'agent-start' : target?.kind === 'codex' && item?.reason === CODEX_WORKING_HOLD ? 'turn-end' : undefined
    : undefined
  if (automatic && !deliverOn.includes(automatic)) deliverOn.push(automatic)
  const typed = item?.redeliverAt !== undefined
    ? `it is typed at ${new Date(item.redeliverAt).toISOString()} (redeliverAt) unless the human touches the pane again`
    : item?.draft ? 'it is typed once the human sends or clears the draft in that composer'
    : item?.kept ? undefined
    : automatic === 'agent-start' ? 'it is delivered automatically when a slot opens and the agent is ready, preserving any human draft'
    : automatic === 'turn-end' ? 'it is typed automatically when the Codex turn ends and its composer is empty'
    : 'it is typed once their composer is empty and idle'
  if (item?.redeliverAt !== undefined) deliverOn.push('countdown')
  else if (item?.draft) deliverOn.push('draft-cleared')
  deliverOn.push('click')
  const inbox = `workspace.agents.inbox({ ${target?.paneId ? `paneId: '${target.paneId}'` : 'paneId'} }) shows where it stands.`
  const text = claude
    ? 'It WILL be delivered, labelled from you, with nothing typed: at the agent\'s next tool call or when its current turn ends; ' +
      'if the agent is idle, its wake hook hands it over within seconds (with no wake hook listening, at its next turn). ' +
      `The human can also deliver it at once from the "message waiting" chip${typed ? `, and ${typed}` : ''}.`
    : `It WILL be delivered: ${typed ? `${typed}, or ` : ''}when the human clicks the "message waiting" chip` +
      `${item?.kept ? ' (they chose "Keep parked", so nothing is typed before that)' : ''}.`
  return { deliverOn, text, inbox }
}

export function parkedResponse(
  interactionId: string,
  inboxItemId: string,
  decision: { reason?: string; waiting: number },
  /** r8 #3: where it stands — position, when it was parked, when the idle countdown types it. */
  item?: { queuePosition?: number; parkedSince?: number; redeliverAt?: number; draft?: boolean; kept?: boolean },
  /** 366: the pane it waits at (its kind decides the hook-boundary delivery; its paneId goes in the inbox pointer). */
  target?: { kind?: string | null; paneId?: string | null },
  /** 415: the pane sits on a setup screen only the human can clear (agent-setup-need). No hook runs on such a screen,
   *  so none of the usual delivery events is promised: it is delivered when the human has cleared the screen. */
  need?: { needs: string; folder?: string; needsDetail: string } | null,
): Record<string, unknown> {
  const delivery = parkedDelivery(target, { ...item, reason: decision.reason })
  if (need) return {
    ok: false,
    parked: true,
    willDeliver: true,
    deliverOn: ['human-clears-screen'],
    needs: need.needs,
    ...(need.folder ? { folder: need.folder } : {}),
    needsHuman: true,
    interactionId,
    inboxItemId,
    waiting: decision.waiting,
    queuePosition: item?.queuePosition ?? decision.waiting,
    parkedSince: item?.parkedSince,
    reason: decision.reason,
    typed: false,
    submitted: false,
    confirmed: false,
    confirmation: 'parked',
    warning:
      `Not typed, and it will not be until a person acts: ${need.needsDetail} It is delivered by itself once they have. ${delivery.inbox} ` +
      'Do not resend it or send it another way: delivery is recorded on this interactionId.',
  }
  return {
    ok: false,
    parked: true,
    willDeliver: true,
    deliverOn: delivery.deliverOn,
    interactionId,
    inboxItemId,
    waiting: decision.waiting,
    queuePosition: item?.queuePosition ?? decision.waiting,
    parkedSince: item?.parkedSince,
    redeliverAt: item?.redeliverAt,
    draft: item?.draft,
    kept: item?.kept,
    reason: decision.reason,
    typed: false,
    submitted: false,
    confirmed: false,
    confirmation: 'parked',
    warning:
      `Not typed yet: ${decision.reason ?? 'a human is at this pane'}. ${delivery.text} ${delivery.inbox} ` +
      'Do not resend it or send it another way: delivery is recorded on this interactionId.',
  }
}

export interface QueueInputOutcome {
  httpStatus: 200 | 202 | 502
  /** The interaction ledger's verdict; 'pending' when bytes may still land. */
  interaction: 'delivered' | 'failed' | 'pending' | 'withdrawn'
  error?: string
  body: Record<string, unknown>
}

/** The queue-input API's answer for one delivery attempt (WS-023):
 *  - not submitted → 202, ledger left pending: the bytes may still reach the
 *    composer, so a resend would duplicate the brief;
 *  - a fragment in the transcript → 502, ledger failed: resend it;
 *  - otherwise 200, with `confirmed` true only on an intact transcript receipt
 *    (`confirmation` 'transcript'), 'unconfirmed' when the transcript could not
 *    show it, 'unsupported' when the pane kind has no transcript check. */
export function queueInputOutcome(
  interactionId: string,
  delivery: QueueInputDelivery,
  confirmation: SubmitConfirmation | null,
): QueueInputOutcome {
  const base = { interactionId, typed: delivery.typed, submitted: delivery.submitted, method: delivery.method }
  // Typed delivery is recorded as unconfirmed, so the existing five-minute
  // acknowledgement watcher still applies. The API never claims submission.
  if (delivery.reason === 'brief not taken' || delivery.reason === 'unverifiable') return {
    httpStatus: 202, interaction: 'delivered',
    body: { ok: false, ...base, reason: delivery.reason, confirmed: false, confirmation: 'unconfirmed', warning: delivery.reason === 'unverifiable'
      ? 'delivery unconfirmed — the brief may have been accepted, but its receipt cannot be identified; do not retype it'
      : 'brief not taken — no evidence it was accepted; do not retype it' },
  }
  if (delivery.queuedForAgent) return {
    httpStatus: 202, interaction: 'delivered',
    body: { ok: false, ...base, queuedForAgent: true, confirmed: false, confirmation: 'unconfirmed', warning: 'queued in the busy agent composer; acceptance is pending' },
  }
  if (delivery.method === 'hook') {
    // WS-027 r7: handed to the agent as hook context at a hook boundary. Never
    // typed, so there is no transcript prompt to match; the hook output is the receipt.
    return { httpStatus: 200, interaction: 'delivered', body: { ok: true, ...base, confirmed: true, confirmation: 'hook', channel: 'hook' } }
  }
  if (delivery.leftInComposer && delivery.typed) {
    // The human asked for it and holds the Enter: delivered to them, not submitted.
    return {
      httpStatus: 200,
      interaction: 'delivered',
      body: { ok: true, ...base, confirmed: false, confirmation: 'left-in-composer', warning: 'inserted into the composer at the human\'s request, without sending: they send it' },
    }
  }
  if (delivery.retained && !delivery.typed) {
    // 524 R2: neither delivered nor lost: it stays pending, and the restarted delivery settles it.
    return { httpStatus: 202, interaction: 'pending', body: { ok: false, ...base, retained: true, confirmed: false, warning: 'Workspace quit before it was delivered; it is kept for the restart, which delivers it — do not resend' } }
  }
  if (delivery.withdrawn && !delivery.typed) {
    // 524: settled, not pending: nothing was typed and nothing will be. Before 524 this read as "not reading input".
    const by = delivery.withdrawnBy === 'human' ? 'the human' : delivery.withdrawnBy === 'sender' ? 'its sender' : 'Workspace (no longer wanted, or replaced by a newer copy)'
    return { httpStatus: 200, interaction: 'withdrawn', body: { ok: false, ...base, withdrawn: true, withdrawnBy: delivery.withdrawnBy ?? 'workspace', confirmed: false, warning: `withdrawn by ${by} before delivery; nothing was typed` } }
  }
  if (!delivery.submitted) {
    const warning = delivery.interruptedByHuman
      ? 'typed, but a human started typing before the Enter, so it was NOT submitted (that would have sent their text too); it sits in their composer for them to send — do not resend'
      : delivery.enterWithheld === 'dialog'
      ? 'typed, but a dialog opened before the Enter, so it was NOT sent; it sits in the composer — check the pane before resending'
      : delivery.enterWithheld === 'prompt'
      ? 'typed, but the agent is showing a prompt in its pane (a permission, a question or a plan to approve), and the Enter would have answered it, so it was NOT sent — someone must answer the prompt there; check the pane before resending'
      : delivery.enterWithheld === 'no-composer'
      ? 'typed, but Workspace could not confirm on the agent\'s screen that its message box holds the brief, so the Enter was NOT sent (it never guesses: the Enter could answer a prompt) — check the pane before resending'
      : delivery.enterWithheld === 'not-agent'
      ? 'typed, but the agent no longer held the terminal before the Enter (it exited, or another program took the foreground), so it was NOT sent — check the pane before resending'
      : delivery.enterWithheld === 'input-not-settled'
      ? 'typed, but the agent\'s input did not settle before the Enter, so it was NOT sent; it sits in the composer — check the pane before resending'
      : delivery.typed
      ? 'typed but the Enter was not sent (the pane went away) — check the pane before resending'
      : 'the agent is not reading input; the brief is queued in the terminal and was not submitted — check the pane before resending'
    return {
      httpStatus: 202,
      interaction: 'pending',
      body: { ok: false, ...base, confirmed: false, confirmation: 'unconfirmed', warning },
    }
  }
  if (confirmation?.status === 'mismatch') {
    const error = `brief arrived truncated: the agent received ${confirmation.receivedChars} of ${confirmation.sentChars} chars`
    return {
      httpStatus: 502,
      interaction: 'failed',
      error,
      body: {
        error,
        ...base,
        confirmed: false,
        confirmation: 'mismatch',
        receivedChars: confirmation.receivedChars,
        sentChars: confirmation.sentChars,
      },
    }
  }
  if (confirmation?.status === 'unconfirmed') {
    // 230 (QA-1): never success on an unconfirmed brief. It was typed and Enter was sent, but the agent's transcript has
    // not recorded it — the agent may have dropped it (a dialog, a boot race). Not a failure either: a late receipt still
    // upgrades it (watchForLateReceipt), and if none comes the founder gets a Needs-you. So: accepted, not confirmed.
    return {
      httpStatus: 202,
      interaction: 'delivered',
      body: {
        ok: false,
        ...base,
        confirmed: false,
        confirmation: 'unconfirmed',
        confirmationDetail: confirmation.reason,
        warning: `typed and submitted, but the agent's transcript has not recorded it (${confirmation.reason}), so it may not have been received. Do not resend blindly: check the pane or workspace.agents.interactions; Workspace keeps watching and raises it with the founder if it never lands.`,
      },
    }
  }
  return {
    httpStatus: 200,
    interaction: 'delivered',
    body: {
      ok: true,
      ...base,
      confirmed: delivery.confirmed === true || confirmation?.status === 'confirmed',
      confirmation: delivery.confirmed === true || confirmation?.status === 'confirmed' ? 'transcript' : 'unsupported',
    },
  }
}

export interface ClaudeTranscriptTarget {
  /** Claude conversation id of the pane (its .jsonl name). */
  claudeSessionId: string
  cwd?: string
  /** Another live pane's conversation: never read as this pane's receipt when
   *  the recorded id turns out stale. */
  claimedElsewhere?: (claudeSessionId: string) => boolean
}

export interface CodexRolloutTarget {
  /** Codex session id of the pane (the uuid its rollout file is named for). */
  codexSessionId: string
  /** The rollout path recorded for the pane, when known. Re-resolved from the
   *  id whenever it is stale — `codex resume` writes a new file. */
  rolloutPath?: string
  cwd?: string
}

/** Where a pane's receipt lives. `agent-receipt.watchAgentTranscript` opens the
 *  right watch for either arm; `watchClaudeTranscript` takes only the first. */
export type TranscriptWatchTarget = ClaudeTranscriptTarget | CodexRolloutTarget

export interface TranscriptWatch {
  /** Poll the transcript until the brief shows up (or a fragment of it does)
   *  or `timeoutMs` passes. Never throws. */
  confirm(sent: string, opts?: { timeoutMs?: number; pollMs?: number }): Promise<SubmitConfirmation>
}

/** Open a watch on a Claude pane's transcript, anchored at its current end.
 *  A fresh pane's transcript may not exist until its first prompt; then the
 *  whole file counts once it appears. */
export async function watchClaudeTranscript(target: ClaudeTranscriptTarget, opts: { since?: number } = {}): Promise<TranscriptWatch> {
  // 669 r2: `since` = a watch over what was already written after that moment too (records dated before it never count):
  // a restart's reconciliation of a brief an earlier run handed over, before it is ever sent again.
  const since = opts.since !== undefined && Number.isFinite(opts.since) ? opts.since - RECORD_SKEW_MS : null
  const openedAt = since ?? Date.now() - RECORD_SKEW_MS
  let path = await resolveConversationPath({ sessionId: target.claudeSessionId, cwd: target.cwd, ownPane: true })
  const foundAtStart = path != null
  let offset = 0
  if (path) {
    try {
      const size = (await stat(path)).size
      offset = since === null ? size : Math.max(0, size - MAX_READ_BYTES)
    } catch {
      offset = 0
    }
  }
  const counts = (line: string): boolean => since === null || (recordTime(line) ?? -Infinity) >= since

  const readNewLines = async (): Promise<string[]> => {
    if (!path) {
      path = await resolveConversationPath({ sessionId: target.claudeSessionId, cwd: target.cwd, ownPane: true })
      if (!path) return []
    }
    const file = await open(path, 'r').catch(() => null)
    if (!file) return []
    try {
      const { size } = await file.stat()
      if (size < offset) offset = 0 // rewritten from scratch
      const length = Math.min(size - offset, MAX_READ_BYTES)
      if (length <= 0) return []
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await file.read(buffer, 0, length, offset)
      const chunk = buffer.subarray(0, bytesRead)
      // Only consume whole lines; a record still being written is re-read.
      const lastNewline = chunk.lastIndexOf(0x0a)
      if (lastNewline < 0) return []
      offset += lastNewline + 1
      return chunk.subarray(0, lastNewline).toString('utf8').split('\n')
    } finally {
      await file.close()
    }
  }

  /** The recorded id can be stale — /clear, a resume that forked, a rotation
   *  the pane record has not caught up with — and then the brief lands in a
   *  sibling conversation of the same project. Read, once per deadline, every
   *  sibling written since the watch opened, counting only records dated after
   *  it, and never a conversation another pane owns. */
  const siblingPrompts = async (): Promise<string[]> => {
    if (!target.cwd) return []
    const texts: string[] = []
    for (const dir of claudeProjectDirsForCwd(target.cwd)) {
      const names = await readdir(dir).catch(() => [] as string[])
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue
        const id = name.slice(0, -'.jsonl'.length)
        const file = join(dir, name)
        if (id === target.claudeSessionId || (path && basename(path) === name) || target.claimedElsewhere?.(id)) continue
        const st = await stat(file).catch(() => null)
        if (!st || st.mtimeMs < openedAt) continue
        const handle = await open(file, 'r').catch(() => null)
        if (!handle) continue
        try {
          const length = Math.min(st.size, MAX_READ_BYTES)
          const buffer = Buffer.alloc(length)
          const { bytesRead } = await handle.read(buffer, 0, length, st.size - length)
          for (const line of buffer.subarray(0, bytesRead).toString('utf8').split('\n')) {
            const at = recordTime(line)
            if (at === null || at < openedAt) continue
            texts.push(...promptTextsFromTranscriptLine(line))
          }
        } finally {
          await handle.close()
        }
      }
    }
    return texts
  }

  return {
    async confirm(sent, opts = {}) {
      // Claude records a prompt within moments of accepting it, idle or busy.
      // A transcript missing at the start is usually a stale id (the human ran
      // /clear) rather than a fresh pane, so it gets the shorter wait.
      const timeoutMs = opts.timeoutMs ?? (foundAtStart ? CONFIRM_TIMEOUT_MS : CONFIRM_TIMEOUT_NO_TRANSCRIPT_MS)
      const pollMs = opts.pollMs ?? 150
      const deadline = Date.now() + timeoutMs
      const recorded: string[] = []
      for (;;) {
        try {
          for (const line of await readNewLines()) if (counts(line)) recorded.push(...promptTextsFromTranscriptLine(line))
        } catch {
          /* transient read failure — retry until the deadline */
        }
        const match = matchSubmittedPrompt(recorded, sent)
        if (match?.status === 'confirmed') return match
        if (Date.now() >= deadline) {
          if (match) return match
          const sibling = matchSubmittedPrompt(await siblingPrompts().catch(() => []), sent)
          if (sibling?.status === 'confirmed') return sibling
          return {
            status: 'unconfirmed',
            reason: path
              ? 'the brief did not appear in the agent transcript in time'
              : 'the agent transcript was not found',
          }
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs))
      }
    },
  }
}

/** A transcript record's own time in epoch ms, or null. */
function recordTime(line: string): number | null {
  if (!line.trim()) return null
  try {
    const raw = (JSON.parse(line) as { timestamp?: unknown }).timestamp
    const t = typeof raw === 'string' ? Date.parse(raw) : NaN
    return Number.isFinite(t) ? t : null
  } catch {
    return null
  }
}

/**
 * Keep watching after the response has gone out (lane 201). A receipt that
 * lands after the confirm window — the agent was mid-turn, the host loaded, the
 * transcript flushed late — still settles the ledger as 'transcript', so an
 * intact brief is not left looking lost. Resolves true on a confirmed receipt.
 */
export async function watchForLateReceipt(watch: TranscriptWatch, sent: string, windowMs = LATE_RECEIPT_WINDOW_MS): Promise<boolean> {
  const late = await watch.confirm(sent, { timeoutMs: windowMs, pollMs: 1_000 }).catch(() => null)
  return late?.status === 'confirmed'
}

/**
 * 414: how a delivered brief reached the agent, for the receipt (`AgentInteraction.delivery`). Typed and submitted, or
 * handed to an idle agent, or handed over as a turn ended: the agent's next turn begins with it (`turn-start`). Handed
 * over at a tool boundary: it landed inside a running turn (`mid-turn`). Anything else is not known and is not recorded:
 * typed without an Enter, left to the human, queued in a busy composer, or a hook handover whose boundary was not kept.
 */
export function deliveryOf(d: QueueInputDelivery): { mode: 'turn-start' | 'mid-turn'; atStop?: true } | undefined {
  // 582: a read by the agent's own tool call lands inside its running turn, like a tool boundary.
  if (d.method === 'hook') return d.boundary === 'PostToolUse' || d.boundary === 'read' ? { mode: 'mid-turn' } : d.boundary === 'Stop' ? { mode: 'turn-start', atStop: true } : d.boundary === 'wake' ? { mode: 'turn-start' } : undefined
  return d.typed && d.submitted && !d.queuedForAgent && !d.leftInComposer && !d.interruptedByHuman && !d.enterWithheld && !d.reason ? { mode: 'turn-start' } : undefined
}
