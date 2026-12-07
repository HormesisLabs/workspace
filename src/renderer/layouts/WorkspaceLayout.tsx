import { AGENT_BROWSER_EVENT, type AgentBrowser } from '../lib/agent-browser'
import { startNewAgent } from '../lib/start-new-agent'
import { setHomeWorkSlot, HOME_WORK_REVEAL_EVENT, revealHomeWork } from '../lib/home-work-slot'
import { InboxChip } from '../components/shared/InboxChip'
import { HomeDockDetails } from './HomeDockDetails'
import { HomeDockHeader } from './HomeDockHeader'
import { AgentInteractions } from '../views/AgentInteractions'
import { useHomeDockResize } from './useHomeDockResize'
import { HOME_ADD_PROJECT_EVENT, openHome, useHome, resolveInspectedTab, homeTerminalForTab, useInspectedPaneGuard, dockBesideMap } from '../lib/open-home'
import { useGraphSelection } from '../stores/graphSelection'
import { ProjectGraphTree } from '../components/sidebar/ProjectGraphTree'
import { ClaudeStatsOverlay } from '../components/shared/ClaudeStatsOverlay'
import { AgentGraphIcon, ArchiveIcon, InterruptedIcon, KeepAliveIcon, GroupIcon, ShellIcon } from '../components/shared/Icons'
import { useInterruptedPaneIds } from '../stores/interruptedAgents'
import { ArchivePreviewHost, openArchivePreview } from '../components/shared/ArchivePreviewOverlay'
import { tabArchiveState, archivedRowTitle, asleepAgentLeaves, inArchivedSection, noProcessAgentLeaves } from '../lib/pane-archive'
import { wakeAsleepTab } from '../views/home/lead-and-wake'
import { HomeBrand } from '../components/sidebar/HomeBrand'
import { SidebarHeader } from '../components/sidebar/SidebarHeader'
import { useFullScreenAttribute } from '../lib/window-chrome'
import { PREVIEW_REVEAL_EVENT, usePreviewDock, usePreviewPanelSync } from './usePreviewDock'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  createContext,
  useContext,
  useDeferredValue,
  useLayoutEffect,
  memo,
} from 'react'
import type { Domain } from '../../shared/types'
import { basename, prettyPath } from '../../shared/paths'
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle } from 'react-resizable-panels'
import { TerminalGrid } from '../components/terminal/TerminalGrid'
import { PreviewPanel } from '../components/terminal/PreviewPanel'
import { kbd, isMac } from '../lib/platform'
// import { WorkPanel } from '../components/work/WorkPanel' // hidden — see top of file
import { CommandPalette, type CommandItem } from '../components/shared/CommandPalette'
import { BookIcon, ProjectIcon, SettingsIcon, SearchIcon, SidebarToggleIcon, CalendarIcon, IssuesIcon, HistoryIcon, FolderIcon, ChevronRightIcon, SortIcon, KeyIcon } from '../components/shared/Icons'
import { KEYS_PAGE_TITLE } from '../../shared/secrets'

/**
 * Opens the Projects section's sort/view menu at a screen point.
 *
 * A context because the consumer (a tab row's right-click menu, deep in
 * ProjectTabTree) and the owner (the sidebar's section header) are separated by
 * two components that have no stake in it. Undefined by default, which omits
 * the menu item — so rendering ProjectTabTree outside the sidebar is fine.
 */
const SidebarSortMenuContext = createContext<((at: { x: number; y: number }) => void) | undefined>(
  undefined,
)
import { swatchForColorId, groupColorId } from '../../shared/tabColors'
import { claudeEnvPrefix, claudeThemeFlag } from '../../shared/claude'
import { buildCodexResumeCommand } from '../../shared/codex'
import { currentAppliedTheme } from '../lib/theme'
import { GitChip } from '../components/shared/GitChip'
// import { RailwayBadge } from '../components/shared/RailwayBadge' // hidden — see top of file
import { ClaudeSessionBrowser } from '../components/shared/ClaudeSessionBrowser'
import { SettingsOverlay } from '../components/shared/SettingsOverlay'
import { OPEN_ACCOUNTS_SETTINGS_EVENT, type AccountsFocus } from '../components/shared/accountsEvents'
import { ShortcutsOverlay } from '../components/shared/ShortcutsOverlay'
import { ActiveAgentsPill, useAgentCounts } from '../components/shared/ActiveAgentsPill'
import { StatusBar } from '../components/shared/StatusBar'
import { TrialEndedOverlay } from '../components/shared/TrialEndedOverlay'
import { OPEN_LICENSE_SETTINGS_EVENT } from '../../shared/license'
// Row-gutter slot classes live in their own module so sidebar rows outside this
// file (the Recent list) can share them without importing the layout.
import {
  ROW_GAP,
  ACCENT_SLOT,
  ACCENT_RAIL,
  DOT_SLOT,
  CARET_SLOT,
  ICON_SLOT,
  DRAG_SAFE_CONTROL,
  SIDEBAR_ROW_BASE,
  SIDEBAR_ROW_IDLE,
  SIDEBAR_ROW_SELECTED,
  SIDEBAR_ROW_RETURN_HINT,
} from './sidebarSlots'
import { RecentAgents, type RecentAgentRow } from '../components/sidebar/RecentAgents'
import { SectionHeader } from '../components/sidebar/SectionHeader'
import { ResizableSidebarSection } from '../components/sidebar/ResizableSidebarSection'
import { SidebarScrollerProvider, WindowedRows, scrollSidebarRowIntoWindow, useScrollerElement } from '../components/sidebar/sidebar-window'
import { SidebarGroupStatus, SidebarPaneBadges, SidebarProjectBadges, SidebarLockGlyph } from '../components/sidebar/SidebarBadges'
import './sidebar-grid.css'
import './sidebar-type.css'
import { sidebarTabLabel } from './sidebar-label'
import { leadRoleTitle, lastTaskHover, shownTabTitle } from '../../shared/lead-title'
import { useDomainStore } from '../stores/domainStore'
import { asleepRowNeedsYou, NEEDS_YOU_ASLEEP_HOVER, SidebarAsleepRowGlyph, SidebarStateGlyph } from '../components/sidebar/SidebarStateGlyph'
import { SidebarProjectTile } from '../components/sidebar/SidebarProjectTile'
import { HomeIcon } from '../components/icons/HomeIcon'
import { useIdleFold } from '../components/sidebar/useIdleFold'
import { RetiredRow } from '../components/sidebar/RetiredRow'
import { isRetiredTab } from '../lib/retired-tabs'
import type { IdleFold } from '../components/sidebar/idle-roll-up'
import type { AgentPaneState } from '../../shared/agent-busy'
import { SortMenu, SortMenuCheckItem } from '../components/sidebar/SortMenu'
import { SidebarTabMenu } from '../components/sidebar/SidebarTabMenu'
import {
  PROJECTS_SORT_DEFAULT,
  PROJECTS_SORT_LABELS,
  PROJECTS_SORT_HINTS,
  PROJECTS_SORT_REVERSIBLE,
  deriveProjectOrderSignals,
  sameProjectOrderSignals,
  isProjectsSortMode,
  rollUpSignals,
  sortProjectRoots,
  type ProjectsSortMode,
} from '../lib/projects-sort'
import { useAgentPaneSelector } from '../stores/agentPaneStates'
import { paneHasRow, useHandMap } from '../views/home/dependency-badges-store'
// AgentStateDot: the tree now draws SidebarStateGlyph (mock board 1); Recent keeps the shared glyph too.
import { useAgentPaneStates, useSuspendedSessionIds, mostSalientState } from '../stores/agentPaneStates'
// Re-exported for the row-alignment test, which asserts the slots stay fixed.
export { ROW_GAP, ACCENT_SLOT, DOT_SLOT, CARET_SLOT, ICON_SLOT, DRAG_SAFE_CONTROL }
import { AddProjectMenu, type AddProjectMenuHandle } from '../components/shared/AddProjectMenu'
import { ProjectContextMenu } from '../components/shared/ProjectContextMenu'
import { GroupContextMenu } from '../components/shared/GroupContextMenu'
import { ProjectSettingsOverlay } from '../components/shared/ProjectSettingsOverlay'
import { SidebarArchiveSection } from '../components/shared/SidebarArchiveSection'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useArchiveTierStore } from '../stores/archiveTierStore'
import { useNeverFoldKey } from '../stores/never-fold'
import { asleepAt, inAsleepRow, nextAgeChange } from '../lib/asleep-age'
import { useToolShelfStore } from '../stores/toolShelfStore'
import { useAutoReveal } from '../lib/auto-reveal'
import { useHomeSelectionReveal, useSidebarReveal, liveRequestFor } from '../lib/sidebar-reveal'
import { accordionGroups, foldsFor, useSidebarAccordion } from '../lib/sidebar-accordion'
import { FEATURES } from '../../shared/feature-flags'
import { OPEN_REPORTS_EVENT, REPORTS_SCOPE_EVENT, openReports } from '../components/reports/open-reports'
import { leaves } from '../../shared/splitTree'
import { ProviderMark } from '../components/shared/ProviderMark'
import { providerOfTab } from '../lib/provider-of'
import { isGroupingFolder } from '../../shared/domain-folders'
import {
  loadChildrenExpanded,
  saveChildrenExpanded,
  FOLDER_EXPAND_EVENT,
  FOLDERS_SET_ALL_EVENT,
} from '../lib/sidebar-folders'

/** Find an already-open tab hosting a view pane of `viewKind` (singleton
 *  surfaces like the Daily log reuse rather than spawn duplicates). */
// Find an already-open view pane of the given kind. When `domainId` is passed
// (even as null), only a tab bound to that same project matches — so opening
// Tasks/Daily focuses THIS project's existing pane and otherwise falls through
// to creating a fresh one. Omit `domainId` to match any project.
function findOpenViewTab(
  viewKind: string,
  domainId?: string | null,
): { tabId: string; paneId: string; domainId: string | null } | null {
  const tabs = useTerminalStore.getState().tabs
  for (const t of Object.values(tabs)) {
    if (domainId !== undefined && t.domainId !== domainId) continue
    const pane = leaves(t.tree).find((l) => l.paneKind === 'view' && l.viewKind === viewKind)
    if (pane) {
      return { tabId: t.id, paneId: pane.id, domainId: t.domainId }
    }
  }
  return null
}


/** 338: open or focus the one Reports tab (any project), scoped to `projectId` (null = all projects). */
async function openReportsTab(projectId: string | null, fallbackDomainId: string | null): Promise<void> {
  const existing = findOpenViewTab('reports')
  if (existing) {
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: existing.domainId, tabId: existing.tabId } }))
    window.dispatchEvent(new CustomEvent(REPORTS_SCOPE_EVENT, { detail: { projectId } }))
    return
  }
  const domainId = projectId ?? fallbackDomainId
  const tab = await window.workspace.tabs.createViewPane({ viewKind: 'reports', domainId, title: 'Reports', initialState: { projectId } })
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId, tabId: tab.id } }))
}

/** N6 (359): the hover of the Keys row and rail button: what the page holds. */
const KEYS_TITLE_HOVER = 'Shared keys, and which projects use each'
/** 439 (D3): open or focus the one Org page (the organisation's shared keys), whichever project it was opened from.
 *  N6 (359): its tab is "Keys", as the row that opens it; the org's name is the page's heading. */
async function openOrgTab(fallbackDomainId: string | null): Promise<void> {
  const existing = findOpenViewTab('org')
  if (existing) {
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: existing.domainId, tabId: existing.tabId } }))
    return
  }
  const tab = await window.workspace.tabs.createViewPane({ viewKind: 'org', domainId: fallbackDomainId, title: KEYS_PAGE_TITLE })
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: fallbackDomainId, tabId: tab.id } }))
}

// Expanded-sidebar width is user-draggable (persisted to localStorage). The
// collapsed rail stays a fixed 40px (w-10) and is not resizable.
const SIDEBAR_MIN_WIDTH = 180
const SIDEBAR_MAX_WIDTH = 720
/**
 * 729 (founder: the brand reads "Hormesis Workspace", whole): on macOS the header gives 96 px to the traffic lights, so
 * at 240 the name had 61 px and was cut to "Hormesi…". It needs 317 px of sidebar in the shipped face (SF, 13 px / 650:
 * the name 138 px beside the Sigil and the collapse toggle); 328 leaves a --space-3 gap before the toggle. Elsewhere the
 * header keeps a 12 px inset and the name fits at 240. A saved width wins over either; narrower than the fit, the name
 * steps out whole (index.css `@container sidebar-head`). Test: brand-fit.729.layout.test.tsx.
 */
const SIDEBAR_DEFAULT_WIDTH = isMac ? 328 : 240

/**
 * The ceiling, against this window rather than in the abstract. 720 is the
 * hard cap; on a narrow window it yields to 60% of the width, so the sidebar
 * can never squeeze the panes it exists to navigate. Only binds below a
 * 1200px window — at that size 720 would leave under 480 for the terminal.
 */
function maxSidebarWidth(): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(window.innerWidth * 0.6)))
}

interface Props {
  domains: Domain[]
  activeDomain: Domain | null
  onSelectDomain: (domain: Domain) => void
  /** True while a blocking modal owns the screen (the first-run wizard).
   *  Global shortcuts are inert then — they'd act on the layout *behind* the
   *  modal. ⌘, was the visible symptom: it opened Settings underneath the
   *  wizard's backdrop, where it couldn't be seen or clicked, while the
   *  wizard's own copy told you to go there. */
  shortcutsDisabled?: boolean
}

export function WorkspaceLayout({
  domains,
  activeDomain,
  onSelectDomain,
  shortcutsDisabled = false,
}: Props) {
  const homeOpen = useHome(s => s.open)
  const homeTerminal = useHome(s => s.terminal)
  // The tab on screen right now. Recent rows use it only to mark "you are
  // here" with the accent bar — the fill stays exclusive to the project tree's
  // active row, so there is still one locus of selection.
  // Section collapse, remembered like the sidebar's other expand/collapse state.
  const PROJECTS_COLLAPSED_KEY = 'workspace.sidebar.projectsCollapsed'
  const [projectsCollapsed, setProjectsCollapsed] = useState(() => {
    try {
      return localStorage.getItem(PROJECTS_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleProjectsCollapsed = () =>
    setProjectsCollapsed((v) => {
      const next = !v
      try {
        localStorage.setItem(PROJECTS_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        /* private mode / quota */
      }
      return next
    })

  const activeTabId = useTerminalStore((st) =>
    activeDomain ? st.activeTabByDomain[activeDomain.id] ?? null : null,
  )
  const lastFocusSource = useTerminalStore((st) => st.lastFocusSource)
  const addProjectMenuRef = useRef<AddProjectMenuHandle>(null)
  // Stable identity: this is a context VALUE, so recreating it every render
  // would re-render every project row on every keystroke elsewhere in the
  // sidebar.
  const openProjectsSortMenu = useCallback(
    (at: { x: number; y: number }) => setProjectsSortMenu(at),
    [],
  )
  // Auto-reveal for the PROJECT TREE (ui.revealActiveInProjects — ON by
  // default now the reveal fires only for HUMAN navigation; an agent's
  // activateTab or a restore never scrolls the tree the human arranged). A
  // row inside a collapsed project simply does not resolve, so revealing can
  // never expand or collapse anything. Boots false until settings arrive so
  // launch can't scroll before the real preference is known.
  const projectsNavRef = useRef<HTMLElement | null>(null)
  // 559: the nav as state, for the row windows inside it (a ref is not set on the first render).
  const [projectsNavEl, setProjectsNavEl] = useScrollerElement()
  const [revealInProjects, setRevealInProjects] = useState(false)
  const autoCollapse = useSidebarAccordion((s) => s.on)
  // ORDER of the top-level projects only — tabs within a project are never
  // reordered by any mode (see lib/projects-sort for why one level).
  const [projectsSort, setProjectsSort] = useState<ProjectsSortMode>(PROJECTS_SORT_DEFAULT)
  const [projectsSortReversed, setProjectsSortReversed] = useState(false)
  const [projectsSortMenu, setProjectsSortMenu] = useState<{ x: number; y: number } | null>(null)
  useFullScreenAttribute()
  // 338: "Open Reports" from the status-bar strip, the arrival card or the palette.
  useEffect(() => {
    if (!FEATURES.reports) return
    const on = (e: Event) => { void openReportsTab((e as CustomEvent<{ projectId?: string | null }>).detail?.projectId ?? null, activeDomain?.id ?? null) }
    window.addEventListener(OPEN_REPORTS_EVENT, on)
    return () => window.removeEventListener(OPEN_REPORTS_EVENT, on)
  }, [activeDomain?.id])

  useEffect(() => {
    let cancelled = false
    void window.workspace.settings
      ?.get()
      .then((s) => {
        if (cancelled) return
        setRevealInProjects(s?.ui?.revealActiveInProjects ?? true)
        useSidebarAccordion.getState().setOn(s?.ui?.sidebarAutoCollapse === true)
        const m = s?.ui?.projectsSort
        if (isProjectsSortMode(m)) setProjectsSort(m)
        setProjectsSortReversed(s?.ui?.projectsSortReversed === true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('hw.sidebar.collapsed') === '1' } catch { return false }
  })
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const raw = Number(localStorage.getItem('hw.sidebar.width'))
      // Clamp rather than discard: a width saved on a wide monitor should come
      // back narrowed on a laptop, not silently reset to the default.
      if (Number.isFinite(raw) && raw >= SIDEBAR_MIN_WIDTH) {
        return Math.min(raw, maxSidebarWidth())
      }
    } catch { /* ignore */ }
    return SIDEBAR_DEFAULT_WIDTH
  })
  const [projectFlyoutOpen, setProjectFlyoutOpen] = useState(false)
  // Home's overview asks for the Add project menu; it lives in the expanded sidebar, so open that first.
  const [addProjectRequested, setAddProjectRequested] = useState(false)
  useEffect(() => {
    const request = () => { setSidebarCollapsed(false); setAddProjectRequested(true) }
    window.addEventListener(HOME_ADD_PROJECT_EVENT, request)
    return () => window.removeEventListener(HOME_ADD_PROJECT_EVENT, request)
  }, [])
  useEffect(() => {
    if (!addProjectRequested || sidebarCollapsed) return
    setAddProjectRequested(false)
    addProjectMenuRef.current?.openMenu()
  }, [addProjectRequested, sidebarCollapsed])
  const [agentsOpenTrigger, setAgentsOpenTrigger] = useState(0)
  const [agentsCloseTrigger, setAgentsCloseTrigger] = useState(0)

  useEffect(() => {
    const openBrowser = (event: Event) => {
      const browser = (event as CustomEvent<AgentBrowser>).detail
      if (browser === 'sessions') setSessionBrowserOpen(true)
      else if (browser === 'agents') setAgentsOpenTrigger(n => n + 1)
    }
    window.addEventListener(AGENT_BROWSER_EVENT, openBrowser)
    return () => window.removeEventListener(AGENT_BROWSER_EVENT, openBrowser)
  }, [])

  // Agent-driven overlays. The workspace advertises itself as agent-operable;
  // opening the surface that lists an agent's own siblings was, until this,
  // reachable only by a human pressing a key.
  useEffect(() => {
    const unsub = window.workspace.onOpenOverlay?.(({ overlay }) => {
      if (overlay === 'agents') setAgentsOpenTrigger((n) => n + 1)
      else if (overlay === 'sessions') setSessionBrowserOpen(true)
      else if (overlay === 'stats') setStatsOpen(true)
      else if (overlay === 'settings') setSettingsOpen(true)
      else if (overlay === 'shortcuts') setShortcutsOpen(true)
      else if (overlay === 'close') {
        // Dismiss every overlay this channel can raise, so 'close' is a
        // reliable undo regardless of which one is up.
        setAgentsCloseTrigger((n) => n + 1)
        setSessionBrowserOpen(false)
        setStatsOpen(false)
        setSettingsOpen(false)
        setShortcutsOpen(false)
      }
    })
    return () => { unsub?.() }
  }, [])

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try { localStorage.setItem('hw.sidebar.collapsed', next ? '1' : '0') } catch {}
      return next
    })
  }, [])

  // An explicit Work badge/chip request can reopen the sidebar; polls never do.
  useEffect(() => {
    const reveal = () => { setSidebarCollapsed(false); try { localStorage.setItem('hw.sidebar.collapsed', '0') } catch {} }
    window.addEventListener(HOME_WORK_REVEAL_EVENT, reveal)
    return () => window.removeEventListener(HOME_WORK_REVEAL_EVENT, reveal)
  }, [])

  // Drag the divider between the sidebar and the main area to resize it.
  // Tracks on `window` so the drag keeps working even if the pointer outruns
  // the 6px handle; persists the final width on mouse-up.
  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sidebarWidth
    let latest = startW
    const onMove = (ev: MouseEvent) => {
      latest = Math.min(maxSidebarWidth(), Math.max(SIDEBAR_MIN_WIDTH, startW + ev.clientX - startX))
      setSidebarWidth(latest)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      try { localStorage.setItem('hw.sidebar.width', String(Math.round(latest))) } catch { /* ignore */ }
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }
  const resetSidebarWidth = () => {
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)
    try { localStorage.setItem('hw.sidebar.width', String(SIDEBAR_DEFAULT_WIDTH)) } catch { /* ignore */ }
  }

  // Shrinking the window must pull an over-wide sidebar back with it, or a
  // 720px sidebar strands the panes on an 800px window. Only ever narrows —
  // widening the window again leaves the chosen width alone, since the stored
  // preference is the user's, not the viewport's.
  useEffect(() => {
    const onResize = () => setSidebarWidth((w) => Math.min(w, maxSidebarWidth()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Close project flyout when sidebar expands (flyout overlaps expanded sidebar).
  useEffect(() => {
    if (!sidebarCollapsed) setProjectFlyoutOpen(false)
  }, [sidebarCollapsed])
  // A domain renders at the top level if it has no parent OR its parent isn't in
  // the visible list (e.g. the parent is archived). Without the second clause,
  // archiving a parent silently orphans its still-active children — they're not
  // roots and their parent never renders, so they vanish from the sidebar.
  const presentIds = new Set(domains.map((d) => d.id))
  const roots = domains.filter((d) => !d.parentId || !presentIds.has(d.parentId))
  const childrenOf = (id: string) => domains.filter((d) => d.parentId === id)

  // Work panel + timeline surfaces are hidden in the simplified
  // "agent-console" mode (2026-05-16). Code preserved in
  // components/work/ + components/timeline/ to restore later — just
  // unwire the mount + bindings here.
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false)
  const [sessionBrowserOpen, setSessionBrowserOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Which tab the settings overlay should open on. Cleared on close so ⌘,
  // goes back to General; only the trial indicator sets it.
  const [settingsTab, setSettingsTab] = useState<'license' | 'accounts' | undefined>(undefined)
  const [accountsFocus, setAccountsFocus] = useState<AccountsFocus | undefined>(undefined)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const addTab = useTerminalStore((s) => s.addTab)

  // The status-bar trial item asks for Settings → License by event rather than
  // by prop: it lives inside StatusBar, several levels down, and this is the
  // same decoupling every other cross-component jump here already uses.
  useEffect(() => {
    const openLicense = () => {
      setSettingsTab('license')
      setSettingsOpen(true)
    }
    window.addEventListener(OPEN_LICENSE_SETTINGS_EVENT, openLicense)
    return () => window.removeEventListener(OPEN_LICENSE_SETTINGS_EVENT, openLicense)
  }, [])

  // One Accounts surface: the status bar's "Accounts…" and "Enable usage" both
  // open Settings → Accounts.
  useEffect(() => {
    const openAccounts = (e: Event) => {
      // Accounts are reachable wherever FEATURES.accounts is on (both builds since 302).
      if (!FEATURES.accounts) return
      setAccountsFocus((e as CustomEvent<{ focus?: AccountsFocus }>).detail?.focus)
      setSettingsTab('accounts')
      setSettingsOpen(true)
    }
    window.addEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT, openAccounts)
    return () => window.removeEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT, openAccounts)
  }, [])

  // Reactive: does the right-side dock have anything for the tab on screen?
  // Per TAB, not per project — the dock is that tab's, so switching tabs swaps
  // its contents. Must stay in sync with the set PreviewPanel actually renders.
  const tabsMap = useTerminalStore((s) => s.tabs)
  const shelfTools = useToolShelfStore((s) => s.tools)
  // While Home is open, THE selection is the pane in its dock — found by
  // paneId, so a restart (new PTY session) or a move (new tab) keeps it.
  useInspectedPaneGuard()
  const inspectedTabId = resolveInspectedTab(tabsMap, homeTerminal)?.id ?? null
  const selectedTabId = homeOpen ? inspectedTabId : activeTabId
  // A deliberate Home selection opens exactly the sidebar containers above that
  // pane's row and scrolls it minimally into view (tree and Recent). Never
  // navigates, never switches project, never focuses — see lib/sidebar-reveal.
  useHomeSelectionReveal({
    domains,
    openSidebar: () => {
      setSidebarCollapsed(false)
      try { localStorage.setItem('hw.sidebar.collapsed', '0') } catch { /* private mode */ }
    },
    lists: () => [projectsNavRef.current, document.querySelector<HTMLElement>('[data-recent-list]')],
    // 559: a row the tree knows but has not drawn (outside its list's window) is scrolled into the window first.
    ensureRow: scrollSidebarRowIntoWindow,
    fallbackRow: (r) => (r.domainId ? projectsNavRef.current?.querySelector<HTMLElement>(`[data-project-row="${r.domainId}"]`) ?? null : null),
    openProjectsSection: () =>
      setProjectsCollapsed((v) => {
        if (!v) return v
        try { localStorage.setItem(PROJECTS_COLLAPSED_KEY, '0') } catch { /* private mode */ }
        return false
      }),
  })

  // The right-side dock's open/closed choice is remembered PER PROJECT (keyed by
  // domain id), not as one global flag. On switching into a project the dock
  // appears only when that project has preview content AND the dock was left
  // open there — otherwise it stays hidden, so an empty dock never follows you
  // into projects with nothing to preview. The edge handle always pulls it back.
  useAutoReveal({
    enabled: revealInProjects,
    activeTabId,
    activationSource: lastFocusSource,
    scroller: projectsNavRef.current,
    getRow: (tabId) => {
      const row = projectsNavRef.current?.querySelector<HTMLElement>(`[data-tab-row="${tabId}"]`) ?? null
      // 559: not drawn yet (outside its list's window): bring its slot into the scroller; the retry finds the row.
      if (!row) scrollSidebarRowIntoWindow(tabId)
      return row
    },
    // A collapsed project renders no tab rows — reveal the PROJECT row
    // instead: "you are in here" without force-expanding what the human
    // closed on purpose.
    getFallbackRow: (tabId) => {
      const domainId = useTerminalStore.getState().tabs[tabId]?.domainId
      if (!domainId) return null
      return (
        projectsNavRef.current?.querySelector<HTMLElement>(`[data-project-row="${domainId}"]`) ??
        null
      )
    },
  })

  // The dock follows what is on screen: the inspected agent's tab in Home, else
  // the active tab. Open/closed is remembered per place; see usePreviewDock for
  // the only things allowed to open it.
  const { previewOpen, setPreviewOpen, setPreviewOpenUser } = usePreviewDock({
    tabs: tabsMap, ownerTabId: selectedTabId, domainId: activeDomain?.id ?? null, homeOpen,
  })

  // The preview <Panel> stays MOUNTED whether open or collapsed — we collapse it
  // to zero width rather than unmounting it. Unmounting tore down the panel's
  // live content (notably the Browser <webview>), so collapsing then reopening
  // reloaded the page. usePreviewPanelSync drives collapse/expand from
  // `previewOpen` and saves only a human drag/keyboard resize on the handle; the
  // library's own initial-layout and restore callbacks never overwrite the
  // remembered choice.
  const previewPanelRef = useRef<ImperativePanelHandle>(null)
  const previewPanel = usePreviewPanelSync(previewPanelRef, previewOpen, setPreviewOpen, setPreviewOpenUser)


  // Global keyboard shortcuts
  useEffect(() => {
    if (shortcutsDisabled) return
    const handler = (e: KeyboardEvent) => {
      // ⌘? — keyboard cheat sheet (Shift+/ on US layouts produces '?').
      // Doesn't need cmd/ctrl, but we also accept ⌘? for parity.
      if ((e.key === '?' || (e.shiftKey && e.key === '/')) && !e.metaKey && !e.ctrlKey) {
        const target = e.target as HTMLElement | null
        // Don't hijack '?' when the user is typing in an input.
        const tag = target?.tagName.toLowerCase()
        if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return
        e.preventDefault()
        setShortcutsOpen((v) => !v)
        return
      }
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === 'b' && !e.shiftKey) {
        e.preventDefault()
        toggleSidebar()
      } else if (e.key === 'k' && !e.shiftKey) {
        e.preventDefault()
        setQuickSwitcherOpen(true)
      } else if ((e.key === 'r' || e.key === 'R') && e.shiftKey) {
        e.preventDefault()
        setSessionBrowserOpen(true)
      } else if (e.key === ',') {
        e.preventDefault()
        setSettingsOpen((v) => !v)
      } else if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault()
        setShortcutsOpen((v) => !v)
      }
      // ⌘⇧A is handled by ActiveAgentsPill's own listener (always mounted).
      // ⌘⇧T workspace timeline disabled for now (per user, 2026-05-16).
      // Restore by re-adding the binding when the timeline UI matures.
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [toggleSidebar, shortcutsDisabled])

  // Command palette (⌘K) items: open views, jump to any tab, switch project.
  // Actions close over the current domain/tabs; the palette groups them.
  // 514: built when the palette opens, not on every tab change (it walks every tab); the tier read is the store's now.
  const paletteItems = useMemo<CommandItem[]>(() => {
    if (!quickSwitcherOpen) return []
    const { tierAt } = useArchiveTierStore.getState()
    const dId = activeDomain?.id ?? null
    const navigate = (domainId: string | null, tabId: string) =>
      void window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId, tabId } }))

    const openTasks = async () => {
      const existing = findOpenViewTab('issues', dId)
      if (existing) return navigate(existing.domainId, existing.tabId)
      const tab = await window.workspace.tabs.createViewPane({ viewKind: 'issues', domainId: dId, title: 'Issues' })
      navigate(dId, tab.id)
    }
    const openDaily = async () => {
      const existing = findOpenViewTab('daily', dId)
      if (existing) {
        setPreviewOpenUser(true)
        window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: existing.tabId } }))
        return
      }
      const tab = await window.workspace.tabs.createViewPane({
        viewKind: 'daily',
        domainId: dId,
        title: 'Daily',
        region: 'right',
        initialState: { domainId: dId },
      })
      setPreviewOpenUser(true)
      window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: tab.id } }))
    }

    const openShelf = async () => {
      const existing = findOpenViewTab('shelf', dId)
      if (existing) {
        navigate(existing.domainId, existing.tabId)
        return
      }
      const tab = await window.workspace.tabs.createViewPane({ viewKind: 'shelf', domainId: dId, title: 'Tools' })
      navigate(dId, tab.id)
    }
    const openGraphs = async () => {
      const existing = findOpenViewTab('agent-graph', dId)
      if (existing) {
        navigate(existing.domainId, existing.tabId)
        return
      }
      const tab = await window.workspace.tabs.createViewPane({
        viewKind: 'agent-graph',
        domainId: dId,
        title: 'Graphs',
      })
      navigate(dId, tab.id)
    }
    // Reopen a shelved tool directly as a fresh Dynamic pane (spec + binding).
    const openTool = async (name: string) => {
      const tool = useToolShelfStore.getState().tools[name]
      if (!tool) return
      const tab = await window.workspace.tabs.createViewPane({
        viewKind: 'dynamic',
        domainId: dId,
        title: tool.name,
        initialState: { spec: tool.spec, name: tool.name, agentSession: tool.agentSession },
      })
      navigate(dId, tab.id)
    }

    const list: CommandItem[] = [
      ...(FEATURES.reports ? [{ id: 'view:reports', title: 'Open Reports', group: 'Views', keywords: 'reports sales signups digest metrics daily weekly', run: () => openReports(null) } as CommandItem] : []),
      { id: 'view:home', title: 'Open Hormesis Home', group: 'Views', keywords: 'activity agents interactions handoffs graphs overview', run: () => void openHome() },
      // Called "Issues" now, not "Tasks": it opens the GitHub Issues view and
      // always did. Labelling it Tasks while the task system is switched off
      // would leave the one visible thing named after the removed feature.
      { id: 'view:issues', title: 'Open Issues', group: 'Views', keywords: 'issues github tickets', run: openTasks },
      ...(FEATURES.daily
        ? [{ id: 'view:daily', title: 'Open Daily', group: 'Views', keywords: 'todo notes journal daily', run: openDaily } as CommandItem]
        : []),
      { id: 'view:shelf', title: 'Open Tools shelf', group: 'Views', keywords: 'tools shelf components dynamic agent', run: openShelf },
      // The only human entry point: there is no generic "new view" menu, every
      // view is wired here by hand. Without this the graph viewer is reachable
      // only by an agent calling createViewPane.
      ...(FEATURES.agentGraphs
        ? [{ id: 'view:agent-graph', title: 'Open Graphs', group: 'Views', keywords: 'graph agents orchestrate schedule dag run', run: openGraphs } as CommandItem]
        : []),
    ]

    // Shelved tools — reopen any agent-authored component with one click.
    for (const tool of Object.values(shelfTools)) {
      list.push({
        id: `tool:${tool.name}`,
        title: tool.name,
        subtitle: 'Reopen tool',
        group: 'Tools',
        keywords: 'tool component dynamic shelf',
        run: () => openTool(tool.name),
      })
    }

    // Open tabs (main grid only — right-dock tabs are reached via their view).
    for (const t of Object.values(tabsMap)) {
      if (t.region === 'right') continue
      // Memory UI hidden: an agent-opened Memory tab is not a way in either.
      if (!FEATURES.memoryUi && leaves(t.tree).every((l) => l.paneKind === 'view' && l.viewKind === 'memory')) continue
      const proj = domains.find((d) => d.id === t.domainId) ?? null
      const provider = providerOfTab(t)
      // 319: an asleep or Archived agent is found by name and picking it wakes it, like a click on its sidebar row.
      const archive = tabArchiveState(t.tree), asleep = asleepAgentLeaves(archive), tier = asleep.length > 0 && inArchivedSection(archive, tierAt)
      // N3 (359): a role lead is listed by its role name; its last task still finds it.
      const task = leadRoleTitle(t)?.task
      const keywords = [asleep.length ? (tier ? 'archived asleep' : 'asleep') : '', task ?? ''].filter(Boolean).join(' ')
      list.push({
        id: `tab:${t.id}`,
        title: shownTabTitle(t) || 'Untitled tab',
        ...(provider ? { icon: <ProviderMark provider={provider} /> } : {}),
        subtitle: asleep.length ? [proj?.name, tier ? 'archived' : 'asleep'].filter(Boolean).join(' · ') : proj?.name,
        ...(keywords ? { keywords } : {}),
        group: 'Tabs',
        // 359 N1: an agent result docks beside the map, like its sidebar row; a view or shell result keeps the tab route.
        run: () => { if (!inspectInHome(t.id)) navigate(t.domainId, t.id); if (asleep.length) wakeAsleepTab(t.id, asleep, shownTabTitle(t) || 'this agent') },
      })
    }

    // Projects.
    for (const d of domains) {
      if (!d.isActive) continue
      list.push({
        id: `proj:${d.id}`,
        title: d.name,
        subtitle: d.projectPath ? prettyPath(d.projectPath) : undefined,
        group: 'Projects',
        run: () => onSelectDomain(d),
      })
    }
    return list
  }, [quickSwitcherOpen, activeDomain, tabsMap, domains, onSelectDomain, setPreviewOpenUser, shelfTools])

  // Resume a Claude conversation in a fresh pane. If `targetDomainId` is
  // provided explicitly, that workspace receives the pane — otherwise we
  // auto-route to the domain whose `projectPath` matches the cwd.
  // Resume a recorded agent session in a fresh managed pane. Agent-aware:
  // Claude resumes via `claude --resume <id>` (with the env/theme dance it
  // needs), Codex via the `codex resume <id>` subcommand (codex reads its own
  // theme from config.toml, so no prefix). The resumed id is stamped on the
  // leaf via the matching session field so restore re-runs the same command
  // instead of relying on post-spawn detection.
  async function spawnAgentResumePane(
    agent: 'claude' | 'codex',
    resumeSessionId: string,
    cwd: string,
    targetDomainId?: string | null,
  ) {
    const targetDomain =
      targetDomainId === null
        ? null
        : targetDomainId
          ? domains.find((d) => d.id === targetDomainId) ?? null
          : domains.find((d) => d.projectPath === cwd) ?? null

    const isCodex = agent === 'codex'
    const autoCommand = isCodex
      ? buildCodexResumeCommand(resumeSessionId)
      : [
          claudeEnvPrefix(currentAppliedTheme()),
          `claude --resume ${resumeSessionId}`,
          claudeThemeFlag(currentAppliedTheme()),
        ]
          .filter(Boolean)
          .join(' ')

    const sessionId = await window.workspace.createTerminal({
      cwd,
      domainId: targetDomain?.id,
      kind: agent,
      autoCommand,
    })
    if (!sessionId) throw new Error('createTerminal returned no session id')
    // Main process generates the tab/pane IDs. State arrives via tab:changed.
    // Pass the resumed id on the matching field so it's persisted on the leaf
    // now — the pane then restores via the same resume command instead of
    // relying on the racy post-spawn detection sweep.
    await addTab({
      sessionId,
      domainId: targetDomain?.id ?? null,
      cwd,
      title: `${targetDomain?.name ?? cwdBasename(cwd)} • ${agent}`,
      paneKind: agent,
      ...(isCodex ? { codexSessionId: resumeSessionId } : { claudeSessionId: resumeSessionId }),
    })
    if (targetDomain) onSelectDomain(targetDomain)
  }

  async function handleResumeSession(
    session: { sessionId: string; cwd: string; agent?: string },
    _opts: { takeOver: boolean },
  ) {
    setSessionBrowserOpen(false)
    await spawnAgentResumePane(session.agent === 'codex' ? 'codex' : 'claude', session.sessionId, session.cwd)
  }

  // Adopt an external Claude into a managed pane WITHOUT killing the original
  // (the lighter sibling of Migrate). Resumes the same conversation in a
  // workspace pane — journaled + restorable — and leaves the outside process
  // running, so the user can keep or close it on their own terms.
  async function handleAdoptSession(params: {
    sessionId: string
    cwd: string
    targetDomainId: string | null
    agent?: string
  }) {
    setSessionBrowserOpen(false)
    try {
      await spawnAgentResumePane(
        params.agent === 'codex' ? 'codex' : 'claude',
        params.sessionId,
        params.cwd,
        params.targetDomainId,
      )
    } catch (err) {
      console.error('[adopt] failed to spawn resume pane', err)
    }
  }

  async function handleMigrateSession(params: {
    sessionId: string
    cwd: string
    killPid: number
    targetDomainId: string | null
    agent?: string
  }) {
    setSessionBrowserOpen(false)
    // Defensive: every step is independent and a failure in one shouldn't take
    // down the renderer. The conversation file on disk is the source of truth;
    // even if we fail mid-flow the user can re-open the browser and retry.
    try {
      await spawnAgentResumePane(
        params.agent === 'codex' ? 'codex' : 'claude',
        params.sessionId,
        params.cwd,
        params.targetDomainId,
      )
    } catch (err) {
      console.error('[migrate] failed to spawn resume pane', err)
      return
    }
    try {
      await window.workspace.killClaudeProcess(params.killPid)
    } catch (err) {
      console.error('[migrate] failed to kill source process', err)
    }
  }

  // Add-project flow moved to <AddProjectMenu /> below — it offers
  // both a pick-folder path and a scan-and-multi-select path.

  // Project-switcher flyout for collapsed rail
  const projectFlyoutRef = useRef<HTMLDivElement>(null)
  const projectFlyoutBtnRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!projectFlyoutOpen) return
    function onDown(e: MouseEvent) {
      if (projectFlyoutRef.current?.contains(e.target as Node)) return
      if (projectFlyoutBtnRef.current?.contains(e.target as Node)) return
      setProjectFlyoutOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setProjectFlyoutOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [projectFlyoutOpen])

  const railBtnClass = "w-8 h-8 flex items-center justify-center text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] rounded hover:bg-[rgb(var(--bg-elev))] transition-colors"

  // Shared class for all expanded navigation rows — icon + label (+ shortcut hint). Geometry and type live in
  // sidebar-grid.css (`.sb-nav-row`, 288): 28 px rows, icon centred in the 20 px first column at x 12, label on the
  // one text edge (x 36) the tree, the section labels and Work share.
  const actionRowClass = "sb-nav-row rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
  const iconCol = "sb-nav-icon"

  const sidebar = sidebarCollapsed ? (
    <aside className="h-full w-10 bg-[rgb(var(--bg-panel))] flex flex-col items-center border-r border-[rgb(var(--border))]">
      {/* macOS: the collapsed rail is only 40px wide, so the traffic-light
          buttons sit ON TOP of it (there's no horizontal room to inset like
          the expanded header does). Push the rail's content DOWN below the
          light zone with a draggable spacer so the expand button isn't stuck
          under the red/yellow/green. */}
      {isMac && <div className="rail-lights-spacer draggable-region h-7 w-full flex-shrink-0" aria-hidden />}
      {/* Collapsed title bar — expand control; the brand (Home) is the rail's first action */}
      {/* 376 r3 (review F2): when nothing sits above it (full screen on macOS, always on Win/Linux: `data-top`), this
          header IS the rail's piece of the window's top row: the shared height, centre line and bottom rule
          (index.css `.rail-head`). Below the lights spacer it keeps its own 44 px. */}
      <div data-rail-head data-top={!isMac || undefined} className="rail-head draggable-region select-none w-full flex items-center justify-center">
        {/* Sized to the glyph, NOT to railBtnClass (w-8 in a 40px rail), so the
            strip either side of it stays window-draggable — see
            DRAG_SAFE_CONTROL. */}
        <div className="group/sigil relative">
          <button
            onClick={toggleSidebar}
            className={`${DRAG_SAFE_CONTROL} relative`}
            title={`Expand sidebar (${kbd('⌘B')})`}
          >
            <SidebarToggleIcon size="sm" />
          </button>
        </div>
      </div>

      {/* Top action icons */}
      <div className="flex flex-col items-center gap-1 py-2 w-full">
        <HomeBrand variant="rail" open={homeOpen} onOpen={() => void openHome()} />
        {homeOpen && <button className="home-work-sidebar-chip" title="Open Work in sidebar" aria-label="Open Work in sidebar" onClick={revealHomeWork}>☷</button>}
        <div ref={setHomeWorkSlot} hidden aria-hidden="true" />
        <button
          onClick={() => setQuickSwitcherOpen(true)}
          className={railBtnClass}
          title={`Search (${kbd('⌘K')})`}
        >
          <SearchIcon size="sm" />
        </button>
        {FEATURES.daily && (
        <button
          onClick={async () => {
            try {
              // Daily lives in the right-side dock, scoped to the active project.
              // Reuse this project's Daily if it's already open; otherwise create
              // one in the 'right' region. The dock (PreviewPanel) shows the active
              // domain's right tabs, so it follows the project you switch to.
              const domainId = activeDomain?.id ?? null
              const existing = findOpenViewTab('daily', domainId)
              if (existing) {
                window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: existing.tabId } }))
                window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT))
                return
              }
              const tab = await window.workspace.tabs.createViewPane({ viewKind: 'daily', domainId, title: 'Daily', region: 'right', initialState: { domainId } })
              window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: tab.id } }))
              window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT))
            } catch { /* ignore */ }
          }}
          className={railBtnClass}
          title="Daily"
        >
          <CalendarIcon size="sm" />
        </button>
        )}
        <button
          onClick={async () => {
            try {
              const existing = findOpenViewTab('issues', activeDomain?.id ?? null)
              if (existing) {
                window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: existing.domainId, tabId: existing.tabId } }))
                return
              }
              const tab = await window.workspace.tabs.createViewPane({ viewKind: 'issues', domainId: activeDomain?.id ?? null, title: 'Issues' })
              window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: activeDomain?.id ?? null, tabId: tab.id } }))
            } catch { /* ignore */ }
          }}
          className={railBtnClass}
          title="Issues"
        >
          <IssuesIcon size="sm" />
        </button>
        <button onClick={() => { void openOrgTab(activeDomain?.id ?? null).catch(() => undefined) }} className={railBtnClass} title={KEYS_TITLE_HOVER} aria-label={KEYS_PAGE_TITLE}>
          <KeyIcon size="sm" />
        </button>
        <button
          ref={projectFlyoutBtnRef}
          onClick={() => setProjectFlyoutOpen((v) => !v)}
          className={`${railBtnClass} ${projectFlyoutOpen ? 'text-[rgb(var(--fg))] bg-[rgb(var(--bg-elev))]' : ''}`}
          title="Switch project"
        >
          <FolderIcon size="sm" />
        </button>
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Bottom utility icons */}
      <div className="py-2 border-t border-[rgb(var(--border))] w-full flex flex-col items-center gap-1">
        <AgentsRailButton
          className={railBtnClass}
          onClick={() => setAgentsOpenTrigger((n) => n + 1)}
        />
        <button
          onClick={() => setSessionBrowserOpen(true)}
          className={railBtnClass}
          title={`Claude sessions (${kbd('⌘⇧R')})`}
          data-onboarding-target="sessions"
        >
          <HistoryIcon size="sm" />
        </button>
        <button
          onClick={() => setSettingsOpen(true)}
          className={railBtnClass}
          title={`Settings (${kbd('⌘,')})`}
        >
          <SettingsIcon size="sm" />
        </button>
      </div>

      {/* Project switcher flyout */}
      {projectFlyoutOpen && (
        <div
          ref={projectFlyoutRef}
          className="fixed left-10 top-11 z-[60] w-56 max-h-[70vh] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-r-lg shadow-2xl overflow-y-auto py-1"
        >
          <div className="px-3 py-1.5 text-[10px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em]">
            Projects
          </div>
          {roots.length === 0 ? (
            <div className="px-3 py-3 text-[11px] text-[rgb(var(--fg-muted))]">No projects yet</div>
          ) : roots.map((d) => {
            // Same rule as the expanded tree: no project is "current" behind Home.
            const isFlyoutActive = !homeOpen && activeDomain?.id === d.id
            return (
              <button
                key={d.id}
                onClick={() => { onSelectDomain(d); setProjectFlyoutOpen(false) }}
                className={`relative w-full flex items-center gap-2 px-2 py-1.5 text-sm transition-colors ${
                  isFlyoutActive
                    ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]'
                    : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'
                }`}
              >
                {d.colorId && (
                  <span
                    aria-hidden
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r"
                    style={{
                      backgroundColor: swatchForColorId(d.colorId),
                      opacity: isFlyoutActive ? 1 : 0.7,
                    }}
                  />
                )}
                {d.iconDataUrl ? (
                  <img src={d.iconDataUrl} alt="" className="w-4 h-4 rounded-sm object-contain flex-shrink-0" />
                ) : (
                  <ProjectIcon size="sm" className={isFlyoutActive ? 'text-[rgb(var(--accent))]' : 'text-[rgb(var(--fg-faint))]'} />
                )}
                <span className="truncate">{d.name}</span>
              </button>
            )
          })}
        </div>
      )}
    </aside>
  ) : (
    <aside style={{ width: sidebarWidth }} className="sidebar-type h-full bg-[rgb(var(--bg-panel))] flex flex-col border-r border-[rgb(var(--border))]">
      {/* Header — brand (the Home destination) far left, toggle far right; the left third of the window's top row. */}
      <SidebarHeader homeOpen={homeOpen} onOpenHome={() => void openHome()} onToggle={toggleSidebar} toggleTitle={`Collapse sidebar (${kbd('⌘B')})`} />

      {/* Action rows — full-width icon + label */}
      <div className="sb-nav">
        <button
          onClick={() => setQuickSwitcherOpen(true)}
          className={actionRowClass}
          title={`Search (${kbd('⌘K')})`}
        >
          <span className={iconCol}><SearchIcon size="sm" /></span>
          <span className="sb-nav-label">Search</span>
          <span className="sb-nav-hint">{kbd('⌘K')}</span>
        </button>
        {FEATURES.daily && (
        <button
          onClick={async () => {
            try {
              // Daily lives in the right-side dock, scoped to the active project.
              // Reuse this project's Daily if it's already open; otherwise create
              // one in the 'right' region. The dock (PreviewPanel) shows the active
              // domain's right tabs, so it follows the project you switch to.
              const domainId = activeDomain?.id ?? null
              const existing = findOpenViewTab('daily', domainId)
              if (existing) {
                window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: existing.tabId } }))
                window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT))
                return
              }
              const tab = await window.workspace.tabs.createViewPane({ viewKind: 'daily', domainId, title: 'Daily', region: 'right', initialState: { domainId } })
              window.dispatchEvent(new CustomEvent('workspace-preview-activate', { detail: { tabId: tab.id } }))
              window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT))
            } catch { /* ignore */ }
          }}
          className={actionRowClass}
          title="Daily log"
        >
          <span className={iconCol}><CalendarIcon size="sm" /></span>
          <span className="sb-nav-label">Daily</span>
        </button>
        )}
        <button
          onClick={async () => {
            try {
              const existing = findOpenViewTab('issues', activeDomain?.id ?? null)
              if (existing) {
                window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: existing.domainId, tabId: existing.tabId } }))
                return
              }
              const tab = await window.workspace.tabs.createViewPane({ viewKind: 'issues', domainId: activeDomain?.id ?? null, title: 'Issues' })
              window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: activeDomain?.id ?? null, tabId: tab.id } }))
            } catch { /* ignore */ }
          }}
          className={actionRowClass}
          title="Tasks"
        >
          <span className={iconCol}><IssuesIcon size="sm" /></span>
          <span className="sb-nav-label">Issues</span>
        </button>
        {/* 439 (D3): the organisation's row above the projects: its shared keys (and, later, its notes).
            N6 (359): it reads "Keys" with a key, in both builds; it was the org's name and the layers glyph. */}
        <button onClick={() => { void openOrgTab(activeDomain?.id ?? null).catch(() => undefined) }} className={actionRowClass} title={KEYS_TITLE_HOVER}>
          <span className={iconCol}><KeyIcon size="sm" /></span>
          <span className="sb-nav-label">{KEYS_PAGE_TITLE}</span>
        </button>
      </div>

      {/* Recent agents — the handful the human last WORKED with, so hopping
          back across ~35 panes doesn't mean hunting the tree. Navigation, not
          selection: see RecentAgents. */}
      <RecentAgents
        resizableSections
        domains={domains}
        activeTabId={selectedTabId}
        onOpen={(row: RecentAgentRow) => {
          // An agent row goes into Home's dock, beside the map (359 N1: Home opens first when it is not showing).
          if (inspectInHome(row.tabId)) return
          // Reuse the one navigation path every other jump goes through
          // (toast click-through, agent activateTab), so project switching,
          // folder expansion and un-archiving all behave identically.
          window.dispatchEvent(
            new CustomEvent('workspace-navigate', {
              detail: { domainId: row.domainId ?? undefined, tabId: row.tabId },
            }),
          )
        }}
      />

      {/* Projects section header — the SAME component Recent uses, so the two
          can never drift apart. Right-click: sort + view options, the same
          menu shape Recent has. */}
      <ResizableSidebarSection label="Projects" collapsed={projectsCollapsed} onCollapsedChange={v => { if (v !== projectsCollapsed) toggleProjectsCollapsed() }} defaultHeight="32vh" grow>
      <SectionHeader
        label="Projects"
        count={domains.filter((d) => !isGroupingFolder(d, domains)).length}
        collapsed={projectsCollapsed}
        onToggle={toggleProjectsCollapsed}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setProjectsSortMenu({ x: e.clientX, y: e.clientY })
        }}
        right={
          <span className="flex items-center gap-0.5">
            {/* Visible twin of the right-click menu, matching Recent's. A
                context menu with no on-screen affordance is a feature only
                the person who wrote it knows about. */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                setProjectsSortMenu({ x: r.right - 8, y: r.bottom + 2 })
              }}
              aria-haspopup="menu"
              aria-label="Sort and view options"
              title="Sort and view options"
              className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            >
              <SortIcon size="xs" />
            </button>
            <AddProjectMenu
              ref={addProjectMenuRef}
              compact
              existingDomains={domains}
              onCreated={(d) => onSelectDomain(d)}
            />
          </span>
        }
      />
      {projectsSortMenu && (
        <SortMenu
          x={projectsSortMenu.x}
          y={projectsSortMenu.y}
          ariaLabel="Projects sort"
          modes={['manual', 'name', 'activity', 'attention'] as const}
          labels={PROJECTS_SORT_LABELS}
          hints={PROJECTS_SORT_HINTS}
          mode={projectsSort}
          reversed={projectsSortReversed}
          reversibleModes={PROJECTS_SORT_REVERSIBLE}
          onToggleReversed={() => {
            setProjectsSortReversed((v) => {
              void window.workspace.settings?.setUi?.({ projectsSortReversed: !v })
              return !v
            })
          }}
          onPick={(m) => {
            // A fresh mode always starts in its natural direction.
            setProjectsSort(m)
            setProjectsSortReversed(false)
            void window.workspace.settings?.setUi?.({
              projectsSort: m,
              projectsSortReversed: false,
            })
          }}
          onClose={() => setProjectsSortMenu(null)}
        >
          <SortMenuCheckItem
            checked={revealInProjects}
            onToggle={(v) => {
              setRevealInProjects(v)
              void window.workspace.settings?.setUi?.({ revealActiveInProjects: v })
            }}
            title="Scroll the tree to the tab you just switched to (human navigation only)"
          >
            Reveal active tab
          </SortMenuCheckItem>
          <SortMenuCheckItem
            checked={autoCollapse}
            onToggle={(v) => {
              useSidebarAccordion.getState().setOn(v)
              void window.workspace.settings?.setUi?.({ sidebarAutoCollapse: v })
            }}
            title="Expanding a project or group collapses the one open beside it; switching projects collapses the old one"
          >
            Auto-collapse
          </SortMenuCheckItem>
        </SortMenu>
      )}

      {/* Project list — scrollable. A bit more space between top-level
          projects so the eye separates them at a glance. */}
      <nav
        ref={(el) => { projectsNavRef.current = el; setProjectsNavEl(el) }}
        hidden={projectsCollapsed}
        className="sidebar-projects flex-1 overflow-y-auto space-y-1"
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return
          e.preventDefault()
          addProjectMenuRef.current?.openMenu()
        }}
      >
        {roots.length === 0 ? (
          <div className="px-3 py-6 text-center space-y-3">
            <div className="text-[10px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
              No projects yet
            </div>
            <div className="text-[11px] text-[rgb(var(--fg-muted))] leading-relaxed">
              Click <span className="font-mono text-[rgb(var(--accent))]">+</span> above to add
              one, or right-click anywhere in this list to pick / scan a folder.
            </div>
            <button
              onClick={() => addProjectMenuRef.current?.openScan()}
              className="text-[10px] mt-2 px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
            >
              Scan my workspace
            </button>
          </div>
        ) : (
          <SidebarSortMenuContext.Provider value={openProjectsSortMenu}>
            <SidebarScrollerProvider el={projectsNavEl}>
            <SortedProjectRoots
              roots={roots}
              mode={projectsSort}
              reversed={projectsSortReversed}
              childrenOf={childrenOf}
              activeDomainId={homeOpen ? null : activeDomain?.id ?? null}
              onSelect={onSelectDomain}
              allDomains={domains}
            />
            </SidebarScrollerProvider>
          </SidebarSortMenuContext.Provider>
        )}
      </nav>
      </ResizableSidebarSection>

      {/* Home owns the Work content; this is its sole sidebar host. Below the
          tree, as on the approved sheet (mock board 1). */}
      <div ref={setHomeWorkSlot} className="home-work-sidebar-slot" hidden={!homeOpen && !!activeDomain} />

      {/* Archive section — last, below Work (§15: RECENT, PROJECTS, WORK, ARCHIVE) */}
      <SidebarArchiveSection />

      {/* Footer — Active agents, Claude sessions, Settings */}
      <div className="sb-nav border-t border-[rgb(var(--border))]">
        {/* The agents row left the footer (founder, 150 render): the count lives in
            the status bar and ⌘⇧A still opens the list. */}
        <button
          onClick={() => setSessionBrowserOpen(true)}
          className={actionRowClass}
          title={`Claude sessions (${kbd('⌘⇧R')})`}
          data-onboarding-target="sessions"
        >
          <span className={iconCol}><HistoryIcon size="sm" /></span>
          <span className="sb-nav-label">Claude sessions</span>
          <span className="sb-nav-hint">{kbd('⌘⇧R')}</span>
        </button>
        <button
          onClick={() => setSettingsOpen(true)}
          className={actionRowClass}
          title={`Settings (${kbd('⌘,')})`}
        >
          <span className={iconCol}><SettingsIcon size="sm" /></span>
          <span className="sb-nav-label">Settings</span>
          <span className="sb-nav-hint">{kbd('⌘,')}</span>
        </button>
      </div>
    </aside>
  )

  // Render a single TerminalGrid that switches its `domain` prop. We deliberately
  // do NOT key it by domain.id — that would remount it on every project switch,
  // disposing live xterm instances and wiping scrollback. The grid handles the
  // domain change internally and keeps every project's terminals mounted.
  const terminalDomain = activeDomain ?? domains[0]
  const showHome = homeOpen || !activeDomain
  const dockOpen = showHome && !!homeTerminal
  const homeDockResize = useHomeDockResize(dockOpen)
  const mainArea = (
    // 223: no blank band above Home. The map's toolbar row and the dock's header ARE the window's top row and carry the
    // drag region themselves; with the rail collapsed the traffic lights sit over this column, so it says so and the
    // row insets its first control past them (home-map-toolbar.css).
    <main ref={homeDockResize.containerRef} className="flex flex-col bg-[rgb(var(--bg))] h-full min-w-0" data-traffic-lights={isMac && sidebarCollapsed ? '' : undefined}>
      <div className="flex flex-1 min-h-0 min-w-0">
      {terminalDomain && <div data-home-dock={dockOpen || undefined} style={dockOpen ? { width: homeDockResize.width } : undefined} className={`relative h-full min-h-0 min-w-0 ${dockOpen ? 'order-2 shrink-0 flex flex-col border-l border-[rgb(var(--border))]' : showHome ? 'hidden' : 'flex flex-col w-full'}`}>
        {dockOpen && <HomeDockHeader terminal={homeTerminal} />}
        <HomeDockDetails active={dockOpen} />
        <div className="flex-1 min-h-0"><TerminalGrid domain={terminalDomain} allDomains={domains} visible={!showHome || dockOpen} focusTabId={dockOpen ? inspectedTabId ?? homeTerminal.tabId : undefined} focusPaneId={dockOpen ? homeTerminal.paneId : undefined} /></div>
        {dockOpen && <div {...homeDockResize.separatorProps} title="Drag to resize · double-click to reset" className="no-drag absolute -left-1 top-0 bottom-0 z-20 w-2 cursor-col-resize hover:bg-[rgb(var(--accent))]/40 focus-visible:bg-[rgb(var(--accent))]/40 focus-visible:outline-none" />}
      </div>}
      <div className={`h-full min-h-0 min-w-0 order-1 ${homeOpen || !activeDomain ? 'flex-1' : 'hidden'}`}><AgentInteractions tabId="home" paneId="home" state={{}} visible={homeOpen || !activeDomain} /></div>
      </div>
    </main>
  )

  return (
    // Column: everything above, the status bar below. The bar is OUTSIDE the
    // terminal's box, so it steals its 24px once at layout time instead of
    // covering the composer the way the floating toast stack did. Its height is
    // a constant — see StatusBar's header for why a content-sized bar would
    // refit every pane (and reintroduce the "compressed text" bug).
    <div className="h-screen w-screen flex flex-col">
      <div className="flex-1 min-h-0 flex relative">
        {sidebar}
        {/* Sidebar resize handle — a 6px grab strip just right of the sidebar's
            border. Only when expanded (the collapsed rail is a fixed width).
            Double-click resets to the default width.

            It does NOT run to the top of the window. It used to, and those 6px
            landed immediately right of the "Hormesis Workspace" title, in the
            band you reach for to move the window — the header ends there, the
            tab strip has not started, and the column in between resized the
            sidebar instead of dragging (#105). Nobody resizes a sidebar by
            grabbing level with the title, so the header's row is a drag cap
            and the handle starts below it. */}
        {!sidebarCollapsed && (
          <div className="w-1.5 flex-shrink-0 flex flex-col">
            {/* -ml-px reaches back over the aside's 1px right border, which is
                the aside's own box and therefore not draggable — a 1px hole
                between two drag regions is still a pixel the drag dies on. */}
            <div className="hw-top-row hw-top-rule hw-top-cap draggable-region flex-shrink-0 -ml-px w-[7px]" aria-hidden />
            <div
              onMouseDown={startSidebarResize}
              onDoubleClick={resetSidebarWidth}
              title="Drag to resize · double-click to reset"
              className="flex-1 cursor-col-resize bg-transparent hover:bg-[rgb(var(--accent))]/40 transition-colors"
            />
          </div>
        )}
        {/* ALWAYS render the PanelGroup so `mainArea` keeps a stable tree position
            (PanelGroup > Panel#main) whether or not the preview exists. If we
            instead swapped between a bare <div> and a <PanelGroup> on hasPreview,
            React would unmount/remount the whole TerminalGrid each time the
            preview opens/closes — disposing every xterm and wiping scrollback
            (exactly what the comment on mainArea warns against).

            The preview Panel + its handle are ALSO always mounted; collapsing sets
            the Panel to zero width (collapsible/collapsedSize) instead of removing
            it, so the preview's live content (e.g. the Browser <webview>) survives
            a collapse/reopen without reloading. See the previewPanelRef effect. */}
        <PanelGroup direction="horizontal" autoSaveId="workspace-main-preview" className="flex-1 min-w-0">
          <Panel id="main" order={1} minSize={30}>
            {mainArea}
          </Panel>
          {/* Right-side dock — collapsing keeps it (and its tabs' live content)
              mounted; the edge handle below slides it back into view. */}
          <PanelResizeHandle {...previewPanel.handleProps} className="relative w-px bg-[rgb(var(--border))] hover:bg-[rgb(var(--accent))]/40 transition-colors">
            {/* Collapse handle sits on the MAIN-AREA side of the seam (its right
                edge meets the line), so it never overlaps the preview's line-number
                gutter. ▶ slides the panel away; content stays alive. Hidden while
                collapsed — the ◀ edge button below handles re-opening. */}
            {previewOpen && (
              <button
                onClick={() => setPreviewOpenUser(false)}
                title="Collapse preview panel"
                className="absolute right-0 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1 py-2 px-1 rounded-l-md bg-[rgb(var(--bg-elev))] border border-r-0 border-[rgb(var(--border-strong))] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--accent))] transition-colors"
              >
                <span className="text-[11px] leading-none">▶</span>
                <span
                  className="text-[9px] font-semibold uppercase tracking-[0.2em]"
                  style={{ writingMode: 'vertical-rl' }}
                >
                  Preview
                </span>
              </button>
            )}
          </PanelResizeHandle>
          <Panel
            id="preview"
            order={2}
            ref={previewPanelRef}
            collapsible
            collapsedSize={0}
            defaultSize={30}
            minSize={15}
            maxSize={50}
            onCollapse={previewPanel.onCollapse}
            onExpand={previewPanel.onExpand}
            className="overflow-hidden"
          >
            {/* Content eases in when the dock opens; the width itself changes at once,
                so terminals refit once rather than every frame. */}
            <div className="preview-dock-content h-full" data-open={previewOpen}>
              <PreviewPanel
                activeDomainId={homeOpen ? null : activeDomain?.id ?? null}
                activeMainTabId={selectedTabId}
                cwd={activeDomain?.projectPath ?? undefined}
                onClose={() => setPreviewOpenUser(false)}
              />
            </div>
          </Panel>
        </PanelGroup>

        {/* When collapsed the Panel keeps its (zero-width) mount so the webview
            guest stays alive — see Browser.tsx; only the resize handle and this
            tab are what the user sees. A tab on the right edge pulls the panel
            back (tabs were never closed). When open, the collapse handle lives on
            the panel's own left edge (rendered inside PreviewPanel). */}
        {!previewOpen && (
          <button
            onClick={() => setPreviewOpenUser(true)}
            title="Show preview panel"
            className="absolute right-0 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1 py-2 px-1 rounded-l-md bg-[rgb(var(--bg-elev))] border border-r-0 border-[rgb(var(--border-strong))] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--accent))] transition-colors"
          >
            <span className="text-[11px] leading-none">◀</span>
            <span
              className="text-[9px] font-semibold uppercase tracking-[0.2em]"
              style={{ writingMode: 'vertical-rl' }}
            >
              Preview
            </span>
          </button>
        )}

        {/* Cmd+K command palette overlay */}
        {quickSwitcherOpen && (
          <CommandPalette items={paletteItems} onClose={() => setQuickSwitcherOpen(false)} />
        )}

        {statsOpen && <ClaudeStatsOverlay domains={domains} onClose={() => setStatsOpen(false)} />}

        {/* Cmd+Shift+R — resume a Claude conversation */}
        {sessionBrowserOpen && (
          <ClaudeSessionBrowser
            domains={domains}
            onResume={handleResumeSession}
            onMigrate={handleMigrateSession}
            onAdopt={handleAdoptSession}
            onClose={() => setSessionBrowserOpen(false)}
            onStartNew={() => { setSessionBrowserOpen(false); void startNewAgent({ domainId: terminalDomain?.id, homeOpen: showHome }, window.workspace) }}
          />
        )}

        {/* Cmd+, — settings overlay (general, Railway, MCP install) */}
        {settingsOpen && (
          <SettingsOverlay
            initialTab={settingsTab}
            accountsFocus={accountsFocus}
            onClose={() => {
              setSettingsOpen(false)
              setSettingsTab(undefined)
              setAccountsFocus(undefined)
            }}
          />
        )}

        {/* Trial-ended screen. Always mounted, renders only when the gate
            fires (or the status-bar item is clicked while expired) — it is
            event-driven, so there is nothing to wire at each spawn site. */}
        <TrialEndedOverlay />
        {shortcutsOpen && <ShortcutsOverlay onClose={() => setShortcutsOpen(false)} />}

        {/* ActiveAgentsPill — always mounted for overlay + polling. The trigger
            button is hidden (overlay-only); the collapsed rail icon and the
            pill's own ⌘⇧A listener open it. */}
        <ActiveAgentsPill
          domains={domains}
          onSelectDomain={onSelectDomain}
          openTrigger={agentsOpenTrigger}
          closeTrigger={agentsCloseTrigger}
          showButton={false}
        />

        {/* Workspace timeline is currently disabled — see the comment near the
            state declarations above. Re-enable by adding back the timelineOpen
            state + ⌘⇧T binding when the timeline UI is ready. */}
      </div>
      <StatusBar activeTabId={activeTabId} />
      {/* One archive preview for the window — opened from tab menus and the
          status bar through openArchivePreview. */}
      <ArchivePreviewHost />
    </div>
  )
}

// Cross-platform last path segment — splits on both `/` and `\` (was `/`-only,
// so Windows cwds like `D:\HORMESIS\HormesisWorkspace` showed in full).
function cwdBasename(cwd: string): string {
  return basename(cwd)
}

/** Sidebar footer button that shows live agent counts from the shared store. */
function AgentsRailButton({ className, onClick }: { className: string; onClick: () => void }) {
  const { total } = useAgentCounts()
  return (
    <button onClick={onClick} className={className} title={`Active agents (${kbd('⌘⇧A')})`}>
      <span className="relative flex-shrink-0 w-2.5 h-2.5" aria-hidden>
        <span
          className={`absolute inset-0 rounded-full ${
            total > 0 ? 'bg-[rgb(var(--accent))]' : 'bg-[rgb(var(--fg-faint))]/40'
          }`}
        />
        {total > 0 && (
          <span className="absolute inset-0 rounded-full bg-[rgb(var(--accent))] animate-ping opacity-60" />
        )}
      </span>
    </button>
  )
}


/**
 * The tree's top level, in the chosen sort order. A separate component so the
 * agent-pane subscription (the activity/attention signals tick with the fleet)
 * re-renders THIS list, not the whole layout. Sorting itself is pure and
 * damped — see lib/projects-sort.
 */
function SortedProjectRoots({
  roots,
  mode,
  reversed,
  childrenOf,
  activeDomainId,
  onSelect,
  allDomains,
}: {
  roots: Domain[]
  mode: ProjectsSortMode
  reversed: boolean
  childrenOf: (id: string) => Domain[]
  activeDomainId: string | null
  onSelect: (d: Domain) => void
  allDomains: Domain[]
}) {
  // 655: only what the order reads (each project's attention and output bucket): a poll that moved a tool step or an
  // output clock within its bucket re-renders no project row.
  const projectSignals = useAgentPaneSelector(deriveProjectOrderSignals, sameProjectOrderSignals)
  const ordered = useMemo(() => {
    // Roll child-project signals up to the visible root, so a folder inherits
    // its projects' activity and attention instead of sinking below them.
    const members: Record<string, string[]> = {}
    for (const r of roots) members[r.id] = [r.id, ...childrenOf(r.id).map((c) => c.id)]
    const signals = rollUpSignals(projectSignals, members)
    return sortProjectRoots(roots, mode, signals, reversed)
  }, [roots, mode, reversed, projectSignals, childrenOf])
  return (
    <>
      {ordered.map((root) => (
        <ProjectGroup
          key={root.id}
          domain={root}
          children={childrenOf(root.id)}
          activeDomainId={activeDomainId}
          onSelect={onSelect}
          allDomains={allDomains}
        />
      ))}
    </>
  )
}

function ProjectGroup({
  domain,
  children,
  activeDomainId,
  onSelect,
  allDomains,
  depth = 0,
}: {
  domain: Domain
  children: Domain[]
  activeDomainId: string | null
  onSelect: (d: Domain) => void
  allDomains: Domain[]
  /** hr-live-2 §9: tree depth (a child project of a folder is 1); its rows indent 16 px per level. */
  depth?: number
}) {
  const hasChildren = children.length > 0
  // A grouping folder (children, no path of its own) is a pure container: its
  // caret collapses its child projects, it shows no tab tree, and it can't host
  // or receive terminals. A project behaves as before.
  const isFolder = isGroupingFolder(domain, allDomains)
  const isActive = activeDomainId === domain.id
  const [tabDragOver, setTabDragOver] = useState(false)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)

  // Sidebar tab tree: expand a project to browse its tabs grouped by `group`.
  const tabIds = useTerminalStore((s) => s.tabsByDomain[domain.id])
  const tabCount = tabIds?.length ?? 0
  const [expanded, setExpanded] = useState(() => loadSidebarExpanded(domain.id))
  // A Home selection inside this project opens its tab tree (already persisted
  // by the publisher); nothing else ever opens it on the human's behalf.
  const revealSeq = useSidebarReveal((s) => liveRequestFor(s.request, domain.id)?.seq)
  useEffect(() => {
    if (revealSeq !== undefined && !isFolder) setExpanded(true)
  }, [revealSeq, isFolder])
  // §15 addendum: accordion (ui.sidebarAutoCollapse). Siblings share the parent as scope.
  const accordionScope = domain.parentId ?? 'root'
  const accordionOn = useSidebarAccordion((s) => s.on)
  const accordionOpened = useSidebarAccordion((s) => s.opened)
  const toggleExpand = () =>
    setExpanded((v) => {
      const next = !v
      saveSidebarExpanded(domain.id, next)
      if (next && accordionOn) useSidebarAccordion.getState().open(accordionScope, domain.id)
      return next
    })
  // Folder caret collapses the child-project list (defaults open so nothing
  // vanishes on first run after this ships).
  const [childrenExpanded, setChildrenExpanded] = useState(() => loadChildrenExpanded(domain.id))
  const toggleChildren = () =>
    setChildrenExpanded((v) => {
      const next = !v
      saveChildrenExpanded(domain.id, next)
      if (next && accordionOn) useSidebarAccordion.getState().open(accordionScope, domain.id)
      return next
    })
  useEffect(() => {
    if (!foldsFor(accordionOpened, accordionOn, accordionScope, domain.id)) return
    if (expanded) { setExpanded(false); saveSidebarExpanded(domain.id, false) }
    if (isFolder && childrenExpanded) { setChildrenExpanded(false); saveChildrenExpanded(domain.id, false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accordionOpened?.seq])
  // Switching projects folds the one left behind.
  const wasActive = useRef(isActive)
  useEffect(() => {
    if (wasActive.current && !isActive && accordionOn && expanded && !isFolder) { setExpanded(false); saveSidebarExpanded(domain.id, false) }
    wasActive.current = isActive
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive])
  // Agent-driven navigate may target a project nested under this collapsed
  // folder; App.tsx dispatches `workspace-folder-expand` for every ancestor
  // so the sidebar surfaces the destination. localStorage is written by the
  // dispatcher too — for folders not mounted yet.
  useEffect(() => {
    if (!isFolder) return
    function onExpand(e: Event) {
      const detail = (e as CustomEvent<{ domainId: string }>).detail
      if (detail?.domainId === domain.id) setChildrenExpanded(true)
    }
    // Collapse/expand-all from a context menu. Each row persists its own new
    // state here, so the sweep survives a reload without a second write path.
    function onSetAll(e: Event) {
      const detail = (e as CustomEvent<{ expanded: boolean }>).detail
      if (typeof detail?.expanded !== 'boolean') return
      setChildrenExpanded(detail.expanded)
      saveChildrenExpanded(domain.id, detail.expanded)
    }
    window.addEventListener(FOLDER_EXPAND_EVENT, onExpand as EventListener)
    window.addEventListener(FOLDERS_SET_ALL_EVENT, onSetAll as EventListener)
    return () => {
      window.removeEventListener(FOLDER_EXPAND_EVENT, onExpand as EventListener)
      window.removeEventListener(FOLDERS_SET_ALL_EVENT, onSetAll as EventListener)
    }
  }, [domain.id, isFolder])

  function handleContextMenu(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault()
    e.stopPropagation()
    setCtxMenu({ x: e.clientX, y: e.clientY })
  }

  function handleTabDragOver(e: React.DragEvent<HTMLButtonElement>) {
    if (isFolder) return // a grouping folder doesn't host tabs — not a drop target
    if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (!tabDragOver) setTabDragOver(true)
  }
  function handleTabDragLeave(e: React.DragEvent<HTMLButtonElement>) {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setTabDragOver(false)
  }
  async function handleTabDrop(e: React.DragEvent<HTMLButtonElement>) {
    if (isFolder) return // a grouping folder doesn't host tabs
    setTabDragOver(false)
    const tabId = e.dataTransfer.getData('application/x-hormesis-tab')
    if (!tabId) return
    e.preventDefault()
    try {
      await window.workspace.tabs.moveToDomain(tabId, domain.id)
      // Switching the user into the receiving project completes the
      // mental gesture — they dragged the tab "to here", show them here.
      onSelect(domain)
    } catch (err) {
      console.error('[Sidebar] cross-project tab move failed', err)
    }
  }

  return (
    <div>
      <button
        data-project-row={domain.id}
        onClick={() => {
          if (isFolder) {
            toggleChildren()
            return
          }
          // A sidebar project click IS human navigation, but it never routes
          // through setActiveTab (the project's remembered tab just becomes
          // visible) — so stamp the focus source here, or auto-reveal would
          // judge the switch by whatever the LAST focus event was ('restore'
          // right after boot, which silenced reveals for project-hopping).
          useTerminalStore.getState().markFocusSource('human')
          onSelect(domain)
        }}
        onContextMenu={handleContextMenu}
        title={isFolder ? `${domain.name} — ${childrenExpanded ? 'collapse' : 'expand'} projects` : domain.projectPath ?? domain.name}
        onDragOver={handleTabDragOver}
        onDragLeave={handleTabDragLeave}
        onDrop={handleTabDrop}
        // SCOPE, NOT SELECTION. The current project answers "where am I",
        // the active tab answers "what am I looking at" — two different kinds
        // of state. Giving both the same filled treatment reads as two
        // competing selections, so the project signals itself through weight
        // and full-strength colour plus the containment rail down its subtree
        // (below), and leaves the fill + accent bar to the active tab alone.
        className={`sb-row git-chip-host rounded text-sm transition-colors ${
          isActive
            ? 'text-[rgb(var(--fg))] font-semibold'
            : // Hover is NOT selection, but it does have to be visible:
              // --bg-panel is the sidebar's own background, so hovering used to
              // give no feedback at all. --bg-elev is distinct from both the
              // surface and the (quieter) selected fill.
              'text-[rgb(var(--fg-muted))] font-medium hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'
        } ${tabDragOver ? 'ring-1 ring-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10' : ''}`}
      >
        {/* Row-level color stripe — 2px on the left edge, full row height.
            Same pattern terminal tab chips use. The color marks the
            project; the icon stays as the project's identity glyph. */}
        {/* The identity tile below carries the project's colour (mock board 1);
            folders keep the edge stripe. */}
        {isFolder && domain.colorId && (
          <span
            aria-hidden
            className="absolute left-0 top-1 bottom-1 w-[3px] rounded-r"
            style={{
              backgroundColor: swatchForColorId(domain.colorId),
              opacity: isActive ? 1 : 0.9,
            }}
          />
        )}
        {/* Expand caret — toggles the tab tree. Only when the project has
            tabs. role=button inside the row <button>; stopPropagation keeps the
            click from also selecting the project. */}
        {isFolder ? (
          <span
            role="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation()
              toggleChildren()
            }}
            title={childrenExpanded ? 'Collapse projects' : `Show ${children.length} project${children.length === 1 ? '' : 's'}`}
            className={`sb-chev ${CARET_SLOT} flex items-center justify-center text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]`}
          >
            <ChevronRightIcon size="xs" className={`transition-transform duration-150 ${childrenExpanded ? 'rotate-90' : ''}`} />
          </span>
        ) : tabCount > 0 ? (
          <span
            role="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation()
              toggleExpand()
            }}
            title={expanded ? 'Collapse tabs' : `Show ${tabCount} tab${tabCount === 1 ? '' : 's'}`}
            className={`sb-chev ${CARET_SLOT} flex items-center justify-center text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]`}
          >
            <ChevronRightIcon size="xs" className={`transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`} />
          </span>
        ) : (
          // Nothing to expand — the slot stays, empty, so a project with no
          // tabs puts its name at the same x as one with tabs.
          <span className={`sb-chev ${CARET_SLOT}`} aria-hidden />
        )}
        {/* Visual identity: auto-detected icon falls back to the
            workspace's stroke glyph when none was found. The color
            stripe is separate (above) and applies to the whole row. */}
        {/* Fixed 16px identity slot. The auto-detected image is 16px and the
            fallback stroke glyph is 14px — rendered bare, that 2px difference
            moved the project name between rows depending on whether an icon
            had been detected. Both are centred in the slot instead. */}
        <span className={`sb-icon ${ICON_SLOT}`}>
          {isFolder ? (
            <ProjectIcon
              size="sm"
              className={isActive ? 'text-[rgb(var(--accent))]' : !domain.colorId ? 'text-[rgb(var(--fg-faint))]' : ''}
              style={!isActive && domain.colorId ? { color: swatchForColorId(domain.colorId) } : undefined}
            />
          ) : (
            <SidebarProjectTile project={domain} />
          )}
        </span>
        {/* Project name carries weight so the project level reads as the
            parent of its (normal-weight) tab rows — the main thing that
            was making the tree hard to scan. */}
        <span className="sb-label sb-type-project truncate min-w-0 text-left">{domain.name}</span>
        <span className="sb-trail">
          {/* 261: branch · dirty · ↑↓ for the project's checkout; nothing for a non-repo. */}
          {!isFolder && <GitChip path={domain.projectPath} variant="sidebar" />}
          {!isFolder && <SidebarProjectBadges projectKey={domain.id} name={domain.name} />}
          {!isFolder && <SidebarLockGlyph projectKey={domain.id} />}
        </span>
        {/* RailwayBadge is hidden for this build — Railway features are out of scope. */}
      </button>

      {/* §15 addendum: with the tab tree open, Memory is the first row inside the project's rail (below). */}
      {FEATURES.memoryUi && !isFolder && isActive && !(expanded && tabCount > 0) && <ProjectMemoryButton domain={domain} depth={depth + 1} />}

      {/* §9 addendum: no separate Graphs row — the Graphs section in the tree opens the hub from its label. */}

      {!isFolder && expanded && tabCount > 0 && (
        // Containment rail. A spatial signal — it physically encloses the
        // project's tabs — so it reads as "you are inside this" rather than
        // "this row is selected", which a background fill would. Only the
        // CURRENT project gets the accent; others keep the quiet border so
        // the tree still has structure without competing for attention.
        <div
          className="sb-level"
          style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px`, ...(isActive ? { ['--sb-rail' as string]: 'rgb(var(--accent) / .45)' } : {}) }}
        >
          {FEATURES.memoryUi && isActive && <ProjectMemoryButton domain={domain} depth={depth + 1} />}
          <ProjectTabTree
            domain={domain}
            isActiveProject={isActive}
            onSelectProject={onSelect}
            depth={depth + 1}
          />
        </div>
      )}

      {ctxMenu && (
        <ProjectContextMenu
          domain={domain}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          onOpenSettings={() => setSettingsOpen(true)}
          onSelectProject={onSelect}
        />
      )}

      {settingsOpen && (
        <ProjectSettingsOverlay
          domain={domain}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {hasChildren && (!isFolder || childrenExpanded) && (
        <div className="sb-level" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px` }}>
          {children.map((child) => (
            <ProjectGroup
              depth={depth + 1}
              key={child.id}
              domain={child}
              children={allDomains.filter((d) => d.parentId === child.id)}
              activeDomainId={activeDomainId}
              onSelect={onSelect}
              allDomains={allDomains}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * A sidebar click on an agent: put it in Home's dock, beside the map, and leave
 * the project and the tab strip exactly as they are. 359 N1 (founder: "switching
 * in projects to an agent should be the same, workspace view not terminal big
 * view"): from the full tab view too, Home opens first, and Back returns to the
 * tab view. Returns false when this is not Home's click to take (a view or shell
 * tab), and the caller navigates as usual. Re-clicking the tab already in the
 * open dock keeps the pane the user picked, so a split never jumps to its other
 * agent. The full view is the dock header's own button.
 */
export function inspectInHome(tabId: string): boolean {
  const home = useHome.getState()
  const tabs = useTerminalStore.getState().tabs
  const tab = tabs[tabId]
  if (!tab) return false
  // Re-picking the agent already docked keeps the pane the human chose (a split never jumps to its other agent); a
  // component on the stage in front of it closes, and Back puts it back (dockBesideMap; nothing else changes).
  if (home.open && home.terminal && resolveInspectedTab(tabs, home.terminal)?.id === tabId) { dockBesideMap(home.terminal); return true }
  const target = homeTerminalForTab(tab)
  if (!target) return false
  dockBesideMap(target, { undoable: !home.open })
  return true
}

// ── Sidebar tab tree ───────────────────────────────────────────────
// Expand a project in the sidebar to browse its tabs, grouped into collapsible
// sections by each tab's `group`. Clicking a tab selects the project + activates
// that tab. Expand + group-collapse state is localStorage-backed per project.

function loadSidebarExpanded(domainId: string): boolean {
  try {
    return localStorage.getItem(`hw.sidebar.expanded.${domainId}`) === '1'
  } catch {
    return false
  }
}
function saveSidebarExpanded(domainId: string, v: boolean): void {
  try {
    localStorage.setItem(`hw.sidebar.expanded.${domainId}`, v ? '1' : '0')
  } catch {
    /* private mode / quota — fine, just don't persist */
  }
}
// Folder children-collapse state. Defaults to OPEN (true) so existing users
// keep seeing their projects after this ships; only an explicit collapse
// persists a '0'.
function loadCollapsedGroups(domainId: string): Set<string> {
  try {
    const raw = localStorage.getItem(`hw.sidebar.groups.${domainId}`)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}
function saveCollapsedGroups(domainId: string, s: Set<string>): void {
  try {
    localStorage.setItem(`hw.sidebar.groups.${domainId}`, JSON.stringify([...s]))
  } catch {
    /* ignore */
  }
}

// The per-project "Archived (N)" group is collapsed by default — archived tabs
// are out of use by definition, so they must not push live tabs down the tree.
// 674: the "Asleep (N)" row uses the same store under its own key (`asleepOpen`).
function loadArchivedGroupOpen(domainId: string, key: 'archivedOpen' | 'asleepOpen' = 'archivedOpen'): boolean {
  try {
    return localStorage.getItem(`hw.sidebar.${key}.${domainId}`) === '1'
  } catch {
    return false
  }
}

function saveArchivedGroupOpen(domainId: string, v: boolean, key: 'archivedOpen' | 'asleepOpen' = 'archivedOpen'): void {
  try {
    localStorage.setItem(`hw.sidebar.${key}.${domainId}`, v ? '1' : '0')
  } catch {
    /* private mode / quota */
  }
}

// ── Group color overrides (per-project, localStorage) ───────────────────
// Users can pick a color for a group via the context menu. The override is
// stored as { groupName: colorId } in localStorage per domain. When no
// override exists, `groupColorId(name)` provides the deterministic default.

function loadGroupColors(domainId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(`hw.sidebar.groupColors.${domainId}`)
    return raw ? (JSON.parse(raw) as Record<string, string>) : {}
  } catch {
    return {}
  }
}
function saveGroupColors(domainId: string, colors: Record<string, string>): void {
  try {
    localStorage.setItem(`hw.sidebar.groupColors.${domainId}`, JSON.stringify(colors))
  } catch {
    /* ignore */
  }
}

function ProjectMemoryButton({ domain, depth = 1 }: { domain: Domain; depth?: number }) {
  const homeOpen = useHome(s => s.open)
  const selected = useTerminalStore(s => {
    const tab = s.tabs[s.activeTabByDomain[domain.id] ?? '']
    const pane = tab ? leaves(tab.tree).find(p => p.id === tab.activePaneId) : undefined
    return !homeOpen && pane?.paneKind === 'view' && pane.viewKind === 'memory'
  })
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  return <div className="sb-level" data-rail="none" style={{ ['--sb-indent' as string]: `${16 * (depth)}px` }}><button aria-current={selected ? 'page' : undefined} className={`${SIDEBAR_ROW_BASE} sb-row sb-type-action ${selected ? SIDEBAR_ROW_SELECTED : SIDEBAR_ROW_IDLE}`} disabled={opening} onClick={async () => {
    if (opening) return
    setOpening(true); setError('')
    try {
      const existing = findOpenViewTab('memory', domain.id)
      if (existing) await window.workspace.tabs.setActivePane(existing.tabId, existing.paneId)
      const id = existing?.tabId ?? (await window.workspace.tabs.createViewPane({ viewKind: 'memory', domainId: domain.id, title: 'Memory' })).id
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: id } }))
    } catch (e) { setError(String(e)) } finally { setOpening(false) }
  }}><span className={`${ACCENT_SLOT} ${selected ? ACCENT_RAIL : ''}`} /><span className="sb-chev" aria-hidden /><span className="sb-icon"><BookIcon size="sm" /></span><span className="sb-label">Memory</span></button>{error && <p role="alert" className="text-xs">{error}</p>}</div>
}


/** The tab the Daily log shortcut targets: the first tab holding a daily view (same pick as `dailyTab`). 456 s2: one walk
 *  per `tabs` object, shared by every project's tree, instead of one per project per change. */
const dailyByTabs = new WeakMap<object, string | null>()
function shortcutDailyTabId(tabsMap: Record<string, TerminalTab>): string | null {
  const hit = dailyByTabs.get(tabsMap)
  if (hit !== undefined) return hit
  let id: string | null = null
  for (const t of Object.values(tabsMap)) {
    if (leaves(t.tree).some((l) => l.paneKind === 'view' && l.viewKind === 'daily')) {
      id = t.id
      break
    }
  }
  dailyByTabs.set(tabsMap, id)
  return id
}

export function ProjectTabTree({
  domain,
  isActiveProject,
  onSelectProject,
  depth = 1,
}: {
  domain: Domain
  /** hr-live-2 §9: the depth of this tree's top rows (groups, ungrouped tabs); a group's tabs are one deeper. */
  depth?: number
  /** Is this the project on screen? The ONLY project whose last-active tab is
   *  also the globally active one. */
  isActiveProject: boolean
  onSelectProject: (d: Domain) => void
}) {
  // The way out to the Projects section's own menu. Via context, not props:
  // the tree sits three components below the section that owns that menu, and
  // threading a callback through SortedProjectRoots and ProjectGroup — neither
  // of which has anything to do with it — to reach one menu item is a worse
  // trade than a context. Undefined outside the sidebar (tests render this
  // component bare), which simply omits the item.
  const onSortList = useContext(SidebarSortMenuContext)
  const tabIds = useTerminalStore((s) => s.tabsByDomain[domain.id])
  const tabsMap = useTerminalStore((s) => s.tabs)
  // 514: which asleep tabs main moved to the Archived tier (the stamps are not on the rows).
  // T-X9K1PJ (537's typing spike): deferred, so a tier burst re-files the tree at transition priority, in slices that
  // yield to input, instead of one synchronous commit (1,141 rows unmounting held a key echo 50 ms–1.4 s).
  const tierAt = useDeferredValue(useArchiveTierStore((s) => s.tierAt))
  // r3 (Opus S2): the tree acks the stamps it has committed; the store applies main's next slice only then (+ a frame),
  // so a commit never moves more than a slice, however slow this render is on a loaded host.
  useLayoutEffect(() => { useArchiveTierStore.getState().committed(tierAt) }, [tierAt])
  // r4 (Opus S3): while a tree is mounted the store waits for that ack (5 s bound); with none, a 400 ms fallback.
  useEffect(() => useArchiveTierStore.getState().treeMounted(), [])
  const [graphOpenError, setGraphOpenError] = useState<string | null>(null)
  const graphOpening = useRef(false)
  const openGraphRun = async (runId?: string, graphId?: string) => {
    if (graphOpening.current) return
    graphOpening.current = true
    setGraphOpenError(null)
    try {
      const existing = findOpenViewTab('agent-graph', domain.id)
      let targetTab: string
      if (existing) {
        await window.workspace.tabs.updateViewState(existing.tabId, existing.paneId, { runId: runId ?? null, graphId: graphId ?? null, navigationAt: Date.now() })
        await window.workspace.tabs.setActivePane(existing.tabId, existing.paneId)
        targetTab = existing.tabId
      } else {
        targetTab = (await window.workspace.tabs.createViewPane({ viewKind: 'agent-graph', domainId: domain.id,
          cwd: domain.projectPath ?? undefined, title: 'Graphs', initialState: { runId: runId ?? null, graphId: graphId ?? null, navigationAt: Date.now() } })).id
      }
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: targetTab } }))
    } catch (err) { setGraphOpenError(String(err)) }
    finally { graphOpening.current = false }
  }
  const groupPaneStates = useAgentPaneStates()
  // 416: "needs you" on a run row counts tabs with a Needs-you row (the hand set), never a pane state alone.
  const hands = useHandMap()
  // TWO DIFFERENT QUESTIONS, and conflating them was the bug.
  //
  // `lastActiveTabId` is per-project: where you would land if you came back to
  // THIS project. Every project has one, so every expanded project has a row
  // that answers it — a Tier 2 hint.
  //
  // The globally active tab — the pane actually on screen — is that same id
  // but ONLY for the project you are currently in. Deriving selection from the
  // per-project value alone gave every expanded project a fully-selected row,
  // so there were as many "selections" as expanded projects and none of them
  // meant anything.
  const lastActiveTabId = useTerminalStore((s) => s.activeTabByDomain[domain.id])
  // While Home is open no project is on screen; the one thing being looked at
  // is the agent in Home's dock, so it alone takes Tier 1 — in whichever
  // project holds it. Tier 2 goes dark for the duration: "where you'd return
  // in this project" is not a question Home asks, and a wash in every expanded
  // project beside the dock's rail read as several agents selected at once.
  const homeOpen = useHome((s) => s.open)
  const homeTerminal = useHome((s) => s.terminal)
  const inspectedTab = homeOpen ? resolveInspectedTab(tabsMap, homeTerminal) : null
  const activeTabId = homeOpen
    ? inspectedTab?.domainId === domain.id ? inspectedTab.id : null
    : isActiveProject ? lastActiveTabId : null
  const returnHintTabId = homeOpen ? null : lastActiveTabId
  const selectedPaneId = homeOpen ? homeTerminal?.paneId : activeTabId ? tabsMap[activeTabId]?.activePaneId : undefined
  const graphSelection = useGraphSelection(s => activeTabId ? s.panes[`${activeTabId}:${selectedPaneId}`] : undefined)
  // The project's graph hub tab(s): never a row of their own; the Graphs section header stands for them.
  // 456 s2: this project's tabs from its own id list (every tab of a project is in it), not a walk of every tab per project.
  const ownTabs = (tabIds ?? []).map((id) => tabsMap[id]).filter((t): t is TerminalTab => !!t && t.domainId === domain.id)
  const hubTabIds = new Set(ownTabs.filter(t => leaves(t.tree).every(l => l.paneKind === 'view' && l.viewKind === 'agent-graph')).map(t => t.id))
  const setActiveTab = useTerminalStore((s) => s.setActiveTab)
  const setTabGroup = useTerminalStore((s) => s.setTabGroup)
  const removeTab = useTerminalStore((s) => s.removeTab)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsedGroups(domain.id))
  // Groups whose idle members are unfolded (session only; folds again on remount).
  const [openIdle, setOpenIdle] = useState<Set<string>>(new Set())
  const [archivedOpen, setArchivedOpen] = useState(() => loadArchivedGroupOpen(domain.id))
  const toggleArchivedOpen = () =>
    setArchivedOpen((v) => {
      saveArchivedGroupOpen(domain.id, !v)
      return !v
    })
  // 674: the collapsed "Asleep" row (agents asleep a day or more, lib/asleep-age.ts), remembered per project like Archived.
  const [asleepOpen, setAsleepOpen] = useState(() => loadArchivedGroupOpen(domain.id, 'asleepOpen'))
  const toggleAsleepOpen = () =>
    setAsleepOpen((v) => {
      saveArchivedGroupOpen(domain.id, !v, 'asleepOpen')
      return !v
    })
  const neverFoldKey = useNeverFoldKey()
  // 732: panes suspended until shown (no process yet): the same Set while its membership holds (agentPaneStates 456 s2).
  const suspendedIds = useSuspendedSessionIds()
  // 674 r2: bumped when a sleeper crosses its age (a day; a week for a lead), so the groups below re-file it.
  const [ageTick, setAgeTick] = useState(0)
  const mainLeadPick = useArchiveTierStore((s) => s.mainLead)
  // Open only the group holding a Home selection, once per selection.
  const revealRequest = useSidebarReveal((s) => liveRequestFor(s.request, domain.id))
  useEffect(() => {
    const g = revealRequest?.group
    if (!g) return
    setCollapsed((prev) => {
      if (!prev.has(g)) return prev
      const next = new Set(prev)
      next.delete(g)
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest?.seq])
  const [groupColors, setGroupColors] = useState<Record<string, string>>(() => loadGroupColors(domain.id))
  const resolveGroupColor = (g: string) => swatchForColorId(groupColors[g] ?? groupColorId(g))
  const setGroupColor = (g: string, colorId: string | null) => {
    setGroupColors((prev) => {
      const next = { ...prev }
      if (colorId) next[g] = colorId
      else delete next[g]
      saveGroupColors(domain.id, next)
      return next
    })
  }
  // Right-click menus: on a tab row (move/create group, ungroup, close) and on
  // a group header (rename group, dissolve). Group management lives HERE in the
  // sidebar tree too — not only on the tab chips.
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tab: TerminalTab } | null>(null)
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; group: string } | null>(null)
  // Drag-and-drop: which group header (or 'ungrouped') a tab drag is hovering.
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null)

  // Drop a dragged tab (sidebar row OR top-strip chip — same payload) into a
  // group. Cross-project drops move the tab into this project first, then tag
  // it, so dragging an agent from another project straight into a group works.
  const moveTabToGroup = async (tabId: string, group: string | null) => {
    const t = useTerminalStore.getState().tabs[tabId]
    if (!t) return
    if (t.domainId !== domain.id) {
      try {
        await window.workspace.tabs.moveToDomain(tabId, domain.id)
        onSelectProject(domain)
      } catch (err) {
        console.error('[Sidebar] cross-project tab move failed', err)
        return // Don't assign group if move failed
      }
    }
    await setTabGroup(tabId, group)
  }
  const groupDropHandlers = (key: string, group: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (dragOverGroup !== key) setDragOverGroup(key)
    },
    onDragLeave: (e: React.DragEvent) => {
      if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return
      setDragOverGroup((cur) => (cur === key ? null : cur))
    },
    onDrop: (e: React.DragEvent) => {
      const tabId = e.dataTransfer.getData('application/x-hormesis-tab')
      setDragOverGroup(null)
      if (!tabId) return
      e.preventDefault()
      e.stopPropagation()
      void moveTabToGroup(tabId, group)
    },
  })
  const dropHighlight = (key: string) =>
    dragOverGroup === key ? ' ring-1 ring-[rgb(var(--accent))]/60 bg-[rgb(var(--accent))]/10 rounded' : ''

  // The Daily log is a global surface with its own sidebar shortcut, so the
  // tab that shortcut targets (the first daily tab — same pick as `dailyTab`)
  // is hidden from the project tree. Any OTHER daily tab (e.g. one an agent
  // opened in a second tab) stays listed so it remains reachable.
  const shortcutDailyId = shortcutDailyTabId(tabsMap)
  // 456 s3 (c): this project's rows as the SAME array while none of its tabs changed (unchanged tabs keep their objects),
  // so another project's tab change does not regroup this one: the memo below reads every row's tree, per project.
  const listedRef = useRef<TerminalTab[]>([])
  const listedNow = (tabIds ?? []).map((id) => tabsMap[id])
  const listed = listedRef.current.length === listedNow.length && listedRef.current.every((t, i) => t === listedNow[i]) ? listedRef.current : (listedRef.current = listedNow)
  const groups = useMemo(() => {
    const tabs = listed
      .filter(Boolean)
      .filter((t) => t.id !== shortcutDailyId)
      // Daily (and any other right-dock view, e.g. Preview) lives ONLY in the
      // right-side panel — never in the project tree, neither pinned nor listed.
      // Tasks is a main-region view and stays. Belt-and-suspenders: drop
      // region:'right' tabs and any sole-leaf Daily view regardless of region.
      .filter((t) => {
        if (t.region === 'right') return false
        const lv = leaves(t.tree)
        return !(lv.length === 1 && lv[0].paneKind === 'view' && (lv[0].viewKind === 'daily' || lv[0].viewKind === 'memory' || lv[0].viewKind === 'agent-graph'))
      }) as TerminalTab[]
    const named = new Map<string, TerminalTab[]>()
    const ungrouped: TerminalTab[] = []
    // Archived tabs collect in the "Archived (N)" group at the bottom: 319, the
    // Archived TIER (a day asleep, nothing open) and archived shells; an asleep
    // agent stays in its group with the moon (lib/pane-archive inArchivedSection).
    // Two exceptions stay in place: graph-run workers (their run's structure
    // is the point of that tree) and the tab on screen — a row must not jump
    // into a collapsed group out from under the human who just archived it.
    const archived: TerminalTab[] = []
    // 674 (PM ruling 2): agents asleep a day or more, nothing waiting on them, collect in ONE collapsed "Asleep (N)" row per
    // project; a real lead only when no agent of the project is live (lib/asleep-age.ts inAsleepRow, the rule Home's ☾
    // chip follows). Past the archive setting (7 days) main's tier files them under Archived instead, as before.
    const asleepLong: TerminalTab[] = []
    const now = Date.now(), neverFold = new Set(neverFoldKey ? neverFoldKey.split('\n') : [])
    // r2 (review): an Antigravity agent is a live agent too.
    const projectLive = tabs.some((t) => leaves(t.tree).some((l) => (l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity') && !l.archived))
    // Retired tabs (auto-retire) stay under their group as its collapsed
    // "Retired · N" row: the group keeps saying who worked in it. A group with
    // only retired members still renders (an empty live list, the row below).
    const retired = new Map<string, TerminalTab[]>()
    // Sole-leaf app views (Tasks) pin to the TOP of the project tree, set apart
    // from the terminal/agent tabs. Grouped view tabs stay in their group.
    const pinnedViews: TerminalTab[] = []
    for (const t of tabs) {
      const archive = tabArchiveState(t.tree)
      if (!t.graphRun && t.id !== activeTabId && archive.fullyArchived && (isRetiredTab(t) || inArchivedSection(archive, tierAt))) {
        const rg = t.group?.trim()
        if (rg && isRetiredTab(t)) {
          let arr = retired.get(rg)
          if (!arr) { arr = []; retired.set(rg, arr) }
          arr.push(t)
          if (!named.has(rg)) named.set(rg, [])
          continue
        }
        archived.push(t)
        continue
      }
      // 732: a tab whose agents are each archived or suspended until shown (no process) is aged by the same rule; before, a
      // suspended pane stayed in its group for good (1 Dec: 67 of BirdBite's 140 group rows, 57 idle over a week). r3 (review
      // r2): every tab reads its whole tree, so a running Antigravity pane keeps an archived Claude sibling's tab in place.
      if (!t.graphRun && t.id !== activeTabId && inAsleepRow(t, noProcessAgentLeaves(t.tree, suspendedIds), { now, neverFold, mainLeadPick, projectLive, suspended: suspendedIds })) {
        asleepLong.push(t)
        continue
      }
      const g = t.graphRun ? `graph:${t.graphRun.id}` : t.group?.trim()
      if (g) {
        let arr = named.get(g)
        if (!arr) {
          arr = []
          named.set(g, arr)
        }
        arr.push(t)
      } else {
        const lv = leaves(t.tree)
        if (lv.length === 1 && lv[0].paneKind === 'view') pinnedViews.push(t)
        else ungrouped.push(t)
      }
    }
    const sortedNames = [...named.keys()].sort((a, b) => a.localeCompare(b))
    // r2 (review): the next moment a sleeper here crosses its age; the timer below re-files it then.
    const nextFoldAt = nextAgeChange(tabs.flatMap((t) => leaves(t.tree).map((l) => asleepAt(l, t, suspendedIds))), now)
    return { named, sortedNames, ungrouped, pinnedViews, archived, retired, asleepLong, nextFoldAt }
  }, [listed, shortcutDailyId, domain.projectPath, activeTabId, tierAt, neverFoldKey, mainLeadPick, ageTick, suspendedIds])
  useEffect(() => {
    if (groups.nextFoldAt == null) return
    const t = setTimeout(() => setAgeTick((v) => v + 1), Math.min(2 ** 31 - 1, Math.max(0, groups.nextFoldAt - Date.now()) + 50))
    return () => clearTimeout(t)
  }, [groups.nextFoldAt])

  // A Home selection that lands on an archived tab opens the Archived group,
  // the same way it opens a collapsed named group. Not persisted: it is a
  // reveal, not the human's choice.
  useEffect(() => {
    const id = revealRequest?.tabId
    if (id && groups.archived.some((t) => t.id === id)) setArchivedOpen(true)
    if (id && groups.asleepLong.some((t) => t.id === id)) setAsleepOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest?.seq])

  const accordionOn = useSidebarAccordion((s) => s.on)
  const toggleGroup = (g: string) =>
    setCollapsed((prev) => {
      let next = new Set(prev)
      if (next.has(g)) next = accordionOn ? accordionGroups(prev, groups.sortedNames, g) : (next.delete(g), next)
      else next.add(g)
      saveCollapsedGroups(domain.id, next)
      return next
    })

  const selectTab = (tabId: string) => {
    if (inspectInHome(tabId)) return
    onSelectProject(domain)
    void setActiveTab(domain.id, tabId)
  }
  // 456 s2: one handler pair per tab, kept across renders, so a memoized SidebarTabRow whose tab did not change skips
  // rendering on another tab's change. They call this render's selectTab through a ref (never a stale project), and the
  // menu opens on the store's current row for the tab.
  const latestSelect = useRef(selectTab)
  latestSelect.current = selectTab
  const rowHandlers = useRef(new Map<string, { onClick: () => void; onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => void }>())
  const handlersFor = (tabId: string) => {
    let h = rowHandlers.current.get(tabId)
    if (!h) {
      h = {
        onClick: () => latestSelect.current(tabId),
        onContextMenu: (e) => {
          e.preventDefault()
          e.stopPropagation()
          const tab = useTerminalStore.getState().tabs[tabId]
          if (tab) setTabMenu({ x: e.clientX, y: e.clientY, tab })
        },
      }
      rowHandlers.current.set(tabId, h)
    }
    return h
  }

  const hasNamed = groups.sortedNames.length > 0

  return (
    <div className="sb-level py-0.5" data-rail="none" style={{ ['--sb-indent' as string]: `${16 * (depth)}px` }}>
      {/* Pinned app views (Tasks) — first, and set apart from the rest. */}
      {groups.pinnedViews.length > 0 && (
        <div className="mb-1 pb-1 border-b border-[rgb(var(--border))]/50">
          {groups.pinnedViews.map((t) => (
            <SidebarTabRow
              key={t.id}
              tab={t}
              active={t.id === activeTabId}
              lastActiveHere={t.id === returnHintTabId}
              {...handlersFor(t.id)}
            />
          ))}
        </div>
      )}
      {groups.sortedNames.filter(g => !(FEATURES.agentGraphs && domain.projectPath && groups.named.get(g)?.some(t => t.graphRun))).map((g) => {
        const isCollapsed = collapsed.has(g)
        const tabs = groups.named.get(g) ?? []
        const graphRun = tabs.find(t => t.graphRun)?.graphRun
        const waitingCount = graphRun ? tabs.filter(t => leaves(t.tree).some(l => paneHasRow(hands, l.id))).length : 0
        const label = graphRun ? `${graphRun.name} · ${graphRun.id.slice(-4)}` : g
        const isActiveGroup = activeTabId != null && tabs.some((t) => t.id === activeTabId)
        return (
          <div key={g}>
            {graphRun && <button aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} agents for ${graphRun.name}`} onClick={() => toggleGroup(g)} className="float-left px-1 py-1.5 text-xs">{isCollapsed ? '▸' : '▾'}</button>}
            <button
              onClick={() => graphRun ? void openGraphRun(graphRun.id) : toggleGroup(g)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!graphRun) setGroupMenu({ x: e.clientX, y: e.clientY, group: g })
              }}
              {...(graphRun ? {} : groupDropHandlers(g, g))}
              aria-expanded={graphRun ? undefined : !isCollapsed}
              title={graphRun ? `Graph run ${graphRun.id}` : g}
              // gap-1 (not the tab rows' gap-1.5): with a 12px caret and a
              // 14px folder in front of it, the wider gap pushed the group's
              // own name 3px RIGHT of the tabs it names. Same origin now.
              className={`sb-row ${graphRun ? 'w-[calc(100%_-_20px)]' : 'w-full'} rounded-md text-sm transition-colors ${
                // Groups are organisational, never "selected" — a third fill
                // here competed with the project scope and the active tab.
                // Containing the active tab is shown with weight alone.
                isActiveGroup
                  ? 'text-[rgb(var(--fg))] font-medium'
                  : 'text-[rgb(var(--fg))]/80 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/70'
              }${dropHighlight(g)}`}
            >
              {graphRun ? <span className="sb-chev" aria-hidden /> : <span className={`sb-chev ${CARET_SLOT} flex items-center justify-center`}>
                <ChevronRightIcon
                  size="xs"
                  className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${!isCollapsed ? 'rotate-90' : ''}`}
                />
              </span>}
              {/* Preset groups wear their stroke glyph (crown for Lead, flask
                  for Testing…) so the tree's structure reads at a glance;
                  custom groups keep the folder. BOTH take the group's colour
                  tint — colour keeps encoding identity, the glyph encodes the
                  category — and share the 14px slot, so the group name starts
                  exactly where its tab labels do. */}
              <span className="sb-icon" style={graphRun ? undefined : { color: resolveGroupColor(g), opacity: isActiveGroup ? 1 : 0.9 }}>
                {/* The group's own glyph (crown, flask…; layers for custom names), in the group's colour: one helper shared with the map (152 §3). */}
                {graphRun ? <AgentGraphIcon size="sm" className="text-[rgb(var(--accent))]" /> : (
                  <GroupIcon name={g} size="xs" className="sidebar-group-glyph" />
                )}
              </span>
              <span className="sb-label sb-type-group truncate min-w-0 text-left">{label}</span>
              {/* Icon counts + dependency badges (§3.7, §18.4); a graph run's row
                  keeps its plain member count. */}
              <span className="sb-trail">{graphRun ? <>
                {waitingCount > 0 && <span className="sb-type-count text-amber-500 whitespace-nowrap">{waitingCount} needs you</span>}
                <span className="sb-type-count flex-shrink-0 min-w-[18px] h-4 px-1 flex items-center justify-center rounded-full bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg-faint))]">{tabs.length}</span>
              </> : <SidebarGroupStatus projectKey={domain.id} group={g} label={label} sessionIds={tabs.flatMap(t => leaves(t.tree).filter(l => (l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity') && !l.archived).map(l => l.sessionId))} />}</span>
            </button>
            {!isCollapsed && tabs.length > 0 && (
              <div
                className="sb-level py-0.5"
                style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px`, ['--sb-rail' as string]: `${resolveGroupColor(g)}99` }}
                {...(graphRun ? {} : groupDropHandlers(g, g))}
              >
                <GroupTabRows tabs={tabs} states={groupPaneStates} activeTabId={activeTabId} returnHintTabId={returnHintTabId} open={openIdle.has(g)} onUnfold={() => setOpenIdle(prev => new Set(prev).add(g))}>
                  {(roll, unfold) => <WindowedRows rows={roll.shown} keyOf={tabKey} pin={(t) => t.id === activeTabId || t.id === returnHintTabId} render={(t) => (
                    <SidebarTabRow
                      key={t.id}
                      tab={t}
                      active={t.id === activeTabId}
                      lastActiveHere={t.id === returnHintTabId}
                      {...handlersFor(t.id)}
                      trailing={t.id === roll.foldedOn && roll.hidden > 0 ? (
                        <span role="button" tabIndex={0} className="sidebar-idle-more" title={`${roll.hidden} more idle · click to show`} aria-label={`${roll.hidden} more idle agents, show them`}
                          onClick={(e) => { e.stopPropagation(); unfold() }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); unfold() } }}>
                          <HomeIcon id="idle" size={12} /><span>+{roll.hidden}</span>
                        </span>
                      ) : undefined}
                    />
                  )} />}
                </GroupTabRows>
              </div>
            )}
            {!isCollapsed && !graphRun && (groups.retired.get(g)?.length ?? 0) > 0 && (
              <div className="sb-level py-0.5" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px`, ['--sb-rail' as string]: `${resolveGroupColor(g)}99` }}>
                <RetiredRow tabs={groups.retired.get(g)!} depth={depth + 1} onOpen={selectTab}
                  renderTab={(t, trailing) => (
                    <SidebarTabRow key={t.id} tab={t} active={t.id === activeTabId} lastActiveHere={t.id === returnHintTabId} trailing={trailing}
                      {...handlersFor(t.id)} />
                  )} />
              </div>
            )}
          </div>
        )
      })}
      {(groups.ungrouped.length > 0 || hasNamed) && (
        // Loose (ungrouped) tabs — NOT a labeled section. Ungrouped is the
        // absence of a group, not a peer of the named groups, so it gets no
        // "UNGROUPED" header (which read as a third group). The tabs sit at
        // the base indent with no colored group rail, so they're already
        // visually distinct from grouped tabs. Still a drop target: dragging
        // a tab here removes it from its group (dropHighlight shows the
        // affordance on drag-over); a small top gap separates it from the
        // groups above.
        <div
          className={`${hasNamed ? 'mt-1 rounded' : ''}${dropHighlight('__ungrouped__')}`}
          {...groupDropHandlers('__ungrouped__', null)}
        >
          <WindowedRows rows={groups.ungrouped} keyOf={tabKey} pin={(t) => t.id === activeTabId || t.id === returnHintTabId} render={(t) => (
            <SidebarTabRow
              key={t.id}
              tab={t}
              active={t.id === activeTabId}
              lastActiveHere={t.id === returnHintTabId}
              {...handlersFor(t.id)}
            />
          )} />
        </div>
      )}

      {/* Graphs: one category AFTER the agents, so a project's workflows never
          push its groups below the fold. Collapsed until opened. Archived
          stays last. */}
      {graphOpenError && <p role="alert" className="text-xs text-red-500">Could not open graph: {graphOpenError}</p>}
      {FEATURES.agentGraphs && domain.projectPath && <ProjectGraphTree depth={depth} hubSelected={isActiveProject && !!activeTabId && hubTabIds.has(activeTabId) && !graphSelection?.graphId && !graphSelection?.runId} openHub={() => void openGraphRun()} domainId={domain.id} selection={graphSelection} root={domain.projectPath} tabs={ownTabs.filter(t => !!t.graphRun)} activeTabId={activeTabId}
        open={(runId, graphId) => void openGraphRun(runId, graphId)} renderTab={t => <SidebarTabRow key={t.id} tab={t} active={t.id === activeTabId} lastActiveHere={t.id === returnHintTabId}
          {...handlersFor(t.id)} />} />}
      {groups.asleepLong.length > 0 && (
        // 674: agents asleep a day or more, folded into one row like Archived (same header shape, no drop target: asleep
        // is a state). Opening a row wakes its agent, as anywhere.
        <div className="mt-1" data-asleep-row>
          <button
            onClick={toggleAsleepOpen}
            aria-expanded={asleepOpen}
            title="Asleep a day or more with nothing waiting on them. Saved, not running. Click one to wake it"
            className="sb-row rounded-md text-sm transition-colors text-[rgb(var(--fg))]/70 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/70"
          >
            <span className={`sb-chev ${CARET_SLOT} flex items-center justify-center`}>
              <ChevronRightIcon
                size="xs"
                className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${asleepOpen ? 'rotate-90' : ''}`}
              />
            </span>
            <span className="sb-icon text-[rgb(var(--fg-faint))]">
              <HomeIcon id="asleep" size={12} />
            </span>
            <span className="sb-label sb-type-group truncate text-left">Asleep</span>
            <span className="sb-trail sb-type-count text-[rgb(var(--fg-faint))]">
              {groups.asleepLong.length}
            </span>
          </button>
          {asleepOpen && (
            <div className="sb-level py-0.5" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px` }}>
              <WindowedRows rows={groups.asleepLong} keyOf={tabKey} pin={(t) => t.id === activeTabId || t.id === returnHintTabId} render={(t) => (
                <SidebarTabRow
                  key={t.id}
                  tab={t}
                  active={t.id === activeTabId}
                  lastActiveHere={t.id === returnHintTabId}
                  {...handlersFor(t.id)}
                />
              )} />
            </div>
          )}
        </div>
      )}
      {groups.archived.length > 0 && (
        // Archived tabs: out of use, holding no process. Grouped at the bottom
        // and collapsed by default so they stay reachable (opening one resumes
        // it) without crowding the live tabs. Same header shape as a named
        // group, minus the drop target — "archived" is a state, not a place a
        // tab can be dragged into.
        <div className="mt-1">
          <button
            onClick={toggleArchivedOpen}
            aria-expanded={archivedOpen}
            title="Archived: agents asleep past the archive setting with nothing open, and archived shells. Saved, not running. Click one to resume it"
            className="sb-row rounded-md text-sm transition-colors text-[rgb(var(--fg))]/70 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/70"
          >
            <span className={`sb-chev ${CARET_SLOT} flex items-center justify-center`}>
              <ChevronRightIcon
                size="xs"
                className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${archivedOpen ? 'rotate-90' : ''}`}
              />
            </span>
            <span className="sb-icon">
              <ArchiveIcon size="sm" className="text-[rgb(var(--fg-faint))]" />
            </span>
            <span className="sb-label sb-type-group truncate text-left">Archived</span>
            <span className="sb-trail sb-type-count text-[rgb(var(--fg-faint))]">
              {groups.archived.length}
            </span>
          </button>
          {archivedOpen && (
            <div className="sb-level py-0.5" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px` }}>
              <WindowedRows rows={groups.archived} keyOf={tabKey} pin={(t) => t.id === activeTabId || t.id === returnHintTabId} render={(t) => (
                <SidebarTabRow
                  key={t.id}
                  tab={t}
                  active={t.id === activeTabId}
                  lastActiveHere={t.id === returnHintTabId}
                  {...handlersFor(t.id)}
                />
              )} />
            </div>
          )}
        </div>
      )}

      {tabMenu && (
        <SidebarTabMenu
          x={tabMenu.x}
          y={tabMenu.y}
          tab={tabMenu.tab}
          groupNames={groups.sortedNames.filter(g => !groups.named.get(g)?.some(t => t.graphRun))}
          onSetGroup={(g) => void setTabGroup(tabMenu.tab.id, g)}
          onCloseTab={() => void removeTab(tabMenu.tab.id)}
          onSortList={
            onSortList ? () => onSortList({ x: tabMenu.x, y: tabMenu.y }) : undefined
          }
          onArchiveIdle={() => openArchivePreview(domain.id)}
          onClose={() => setTabMenu(null)}
        />
      )}
      {groupMenu && (
        <GroupContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          group={groupMenu.group}
          currentColorId={groupColors[groupMenu.group] ?? groupColorId(groupMenu.group)}
          onRename={(next) => {
            for (const t of groups.named.get(groupMenu.group) ?? []) void setTabGroup(t.id, next)
          }}
          onDissolve={() => {
            for (const t of groups.named.get(groupMenu.group) ?? []) void setTabGroup(t.id, null)
          }}
          onSetColor={(colorId) => setGroupColor(groupMenu.group, colorId)}
          onClose={() => setGroupMenu(null)}
        />
      )}
    </div>
  )
}

const tabKey = (t: TerminalTab) => t.id

/** Exported for the row-alignment test — every leading decoration must occupy
 *  a reserved slot so the label's x never depends on row state. */
/** A group's tab rows with the idle fold held still under the pointer (§13). */
function GroupTabRows({ tabs, states, activeTabId, returnHintTabId, open, onUnfold, children }: {
  tabs: TerminalTab[]; states: Record<string, AgentPaneState>; activeTabId: string | null | undefined; returnHintTabId: string | null | undefined; open: boolean; onUnfold: () => void
  children: (fold: IdleFold, unfold: () => void) => React.ReactNode
}) {
  const { fold, handlers } = useIdleFold(tabs, states, { activeTabId, returnHintTabId, open })
  return <div {...handlers} data-idle-fold={fold.hidden > 0 ? fold.hidden : undefined}>{children(fold, onUnfold)}</div>
}

/** 456 s2: memoized. A tab change re-rendered every row of every expanded project (the renderer's longest task per
 *  `tab:changed` at 2,000 tabs); an unchanged tab keeps its object, so its row now renders only for its own state. */
export const SidebarTabRow = memo(function SidebarTabRow({
  tab,
  active,
  lastActiveHere = false,
  onClick,
  onContextMenu,
  trailing,
}: {
  tab: TerminalTab
  /** TIER 1 — the globally active tab: the pane on screen right now. Exactly
   *  one row in the whole sidebar may have this. */
  active: boolean
  /** TIER 2 — this project's last-active tab (domains.lastActiveTabId): where
   *  you would land if you came back to this project. One per project, so
   *  several are on screen at once. Ignored when `active` is set — the same row
   *  cannot be both, and Tier 1 wins. */
  lastActiveHere?: boolean
  onClick: () => void
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void
  /** Trailing control in the count column (the idle `○ +N` fold). */
  trailing?: React.ReactNode
}) {
  // Sole-leaf app views (Tasks) read distinctly from terminal tabs.
  const lv = leaves(tab.tree)
  const project = useDomainStore(s => s.domains.find(d => d.id === tab.domainId))
  const label = sidebarTabLabel(tab, { projectPath: project?.projectPath, projectName: project?.name })
  // N3 (359): a role lead's row is already named by its identity; its title (the last task) goes to the hover.
  const roleTitle = leadRoleTitle(tab)
  const shownName = roleTitle?.label ?? tab.title
  const hoverName = roleTitle ? (roleTitle.task ? `${roleTitle.label}\n${lastTaskHover(roleTitle.task)}` : roleTitle.label) : tab.title
  const isView = lv.length === 1 && lv[0]?.paneKind === 'view'
  const provider = providerOfTab(tab)
  const archive = tabArchiveState(tab.tree)
  // 270: an archived AGENT row is asleep: the moon, and a click wakes it (no separate Wake control).
  const asleep = asleepAgentLeaves(archive)
  // Archived leaves name DEAD PTYs; asking live state about them answers
  // 'gone' — the red "not running" dot. Leave them out, so a mixed tab shows
  // its live agents' state and a fully archived one shows the archive glyph.
  const agentSessionIds = lv
    .filter((l) => (l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity') && !l.archived)
    .map((l) => l.sessionId)
  // 261: an agent working in a linked worktree shows ITS branch (the project row shows the main checkout's).
  const agentCwd = lv.find((l) => (l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity') && !l.archived)?.cwd
  const paneStates = useAgentPaneStates()
  // 270 r2: a tab whose live agents are all suspended until shown is asleep too (no process yet); opening it starts them.
  const suspendedIds = useSuspendedSessionIds()
  const suspended = agentSessionIds.length > 0 && agentSessionIds.every((id) => suspendedIds.has(id))
  const asleepRow = asleep.length > 0 || suspended
  // 416 r3: a row that is only suspended and has an open item he can answer is not dimmed, and says so on hover.
  const needsOverSleep = asleepRowNeedsYou(useHandMap(), asleep.length > 0, lv.map((l) => l.id)) && suspended
  // A tab with several agents shows the one most worth acting on (blocked wins).
  // r3 (Uma, VERDICT-r2): a suspended sibling has no process, so its stale state never outranks a running agent's.
  const runningIds = agentSessionIds.filter((id) => !suspendedIds.has(id))
  const agentState = agentSessionIds.length
    ? mostSalientState(runningIds.length ? runningIds : agentSessionIds, paneStates)
    : null
  // Interrupted (D38) is an overlay on the state, not a state: the restart cut
  // the agent's turn off and nothing has continued it. Trailing badge.
  const interruptedIds = useInterruptedPaneIds()
  const interrupted = interruptedIds.size > 0 && lv.some((l) => interruptedIds.has(l.id))
  // Tier 1 subsumes Tier 2: the tab on screen is also its project's last-active
  // one, and stacking both fills would just be Tier 1 with extra steps.
  const returnHint = lastActiveHere && !active
  return (
    <button
      onClick={asleep.length ? () => { onClick(); wakeAsleepTab(tab.id, asleep, shownName || 'this agent') } : onClick}
      onContextMenu={onContextMenu}
      title={
        archive.fullyArchived
          ? archivedRowTitle(hoverName, archive)
          : needsOverSleep
            ? `${hoverName} — ${NEEDS_YOU_ASLEEP_HOVER}`
            : suspended
            ? `${hoverName} — asleep. Its conversation is saved. Click to wake.`
            : hoverName
      }
      data-tab-row={tab.id}
      data-archived={archive.fullyArchived || undefined}
      data-asleep={asleepRow || undefined}
      draggable
      onDragStart={(e) => {
        // Same payload the top-strip chips use, so every existing drop target
        // (project rows, group headers) accepts sidebar rows too.
        e.dataTransfer.setData('application/x-hormesis-tab', tab.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      data-active={active || undefined}
      className={`group sb-row git-chip-host sb-type-agent ${SIDEBAR_ROW_BASE}${(archive.fullyArchived || suspended) && !active && !needsOverSleep ? ' sidebar-row-archived' : ''} ${
        active
          ? // TIER 1 — THE selection. Shared with the Recent list: the same tab
            // appearing in both is one thing shown twice, so both rows get the
            // identical treatment. See SIDEBAR_ROW_SELECTED.
            SIDEBAR_ROW_SELECTED
          : returnHint
            ? // TIER 2 — a project's last-active tab, fill only. Giving these
              // Tier 1's treatment is what put a fully-selected row in every
              // expanded project: as many "selections" as projects.
              SIDEBAR_ROW_RETURN_HINT
            : // Shared with the Recent list — same object, same treatment.
              SIDEBAR_ROW_IDLE
      }`}
    >
      {/* Selection is carried by TWO cues: heavier full-strength text, and
          THIS — the full-height accent rail. No fill: the rail is positionally
          consistent (one narrow column to scan, not every row's background to
          compare), and leaving the fill channel to Tier 2 is what lets the two
          cues stop competing — bar means "you are here", wash means "you'd
          return here". The SLOT is present on every row either way, so a
          label's x never depends on state. */}
      <span
        aria-hidden
        className={`${ACCENT_SLOT} rounded-full ${active ? ACCENT_RAIL : ''}`}
      />
      {/* §9 grid: the chevron slot is reserved on leaf rows too, so a tab's label starts where its group's does. */}
      <span className="sb-chev" aria-hidden />
      <span className="sb-icon">
      {/* For an AGENT tab the dot carries state, not decoration: an unvisited
          pane paints nothing, so without this the sidebar offered no evidence
          the agent was alive — which is how "all 35 agents look dead" happened.
          Non-agent tabs keep the colour dot. Both use the same reserved slot,
          so no label moves. */}
      {isView && lv[0].viewKind === 'agent-graph' ? (
        <AgentGraphIcon size="sm" className="text-[rgb(var(--accent))] flex-shrink-0" aria-label="Agent graph" />
      ) : asleepRow ? (
        // ASLEEP wins over any live-state reading: a saved conversation is not
        // dead, and must never wear the red 'gone' ring. Same slot, so the
        // label does not move. 416 r3: except an open item he can answer on a
        // row that is only suspended (never an archived one): needs-you.
        <SidebarAsleepRowGlyph archived={asleep.length > 0} state={agentState ?? 'idle'} slotClassName={DOT_SLOT} title={shownName} paneIds={lv.map((l) => l.id)} />
      ) : archive.fullyArchived ? (
        // Archived shells: the archive box, same slot.
        <span className={`${DOT_SLOT} flex items-center justify-center`} data-archived-glyph>
          <ArchiveIcon size="xs" className="sidebar-archive-glyph flex-shrink-0" label="Archived" />
        </span>
      ) : agentState ? (
        <SidebarStateGlyph state={agentState} slotClassName={DOT_SLOT} title={shownName} paneIds={lv.map((l) => l.id)} />
      ) : isView ? (
        // §9 addendum: a state dot means an agent; a view row has no state. §15 addendum: built-in views wear their own
        // glyph in the icon slot (Issues ⚠-circle, Memory book), like the Memory row and the graph hub.
        <span className={`${DOT_SLOT} flex items-center justify-center`} data-view-glyph={lv[0].viewKind}>
          {lv[0].viewKind === 'issues' ? <IssuesIcon size="sm" className="flex-shrink-0 text-[rgb(var(--fg-muted))]" /> : lv[0].viewKind === 'memory' ? <BookIcon size="sm" className="flex-shrink-0 text-[rgb(var(--fg-muted))]" /> : null}
        </span>
      ) : (
        // A terminal is not an agent either: its kind glyph, in the tab's colour when it has one.
        <span className={DOT_SLOT} data-terminal-glyph><ShellIcon size="xs" className="flex-shrink-0" style={{ color: tab.colorId ? swatchForColorId(tab.colorId) : 'rgb(var(--fg-faint))', opacity: active ? 1 : 0.85 }} /></span>
      )}
      </span>
      <span className={`sb-label truncate text-left${isView && !active ? ' text-[rgb(var(--fg))]' : ''}`}>
        {/* §9: named for what it is — agent name / user title / running command / `Terminal · folder` — never the prompt or the project again. */}
        {provider && <ProviderMark provider={provider} className="pm-gap" />}
        {label}
      </span>
      <span className="sb-trail">
      {agentCwd && agentCwd !== project?.projectPath && <GitChip path={agentCwd} variant="agent" worktreeOnly />}
      {trailing}
      {/* Hand / hourglass badges (§3.8): trailing, same column as counts. */}
      <SidebarPaneBadges paneIds={lv.map((l) => l.id)} name={shownName || 'untitled'} />
      {/* WS-027: messages waiting behind a human draft in this tab's panes. */}
      {/* 287 r2 (F1): a held click says why on the badge and takes the keyboard to the held pane (its tab shown first). */}
      <InboxChip sessionIds={lv.map((l) => l.sessionId).filter(Boolean)} variant="badge"
        paneIds={Object.fromEntries(lv.filter((l) => l.sessionId).map((l) => [l.sessionId, l.id]))} onReveal={onClick} />
      {interrupted && (
        // TRAILING, like keep-alive: the label origin never moves.
        <InterruptedIcon
          size="xs"
          className="sidebar-interrupted-glyph"
          data-interrupted
          label="Interrupted by the restart — Continue from the status bar"
        />
      )}
      {archive.keepAlive && (
        // TRAILING, so it never shifts the label origin.
        <KeepAliveIcon
          size="xs"
          className="sidebar-keep-alive"
          data-keep-alive
          label={`Kept alive: ${archive.keepAlive.reason}`}
        />
      )}
      </span>
    </button>
  )
})

// HealthDot intentionally removed — pressure/health are not yet computed
// from real signals, so we don't display indicators that would mislead.
