import { requestAgentBrowser } from './lib/agent-browser'
import { createTabChangeQueue } from './stores/tab-change-queue'
import { publishSidebarReveal, waitForSidebarReveal } from './lib/sidebar-reveal'
import { useHome, resolveInspectedTab } from './lib/open-home'
import { useReportFounderView } from './lib/founder-view'
import { PREVIEW_REVEAL_EVENT, previewNow } from './layouts/usePreviewDock'
import { inspectHomeNotification } from './lib/home-notification-navigation'
import { landAgentSwitch, planAgentSwitch } from './lib/agent-switch'
import { installHumanBusy } from './lib/human-busy'
import { undoViewChange } from './lib/view-undo'
import { useEffect, useRef, useState } from 'react'
import { WorkspaceLayout } from './layouts/WorkspaceLayout'
import { startPerfProbe } from './lib/perf-probe'
import { OnboardingWizard, shouldShowOnboarding, markOnboarded } from './components/onboarding/OnboardingWizard'
import { ConsentUpdateDialog } from './components/onboarding/ConsentUpdateDialog'
import { requestAgentSpawn } from './lib/spawn-request'
import { ToastContainer } from './components/shared/ToastContainer'
import { ConfirmDialogHost } from './components/shared/ConfirmDialogHost'
import { JudgeHost } from './components/judge/JudgeHost'
import { SecretPrompt } from './components/shared/SecretPrompt'
import { SurfacesHost } from './components/surfaces/SurfacesHost'
import { PulseHost } from './components/pulse/PulseHost'
import { ComponentStage } from './components/surfaces/ComponentStage'
import { useTerminalStore } from './stores/terminalStore'
import { useArchiveTierStore } from './stores/archiveTierStore'
import { startMapPinsReport } from './views/home/map-pins-report'
import { useDomainStore } from './stores/domainStore'
import type { Domain } from '../shared/types'
import { isGroupingFolder, firstProjectDescendant } from '../shared/domain-folders'
import { useNavigationHistory } from './stores/navigationHistory'
import type { FocusSource } from './lib/visit-stack'
import { installBackForward } from './lib/back-forward-input'
import { stepMap } from './views/home/map-history'
import { ArrivalLane } from './components/reports/ArrivalLane'
import { FEATURES } from '../shared/feature-flags'

/**
 * Corrective migration: a grouping folder (children, no path) must not host
 * loose tabs — a terminal filed under a pure container is confusing and, now
 * that folders collapse their children rather than show a tab tree, would be
 * unreachable from the sidebar. Re-home any such tab to the folder's first
 * real project so the session stays alive with a visible home. Cheap no-op
 * once everything's clean, so it's safe to run on every boot.
 */
async function rehomeFolderTabs(
  domains: Domain[],
  tabsByDomain: Record<string, string[]>,
): Promise<void> {
  for (const [domainId, tabIds] of Object.entries(tabsByDomain)) {
    if (!tabIds?.length) continue
    const folder = domains.find((d) => d.id === domainId)
    if (!folder || !isGroupingFolder(folder, domains)) continue
    const target = firstProjectDescendant(folder.id, domains)
    if (!target) continue
    for (const tabId of tabIds) {
      try {
        await window.workspace.tabs.moveToDomain(tabId, target.id)
      } catch (err) {
        console.error('[App] re-home folder tab failed', tabId, err)
      }
    }
    console.log(`[App] re-homed ${tabIds.length} loose tab(s): folder "${folder.name}" → "${target.name}"`)
  }
}

/** G2b r2: at most one consent re-check per this long of window focus changes (each looks up Codex's program afresh). */
const CONSENT_RECLAIM_MS = 30_000

export function App() {
  // Domains live in a store, not local state, so the code that PLACES things
  // against the project list (terminalStore.reconcileTab) can await the list
  // being current before it acts — a tab can never be rendered against a
  // snapshot older than itself. See stores/domainStore (#92).
  const domains = useDomainStore((s) => s.domains)
  const [activeDomain, setActiveDomain] = useState<Domain | null>(null)
  const [ready, setReady] = useState(false)

  // Persist + restore the last-active project across restarts so the user
  // lands back where they were instead of always the first item.
  const ACTIVE_DOMAIN_KEY = 'workspace.activeDomainId'
  const selectDomain = (d: Domain | null) => {
    useHome.getState().hide()
    landDomain(d)
  }
  // Boot restoring where the user was: records the project without leaving
  // Home, which the app starts on.
  const landDomain = (d: Domain | null) => {
    setActiveDomain(d)
    // Main-owned session state is the boot landing authority; localStorage
    // stays as a fallback for old builds' settings files.
    try {
      window.workspace.setLastFocusedProject?.(d?.id ?? null)
    } catch {
      /* preload without the channel */
    }
    try {
      if (d) localStorage.setItem(ACTIVE_DOMAIN_KEY, d.id)
      else localStorage.removeItem(ACTIVE_DOMAIN_KEY)
    } catch {
      /* private mode / quota */
    }
  }
  // The tab the user is currently looking at (active tab of the active
  // project). Feeds ToastContainer so "Claude needs you" notifications are
  // suppressed for a pane that's already on screen + focused.
  const homeOpen = useHome(s => s.open)
  const homeTerminal = useHome(s => s.terminal)
  const currentTabId = useTerminalStore((s) => homeOpen || !activeDomain
    ? resolveInspectedTab(s.tabs, homeTerminal)?.id ?? null
    : s.activeTabByDomain[activeDomain.id] ?? null)
  // 362: main mutes notifications about the pane he is looking at (window focused); it learns which pane from here.
  useReportFounderView(activeDomain?.id)
  // Ref mirror so the once-bound preview-link handler reads the CURRENT active
  // project and scopes the preview it opens to it (not globally to all tabs).
  const activeDomainRef = useRef(activeDomain)
  useEffect(() => {
    activeDomainRef.current = activeDomain
  }, [activeDomain])

  // Perf probe: keystroke→echo percentiles + longtask counts, once a minute,
  // to the console and (via perfReport) to the real log beside main's
  // heartbeat. One instance for the whole window.
  useEffect(() => startPerfProbe((line) => window.workspace.perfReport?.(line)), [])
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  // Show onboarding when (a) the localStorage flag isn't set, AND
  // (b) the user has zero domains yet. The second guard prevents the
  // wizard reappearing if they manually cleared storage.
  const [showOnboarding, setShowOnboarding] = useState(false)
  // R2 (357): an updater whose Allow was given to an earlier list is asked once (the wizard is never shown to them again).
  const [showConsentUpdate, setShowConsentUpdate] = useState(false)
  // G2b r2 (357, Codex 4): set once boot has asked (not the wizard's turn). From then on, the window coming back to the
  // front asks main again, so a Codex installed while this window was open gets its one question without a relaunch.
  const consentClaimArmed = useRef(false)
  useEffect(() => {
    let last = 0
    const onFocus = (): void => {
      if (!consentClaimArmed.current || Date.now() - last < CONSENT_RECLAIM_MS) return
      last = Date.now()
      // The same once-only claim as boot's: main answers true once, to one window, and records it first.
      void window.workspace?.settings?.claimConsentUpdate?.()
        .then((show) => { if (show === true) setShowConsentUpdate(true) })
        .catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // Boot sequence:
  //   1. Load domains.
  //   2. Hydrate the terminal store from the authoritative main-side TabStore
  //      via `tabs.snapshot()` — main has already restored from DB at startup,
  //      so this returns the full state in one IPC round-trip.
  //   3. Subscribe to `tab:changed` broadcasts. Every change in main triggers
  //      a single-row fetch + cache update. Renderer never writes to DB
  //      directly. If a broadcast misses (HMR, mid-mount), the next one
  //      reconciles — no permanent desync possible.
  useEffect(() => {
    async function boot() {
      // Which project the restore landed on — used below to seed the visit
      // stack with the tab the human is looking at on launch.
      let landedDomainId: string | null = null
      // `refresh` swallows IPC failures (HMR race, main not ready) and returns
      // the list it set — the app must not get stuck on "Loading workspace…"
      // because setReady(true) lives after this point.
      const data: Domain[] = await useDomainStore.getState().refresh()
      if (data.length > 0) {
        // The landing target: main's persisted session state first (survives
        // renderer storage resets, written on every human project focus),
        // localStorage as the legacy fallback.
        let savedId: string | null = null
        try {
          const st = await window.workspace.settings?.get()
          savedId = st?.session?.lastFocusedDomainId ?? null
        } catch {
          /* main not ready */
        }
        if (!savedId) {
          try {
            savedId = localStorage.getItem(ACTIVE_DOMAIN_KEY)
          } catch {
            /* private mode */
          }
        }
        let restored = savedId ? data.find((d) => d.id === savedId) : null
        // Never land on a grouping folder (no path → nothing to show); fall
        // back to its first real project.
        if (restored && isGroupingFolder(restored, data)) {
          restored = firstProjectDescendant(restored.id, data) ?? null
        }
        const firstProject = data.find((d) => !isGroupingFolder(d, data)) ?? data[0]
        // Route through `selectDomain` so a stale saved id (project deleted
        // in the meantime) gets cleaned out of localStorage instead of
        // silently re-pointing at it forever.
        const landed = restored ?? firstProject
        landedDomainId = landed?.id ?? null
        landDomain(landed)
      }
      // First-run gate: only show the onboarding wizard if the user is
      // truly new (no projects yet) AND the v2 flag isn't set. If they
      // already have projects, auto-mark them as onboarded so the wizard
      // doesn't keep firing on every boot (existing-user-with-projects
      // was the bug: the flag-only check showed it every launch).
      if (data.length === 0 && shouldShowOnboarding()) {
        setShowOnboarding(true)
      } else {
        if (data.length > 0) markOnboarded()
        // The wizard has its own Connect step; everyone else is asked here, once: main claims the question for one
        // window and records it before answering, so Esc, a quit or a second window never asks again (R2 round 2).
        void window.workspace?.settings?.claimConsentUpdate?.()
          .then((show) => { if (show === true) setShowConsentUpdate(true) })
          .catch(() => undefined)
        consentClaimArmed.current = true
      }

      setRestoreMsg('Loading workspace…')
      try {
        const snapshot = (await window.workspace.tabs.snapshot()) as {
          tabs: Record<string, never>
          tabsByDomain: Record<string, string[]>
          activeTabByDomain: Record<string, string | null>
        }
        useTerminalStore.getState().hydrate(snapshot)
        const tabCount = Object.keys(snapshot.tabs).length
        if (tabCount > 0) console.log(`[App] Hydrated ${tabCount} tabs from main`)
        // Seed the visit stack with where the restore LANDED, so the first
        // Back after launch has a starting point to come forward from. It is a
        // position, not a move: 'restore' records nothing as engagement, and
        // the seed is written directly rather than through setActiveTab so
        // boot never stamps an interaction. (This is the same rule that keeps
        // Recent from reshuffling on every launch.)
        const landedOn = landedDomainId ? snapshot.activeTabByDomain[landedDomainId] : null
        if (landedOn) {
          useNavigationHistory.setState({
            stack: { entries: [{ tabId: landedOn, domainId: landedDomainId }], index: 0 },
          })
        }
        // Re-home any terminals stranded under a grouping folder (fire-and-
        // forget — the tab:changed broadcasts reconcile the store).
        void rehomeFolderTabs(data, snapshot.tabsByDomain)
      } catch (err) {
        console.error('[App] tabs.snapshot failed:', err)
      }

      setRestoreMsg(null)
      setReady(true)
    }

    boot()

    const unsubDomains = window.workspace.onDomainsUpdated(() => {
      void useDomainStore.getState().refresh()
    })

    // Single subscription point for tab state changes. Each event is just
    // an id + change kind; we fetch the row to reconcile our local cache.
    const tabChanges = createTabChangeQueue((changes, signal) => useTerminalStore.getState().reconcileTabs(changes, signal))
    const unsubTabs = window.workspace.tabs.onChange(change => tabChanges.enqueue([change]))
    const unsubBatch = window.workspace.tabs.onBatchChange(changes => tabChanges.enqueue(changes))
    // 514: archive-tier / main-lead stamps arrive on their own channel (no row fetch). T-X9K1PJ r3: they queue and apply
    // one slice per committed sidebar render, so a 1,141-stamp burst never re-files the tree in one commit under a key.
    const unsubTiers = window.workspace.tabs.onTiersChanged?.(tiers => useArchiveTierStore.getState().enqueue(tiers)) ?? (() => {})
    // 645 r2: Home's pins live in this renderer's storage; main's Archived tier hides nothing new until it has them.
    const unsubPins = startMapPinsReport()

    return () => {
      unsubDomains()
      unsubTabs()
      unsubBatch()
      unsubTiers()
      unsubPins()
      tabChanges.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Terminal-link "open preview" dispatch — bare-path clicks on viewer-safe
  // extensions land here. Previews open in the right-side preview panel as
  // their own tab; opening a path that's already shown there jumps to it
  // (no duplicates). Same routing the agent's openPreview uses, so users and
  // agents converge on the same panel.
  useEffect(() => {
    function onOpenPreview(e: Event) {
      const detail = (e as CustomEvent<{ path: string; line?: number; tabId?: string; paneId?: string }>)
        .detail
      if (!detail?.path) return
      // The human acted now, for this tab. The reveal below carries both so a
      // slow result cannot reopen another tab's dock or overrule a later close.
      const requestedAt = previewNow()
      void window.workspace.tabs
        .openPreviewInRegion({
          path: detail.path,
          region: 'right',
          line: detail.line,
          domainId: activeDomainRef.current?.id ?? null,
          // The preview belongs to the tab whose terminal was clicked — the
          // dock is per-tab, so without this the artefact would land in a pile
          // nobody owns and show up over every other tab.
          ownerTabId: detail.tabId,
        })
        .then((r) => {
          if (r?.tabId) {
            window.dispatchEvent(
              new CustomEvent('workspace-preview-activate', { detail: { tabId: r.tabId } }),
            )
            // A human click is an explicit open: reveal the dock (Home included).
            // Agent openPreview arrives via onPreviewActivate and never reveals by itself.
            window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT, { detail: { ownerTabId: detail.tabId ?? null, requestedAt } }))
          }
        })
        .catch(() => undefined)
    }
    window.addEventListener('workspace-open-preview', onOpenPreview)
    return () => window.removeEventListener('workspace-open-preview', onOpenPreview)
  }, [])

  // Agent openPreview (main) → focus that preview tab in the right panel.
  useEffect(() => {
    const unsub = window.workspace.onPreviewActivate?.((payload) => {
      if (payload?.tabId) {
        window.dispatchEvent(
          new CustomEvent('workspace-preview-activate', {
            // Carry the owner so the dock selects within the RIGHT tab's
            // previews. Without it an agent's refresh would move the selection
            // in whatever dock the human happens to be reading.
            detail: { tabId: payload.tabId, ownerTabId: payload.ownerTabId },
          }),
        )
      }
    })
    return () => unsub?.()
  }, [])

  // Agent-driven navigation: main pushes a navigate request via the
  // WINDOW_REQUEST_NAVIGATE channel when an agent calls
  // workspace.layout.activateTab. We re-dispatch through the same
  // CustomEvent the toast click-through uses so all navigation paths
  // converge on one handler.
  useEffect(() => {
    // 359 N1: an agent's switch waits while the human types or drags on the map (lib/human-busy).
    const uninstallBusy = installHumanBusy()
    const unsub = window.workspace.onRequestNavigate?.((payload) => {
      // Tagged `agent`: this moved the VIEW, so Back must be able to undo it,
      // but it is not the human engaging with the tab and must not reorder
      // Recent or the boot revival queue. See lib/visit-stack for the table.
      window.dispatchEvent(
        new CustomEvent('workspace-navigate', { detail: { ...payload, source: 'agent' } }),
      )
    })
    return () => { unsub?.(); uninstallBusy() }
  }, [])

  // ── Back / forward through the tabs you have actually visited ──────────
  //
  // Bound here rather than in the sidebar or the grid because the stack SPANS
  // PROJECTS — the main use is bouncing between two tabs in two different
  // projects, and no per-project component can see both ends of that.
  //
  // Both gestures funnel into `workspace-navigate` tagged `history`, so they
  // reuse the one handler that switches project, expands the folders above the
  // destination and activates the tab. `history` moves the cursor inside the
  // stack instead of pushing, or Back would never be able to go anywhere.
  // 419: the listeners (thumb buttons, ⌘⌥← / ⌘⌥→, ⌘[ / ⌘] on the map, app-command) live in lib/back-forward-input.
  // A press that belongs to the Home map walks the MAP's own view history and never leaves Home; everything else
  // walks this tab stack as before.
  // 359 N1: Back first undoes a view change made for the human (an agent's switch beside the map, a sidebar click that
  // opened Home from the full tab view; lib/view-undo), then walks the map or the tab stack as before.
  useEffect(() => installBackForward({
    undo: undoViewChange,
    tabStep: (dir) => {
      const nav = useNavigationHistory.getState()
      const entry = dir === 'back' ? nav.stepBack() : nav.stepForward()
      if (!entry) return
      window.dispatchEvent(
        new CustomEvent('workspace-navigate', {
          detail: { domainId: entry.domainId ?? undefined, tabId: entry.tabId, source: 'history' },
        }),
      )
    },
    mapStep: stepMap,
    homeOpen: () => useHome.getState().open,
    onAppCommand: (cb) => window.workspace.onAppCommand?.(cb),
  }), [])

  // Toast click-through: ToastContainer dispatches `workspace-navigate`
  // when the user clicks a toast that carries a source. We activate the
  // project (and tab, if given) so they land directly on the pane that
  // raised it instead of hunting for it in the sidebar.
  //
  // The listener is bound once (empty deps), so it reads the domain store
  // directly rather than closing over a render's `domains` array — no ref
  // shadowing needed, and it can WAIT for a just-created project to land.
  useEffect(() => {
    async function onNavigate(e: Event) {
      const detail = (
        e as CustomEvent<{
          domainId?: string
          tabId?: string
          paneId?: string
          source?: FocusSource
          origin?: 'notification'
          navigationId?: string
        }>
      ).detail
      if (!detail) return
      const report = (ok: boolean, reason?: string) => {
        if (detail.navigationId) window.workspace.reportNavigationResult?.(detail.navigationId, { ok, reason })
      }
      // 359 N1: an agent's switch to an agent lands on Home with the agent docked right (a view: on the map's stage),
      // never in the full tab view; it waits while the human types or drags, and Back undoes it. lib/agent-switch.
      if (detail.source === 'agent') {
        // Planned now to pick the route; planned again when it lands (it may wait, and its pane may close meanwhile).
        if (planAgentSwitch(useTerminalStore.getState().tabs, detail)) { landAgentSwitch({ tabId: detail.tabId, paneId: detail.paneId }, report); return }
      }
      // Shells, ssh panes and preview docks keep today's route. Agents never pull the user out of a Home they opened.
      // The Home the app starts on is not a choice, so an agent's activateTab still lands there.
      const home = useHome.getState()
      if (detail.source === 'agent' && home.open && !home.bootDefault) {
        report(false, 'Home is open by your choice. Leave Home, then try activating the tab again.')
        return
      }
      // Inspect agent notifications in the existing Home dock. Keeping Home
      // mounted preserves the map camera and in-progress interaction drafts.
      if (inspectHomeNotification(detail, home.open || !activeDomainRef.current)) return
      if (detail.source !== 'agent' || home.bootDefault) home.hide()
      // Everything that is not explicitly tagged is the human: a toast
      // click-through is a click, and so is reopening a closed tab.
      const source: FocusSource = detail.source ?? 'human'
      // Set the active tab FIRST (optimistic) so when the destination
      // TerminalGrid mounts after selectDomain below it already sees the
      // right active tab — no first-frame flash of the previous tab.
      if (detail.tabId) {
        const tabId = detail.tabId
        void useTerminalStore
          .getState()
          .setActiveTab(detail.domainId ?? null, tabId, source)
          .then(() => {
            // Focus the specific pane (e.g. the Preview just split beside a
            // terminal) so it's the active one in the tab, not the terminal.
            if (detail.paneId) void useTerminalStore.getState().setActivePane(tabId, detail.paneId)
          })
      }
      if (detail.domainId) {
        // An agent can navigate to a project it created moments ago, before
        // the DOMAINS_UPDATED round-trip has landed. Awaiting the store means
        // we select the real project instead of silently doing nothing and
        // leaving the user on the previous one (#92).
        await useDomainStore.getState().ensureDomain(detail.domainId)
        const ds = useDomainStore.getState().domains
        const target = ds.find((d) => d.id === detail.domainId) ?? null
        if (target) {
          // Un-archive on demand: the agent's tab may live in a project the
          // user trashed/hid since it started. Without this, selectDomain
          // mounts the right TerminalGrid but the sidebar entry stays
          // hidden and the user has no visual anchor to the destination.
          if (!target.isActive || target.trashedAt) {
            await window.workspace
              .updateDomain({ domainId: target.id, isActive: true, trashedAt: null })
              .catch(() => undefined)
          }
          // Expand every collapsed grouping folder above the target so the
          // sidebar surfaces the destination project. We write localStorage
          // for folders that aren't mounted yet (their ProjectGroup reads
          // it on mount) AND dispatch an event for the ones that are
          // already mounted (their useState wouldn't otherwise notice).
          let cur: Domain | null = target
          while (cur?.parentId) {
            const parent = ds.find((d) => d.id === cur!.parentId) ?? null
            if (!parent) break
            try {
              localStorage.setItem(`hw.sidebar.children.${parent.id}`, '1')
            } catch {
              /* private mode / quota */
            }
            window.dispatchEvent(
              new CustomEvent('workspace-folder-expand', { detail: { domainId: parent.id } }),
            )
            cur = parent
          }
          selectDomain(target)
        }
      }
      if (detail.source === 'agent' && detail.tabId) {
        const tab = useTerminalStore.getState().tabs[detail.tabId]
        if (!tab) { report(false, 'The tab is no longer available in this window.'); return }
        const request = publishSidebarReveal(tab, detail.paneId ?? tab.activePaneId, useDomainStore.getState().domains, true)
        const revealed = await waitForSidebarReveal(request)
        report(revealed, revealed ? undefined : 'The tab could not be shown in the sidebar. Open Projects and try again.')
      }
    }
    window.addEventListener('workspace-navigate', onNavigate as EventListener)
    return () => window.removeEventListener('workspace-navigate', onNavigate as EventListener)
  }, [])

  if (!ready) {
    return (
      <div className="flex items-center justify-center h-screen text-gray-500 text-sm">
        {restoreMsg ?? 'Loading workspace…'}
      </div>
    )
  }

  return (
    <>
      <WorkspaceLayout
        domains={domains}
        activeDomain={activeDomain}
        onSelectDomain={selectDomain}
        shortcutsDisabled={showOnboarding || showConsentUpdate}
      />
      <ToastContainer currentTabId={currentTabId} activeDomain={activeDomain} />
      <ConfirmDialogHost />
      <JudgeHost />
      <SecretPrompt />
      <SurfacesHost />
      <PulseHost />
      {FEATURES.reports && <ArrivalLane />}
      <ComponentStage />
      {showConsentUpdate && !showOnboarding && <ConsentUpdateDialog onDone={() => setShowConsentUpdate(false)} />}
      {showOnboarding && (
        <OnboardingWizard
          onDone={async (result) => {
            setShowOnboarding(false)
            // Refresh the domain list so any newly-created ones appear.
            const data = await useDomainStore.getState().refresh()
            const created = result ? data.find((d) => d.id === result.domainId) : undefined
            // 557: "Start Claude" on the last step keeps the map in view: the project is recorded without leaving Home and
            // the new agent opens in Home's dock beside it (the view a card click gives), never a full-window terminal
            // whose only way back is a cut-off "Hormesi…" label (526 REPORT rank 4).
            if (result?.browse) {
              if (created) landDomain(created)
              useHome.getState().show()
              requestAgentBrowser(result.browse)
            } else if (created && result?.start) {
              landDomain(created)
              useHome.getState().show()
              requestAgentSpawn({ domainId: created.id, paneKind: result.start, dock: true })
            } else if (created) selectDomain(created)
            else if (data.length > 0 && !activeDomain) selectDomain(data[0])
          }}
        />
      )}
    </>
  )
}
