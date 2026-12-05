import type { SubmitConfirmation, TranscriptWatch, TranscriptWatchTarget } from '../queue-input-confirm'
import { visibleText } from '../agent-dialogs'
import type { BriefSender } from '../brief-cover'
import { QUEUED_FOR_SLOT } from '../draft-inbox'

/**
 * Confirmed delivery of a graph node's brief (founder.139).
 *
 * The runner used to call typeSubmit and record the node as briefed. A brief
 * the agent never received then looked exactly like one it was working on,
 * and the node sat `starting` for hours. This gives node briefs the same
 * receipt the queue-input API has — typed, submitted, then the brief found
 * intact in the Claude transcript — plus one bounded repair:
 *
 *  - a transcript that recorded a FRAGMENT means the agent submitted a
 *    truncated brief; its composer is empty again, so the brief is re-sent once;
 *  - a brief with no receipt is re-sent once ONLY after the composer is shown
 *    to hold exactly this brief (Claude's own `[Pasted text #N +L lines]`
 *    render with L matching the brief, erased to end of line) and pty-manager
 *    agrees nothing else was typed since; the composer is cleared first;
 *  - anything else is reported `unconfirmed` and left for a human or resume.
 *
 * Pure orchestration over injected ports, so it is tested without a terminal.
 */

export const BRIEF_DELIVERY = {
  /** How long the transcript has to record the brief. Longer than the
   *  queue-input API's 4 s: node briefs land on freshly booted agents, often
   *  under heavy load. */
  confirmTimeoutMs: 20_000,
  /** 561a: admission waits are separate from transcript repair attempts. */
  slotWaitMs: 30 * 60_000,
  slotRetryMs: 5_000,
  /** One last transcript look before touching the composer, so a receipt that
   *  was merely slow is not answered with a duplicate. */
  lastLookMs: 1_500,
  /** Pause after the composer clear before the re-send. */
  clearSettleMs: 500,
}

/** What typing a brief established; mirrors pty-manager's TypeSubmitResult. */
type BriefTypeResult = {
  typed: boolean; submitted: boolean; typedAt?: number; reason?: string; queuedForAgent?: boolean; confirmed?: boolean
  /** 518: `hook`: the inbox handed it to the agent as hook context at a hook boundary; nothing was typed. */
  method?: 'bracketed-paste' | 'raw' | 'hook'
  boundary?: string
  /** 524: taken back before it reached the agent (its sender, the human, or Workspace); nothing was typed. */
  withdrawn?: boolean
  withdrawnBy?: 'sender' | 'human' | 'workspace'
  /** 524 R2: Workspace quit while it waited; the journal keeps it for the restart. */
  retained?: boolean
}

/** The subset of pty-manager this needs. */
export interface BriefDeliveryPty {
  typeSubmitWithResult(id: string, text: string, from?: { source?: string; sender?: BriefSender }, inbox?: { stillWanted?: () => boolean; onParked?: (reason: string) => void }): Promise<BriefTypeResult>
  tapAgentOutput(id: string, onData: (data: string) => void): () => void
  clearUnsubmittedPaste(id: string, typedAt: number): Promise<boolean>
}

export type ComposerState = 'empty' | 'holds-brief' | 'unknown'

export type BriefOutcome =
  /** The brief is in the agent's transcript, intact. */
  | { status: 'confirmed'; attempts: number; detail: string }
  /** Typed and submitted into a pane with no transcript receipt (Codex, or a
   *  Claude pane whose conversation id is unknown). */
  | { status: 'unverifiable'; attempts: number; detail: string }
  /** Typed, but no receipt, and not safely repairable. */
  | { status: 'unconfirmed'; attempts: number; detail: string; composer: ComposerState }
  /** Nothing was typed: the agent never verifiably owned its input. */
  | { status: 'not-ready'; attempts: number; detail: string; composer: ComposerState }

/** What the first typing step established; the runner records the node as
 *  briefed (or not started) from this without waiting for the receipt. */
export type BriefTyped =
  | { kind: 'typed'; submitted: boolean }
  /** Typed into the pty, but the agent read none of it. */
  | { kind: 'not-read' }
  /** Nothing typed: the readiness gate never admitted the brief. */
  | { kind: 'not-ready'; detail: string }
  /** typeSubmit failed outright (e.g. the pane no longer exists). */
  | { kind: 'error'; error: Error }
  /** 524: withdrawn before it reached the agent: terminal for this attempt, never a readiness wait. */
  | { kind: 'withdrawn'; by: 'sender' | 'human' | 'workspace' }
  /** 524 R2: Workspace quit while it waited; the restarted inbox delivers it. Nothing to record now. */
  | { kind: 'retained' }

export interface BriefDelivery {
  /** Settles once the first attempt's typing is over. */
  typed: Promise<BriefTyped>
  /** Settles with the final outcome, receipt and repair included. */
  outcome: Promise<BriefOutcome>
}

/** Line breaks as Claude counts them for its paste placeholder. */
export function pastedLineCount(body: string): number {
  return (body.match(/\r\n|\r|\n/g) ?? []).length
}

/** Remove bracketed-paste markers, as pty-manager does before typing. */
function sanitize(body: string): string {
  return body.split('\x1b[200~').join('').split('\x1b[201~').join('')
}

// A composer line write, as Claude renders it: carriage return, vertical
// moves, the composer's start column (after the 2-column `❯ ` prompt), the
// placeholder, then erase-to-end-of-line — so the line holds nothing else. A
// write that starts further right could sit behind a fragment, so it does not
// count; a different prompt width simply yields no evidence (never a clear).
const PLACEHOLDER_WRITE = /\r(?:\x1b\[\d*[AB])*\x1b\[2C(?:\x1b\[\d*[AB])*\[Pasted text #\d+(?: \+(\d+) lines)?\]\x1b\[K/g
const ANY_PLACEHOLDER = /\[Pasted text #\d+(?: \+\d+ lines)?\]/g

// Terminal controls that change no visible text: OSC (titles), CSI (cursor,
// colour, erase, modes), charset selects and other two-byte escapes, C0 bytes.
const INVISIBLE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[@-_]|[\x00-\x1f\x7f]/g
// The only visible text Claude draws around an unsubmitted paste.
const PASTE_HINTS = /paste again to expand|Pasting…/g

/**
 * Does this output (captured from just before the brief was typed until now)
 * prove the composer STILL holds exactly one paste of `body` and nothing else?
 *
 *  - the last placeholder rendered is a full composer-line write, with the
 *    brief's line count, and the only distinct placeholder in the capture;
 *  - NOTHING visible was drawn after it except the paste hint. That render is
 *    drawn before the Enter; an accepted submit draws history, a spinner or
 *    any other text after it, and then the old render proves nothing.
 *
 * Any doubt answers false, and false never clears or re-sends.
 */
export function composerShowsOnlyPaste(output: string, body: string): boolean {
  const want = pastedLineCount(sanitize(body.replace(/[\r\n]+$/, '')))
  const writes = [...output.matchAll(PLACEHOLDER_WRITE)]
  if (writes.length === 0) return false
  const last = writes[writes.length - 1]
  const lines = last[1] === undefined ? 0 : Number(last[1])
  if (lines !== want) return false
  // Re-renders of the same placeholder are fine; a second, different one
  // means a second paste sits in the composer too.
  if (new Set([...output.matchAll(ANY_PLACEHOLDER)].map((m) => m[0])).size !== 1) return false
  const after = output.slice((last.index ?? 0) + last[0].length)
  return after.replace(INVISIBLE, '').replace(PASTE_HINTS, '').trim() === ''
}

/**
 * 230 (QA-2): did the agent never show this brief at all? Claude draws a brief
 * it read — a `[Pasted text #N …]` placeholder, or the text itself — before
 * anything else. A capture since the typing with neither means the bytes were
 * dropped (typed while Claude was still booting): its composer is empty and the
 * brief can go again. Compared on visible text without whitespace or box
 * drawing (a wrapped line is laid out with cursor moves and borders), and only
 * on the first 24 characters of its first line, which no terminal wraps.
 */
export function briefNeverShown(output: string, body: string): boolean {
  const vis = visibleText(output).replace(/[\u2500-\u257f]/g, '')
  if (vis.includes('pastedtext#')) return false
  // Its first line only: Claude draws a submitted brief's lines separately (history, wrapping), never joined.
  const head = visibleText(body.trim().split(/\r\n|\r|\n/)[0]).slice(0, 24)
  if (head.length < 8) return false // too short to prove anything: no re-send
  return !vis.includes(head)
}

function isNotReady(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AgentNotReadyError' || err.name === 'AgentExitedError') // 241: exited = not typed
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Keep the capture bounded: the placeholder renders right after the paste. */
const MAX_CAPTURE_CHARS = 256_000

export function deliverBrief(
  pty: BriefDeliveryPty,
  opts: {
    sessionId: string
    text: string
    /** Claude pane: where its transcript is. Absent → no receipt possible. */
    transcript?: TranscriptWatchTarget | null
    /** 387: the run this brief is from, in Workspace's words: the sender a hook hand-over names (never "unidentified
     *  caller") and the line typed before the pasted brief. Re-sends carry it too. */
    from?: { source?: string; sender?: BriefSender }
    watch: (target: TranscriptWatchTarget) => Promise<TranscriptWatch>
    /** 518: asked before a parked brief is typed, however long it waited; false withdraws it (the run is over). */
    stillWanted?: () => boolean
    /** 518: the brief parked in the pane's inbox (a hold, e.g. a capacity-wall pause): called at once with the reason. */
    onParked?: (reason: string) => void
    /** Opt into bounded slot waiting. Graph nodes supply their own limit or the 30-minute default. */
    slotWaitMs?: number
  },
): BriefDelivery {
  const body = sanitize(opts.text.replace(/[\r\n]+$/, ''))
  let reportTyped!: (t: BriefTyped) => void
  const typed = new Promise<BriefTyped>((r) => { reportTyped = r })
  let typedReported = false
  const firstTyped = (t: BriefTyped): void => {
    if (typedReported) return
    typedReported = true
    reportTyped(t)
  }

  const run = async (): Promise<BriefOutcome> => {
    let carried = ''
    for (let attempt = 1; attempt <= 2; attempt++) {
      const watch = opts.transcript ? await opts.watch(opts.transcript).catch(() => null) : null
      let output = ''
      const untap = pty.tapAgentOutput(opts.sessionId, (d) => {
        output += d
        if (output.length > MAX_CAPTURE_CHARS) output = output.slice(-MAX_CAPTURE_CHARS / 2)
      })
      try {
        let result: BriefTypeResult
        try {
          const waitMs = opts.slotWaitMs ?? BRIEF_DELIVERY.slotWaitMs
          const deadline = Date.now() + waitMs
          let queued = false
          const wanted = () => (!queued || Date.now() < deadline) && (opts.stillWanted?.() ?? true)
          const noSlot = () => new Error(`no agent slot for ${waitMs / 60_000} min`)
          for (;;) {
            if (queued && Date.now() >= deadline) throw noSlot()
            if (!wanted()) { result = { typed: false, submitted: false, withdrawn: true }; break }
            try {
              // 571: a held pane's brief waits in its inbox, so the slot deadline starts at that park, and `wanted` turning
              // false withdraws it there. The word to the run is the one a refused try used to give.
              const onParked = (reason: string): void => {
                if (reason !== QUEUED_FOR_SLOT) return opts.onParked?.(reason)
                if (!queued) opts.onParked?.('waiting for an agent slot')
                queued = true
              }
              const inbox = { stillWanted: wanted, onParked }
              const submission = pty.typeSubmitWithResult(opts.sessionId, opts.text, opts.from, inbox)
              // The inbox carries wanted through PTY readiness to the first write.
              // Do not race the receipt: typing before the deadline may finish submitting after it.
              result = await submission
              if (!result.typed && queued && Date.now() >= deadline) throw noSlot()
              break
            } catch (err) {
              if (opts.slotWaitMs === undefined || !(err instanceof Error) || err.name !== 'AgentQueuedError') throw err
              if (!queued) opts.onParked?.('waiting for an agent slot')
              queued = true
            }
            await delay(Math.min(BRIEF_DELIVERY.slotRetryMs, Math.max(0, deadline - Date.now())))
          }
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err))
          if (attempt === 1 && !isNotReady(err)) {
            firstTyped({ kind: 'error', error })
            throw error
          }
          firstTyped({ kind: 'not-ready', detail: error.message })
          return isNotReady(err)
            ? {
                status: 'not-ready',
                attempts: attempt,
                detail: `${carried}${error.message}`,
                // Nothing typed now; a re-send only follows a composer clear or
                // a submitted fragment, so the composer is empty either way.
                composer: 'empty',
              }
            : { status: 'unconfirmed', attempts: attempt, detail: `${carried}re-send failed: ${error.message}`, composer: 'empty' }
        }
        // 524: taken back, or kept for the restart: nothing was typed and no receipt will come. Not `not-read`, which
        // the runner records as a brief that reached the pane.
        if (!result.typed && (result.withdrawn || result.retained)) {
          firstTyped(result.retained ? { kind: 'retained' } : { kind: 'withdrawn', by: result.withdrawnBy ?? 'workspace' })
          return { status: 'not-ready', attempts: attempt, detail: `${carried}${result.retained ? 'kept for the restart: Workspace quit before it was typed' : `withdrawn by ${result.withdrawnBy ?? 'workspace'} before it was typed`}`, composer: 'empty' }
        }
        // 518: a brief the inbox handed over as hook context (the agent was busy, or woke) was delivered: nothing was typed,
        // so there is no paste to find, and the hook output is the receipt (as queue-input-confirm treats it).
        if (!result.typed && result.method === 'hook') {
          firstTyped({ kind: 'typed', submitted: true })
          return { status: 'confirmed', attempts: attempt, detail: `${carried}handed to the agent through its hook${result.boundary ? ` (${result.boundary})` : ''}; the hook output is the receipt` }
        }
        firstTyped(result.typed ? { kind: 'typed', submitted: result.submitted } : { kind: 'not-read' })
        const unconfirmed = (detail: string, composer: ComposerState): BriefOutcome =>
          ({ status: 'unconfirmed', attempts: attempt, detail: `${carried}${detail}`, composer })

        if (!result.typed) {
          return unconfirmed('the agent did not read the brief; its bytes may still be queued in the terminal', 'unknown')
        }
        if (result.reason || result.queuedForAgent) return unconfirmed(result.reason ?? 'queued in the busy agent composer; acceptance is pending', 'holds-brief')
        if (result.confirmed) return { status: 'confirmed', attempts: attempt, detail: 'the brief is in the Codex rollout' }
        if (!watch) {
          return result.submitted
            ? { status: 'unverifiable', attempts: attempt, detail: `${carried}typed and submitted; this pane has no transcript to confirm it against` }
            : unconfirmed('typed, but the Enter was not sent (the pane went away)', 'unknown')
        }
        const conf: SubmitConfirmation = result.submitted
          ? await watch.confirm(body, { timeoutMs: BRIEF_DELIVERY.confirmTimeoutMs })
          : { status: 'unconfirmed', reason: 'the Enter was not sent' }
        if (conf.status === 'confirmed') {
          return { status: 'confirmed', attempts: attempt, detail: `${carried}the brief is in the agent transcript (${conf.receivedChars} chars)` }
        }
        if (conf.status === 'mismatch') {
          const detail = `the agent received a truncated brief (${conf.receivedChars} of ${conf.sentChars} chars)`
          // Submitted: the composer is empty again, so the brief can go again.
          if (attempt === 2) return unconfirmed(detail, 'empty')
          carried = `first attempt: ${detail}; re-sent once. `
          continue
        }
        const reason = conf.reason
        if (attempt === 2) return unconfirmed(reason, composerShowsOnlyPaste(output, body) ? 'holds-brief' : 'unknown')
        // 230 (QA-2): dropped while the agent booted — never drawn, never recorded. Its composer is empty, so it
        // goes again once (the readiness gate admits it only when the agent can read it), after one last look.
        if (briefNeverShown(output, body)) {
          const late = await watch.confirm(body, { timeoutMs: BRIEF_DELIVERY.lastLookMs })
          if (late.status === 'confirmed') {
            return { status: 'confirmed', attempts: attempt, detail: 'the brief is in the agent transcript (late receipt)' }
          }
          if (late.status !== 'mismatch' && briefNeverShown(output, body)) {
            carried = `first attempt: ${reason}; the agent never showed the brief (dropped while it started), so it was re-sent once. `
            await delay(BRIEF_DELIVERY.clearSettleMs)
            continue
          }
        }
        if (result.typedAt == null || !composerShowsOnlyPaste(output, body)) {
          return unconfirmed(`${reason}; the composer could not be shown to hold only this brief, so it was left alone`, 'unknown')
        }
        const late = await watch.confirm(body, { timeoutMs: BRIEF_DELIVERY.lastLookMs })
        if (late.status === 'confirmed') {
          return { status: 'confirmed', attempts: attempt, detail: 'the brief is in the agent transcript (late receipt)' }
        }
        // The capture kept running through the last look: the proof must
        // still hold NOW, immediately before the composer is touched.
        if (!composerShowsOnlyPaste(output, body)) {
          return unconfirmed(`${reason}; the screen changed after the paste (it may have been submitted), so the composer was left alone`, 'unknown')
        }
        if (late.status === 'mismatch' || !(await pty.clearUnsubmittedPaste(opts.sessionId, result.typedAt))) {
          return unconfirmed(`${reason}; the composer holds the brief unsubmitted and could not be cleared safely`, 'holds-brief')
        }
        carried = `first attempt: ${reason}; the unsubmitted brief was cleared from the composer and re-sent once. `
        await delay(BRIEF_DELIVERY.clearSettleMs)
      } finally {
        untap()
      }
    }
    /* c8 ignore next */
    return { status: 'unconfirmed', attempts: 2, detail: carried, composer: 'unknown' }
  }

  const outcome = run()
  // If the very first typing throws something unexpected, typed must still settle.
  outcome.catch((err) => firstTyped({ kind: 'error', error: err instanceof Error ? err : new Error(String(err)) }))
  return { typed, outcome }
}
