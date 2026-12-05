import { useEffect } from 'react'
import { create } from 'zustand'
import { leaves, isAgentKind } from '../utils/splitTree'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { pushViewUndo } from './view-undo'
import { useComponentStage } from '../components/surfaces/component-stage-store'

/** The agent Home is inspecting in its dock. `paneId` is the identity (it
 *  survives restarts and moves between tabs); `tabId` is where it lived when
 *  it was picked and may go stale — resolve through `resolveInspectedTab`. */
export type HomeTerminal = { tabId: string; paneId: string; title: string }

export const useHome = create<{ open: boolean; bootDefault: boolean; terminal?: HomeTerminal; inspectionRequest: number; inspect: (terminal?: HomeTerminal, reveal?: boolean) => void; show: () => void; hide: () => void }>(set => ({
  // The app starts on Home. Boot restores projects and tabs behind it without
  // leaving it; the first real navigation (a project, a tab, a toast) hides it.
  open: true,
  // Home is only the startup default, not a place the user chose. Agent
  // navigation may leave it; any explicit show() or leaving Home ends this.
  bootDefault: true,
  inspectionRequest: 0,
  // Re-inspecting what is already inspected must not produce a new state
  // object: the map, the sidebar and the dock all subscribe, and a fresh object
  // for the same pane would re-run their sync effects in a loop.
  // Notification clicks explicitly request a map reveal, including a second
  // toast for an agent whose dock stayed open while the user viewed a run.
  inspect: (terminal, reveal) => set(s => reveal ? { terminal, inspectionRequest: s.inspectionRequest + 1 } : sameTerminal(s.terminal, terminal) ? s : { terminal }),
  show: () => set({ open: true, bootDefault: false }),
  hide: () => set({ open: false, bootDefault: false }),
}))

function sameTerminal(a?: HomeTerminal, b?: HomeTerminal): boolean {
  if (!a || !b) return a === b
  return a.paneId === b.paneId && a.tabId === b.tabId && a.title === b.title
}

/** Home's overview routes Add a project (and Start an agent without a project) to the
 *  sidebar's existing Add project menu: pick a folder, scan, or New agent in folder. */
export const HOME_ADD_PROJECT_EVENT = 'workspace-home-add-project'
export const requestAddProject = () => { window.dispatchEvent(new CustomEvent(HOME_ADD_PROJECT_EVENT)) }

/** Home is a global surface, not a tab owned by a project. */
export async function openHome(): Promise<void> { useHome.getState().show() }

/** The tab that holds the inspected pane NOW, found by paneId. Falls back to
 *  nothing — a tab id whose tree no longer holds the pane is not a selection. */
export function resolveInspectedTab(tabs: Record<string, TerminalTab>, terminal?: HomeTerminal): TerminalTab | null {
  if (!terminal) return null
  const recorded = tabs[terminal.tabId]
  if (recorded && leaves(recorded.tree).some(l => l.id === terminal.paneId)) return recorded
  return Object.values(tabs).find(t => leaves(t.tree).some(l => l.id === terminal.paneId)) ?? null
}

/** What a sidebar click should put in Home's dock, or null when the tab is not
 *  an agent tab (views and shells keep ordinary navigation). In a split, the
 *  tab's own active pane wins when it is an agent; otherwise its first agent. */
export function homeTerminalForTab(tab: TerminalTab): HomeTerminal | null {
  const agents = leaves(tab.tree).filter(l => isAgentKind(l.paneKind))
  const pane = agents.find(l => l.id === tab.activePaneId) ?? agents[0]
  if (!pane) return null
  return { tabId: tab.id, paneId: pane.id, title: pane.userTitle || tab.title || pane.title || 'Agent' }
}

/**
 * 359 N1: open an agent beside the map: Home (shown first when it is not), the agent in its dock on the right. The
 * project, its active tab and the visit stack stay as they are, so Recent and the boot revival order hear nothing; the
 * map's camera stays where the human left it (the map only selects the card). `reveal` asks the map and the sidebar to
 * show the selection again even when the same agent is already docked. `undoable` lets Back put the view from before
 * back (lib/view-undo). The full terminal view is one explicit step away: the dock header's "full view" button.
 * A component open on the map's stage (a modal over the map and the dock) closes so the agent can be reached, and Back
 * always puts it back, whoever docked.
 */
export function dockBesideMap(terminal: HomeTerminal, opts: { reveal?: boolean; undoable?: boolean } = {}): void {
  const home = useHome.getState()
  const before = { open: home.open, terminal: home.terminal, staged: useComponentStage.getState().staged }
  if (before.staged) useComponentStage.getState().close()
  if (!home.open) home.show()
  useHome.getState().inspect(terminal, opts.reveal)
  const changed = !before.open || before.terminal?.paneId !== terminal.paneId || !!before.staged
  if (!changed || !(opts.undoable || before.staged)) return
  pushViewUndo({
    current: () => { const h = useHome.getState(); return h.open && h.terminal?.paneId === terminal.paneId && !useComponentStage.getState().staged },
    undo: () => {
      const h = useHome.getState()
      h.inspect(before.terminal)
      if (before.staged) useComponentStage.getState().show(before.staged)
      if (!before.open) h.hide()
    },
  })
}

/**
 * 557: a pane started from Home (onboarding's "Start Claude") opens in Home's dock, beside the map: the view a card click
 * gives. Only while Home is still open: if the human left it meanwhile, the pane is already the active tab there.
 * `tabs.add` is not optimistic (the tab reaches the store with main's broadcast), so this waits for the tab, at most
 * `waitMs`; the first of "docked", "Home left" or the time limit ends the wait.
 */
export const DOCK_WAIT_MS = 15_000
export function dockInHome(tabId: string, waitMs = DOCK_WAIT_MS): void {
  const settle = (): boolean => {
    const home = useHome.getState()
    if (!home.open) return true
    const tab = useTerminalStore.getState().tabs[tabId]
    if (!tab) return false
    const target = homeTerminalForTab(tab)
    if (target) home.inspect(target, true)
    return true
  }
  if (settle()) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopTabs = useTerminalStore.subscribe(() => { if (settle()) done() })
  const stopHome = useHome.subscribe((s) => { if (!s.open) done() })
  function done() { stopTabs(); stopHome(); if (timer) clearTimeout(timer) }
  timer = setTimeout(done, waitMs)
}

/** How long a vanished pane may stay missing before the dock lets go. Moving a
 *  pane between tabs lands as two broadcasts; between them the pane is briefly
 *  in no tab, and closing the dock on that gap would lose the user's place. */
export const INSPECTED_PANE_GRACE_MS = 750

/**
 * Keep the inspected terminal pointing at a pane that exists. The pane is the
 * identity: a restart swaps its PTY session and a move changes its tab, and
 * neither is a reason to change what Home shows. Only a pane that is really
 * gone (its tab closed) empties the dock. Never opens, hides or navigates.
 */
export function useInspectedPaneGuard(): void {
  const terminal = useHome(s => s.terminal)
  const tabId = useTerminalStore(s => resolveInspectedTab(s.tabs, terminal)?.id)
  useEffect(() => {
    if (!terminal) return
    if (tabId) {
      if (tabId !== terminal.tabId) useHome.getState().inspect({ ...terminal, tabId })
      return
    }
    const timer = setTimeout(() => {
      const current = useHome.getState().terminal
      if (current?.paneId !== terminal.paneId) return
      if (!resolveInspectedTab(useTerminalStore.getState().tabs, current)) useHome.getState().inspect(undefined)
    }, INSPECTED_PANE_GRACE_MS)
    return () => clearTimeout(timer)
  }, [terminal, tabId])
}

/** The name Home shows for a pane — the same precedence main uses for
 *  `agentPanes().displayName`: the human's pane name, then a single-pane tab's
 *  human name, then the automatic identity, then provider/terminal titles. */
export function paneDisplayName(tab: TerminalTab, paneId: string): string {
  const all = leaves(tab.tree)
  const leaf = all.find(l => l.id === paneId)
  return leaf?.userTitle || (tab.userRenamed && all.length === 1 ? tab.title : '') || leaf?.agentIdentity?.name || leaf?.title || tab.title || 'Agent'
}
