import { open, realpath } from 'fs/promises'
import { codexPromptsFromRolloutLine, watchCodexRollout } from './agent-receipt'
import { findCodexSessionsForCwd, normalizeCwdForMatch, resolveCodexRolloutPath } from './codex-discovery'
import type { CodexRolloutTarget, SubmitConfirmation, TranscriptWatch } from './queue-input-confirm'

interface Outstanding { paneId: string; cwd: string; text: string; ambiguous: boolean }
const outstanding = new Set<Outstanding>()
export interface CodexLaunchReceipt extends TranscriptWatch {
  /** Existing bound rollout, or a complete empty late-rollout search. */
  readonly retryAllowed: boolean
  /** A fresh receipt needs one final disk search before its retry Enter. */
  readonly retryNeedsScan?: boolean
  readonly failureReason?: 'brief not taken' | 'unverifiable'
  setTypedAt(at: number): void
  dispose(): void
}

/** Bounded read of the FIRST real user message, never a later matching turn.
 * session_meta and synthetic environment/user records are not user messages. */
async function firstPrompt(path: string, id: string, cwd: string): Promise<{ text: string; at: number | null } | null> {
  const file = await open(path, 'r').catch(() => null)
  if (!file) return null
  try {
    const buffer = Buffer.alloc(4 * 1024 * 1024)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, bytesRead)
    const end = bytes.lastIndexOf(0x0a)
    if (end < 0) return null
    const lines = bytes.subarray(0,end).toString('utf8').split('\n')
    const root = JSON.parse(lines[0])
    if (root.type !== 'session_meta' || root.payload?.id !== id || typeof root.payload?.cwd !== 'string'
      || normalizeCwdForMatch(await realpath(root.payload.cwd).catch(() => root.payload.cwd)) !== normalizeCwdForMatch(cwd)) return null
    for (const line of lines.slice(1)) {
      const first = codexPromptsFromRolloutLine(line)[0]
      if (first) return first
    }
    return null
  } catch { return null } finally { await file.close() }
}

/** A first-turn receipt does not confer conversation ownership. A cwd/time
 * match alone can belong to a sibling whose Enter succeeded while ours did
 * not. Require an exact, dated first prompt and unique outstanding text.
 * Ambiguity latches for BOTH requests, even if one finishes its poll first. */
export async function watchCodexLaunchReceipt(opts: {
  paneId: string; cwd: string; sinceMs: number; text: string
  target?: CodexRolloutTarget
  claimedElsewhere?: (id: string) => boolean
}): Promise<CodexLaunchReceipt> {
  const cwd = await realpath(opts.cwd).catch(() => opts.cwd)
  const entry: Outstanding = { paneId: opts.paneId, cwd: normalizeCwdForMatch(cwd), text: opts.text.trim(), ambiguous: false }
  for (const other of outstanding) {
    if (other.paneId !== entry.paneId && other.cwd === entry.cwd && other.text === entry.text) entry.ambiguous = other.ambiguous = true
  }
  outstanding.add(entry)
  let typedAt: number | undefined
  const dispose = () => { outstanding.delete(entry) }
  try {
    const existing = opts.target && resolveCodexRolloutPath(opts.target.rolloutPath, opts.target.codexSessionId)
    const bound = existing && opts.target ? await watchCodexRollout(opts.target) : null
    let empty = false
    let sawCandidate = false
    let uncertainScan = false
    let ambiguousRoots = false
    let failureReason: 'brief not taken' | 'unverifiable' = 'brief not taken'
    const unconfirmed = (reason: string, uncertain = false): SubmitConfirmation => {
      uncertainScan ||= uncertain
      failureReason = uncertainScan ? 'unverifiable' : 'brief not taken'
      return { status: 'unconfirmed', reason }
    }
    const probe = async (sent: string): Promise<SubmitConfirmation> => {
      empty = false
      if (ambiguousRoots) return unconfirmed('candidate-root ambiguity was already observed', true)
      if (entry.ambiguous) return unconfirmed('another pane in this cwd has an outstanding identical brief', true)
      if (typedAt === undefined) return unconfirmed('the brief has not been typed', true)
      try {
        const candidates = [...await findCodexSessionsForCwd({ cwd, sinceMs: opts.sinceMs, forReceipt: true })]
        const targetPath = opts.target && resolveCodexRolloutPath(opts.target.rolloutPath, opts.target.codexSessionId)
        if (targetPath && opts.target && !candidates.some(c => c.sessionId === opts.target!.codexSessionId)) {
          candidates.push({sessionId:opts.target.codexSessionId,rolloutPath:targetPath,startedAtMs:opts.sinceMs})
        }
        if (candidates.length > 16) { sawCandidate = true; ambiguousRoots = true; return unconfirmed('too many candidate rollouts to verify acceptance', true) }
        let matches = 0
        let unknown = false
        for (const candidate of candidates) {
          // Claimed siblings still forbid a retry: their file is evidence of
          // a turn in this cwd, even though it cannot confirm THIS pane.
          const first = await firstPrompt(candidate.rolloutPath, candidate.sessionId, cwd)
          if (!first || first.at === null || first.at > Date.now()) { unknown = true; sawCandidate = true; continue }
          if (first.at <= typedAt) continue
          sawCandidate = true
          if (first.text === entry.text && !opts.claimedElsewhere?.(candidate.sessionId)) matches++
        }
        if (entry.ambiguous) return unconfirmed('another pane in this cwd has an outstanding identical brief', true)
        if (matches > 1) { ambiguousRoots = true; return unconfirmed('multiple late rollouts match this brief', true) }
        if (unknown) return unconfirmed('candidate rollouts cannot uniquely verify acceptance', true)
        if (matches === 1) return {status:'confirmed',receivedChars:sent.length}
        // Unknown/metadata-only roots and every post-typedAt first turn block
        // retry, including claimed siblings. Dated older first turns do not.
        empty = !sawCandidate
        return unconfirmed('no late rollout first message confirms this brief')
      } catch { return unconfirmed('the rollout search could not verify acceptance', true) }
    }
    return {
      get retryAllowed() { return !entry.ambiguous && !uncertainScan && (!!bound || empty) },
      retryNeedsScan: !bound,
      get failureReason() { return entry.ambiguous ? 'unverifiable' : failureReason },
      setTypedAt(at) { typedAt = at; empty = false }, dispose,
      async confirm(sent, options = {}) {
        if (bound) return bound.confirm(sent, options)
        const deadline = Date.now() + (options.timeoutMs ?? 6000)
        let result: SubmitConfirmation
        do {
          result = await probe(sent)
          if (result.status === 'confirmed' || entry.ambiguous || ambiguousRoots || Date.now() >= deadline) return result
          await new Promise(r => setTimeout(r, options.pollMs ?? 1000))
        } while (Date.now() <= deadline)
        return result!
      },
    }
  } catch (error) { dispose(); throw error }
}
