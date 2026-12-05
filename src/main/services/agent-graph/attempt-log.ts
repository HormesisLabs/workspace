/**
 * Per-attempt log of a graph run (F1). A NodeRun keeps only its latest
 * attempt, and `history[]` has no timestamps, so the cost of a retry — the
 * "attempts that didn't work" the deck promises to count — could not be
 * attributed. The runner appends one START record each time a node is briefed;
 * an attempt ends where the node's next one starts, or at the node's report /
 * the run's finish. Pure.
 */

import type { NodeRun } from './engine'
import type { AttemptOutcome, AttemptSpan } from './run-ledger'

export interface AttemptStart {
  attemptId: string
  at: number
  agent: 'claude' | 'codex'
  /** PTY session of the node's pane (the runner's address for it). */
  ptySessionId?: string
  /** The provider conversation the attempt ran in, when known at brief time. */
  claudeSessionId?: string
  codexSessionId?: string
  codexRolloutPath?: string
  cwd?: string
}

export type AttemptLog = Record<string, AttemptStart[]>

/** Append a start; a re-delivery of the same attempt (same id) is not a new attempt. */
export function appendAttempt(log: AttemptLog | undefined, nodeId: string, start: AttemptStart): AttemptLog {
  const prev = log?.[nodeId] ?? []
  if (prev.length && prev[prev.length - 1].attemptId === start.attemptId) return log ?? {}
  return { ...(log ?? {}), [nodeId]: [...prev, start] }
}

/** Validate a saved log (a run file is text on disk): malformed entries are dropped, never trusted. */
export function restoredAttemptLog(saved: unknown): AttemptLog | undefined {
  if (!saved || typeof saved !== 'object') return undefined
  const out: AttemptLog = {}
  for (const [node, list] of Object.entries(saved as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const ok = list.filter(
      (s): s is AttemptStart =>
        !!s && typeof s === 'object' && typeof (s as AttemptStart).attemptId === 'string' && typeof (s as AttemptStart).at === 'number' &&
        ((s as AttemptStart).agent === 'claude' || (s as AttemptStart).agent === 'codex'),
    )
    if (ok.length) out[node] = ok
  }
  return Object.keys(out).length ? out : undefined
}

/** Close each attempt: at the node's next start, else at its report / the run's end, else still running. */
export function attemptSpans(
  log: AttemptLog | undefined,
  nodes: Record<string, NodeRun>,
  finished: { ok: boolean; at: number } | undefined,
  sessionOf: (start: AttemptStart) => string | null,
): AttemptSpan[] {
  const spans: AttemptSpan[] = []
  for (const [nodeId, starts] of Object.entries(log ?? {})) {
    const sorted = [...starts].sort((a, b) => a.at - b.at)
    sorted.forEach((s, i) => {
      const next = sorted[i + 1]
      const node = nodes[nodeId]
      let to: number | null
      let outcome: AttemptOutcome
      if (next) {
        to = next.at
        outcome = 'sent-back'
      } else if (node?.state === 'passed' || node?.state === 'failed') {
        to = Math.max(s.at, node.reportAt ?? finished?.at ?? s.at)
        outcome = node.state
      } else if (finished) {
        to = Math.max(s.at, finished.at)
        outcome = 'stopped'
      } else {
        to = null
        outcome = node?.state === 'awaiting-verify' ? 'delivered' : 'running'
      }
      spans.push({ nodeId, attemptId: s.attemptId, agent: s.agent, sessionId: sessionOf(s), from: s.at, to, outcome })
    })
  }
  return spans.sort((a, b) => a.from - b.from)
}
