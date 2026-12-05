/**
 * Terminal store — renderer-side cache backed by the authoritative TabStore
 * in the main process.
 *
 * State shape is intentionally unchanged from the old store so existing
 * components (TerminalGrid, TerminalTabs, etc.) keep working with their
 * current selectors. What changed:
 *
 *   - Initial state hydrates from `window.workspace.tabs.snapshot()`.
 *   - Mutation methods are now thin IPC wrappers that fire and forget.
 *     The renderer never mutates state locally — it waits for the
 *     `tab:changed` broadcast and reconciles by fetching the affected row.
 *   - This eliminates the dual-writer race: if a mutation IPC fails or a
 *     broadcast is missed during HMR, the next event for ANY tab triggers
 *     a fetch that reconciles. Renderer can never be out of sync indefinitely.
 *
 * The mutations are now async (return Promise<void>) but most callers ignore
 * the return value, so the migration is mostly mechanical.
 */
import { create } from 'zustand'
import type { SplitNode, SplitDirection, PaneKind } from '../utils/splitTree'
import { useNavigationHistory } from './navigationHistory'
import { useDomainStore } from './domainStore'
import type { FocusSource } from '../lib/visit-stack'
import { useArchiveTierStore } from './archiveTierStore'
import { withoutTiers } from '../../shared/tab-tiers'

export type TabChange = { id: string; kind: 'added' | 'updated' | 'removed' }

export interface TerminalTab {
  id: string
  domainId: string | null
  cwd: string
  title: string
  tree: SplitNode
  activePaneId: string
  colorId?: string
  userRenamed?: boolean
  /** This title was restored from before the last quit and no agent has spoken
   *  since — it may describe work that is long over. The strip renders it as
   *  provisional; main clears the flag the moment a live title arrives. */
  titleUnconfirmed?: boolean
  /** User/agent-assigned group name for the sidebar tab tree. */
  group?: string
  /** Persistent graph ownership; independent of title and user group labels. */
  graphRun?: { id: string; name: string; nodeId: string; graphId?: string }
  /** Layout region — 'right' = the right-side preview panel; absent = main. */
  region?: string
  /** For a region tab: the MAIN tab it belongs to. The dock shows one owner's
   *  tabs at a time, so a preview stays with the conversation that opened it.
   *  Absent on main-area tabs and on region tabs that predate ownership. */
  ownerTabId?: string
  /** When the HUMAN last engaged with this tab (main persists it in meta).
   *  One record, several readers: Recent membership, the visit stack, and the
   *  order panes are revived in at boot. Absent = never engaged with. */
  lastInteractionAt?: number
}

interface TerminalState {
  tabsByDomain: Record<string, string[]>
  tabs: Record<string, TerminalTab>
  activeTabByDomain: Record<string, string | null>
  /** How the CURRENT active tab came to be active — the auto-reveal lists ask
   *  this to scroll only for human navigation, never for an agent's
   *  activateTab or a boot-time restore. Starts as 'restore' so the first
   *  render after launch can never reveal. Updated in the same set() as
   *  activeTabByDomain so a subscriber always sees a consistent pair. */
  lastFocusSource: FocusSource
  /** Stamp the source for a focus change that does NOT go through
   *  setActiveTab — a sidebar project click makes that project's remembered
   *  tab visible without any tab activation, and auto-reveal would otherwise
   *  judge it by a stale source. Never records a visit (there is no tab
   *  event to record). */
  markFocusSource: (source: FocusSource) => void

  /** Replace state with a snapshot from main. */
  hydrate: (snapshot: {
    tabs: Record<string, TerminalTab>
    tabsByDomain: Record<string, string[]>
    activeTabByDomain: Record<string, string | null>
  }) => void

  /** Apply a single-tab change broadcast. Fetches the row and updates state. */
  reconcileTab: (id: string, kind: 'added' | 'updated' | 'removed') => Promise<void>
  reconcileTabs: (changes: TabChange[], signal?: AbortSignal) => Promise<void>

  // ── Mutations — these now go through main via IPC ──
  // Each one is fire-and-forget; the renderer waits for the change broadcast
  // to update its local cache. Callers should NOT assume immediate effect.
  addTab: (params: {
    sessionId: string
    domainId: string | null
    cwd: string
    title: string
    paneKind?: PaneKind
    region?: string
    /** For a region tab: the MAIN tab whose dock it belongs to. */
    ownerTabId?: string
    tabId?: string
    paneId?: string
    /** When resuming a known conversation (autocommand `claude --resume <id>`),
     *  pass the id so it's persisted on the leaf at creation and the pane
     *  restores via --resume instead of relying on the racy detection sweep. */
    claudeSessionId?: string
    /** Codex analog of claudeSessionId — persists so restore re-runs
     *  `codex resume <id>` instead of relying on post-spawn rollout detection. */
    codexSessionId?: string
  }) => Promise<void>

  splitPane: (params: {
    tabId: string
    paneId: string
    direction: SplitDirection
    newSessionId: string
    newPaneKind?: PaneKind
    newCwd?: string
  }) => Promise<void>

  closePane: (tabId: string, paneId: string) => Promise<void>
  removeTab: (tabId: string) => Promise<void>
  reopenLastTab: () => Promise<void>
  replaceTabTree: (tabId: string, newTree: SplitNode, activePaneId: string) => Promise<void>

  /** Focus a tab. `source` (default 'human') decides whether this counts as a
   *  visit for back/forward and as engagement for Recent — see
   *  lib/visit-stack for the table. */
  setActiveTab: (domainId: string | null, tabId: string, source?: FocusSource) => Promise<void>
  setActivePane: (tabId: string, paneId: string) => Promise<void>
  renameTab: (tabId: string, title: string) => Promise<void>
  renameTabByUser: (tabId: string, title: string) => Promise<void>
  setPaneTitle: (tabId: string, paneId: string, title: string) => Promise<void>
  setTabColor: (tabId: string, colorId: string | null) => Promise<void>
  setTabGroup: (tabId: string, group: string | null) => Promise<void>
  reorderTabs: (domainId: string | null, tabIds: string[]) => Promise<void>

  // ── Selectors ──
  getTabsForDomain: (domainId: string | null) => TerminalTab[]
  getActiveTab: (domainId: string | null) => TerminalTab | null
  /** All tabs assigned to a layout region (e.g. 'right'), across projects. */
  getRegionTabs: (region: string) => TerminalTab[]
}

const GLOBAL = '__global__'
const keyFor = (domainId: string | null) => domainId ?? GLOBAL

export const useTerminalStore = create<TerminalState>((set, get) => ({
  tabsByDomain: {},
  tabs: {},
  activeTabByDomain: {},
  lastFocusSource: 'restore',
  markFocusSource: (source) => set({ lastFocusSource: source }),

  // 514: rows enter this store without their archive-tier / main-lead stamps; those live in archiveTierStore only.
  hydrate: (snapshot) => {
    useArchiveTierStore.getState().hydrate(snapshot.tabs)
    const tabs: Record<string, TerminalTab> = {}
    for (const [id, tab] of Object.entries(snapshot.tabs)) tabs[id] = withoutTiers(tab)
    set({
      tabs,
      tabsByDomain: snapshot.tabsByDomain,
      activeTabByDomain: snapshot.activeTabByDomain,
    })
  },

  reconcileTabs: async (changes, signal) => {
    const rows = await window.workspace.tabs.getMany(changes.filter(c => c.kind !== 'removed').map(c => c.id)) as Record<string, TerminalTab | null>
    await Promise.all([...new Set(Object.values(rows).filter((row): row is TerminalTab => !!row).map(row => row.domainId))]
      .map(id => useDomainStore.getState().ensureDomain(id)))
    // 508: the queue abandoned this run (timed out) and retries its changes; a late answer must not overwrite newer rows.
    if (signal?.aborted) return
    for (const change of changes) if (change.kind === 'removed' || !rows[change.id]) useNavigationHistory.getState().forgetTab(change.id)
    set(state => {
      const tabs = { ...state.tabs }
      let tabsByDomain = state.tabsByDomain, activeTabByDomain = state.activeTabByDomain
      const removeFromDomain = (id: string, domainId: string | null) => {
        const key = keyFor(domainId), list = tabsByDomain[key] ?? []
        const next = list.filter(t => t !== id)
        if (next.length !== list.length) tabsByDomain = { ...tabsByDomain, [key]: next }
        if (activeTabByDomain[key] === id) activeTabByDomain = { ...activeTabByDomain, [key]: next.at(-1) ?? null }
      }
      for (const { id, kind } of changes) {
        const previous = tabs[id], row = kind === 'removed' ? null : rows[id]
        if (previous && (!row || previous.domainId !== row.domainId)) removeFromDomain(id, previous.domainId)
        if (!row) { delete tabs[id]; continue }
        tabs[id] = withoutTiers(row)
        const key = keyFor(row.domainId), list = tabsByDomain[key] ?? []
        if (!list.includes(id)) tabsByDomain = { ...tabsByDomain, [key]: [...list, id] }
        if (kind === 'added' && activeTabByDomain[key] == null) activeTabByDomain = { ...activeTabByDomain, [key]: id }
      }
      return { tabs, tabsByDomain, activeTabByDomain }
    })
  },

  reconcileTab: async (id, kind) => {
    if (kind === 'removed') {
      // A closed tab is gone: drop every visit to it so Back can never land on
      // a tab that no longer exists. Done here rather than in removeTab because
      // this is the single point every removal reaches — closing from the
      // strip, ⌘W, an agent, or a project being deleted out from under it.
      useNavigationHistory.getState().forgetTab(id)
      set((state) => {
        const tab = state.tabs[id]
        if (!tab) return state
        const key = keyFor(tab.domainId)
        const { [id]: _gone, ...remainingTabs } = state.tabs
        const newList = (state.tabsByDomain[key] ?? []).filter((t) => t !== id)
        const wasActive = state.activeTabByDomain[key] === id
        return {
          tabs: remainingTabs,
          tabsByDomain: { ...state.tabsByDomain, [key]: newList },
          activeTabByDomain: {
            ...state.activeTabByDomain,
            [key]: wasActive ? (newList[newList.length - 1] ?? null) : state.activeTabByDomain[key],
          },
        }
      })
      return
    }
    // 'added' or 'updated' — fetch the canonical row from main and upsert
    const row = (await window.workspace.tabs.get(id)) as TerminalTab | null
    if (!row) {
      // The tab vanished between broadcast and fetch — treat as removed
      get().reconcileTab(id, 'removed')
      return
    }
    // Never place a tab against a domains list older than the tab itself. An
    // agent that creates a project and spawns a pane into it in one tick makes
    // this tab arrive while the DOMAINS_UPDATED round-trip is still in flight;
    // without this the pane rendered under a fallback project for a beat and
    // then jumped home (#92). Bounded + a no-op for global tabs and for domains
    // we already know — see domainStore.ensureDomain.
    await useDomainStore.getState().ensureDomain(row.domainId)
    set((state) => {
      const key = keyFor(row.domainId)
      const existingList = state.tabsByDomain[key] ?? []
      const newList = existingList.includes(id) ? existingList : [...existingList, id]
      // Only auto-promote to active on 'added' broadcasts. On updates we
      // leave activeTabByDomain alone so manual setActiveTab calls win.
      const nextActive =
        kind === 'added' && state.activeTabByDomain[key] == null
          ? { [key]: id }
          : {}
      return {
        tabs: { ...state.tabs, [id]: withoutTiers(row) },
        tabsByDomain: { ...state.tabsByDomain, [key]: newList },
        activeTabByDomain: { ...state.activeTabByDomain, ...nextActive },
      }
    })
  },

  // ── Mutations: route to main ──

  addTab: async (params) => {
    await window.workspace.tabs.add(params)
  },
  splitPane: async (params) => {
    await window.workspace.tabs.splitPane(params)
  },
  closePane: async (tabId, paneId) => {
    await window.workspace.tabs.closePane({ tabId, paneId })
  },
  removeTab: async (tabId) => {
    await window.workspace.tabs.remove(tabId)
  },
  reopenLastTab: async () => {
    const res = await window.workspace.tabs.reopenLast()
    if (!res) return
    // Jump to the reopened tab via the shared navigate handler (selects the
    // project + activates the tab). The 'added' broadcast reconciles it into
    // the cache; setActiveTab is optimistic so focus lands even pre-reconcile.
    window.dispatchEvent(
      new CustomEvent('workspace-navigate', {
        detail: { domainId: res.domainId, tabId: res.tabId },
      }),
    )
  },
  replaceTabTree: async (tabId, newTree, activePaneId) => {
    await window.workspace.tabs.replaceTree({ tabId, tree: newTree, activePaneId })
  },
  setActiveTab: async (domainId, tabId, source = 'human') => {
    // Apply optimistically locally because this drives WHICH tab is rendered
    // each time the user clicks one; waiting for the round-trip would feel
    // laggy. The broadcast will reconcile any drift.
    set((state) => ({
      activeTabByDomain: { ...state.activeTabByDomain, [keyFor(domainId)]: tabId },
      lastFocusSource: source,
    }))
    // THE one place a focus event is recorded. Every route into a tab — strip
    // click, sidebar, ⌘1-9, a toast, an agent, Back itself — lands here, so the
    // visit stack cannot drift out of step with what is on screen. `source` is
    // what separates "the view moved" from "the human engaged"; the default is
    // `human` because every caller that does not say otherwise is a click.
    useNavigationHistory.getState().record({ tabId, domainId }, source)
    await window.workspace.tabs.setActiveTab(domainId, tabId, source)
  },
  setActivePane: async (tabId, paneId) => {
    set((state) => {
      const tab = state.tabs[tabId]
      if (!tab || tab.activePaneId === paneId) return state
      return { tabs: { ...state.tabs, [tabId]: { ...tab, activePaneId: paneId } } }
    })
    await window.workspace.tabs.setActivePane(tabId, paneId)
  },
  renameTab: async (tabId, title) => {
    await window.workspace.tabs.rename(tabId, title)
  },
  renameTabByUser: async (tabId, title) => {
    await window.workspace.tabs.renameByUser(tabId, title)
  },
  setPaneTitle: async (tabId, paneId, title) => {
    await window.workspace.tabs.setPaneTitle(tabId, paneId, title)
  },
  setTabColor: async (tabId, colorId) => {
    await window.workspace.tabs.setColor(tabId, colorId)
  },
  setTabGroup: async (tabId, group) => {
    await window.workspace.tabs.setGroup(tabId, group)
  },
  reorderTabs: async (domainId, tabIds) => {
    // Apply optimistically — drag-to-reorder needs to feel instant. The
    // broadcast that comes back from main reconciles any drift.
    //
    // The tab strip only ever reorders MAIN-grid tabs; right-dock tabs (e.g. a
    // project's Daily/preview, region: 'right') are filtered out before the
    // strip sees them, so `tabIds` omits them. Replacing the whole list with
    // `tabIds` would drop those ids optimistically and the right-dock tab would
    // vanish from the preview panel until a resync. Keep any ids the caller
    // omitted (mirrors the defensive append in the main-side tab store).
    set((state) => {
      const key = keyFor(domainId)
      const current = state.tabsByDomain[key] ?? []
      const merged = [...tabIds]
      for (const id of current) {
        if (!merged.includes(id)) merged.push(id)
      }
      return { tabsByDomain: { ...state.tabsByDomain, [key]: merged } }
    })
    await window.workspace.tabs.reorder(domainId, tabIds)
  },

  // ── Selectors (unchanged) ──

  getTabsForDomain: (domainId) => {
    const ids = get().tabsByDomain[keyFor(domainId)] ?? []
    return ids.map((id) => get().tabs[id]).filter(Boolean)
  },
  getActiveTab: (domainId) => {
    const id = get().activeTabByDomain[keyFor(domainId)]
    return id ? get().tabs[id] ?? null : null
  },
  getRegionTabs: (region) =>
    Object.values(get().tabs).filter((t) => t.region === region),
}))
