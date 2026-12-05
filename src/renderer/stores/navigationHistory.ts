import { create } from 'zustand'
import {
  emptyStack,
  visit,
  back,
  forward,
  dropTab,
  currentEntry,
  canGoBack,
  canGoForward,
  pushesVisit,
  type FocusSource,
  type VisitEntry,
  type VisitStack,
} from '../lib/visit-stack'

/**
 * Where the human has BEEN — the live visit stack behind ⌘⌥← / ⌘⌥→ and the
 * mouse thumb buttons. The rules live in lib/visit-stack (pure, tested); this
 * only holds the current stack and turns a step into a navigation request.
 *
 * Deliberately NOT persisted. A visit stack is about the session you are in;
 * restoring one across a restart would offer to take you "back" to a tab you
 * last saw days ago, which is not what Back means. Where you LEFT is a separate
 * question, answered by the persisted per-project active tab.
 */
interface NavigationHistoryState {
  stack: VisitStack
  /** Record a focus event. `source` decides whether it is a move — see
   *  lib/visit-stack for the table. */
  record: (entry: VisitEntry, source: FocusSource) => void
  /** Step back/forward. Returns where to go, or null if there is nowhere. */
  stepBack: () => VisitEntry | null
  stepForward: () => VisitEntry | null
  /** A tab was closed: drop it from the stack so Back can never land on it. */
  forgetTab: (tabId: string) => void
  canGoBack: () => boolean
  canGoForward: () => boolean
}

export const useNavigationHistory = create<NavigationHistoryState>((set, get) => ({
  stack: emptyStack(),

  record: (entry, source) => {
    if (!pushesVisit(source)) return
    set((s) => ({ stack: visit(s.stack, entry) }))
  },

  stepBack: () => {
    const next = back(get().stack)
    if (next === get().stack) return null
    set({ stack: next })
    return currentEntry(next)
  },

  stepForward: () => {
    const next = forward(get().stack)
    if (next === get().stack) return null
    set({ stack: next })
    return currentEntry(next)
  },

  forgetTab: (tabId) => set((s) => ({ stack: dropTab(s.stack, tabId) })),

  canGoBack: () => canGoBack(get().stack),
  canGoForward: () => canGoForward(get().stack),
}))
