import { homeTerminalForTab, useHome } from './open-home'
import { useTerminalStore } from '../stores/terminalStore'
import { isAgentKind, leaves } from '../utils/splitTree'
import { stageComponent } from '../components/surfaces/ComponentStage'

/** Only notification click-throughs use this route. Full terminal, history,
 * and other explicit navigation retain their normal destinations. */
export function inspectHomeNotification(detail: {
  origin?: string
  tabId?: string
  paneId?: string
}, homeVisible = useHome.getState().open): boolean {
  const home = useHome.getState()
  if (!homeVisible || detail.origin !== 'notification') return false
  const tabs = useTerminalStore.getState().tabs
  if (detail.paneId) {
    // Pane identity survives a move; a notification's recorded tab may not.
    const tab = Object.values(tabs).find(t => leaves(t.tree).some(p => p.id === detail.paneId))
    const pane = tab && leaves(tab.tree).find(p => p.id === detail.paneId)
    // 222b: a component opened for the founder (a Look-at item) opens on the map's stage, not in its tab.
    if (pane?.paneKind === 'view') return stageComponent({ paneId: pane.id }, true)
    if (!tab || !pane || !isAgentKind(pane.paneKind)) return false
    home.inspect({ tabId: tab.id, paneId: pane.id, title: pane.userTitle || tab.title || pane.title || 'Agent' }, true)
    return true
  }
  const tab = detail.tabId ? tabs[detail.tabId] : undefined
  const terminal = tab && homeTerminalForTab(tab)
  if (!terminal) return false
  home.inspect(terminal, true)
  return true
}
