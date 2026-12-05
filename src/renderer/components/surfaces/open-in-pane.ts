import type { Surface } from '../../../shared/surfaces'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { leaves } from '../../utils/splitTree'
import { homeTerminalForTab, useHome, type HomeTerminal } from '../../lib/open-home'
import { PREVIEW_REVEAL_EVENT, previewNow } from '../../layouts/usePreviewDock'

/**
 * 374: "Open in pane" from a surfaces pop-out. It used to create a dock tab owned by the agent's tab and close the
 * pop-out — but the dock only shows the previews of the tab on screen, and nothing took the human there or opened
 * the dock, so from Home (where agent cards live) the click did nothing visible.
 *
 * Now the surface lands where it can be seen:
 *  - the agent's tab still exists → in that tab's Preview dock, beside the agent; in Home the agent is inspected in
 *    Home's dock (Home stays), elsewhere the app goes to the agent's tab; the dock is revealed for that tab;
 *  - the agent's tab is gone → its own tab in the agent's project, and the app goes there.
 * A surface already open in that place is reused, never duplicated.
 */

export type OpenInPanePlan =
  | { mode: 'reuse-dock'; tabId: string; ownerTabId: string; ownerDomainId: string | null }
  | { mode: 'new-dock'; ownerTabId: string; ownerDomainId: string | null }
  | { mode: 'reuse-tab'; tabId: string; domainId: string | null }
  | { mode: 'new-tab'; domainId: string | null }

const showsSurface = (t: TerminalTab, surfaceId: string) =>
  leaves(t.tree).some((l) => l.paneKind === 'view' && l.viewKind === 'surface' && (l.viewState as { surfaceId?: unknown } | undefined)?.surfaceId === surfaceId)

/** The agent's MAIN tab now: found by its pane (which survives moves), else the tab it published from. */
export function agentTabOf(tabs: Record<string, TerminalTab>, s: Pick<Surface, 'provenance'>): TerminalTab | null {
  const { paneId, tabId } = s.provenance
  const main = Object.values(tabs).filter((t) => !t.region)
  return (paneId ? main.find((t) => leaves(t.tree).some((l) => l.id === paneId)) : undefined)
    ?? (tabId ? main.find((t) => t.id === tabId) : undefined)
    ?? null
}

export function planOpenInPane(tabs: Record<string, TerminalTab>, s: Pick<Surface, 'id' | 'provenance'>): OpenInPanePlan {
  const owner = agentTabOf(tabs, s)
  if (owner) {
    const existing = Object.values(tabs).find((t) => t.region === 'right' && t.ownerTabId === owner.id && showsSurface(t, s.id))
    return existing
      ? { mode: 'reuse-dock', tabId: existing.id, ownerTabId: owner.id, ownerDomainId: owner.domainId }
      : { mode: 'new-dock', ownerTabId: owner.id, ownerDomainId: owner.domainId }
  }
  const domainId = s.provenance.projectId ?? null
  const existing = Object.values(tabs).find((t) => !t.region && t.domainId === domainId && showsSurface(t, s.id))
  return existing ? { mode: 'reuse-tab', tabId: existing.id, domainId } : { mode: 'new-tab', domainId }
}

export interface OpenInPaneDeps {
  tabs: () => Record<string, TerminalTab>
  createViewPane: (p: { viewKind: string; domainId: string | null; title?: string; initialState?: Record<string, unknown>; region?: string; ownerTabId?: string }) => Promise<{ id: string }>
  /** Home open: inspect this agent in Home's dock and return true; false = Home is not open (navigate instead). */
  homeInspect: (terminal: HomeTerminal) => boolean
  dispatch: (e: Event) => void
  /** What the human is looking at now. */
  view: () => HumanView
}

/**
 * The human's VISIBLE view: Home's state and selection, the project on screen, and that project's tab on screen.
 * Other projects' remembered tabs are not part of it (they change with background hydration and agents).
 */
export interface HumanView { home: string; project: string | null; tab: string | null; focus: string }

/** Did the human move while we awaited? Not a move: the pane we just created becoming the tab, or a tab change no human made. */
const viewMoved = (before: HumanView, now: HumanView, createdTabId: string) =>
  before.home !== now.home
  || before.project !== now.project
  || (now.tab !== before.tab && now.tab !== createdTabId && now.focus === 'human')

/** The project on screen: App records every selection here synchronously (App.landDomain). */
const visibleProject = (): string | null => {
  try { return localStorage.getItem('workspace.activeDomainId') } catch { return null }
}

const liveDeps = (): OpenInPaneDeps => ({
  view: () => {
    const home = useHome.getState()
    const terminals = useTerminalStore.getState()
    const project = visibleProject()
    return { home: `${home.open}|${home.terminal?.paneId ?? ''}|${home.inspectionRequest}`, project, tab: project ? terminals.activeTabByDomain[project] ?? null : null, focus: terminals.lastFocusSource }
  },
  tabs: () => useTerminalStore.getState().tabs,
  createViewPane: (p) => window.workspace.tabs.createViewPane(p),
  homeInspect: (terminal) => {
    const home = useHome.getState()
    if (!home.open) return false
    home.inspect(terminal, true)
    return true
  },
  dispatch: (e) => window.dispatchEvent(e),
})

/** Open the surface in a pane the human can see. Returns the plan it followed and the tab that shows the surface. */
export async function openSurfaceInPane(s: Pick<Surface, 'id' | 'title' | 'provenance'>, deps: OpenInPaneDeps = liveDeps()): Promise<{ plan: OpenInPanePlan; tabId: string; shown: boolean }> {
  // The human acted now: a reveal resolving after a later close of the dock must not overrule it.
  const requestedAt = previewNow()
  // …and neither may this click, once the pane exists, overrule where they went while it was being created.
  const before = deps.view()
  const tabs = deps.tabs()
  const plan = planOpenInPane(tabs, s)
  const initialState = { surfaceId: s.id }
  if (plan.mode === 'reuse-tab' || plan.mode === 'new-tab') {
    const tabId = plan.mode === 'reuse-tab' ? plan.tabId : (await deps.createViewPane({ viewKind: 'surface', domainId: plan.domainId, title: s.title, initialState })).id
    if (viewMoved(before, deps.view(), tabId)) return { plan, tabId, shown: false }
    deps.dispatch(new CustomEvent('workspace-navigate', { detail: { domainId: plan.domainId, tabId } }))
    return { plan, tabId, shown: true }
  }
  const tabId = plan.mode === 'reuse-dock' ? plan.tabId
    : (await deps.createViewPane({ viewKind: 'surface', domainId: plan.ownerDomainId, title: s.title, initialState, region: 'right', ownerTabId: plan.ownerTabId })).id
  // The human selected another agent, left Home or changed tab meanwhile: the pane stays in the agent's dock, their view stays theirs.
  if (viewMoved(before, deps.view(), tabId)) return { plan, tabId, shown: false }
  // Bring the agent's tab on screen: inspected in Home's dock when Home is open, else navigated to.
  const ownerTab = deps.tabs()[plan.ownerTabId] ?? tabs[plan.ownerTabId]
  const terminal = ownerTab ? homeTerminalForTab(ownerTab) : null
  if (!terminal || !deps.homeInspect(terminal)) deps.dispatch(new CustomEvent('workspace-navigate', { detail: { domainId: plan.ownerDomainId, tabId: plan.ownerTabId } }))
  // Select it in that tab's dock and open the dock for that tab (honoured once that tab is the one on screen).
  deps.dispatch(new CustomEvent('workspace-preview-activate', { detail: { tabId, ownerTabId: plan.ownerTabId } }))
  deps.dispatch(new CustomEvent(PREVIEW_REVEAL_EVENT, { detail: { ownerTabId: plan.ownerTabId, requestedAt, follow: true } }))
  return { plan, tabId, shown: true }
}
