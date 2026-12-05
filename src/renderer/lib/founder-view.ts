import { useEffect } from 'react'
import { leaves } from '../utils/splitTree'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useHome, resolveInspectedTab, type HomeTerminal } from './open-home'

/**
 * 362: the pane on the founder's screen, for main's notification choke point (shared/founder-view.ts). On Home it is the
 * agent docked there (its terminal is shown); otherwise the focused pane of the active project's tab on screen. Main adds
 * window focus and the screen lock itself, so this says only WHAT is shown, never whether he is there.
 */
export function viewedPane(
  tabs: Record<string, TerminalTab>,
  showHome: boolean,
  homeTerminal: HomeTerminal | undefined,
  activeTabId: string | null | undefined,
): { paneId: string; tabId: string } | null {
  if (showHome) {
    const tab = resolveInspectedTab(tabs, homeTerminal)
    return tab && homeTerminal ? { paneId: homeTerminal.paneId, tabId: tab.id } : null
  }
  const tab = activeTabId ? tabs[activeTabId] : undefined
  if (!tab) return null
  const all = leaves(tab.tree)
  const pane = all.find(l => l.id === tab.activePaneId) ?? (all.length === 1 ? all[0] : undefined)
  return pane ? { paneId: pane.id, tabId: tab.id } : null
}

/** Report the viewed pane to main whenever it changes (App mounts this once). */
export function useReportFounderView(activeDomainId: string | null | undefined): void {
  const homeOpen = useHome(s => s.open)
  const homeTerminal = useHome(s => s.terminal)
  const showHome = homeOpen || !activeDomainId
  // Primitive selector: a fresh object per store change would re-run the effect on every keystroke's tab update.
  const key = useTerminalStore((s) => {
    const v = viewedPane(s.tabs, showHome, homeTerminal, activeDomainId ? s.activeTabByDomain[activeDomainId] : null)
    return v ? `${v.paneId}\u0000${v.tabId}` : ''
  })
  useEffect(() => {
    const [paneId, tabId] = key ? key.split('\u0000') : []
    try { window.workspace?.reportFounderView?.(paneId ? { paneId, tabId } : {}) } catch { /* main notifies as before */ }
  }, [key])
}
