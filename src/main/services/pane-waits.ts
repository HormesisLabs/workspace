import type { PaneWait } from '../../shared/pane-wait'
import { onQuestionSettled } from './question-settle'

/**
 * WHO A PARKED PANE IS WAITING ON, for its badge (192). A pane that ended its
 * turn on an ask used to look exactly like one that finished — or one still
 * working — so nobody noticed it for most of an hour. The pane's `awaiting`
 * state (pty-manager) says THAT it waits; this says ON WHOM and SINCE WHEN.
 *
 * Written by the one path every ask already takes (`pushAttributedAgentToast`
 * and the question coordinator), never by a second detector, so the badge and
 * the alert cannot disagree. Read only alongside `awaiting`: an entry left
 * behind by a pane that moved on shows nothing, and the next ask overwrites it.
 * Keyed by PTY session id, the same id the hooks report.
 */
export type { PaneWait }
const waits = new Map<string, PaneWait>()
const CAP = 2000

export function notePaneWait(sessionId: string, wait: PaneWait): void {
  if (!sessionId) return
  waits.delete(sessionId) // re-insert: the map's order is the eviction order
  waits.set(sessionId, wait)
  if (waits.size > CAP) waits.delete(waits.keys().next().value!)
}

/** Re-point an existing wait (owner → founder): the age stays the age of the ask. */
export function movePaneWait(sessionId: string, to: Pick<PaneWait, 'on' | 'who' | 'why' | 'onPaneId'>): void {
  const prior = waits.get(sessionId)
  // `onPaneId` is replaced, never inherited: a wait moved to the founder must not keep the owner's pane.
  if (prior) waits.set(sessionId, { ...prior, ...to, onPaneId: to.onPaneId })
}

export function clearPaneWait(sessionId: string): void { waits.delete(sessionId) }

export function paneWaitOf(sessionId: string): PaneWait | undefined { return waits.get(sessionId) }

// The same boundary that closes an owned question (next tool call, next turn end).
onQuestionSettled(clearPaneWait)
