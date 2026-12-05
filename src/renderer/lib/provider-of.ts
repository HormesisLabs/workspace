import { useMemo } from 'react'
import { useAgentProviderRows, type AgentPaneRow } from '../stores/agentPaneStates'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { leaves, isAgentKind } from '../utils/splitTree'
import { toProvider, type Provider } from '../components/shared/ProviderMark'
import type { WorkspaceNotification } from '../stores/notificationCenter'
import { noticePaneId } from '../../shared/notice-pane'

/** A tab's leaves, or none when its tree is unreadable: the mark is decoration and must never take down the
 *  surface around it (a toast, a sidebar row) — it just isn't drawn. */
function safeLeaves(tab: Pick<TerminalTab, 'tree'>) {
  try { return tab.tree ? leaves(tab.tree) : [] } catch { return [] }
}

/**
 * A pane's provider from its id (paneId or PTY sessionId), for surfaces that only carry an id (196).
 * Live agent rows first (main sets `provider` from the pane's kind), then the tab leaves' `paneKind`.
 * Never inferred from a title or name. Null — no mark — for a pane that is not an agent (a shell) and for an id
 * that is no open pane at all (a closed pane in history, a run endpoint): nothing says it was an agent, so a mark
 * would be a guess. `unknown` is for an agent known to exist whose provider was not recorded (provenance null).
 */
export function providerOf(id: string | null | undefined, rows: readonly Pick<AgentPaneRow, 'paneId' | 'sessionId' | 'provider'>[], tabs: Record<string, TerminalTab>): Provider | null {
  if (!id) return null
  const row = rows.find((r) => r.paneId === id || r.sessionId === id)
  if (row?.provider) return row.provider
  for (const tab of Object.values(tabs)) {
    const leaf = safeLeaves(tab).find((l) => l.id === id || l.sessionId === id)
    if (leaf) return isAgentKind(leaf.paneKind) ? leaf.paneKind : null
  }
  return null
}

/**
 * 624: `providerOf` for many ids over the same rows and tabs, with the same answer per id: the first row and the first
 * tab leaf naming each id are indexed once, on the first lookup that needs them. Every Work rail row, Needs-you row and
 * status-board line asks for its agent's mark on each render; one full scan of the tabs per ask (3,011 tabs for the
 * founder, most asks naming a closed pane that no tab holds) was the rail's largest cost in his 11 Nov trace.
 */
export function providerResolver(rows: readonly Pick<AgentPaneRow, 'paneId' | 'sessionId' | 'provider'>[], tabs: Record<string, TerminalTab>): (id: string | null | undefined) => Provider | null {
  let byRow: Map<string, AgentPaneRow['provider']> | null = null
  let byLeaf: Map<string, Provider | null> | null = null
  return (id) => {
    if (!id) return null
    if (!byRow) {
      byRow = new Map()
      for (const r of rows) for (const key of [r.paneId, r.sessionId]) if (key && !byRow.has(key)) byRow.set(key, r.provider)
    }
    const fromRow = byRow.get(id)
    if (fromRow) return fromRow
    if (!byLeaf) {
      byLeaf = new Map()
      for (const tab of Object.values(tabs)) {
        for (const l of safeLeaves(tab)) {
          for (const key of [l.id, l.sessionId]) if (key && !byLeaf.has(key)) byLeaf.set(key, isAgentKind(l.paneKind) ? l.paneKind : null)
        }
      }
    }
    return byLeaf.get(id) ?? null
  }
}

/** 631: the tabs as far as a provider is concerned (each leaf's pane id, PTY id and kind, in order): the same object until
 *  one of those changes, so a title, a work clock or an archive stamp does not redraw every agent mark. One pass over the
 *  leaves per tabs change, shared by every reader. */
let tabsSeen: Record<string, TerminalTab> | null = null, leafKey = '', providerTabs: Record<string, TerminalTab> = {}
export function providerTabsOf(tabs: Record<string, TerminalTab>): Record<string, TerminalTab> {
  if (tabs === tabsSeen) return providerTabs
  tabsSeen = tabs
  let key = ''
  for (const tab of Object.values(tabs)) for (const l of safeLeaves(tab)) key += `${l.id}\u0000${l.sessionId ?? ''}\u0000${l.paneKind ?? ''}\n`
  if (key !== leafKey) { leafKey = key; providerTabs = tabs }
  return providerTabs
}

/** The resolver bound to live data; stable while the providers it can answer are unchanged (631: the rows' marks and the
 *  leaves' kinds, not every poll of the rows or every tab change). */
export function useProviderOf(): (id: string | null | undefined) => Provider | null {
  const rows = useAgentProviderRows()
  const tabs = useTerminalStore((s) => providerTabsOf(s.tabs))
  return useMemo(() => providerResolver(rows, tabs), [rows, tabs])
}

/** A tab's provider: its first agent leaf's kind (the leaf whose identity names the row), or null when the tab hosts no agent. */
export function providerOfTab(tab: Pick<TerminalTab, 'tree'>): Provider | null {
  const kind = safeLeaves(tab).map((l) => l.paneKind).find(isAgentKind)
  return kind ? toProvider(kind) : null
}

/** A notification's agent: the notice's own pane when it carries one, else the source tab's agent. Null when it names no agent. */
export function notificationProvider(n: Pick<WorkspaceNotification, 'agentNotice' | 'source'>, providerOfId: (id: string) => Provider | null, tabs: Record<string, TerminalTab>): Provider | null {
  // K1: the notice's pane by the shared rule (a notice Workspace raises about an agent names it in `source`).
  const id = noticePaneId(n) ?? n.agentNotice?.sessionId
  if (id) return providerOfId(id)
  const tab = n.source?.tabId ? tabs[n.source.tabId] : undefined
  return tab ? providerOfTab(tab) : null
}

export function useNotificationProvider(n: Pick<WorkspaceNotification, 'agentNotice' | 'source'> | null | undefined): Provider | null {
  const providerOfId = useProviderOf()
  const tabs = useTerminalStore((s) => s.tabs)
  return n ? notificationProvider(n, providerOfId, tabs) : null
}
