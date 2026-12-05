/**
 * The visit stack behind ⌘⌥← / ⌘⌥→ and the mouse thumb buttons.
 *
 * TEMPORAL, not spatial. Back returns to the tab you were on previously,
 * wherever it sits in the strip and whatever project it belongs to — the whole
 * point is bouncing between two tabs in two different projects, which tab order
 * cannot express.
 *
 * Pure on purpose: every rule here is one the human notices only when it is
 * wrong (a Back that walks fifty steps through one busy tab, a Back that lands
 * on a closed tab, a forward branch that survives when it should not), and none
 * of them are observable in a screenshot.
 *
 * ── One signal, four consumers ──────────────────────────────────────────
 * "When did the human last look at this pane" feeds Recent (membership),
 * restore-on-launch (where you left), boot revival order (newest first) and
 * this stack (visit history). They ask DIFFERENT questions of the same event,
 * which is why a focus event carries a SOURCE rather than a boolean:
 *
 *   source     pushes the stack   counts as human interaction
 *   human      yes                yes
 *   history    no — moves the cursor within the stack   yes
 *   agent      yes — the view moved, so Back undoes it  NO
 *   restore    no — seeds the starting position         NO
 *
 * The two columns genuinely differ. `agent` moved the view, so Back must be
 * able to undo it; but an agent calling activateTab is not the human engaging,
 * and counting it would reshuffle Recent behind their back. `history` is the
 * human navigating deliberately (so Recent should hear about it) while moving
 * an existing cursor (so pushing would make Back un-pressable).
 */

/** How a tab came to be focused. See the table above. */
export type FocusSource = 'human' | 'history' | 'agent' | 'restore'

export interface VisitEntry {
  tabId: string
  /** Needed because Back has to switch PROJECT as well as tab. */
  domainId: string | null
}

export interface VisitStack {
  entries: VisitEntry[]
  /** Index of where we are now; -1 when empty. */
  index: number
}

/**
 * Deep enough to cover a working session, shallow enough that the array stays
 * trivial to copy on every navigation.
 */
export const MAX_VISITS = 50

export const emptyStack = (): VisitStack => ({ entries: [], index: -1 })

export const currentEntry = (s: VisitStack): VisitEntry | null =>
  s.index >= 0 && s.index < s.entries.length ? s.entries[s.index] : null

export const canGoBack = (s: VisitStack): boolean => s.index > 0
export const canGoForward = (s: VisitStack): boolean => s.index < s.entries.length - 1

/**
 * Record a visit.
 *
 * Three rules, each earning its place:
 *  - CONSECUTIVE DUPLICATES COLLAPSE. Re-activating the tab you are already on
 *    (clicking back into it, a second ⌘1) is not a move. Without this, Back
 *    walks a hundred steps through one busy tab.
 *  - THE FORWARD BRANCH IS TRUNCATED. Going back and then choosing somewhere
 *    new abandons the future you did not take — browser semantics, and the
 *    least surprising.
 *  - THE STACK IS CAPPED at MAX_VISITS, oldest dropped.
 */
export function visit(stack: VisitStack, entry: VisitEntry): VisitStack {
  const cur = currentEntry(stack)
  if (cur && cur.tabId === entry.tabId) {
    // Same tab, but the project it is filed under may have changed (a tab moved
    // between projects). Keep the stack shape and refresh the destination.
    if (cur.domainId === entry.domainId) return stack
    const entries = [...stack.entries]
    entries[stack.index] = entry
    return { entries, index: stack.index }
  }
  const kept = stack.entries.slice(0, stack.index + 1)
  kept.push(entry)
  const overflow = Math.max(0, kept.length - MAX_VISITS)
  return { entries: kept.slice(overflow), index: kept.length - 1 - overflow }
}

/** Step back one visit. Returns the same stack when there is nowhere to go. */
export function back(stack: VisitStack): VisitStack {
  return canGoBack(stack) ? { ...stack, index: stack.index - 1 } : stack
}

/** Step forward one visit. Returns the same stack when there is nowhere to go. */
export function forward(stack: VisitStack): VisitStack {
  return canGoForward(stack) ? { ...stack, index: stack.index + 1 } : stack
}

/**
 * Drop every visit to a tab that no longer exists.
 *
 * A closed tab is gone: Back must skip it, never resurrect it. Removing entries
 * can leave two visits to the SAME tab adjacent (A → B → A, then B closes), and
 * those must collapse too — otherwise Back appears to do nothing, which reads
 * as a broken shortcut rather than a skipped tab.
 *
 * The cursor follows the entry it was on. When that entry is the one being
 * dropped it lands on the nearest surviving visit BEFORE it, so the next Back
 * continues into the past rather than jumping forward.
 */
export function dropTab(stack: VisitStack, tabId: string): VisitStack {
  if (!stack.entries.some((e) => e.tabId === tabId)) return stack
  const entries: VisitEntry[] = []
  let index = -1
  for (let i = 0; i < stack.entries.length; i++) {
    const e = stack.entries[i]
    const isCursor = i === stack.index
    if (e.tabId === tabId) {
      // The cursor was here: park it on whatever survives to the left.
      if (isCursor) index = entries.length - 1
      continue
    }
    const prev = entries[entries.length - 1]
    if (prev && prev.tabId === e.tabId) {
      // Collapsed into its neighbour — the cursor rides the merged entry.
      if (isCursor) index = entries.length - 1
      continue
    }
    entries.push(e)
    if (isCursor) index = entries.length - 1
  }
  if (entries.length === 0) return emptyStack()
  return { entries, index: Math.min(Math.max(index, 0), entries.length - 1) }
}

/** Does this source push a new visit, or move within the existing stack? */
export function pushesVisit(source: FocusSource): boolean {
  return source === 'human' || source === 'agent'
}

/** Does this source mean the HUMAN engaged with the tab (Recent, boot order)? */
export function countsAsInteraction(source: FocusSource): boolean {
  return source === 'human' || source === 'history'
}
