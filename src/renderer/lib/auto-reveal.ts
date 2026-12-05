import { useEffect, useRef } from 'react'
import type { FocusSource } from './visit-stack'

/**
 * Auto-reveal — VS Code's "reveal active file in explorer", for the sidebar.
 *
 * Per-list flags (`ui.revealActiveInProjects`, `ui.revealActiveInRecent`, both
 * now defaulting ON), because a sidebar that moves on its own is the kind of
 * help that becomes an irritation the moment it is wrong. The rules below are
 * what make it tolerable as a default.
 *
 * ONLY ON A CHANGE OF ACTIVE TAB. Not on render, not on the list re-fetching,
 * not on an agent's output arriving. Anything that fires on render will
 * eventually fire while the human is mid-scroll and yank the list out from
 * under them for no reason they can see.
 *
 * ONLY FOR HUMAN NAVIGATION. An agent's `activateTab`, a toast click-through's
 * navigate, a boot-time restore — those move the VIEW, but the human didn't go
 * anywhere, and scrolling their tree because software changed tabs is exactly
 * the "moves on its own" failure. Same distinction the visit stack draws
 * (297bea1): 'human' and 'history' (Back/Forward is the human navigating, just
 * temporally) reveal; 'agent' and 'restore' never do.
 *
 * `block: 'nearest'` — never centre. Centring scrolls even when the row is
 * already comfortably visible, which reads as the list twitching at random.
 * 'nearest' is a no-op when the row is on screen, which is the common case.
 *
 * NEVER COLLAPSE, NEVER FORCE-EXPAND. Revealing must not undo an arrangement
 * the human made. If the active tab sits inside a project or group they
 * collapsed, its row does not exist in the DOM, nothing resolves, and nothing
 * scrolls — they collapsed it on purpose, and destroying that to show them one
 * row is a bad trade. (Agent-driven navigation DOES expand ancestors, but that
 * is a different intent — someone asked to be taken there — and it lives in
 * App's navigate handler.)
 *
 * MANUAL SCROLL WINS. While the human is scrolling a list, that list is theirs.
 * A reveal arriving mid-gesture is dropped, not queued: by the time they stop,
 * they are already looking at what they wanted.
 */

/** How long after a manual scroll the list stays under the human's control. */
export const MANUAL_SCROLL_GRACE_MS = 1500

/** How long a reveal WAITS for its row to appear before giving up. Navigating
 *  into a project renders its tree — and expands ancestor folders — a beat
 *  AFTER the active tab changes, so the row is often one frame behind the
 *  trigger. Dropping the reveal on that race is what made "reveal in
 *  Projects" look dead. Long enough for expansion + render; short enough that
 *  a row that never comes (a project the human collapsed) expires quietly. */
export const ROW_APPEAR_GRACE_MS = 600

/** Does this activation source represent the HUMAN going somewhere?
 *  'history' counts: Back/Forward is the human navigating, just temporally. */
export function revealWorthySource(source: FocusSource): boolean {
  return source === 'human' || source === 'history'
}

/**
 * Should this reveal actually happen?
 *
 * Pure so the policy is testable without a DOM. Every rule here is invisible
 * when it works and only ever shows up as the list moving when it should not.
 */
export function shouldReveal(opts: {
  enabled: boolean
  /** The active tab now, and at the previous evaluation. */
  activeTabId: string | null
  previousTabId: string | null
  /** What caused this activation. Only human navigation (clicks, ⌘1-9,
   *  Back/Forward) reveals; agent/restore moves never scroll the human's
   *  lists. Default 'human' — callers without the signal are all clicks. */
  source?: FocusSource
  /** Is the row actually rendered in this list? Nothing to reveal if not. */
  present: boolean
  /** Wall-clock of the human's last scroll of THIS list, and now. */
  lastManualScrollAt: number
  now: number
  graceMs?: number
}): boolean {
  const { enabled, activeTabId, previousTabId, present, lastManualScrollAt, now } = opts
  if (!enabled || !present || !activeTabId) return false
  // A RESTORE-SOURCED FIRST ACTIVATION IS POSITIONING, NOT A MOVE: at launch
  // nobody navigated, but the human still deserves to see WHERE they are —
  // the whole point of restoring where they left off. ONLY restore gets this
  // bypass: an agent-caused activation never scrolls the human's lists, first
  // or not — that invariant outranks launch convenience.
  const src = opts.source ?? 'human'
  if (!revealWorthySource(src) && !(previousTabId === null && src === 'restore')) return false
  // A CHANGE of active tab is the only trigger. Re-rendering with the same
  // active tab must never scroll anything.
  if (activeTabId === previousTabId) return false
  return now - lastManualScrollAt >= (opts.graceMs ?? MANUAL_SCROLL_GRACE_MS)
}

/**
 * Scroll the active tab's row into view, if the rules allow it.
 *
 * `getRow` is only called once the trigger has fired, so a list with reveal
 * turned off pays nothing for having the hook attached.
 */
export function useAutoReveal(opts: {
  enabled: boolean
  activeTabId: string | null
  /** How the CURRENT active tab was activated (from the terminal store's
   *  lastFocusSource). Agent/restore activations never reveal. */
  activationSource?: FocusSource
  /** Resolve the row element for a tab id. Null when it is not in this list —
   *  including when it is inside something the human collapsed. */
  getRow: (tabId: string) => HTMLElement | null
  /** Where to scroll when the tab's own row NEVER appears (its project is
   *  collapsed and stays collapsed — revealing must not force-expand). The
   *  tree passes the tab's PROJECT row: "you are in here" is still an answer
   *  to "where am I", without touching the human's arrangement. */
  getFallbackRow?: (tabId: string) => HTMLElement | null
  /** The scrollable container, so manual scrolling can take precedence. */
  scroller?: HTMLElement | null
}): void {
  const { enabled, activeTabId, getRow, scroller } = opts
  const previousTabId = useRef<string | null>(null)
  const lastManualScrollAt = useRef(0)

  // `wheel` / `touchstart`, NOT `scroll`: scroll fires for our own
  // scrollIntoView too, so listening to it would make each reveal suppress the
  // next one.
  useEffect(() => {
    if (!scroller) return
    const mark = () => {
      lastManualScrollAt.current = Date.now()
    }
    scroller.addEventListener('wheel', mark, { passive: true })
    scroller.addEventListener('touchstart', mark, { passive: true })
    return () => {
      scroller.removeEventListener('wheel', mark)
      scroller.removeEventListener('touchstart', mark)
    }
  }, [scroller])

  useEffect(() => {
    // While disabled, do NOT consume the activation: `enabled` arrives a beat
    // after boot (settings load async), and advancing the previous-tab ref
    // during that window ate the launch activation — the startup reveal never
    // fired even with the setting on. Leaving the ref untouched means the
    // first ENABLED evaluation still sees it as the first activation.
    if (!enabled) return
    const prev = previousTabId.current
    previousTabId.current = activeTabId
    if (!activeTabId) return
    if (
      !shouldReveal({
        enabled,
        activeTabId,
        previousTabId: prev,
        source: opts.activationSource,
        // Presence is handled by the retry below, not the gate: the row is
        // often one frame BEHIND the active-tab change (tree rendering,
        // folders expanding), and gating on it here silently dropped exactly
        // the reveals project navigation needed.
        present: true,
        lastManualScrollAt: lastManualScrollAt.current,
        now: Date.now(),
      })
    ) {
      return
    }
    let cancelled = false
    const deadline = Date.now() + ROW_APPEAR_GRACE_MS
    const attempt = (): void => {
      if (cancelled) return
      // The human started scrolling mid-wait — their gesture wins, drop it.
      if (Date.now() - lastManualScrollAt.current < MANUAL_SCROLL_GRACE_MS) return
      const row = getRow(activeTabId)
      if (row) {
        row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
      if (Date.now() < deadline) {
        requestAnimationFrame(attempt)
        return
      }
      // The row never came — its project is collapsed, on purpose. Show the
      // container instead of nothing (and instead of force-expanding).
      opts.getFallbackRow?.(activeTabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    attempt()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, enabled])
}
