import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { Domain } from '../../shared/types'
import { useHome, resolveInspectedTab } from './open-home'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { saveChildrenExpanded, FOLDER_EXPAND_EVENT } from './sidebar-folders'
import { ROW_APPEAR_GRACE_MS } from './auto-reveal'

/**
 * A DELIBERATE new selection in Home (a map click, a toast, a sidebar click)
 * asks the sidebar to show it: open the containers above that one pane's row,
 * and scroll it minimally into view.
 *
 * It is a one-shot REQUEST, not a state the sidebar keeps re-deriving. The
 * sidebar's collapse state belongs to the human; a request opens only the
 * ancestors of the row it names, once. Polling, a restart (new PTY session,
 * same pane) and a move between tabs are not selections and publish nothing,
 * so they can never re-open what the human closed or restore an old selection.
 */
export interface SidebarRevealRequest {
  seq: number
  at: number
  paneId: string
  tabId: string
  domainId: string | null
  /** The tree's group key for the tab: `graph:<runId>` for run workers, else its group name. */
  group?: string
  graphRunId?: string
  explicitNavigation?: boolean
}

/** A request is only honoured this long after it was made. A container that
 *  mounts later than that (the human expanding a project minutes afterwards)
 *  is not part of the reveal and must not re-open anything. */
export const REVEAL_REQUEST_TTL_MS = ROW_APPEAR_GRACE_MS * 3

export const useSidebarReveal = create<{ request?: SidebarRevealRequest }>(() => ({}))

const revealResults = new Map<number, (ok: boolean) => void>()
export function waitForSidebarReveal(request: SidebarRevealRequest): Promise<boolean> {
  return new Promise(resolve => {
    const finish = (ok: boolean) => { clearTimeout(timer); revealResults.delete(request.seq); resolve(ok) }
    const timer = setTimeout(() => finish(false), REVEAL_REQUEST_TTL_MS)
    revealResults.set(request.seq, finish)
  })
}

/** The group key ProjectTabTree files a tab under. */
export const tabGroupKey = (t: TerminalTab): string | undefined => (t.graphRun ? `graph:${t.graphRun.id}` : t.group?.trim() || undefined)

/** Is this request still live, and addressed to `domainId`? */
export function liveRequestFor(request: SidebarRevealRequest | undefined, domainId: string, now = Date.now()): SidebarRevealRequest | undefined {
  return request && request.domainId === domainId && now - request.at < REVEAL_REQUEST_TTL_MS ? request : undefined
}

function saveProjectExpanded(domainId: string): void {
  try { localStorage.setItem(`hw.sidebar.expanded.${domainId}`, '1') } catch { /* private mode */ }
}
function openGroup(domainId: string, group: string): void {
  try {
    const key = `hw.sidebar.groups.${domainId}`
    const raw = localStorage.getItem(key)
    const collapsed = raw ? (JSON.parse(raw) as string[]) : []
    if (collapsed.includes(group)) localStorage.setItem(key, JSON.stringify(collapsed.filter(g => g !== group)))
  } catch { /* private mode / malformed: nothing collapsed to undo */ }
}

/**
 * Publish a reveal for a Home selection. Persisted state is written first, so a
 * container that mounts BECAUSE of this reveal (a project inside a folder that
 * just opened) starts open; mounted containers apply the request from the store.
 */
export function publishSidebarReveal(tab: TerminalTab, paneId: string, domains: Domain[], explicitNavigation = false): SidebarRevealRequest {
  const group = tabGroupKey(tab)
  if (tab.domainId) {
    saveProjectExpanded(tab.domainId)
    if (group) openGroup(tab.domainId, group)
    for (let parent = domains.find(d => d.id === tab.domainId)?.parentId; parent; parent = domains.find(d => d.id === parent)?.parentId) {
      saveChildrenExpanded(parent, true)
      window.dispatchEvent(new CustomEvent(FOLDER_EXPAND_EVENT, { detail: { domainId: parent } }))
    }
  }
  const request = { seq: (useSidebarReveal.getState().request?.seq ?? 0) + 1, at: Date.now(), paneId, tabId: tab.id, domainId: tab.domainId, group, graphRunId: tab.graphRun?.id, explicitNavigation }
  useSidebarReveal.setState({ request })
  return request
}

/**
 * Home's selection → one reveal per deliberate selection. Keyed on the pane and
 * Home's explicit inspection counter only; tab-store churn is read, never
 * subscribed to, so polls and restarts cannot trigger it.
 */
export function useHomeSelectionReveal(opts: {
  domains: Domain[]
  /** Scrollable sidebar lists to search, in order. */
  lists: () => Array<HTMLElement | null | undefined>
  /** Shown instead when the row itself never renders (e.g. a hidden tab). */
  fallbackRow?: (request: SidebarRevealRequest) => HTMLElement | null
  /** Open the Projects section if the human collapsed it. */
  openProjectsSection?: () => void
  openSidebar?: () => void
  /** 559: the tree knows this row but has not drawn it (a windowed list): scroll its slot in so it renders. */
  ensureRow?: (tabId: string) => void
}): void {
  const open = useHome(s => s.open)
  const paneId = useHome(s => s.terminal?.paneId)
  const inspectionRequest = useHome(s => s.inspectionRequest)
  const request = useSidebarReveal(s => s.request)
  const latest = useRef(opts)
  latest.current = opts
  useEffect(() => {
    if (!open || !paneId) return
    let cancelled = false
    let frame = 0
    // map-perf s3: the reveal (a sidebar store update, list scans, scrollIntoView) runs after the next paint, so the
    // map's selection paints first instead of sharing the click's task (or its frame) with the sidebar.
    let timer: ReturnType<typeof setTimeout> | undefined
    frame = requestAnimationFrame(() => { timer = setTimeout(() => {
    if (cancelled) return
    const tab = resolveInspectedTab(useTerminalStore.getState().tabs, useHome.getState().terminal)
    if (!tab) return
    publishSidebarReveal(tab, paneId, latest.current.domains)
    }, 0) })
    return () => { cancelled = true; cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [open, paneId, inspectionRequest])

  // Explicit navigation uses the same one-shot reveal as a Home selection.
  // Watching the request (not activeTabId) also handles selecting the same tab twice.
  useEffect(() => {
    if (!request || Date.now() - request.at >= REVEAL_REQUEST_TTL_MS) return
    let cancelled = false
    let frame = 0
    latest.current.openProjectsSection?.()
    if (request.explicitNavigation) latest.current.openSidebar?.()
    // Each list resolves on its own: the tree row usually renders a frame or two
    // after its containers open, while Recent may already hold the row — or
    // never hold it. The first list is the tree, the only one with a fallback.
    const pending = new Set(latest.current.lists().map((_, i) => i))
    const attempt = () => {
      if (cancelled || useSidebarReveal.getState().request?.seq !== request.seq) return
      const lists = latest.current.lists()
      for (const i of [...pending]) {
        const row = lists[i]?.querySelector<HTMLElement>(`[data-tab-row="${request.tabId}"], [data-recent-row="${request.tabId}"]`)
        if (row) {
          row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          if (i === 0) revealResults.get(request.seq)?.(true)
          pending.delete(i)
        }
        // 559: the tree knows the row but has not drawn it (outside its list's window): scroll its slot in; the next
        // attempt finds the drawn row.
        else if (i === 0) latest.current.ensureRow?.(request.tabId)
      }
      if (!pending.size) return
      if (Date.now() - request.at < ROW_APPEAR_GRACE_MS) { frame = requestAnimationFrame(attempt); return }
      if (pending.has(0)) latest.current.fallbackRow?.(request)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (pending.has(0)) revealResults.get(request.seq)?.(false)
    }
    attempt()
    return () => { cancelled = true; cancelAnimationFrame(frame) }
  }, [request])
}
