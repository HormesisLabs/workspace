/**
 * Domain store — the renderer's one copy of the project list.
 *
 * It exists to fix an ordering race, not just to hold state. Two main-side
 * broadcasts arrive independently:
 *
 *   - DOMAINS_UPDATED → refresh() → a round-trip to main.
 *   - tab:changed     → reconcileTab() → places the tab immediately.
 *
 * An agent doing `createProject` then `openClaudePane` in one tick fires both
 * at once, so the tab could be placed against a domains snapshot that predates
 * its own project — the pane rendered under whatever fallback applied, then
 * jumped home when the refresh landed (#92).
 *
 * `ensureDomain(id)` is the ordering primitive: any code about to place
 * something against the domain list awaits it first, and the list is guaranteed
 * to already contain that domain (or to have been proven not to). Because
 * reconcileTab awaits it before its own set(), a tab can never be rendered
 * against a list older than itself — the ordering is structural rather than
 * patched at one call site.
 *
 * Bounded by construction: an id that a fresh fetch still doesn't know (a tab
 * for a deleted project, an archived one) is remembered as unknown and never
 * refetched again, so a domain that will never arrive costs exactly one extra
 * round-trip, not a loop.
 */
import { create } from 'zustand'
import type { Domain } from '../../shared/types'

interface DomainState {
  domains: Domain[]
  /** Ids a fresh fetch failed to find — never refetched again. See above. */
  unknownDomainIds: Set<string>

  /** Pull the authoritative list from main. Returns what it set (the previous
   *  list on failure, so a flaky IPC never blanks the sidebar). */
  refresh: () => Promise<Domain[]>
  /** Overwrite the list directly (boot, or a caller that already fetched). */
  setDomains: (domains: Domain[]) => void
  /** Resolve only once `domainId` is in the list — refetching once if it is
   *  not. Null (a global tab) and already-known ids return immediately. */
  ensureDomain: (domainId: string | null | undefined) => Promise<void>
  /** Synchronous lookup against the current list. */
  getDomain: (domainId: string | null | undefined) => Domain | null
}

export const useDomainStore = create<DomainState>((set, get) => ({
  domains: [],
  unknownDomainIds: new Set<string>(),

  setDomains: (domains) => set({ domains }),

  refresh: async () => {
    try {
      const data = (await window.workspace.listDomains()) as Domain[]
      const domains = Array.isArray(data) ? data : []
      set({ domains })
      return domains
    } catch (err) {
      // IPC failures (HMR race, main not ready) must not blank the list —
      // keep what we have and let the next broadcast reconcile.
      console.error('[domainStore] listDomains failed:', err)
      return get().domains
    }
  },

  ensureDomain: async (domainId) => {
    // A global tab (no project) belongs nowhere in the tree — nothing to wait
    // for, and refetching for it would be pure overhead on every such tab.
    if (!domainId) return
    if (get().domains.some((d) => d.id === domainId)) return
    // Already proven absent once: place against the list we have rather than
    // asking main again on every subsequent broadcast for that tab.
    if (get().unknownDomainIds.has(domainId)) return

    // One fresh fetch — main writes the domain row before the call that
    // created the tab returns, so a fetch issued now always sees it.
    const domains = await get().refresh()
    if (domains.some((d) => d.id === domainId)) return

    set((state) => {
      const next = new Set(state.unknownDomainIds)
      next.add(domainId)
      return { unknownDomainIds: next }
    })
  },

  getDomain: (domainId) => {
    if (!domainId) return null
    return get().domains.find((d) => d.id === domainId) ?? null
  },
}))
