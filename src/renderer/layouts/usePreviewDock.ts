import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { TerminalTab } from '../stores/terminalStore'

/**
 * Open/closed state of the right-side preview dock.
 *
 * The choice is remembered per PLACE: each project, and Home as one place of its
 * own. Only three things open the dock:
 *   1. the human: the edge handle, a terminal link click, Daily
 *      (`PREVIEW_REVEAL_EVENT`), or dragging the panel open;
 *   2. entering a place (or switching tabs) whose dock was left open and has content;
 *   3. outside Home, a preview tab that has never been seen before arriving for
 *      the tab you are on (an agent's openPreview beside the terminal you watch).
 *
 * Polling, tab broadcasts that briefly drop and restore the same tabs, remounts
 * and background agents re-activating an existing preview never reopen a dock
 * the human closed. Inside Home, agent previews wait behind the edge handle.
 */

export const PREVIEW_REVEAL_EVENT = 'workspace-preview-reveal'
/** 374: a reveal for a tab that is not on screen yet (the surfaces "Open in pane" brings it there first) waits this
 *  long for that tab to become the dock's owner; after that it is dropped. */
export const PREVIEW_REVEAL_PENDING_MS = 5000
/** `ownerTabId`: the tab the preview was opened for. `requestedAt`: `previewNow()` when the human acted. `follow`
 *  (374): the request is also bringing that tab on screen, so a reveal that arrives before it does waits for it. */
export interface PreviewRevealDetail { ownerTabId?: string | null; requestedAt?: number; follow?: boolean }
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
/** Monotonic clock shared by reveal requests and human choices. */
export const previewNow = now
const PREVIEW_OPEN_KEY = 'hw.preview.open'
/** Sentinel for "no active project", so global previews keep a remembered choice. */
export const PREVIEW_NONE_KEY = '__none__'
/** Home is its own place: closing the dock there never reopens it in a project, or vice versa. */
export const PREVIEW_HOME_KEY = '__home__'

export function loadPreviewOpenMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(PREVIEW_OPEN_KEY)
    if (raw === null) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}
function savePreviewOpenMap(map: Record<string, boolean>): void {
  try { localStorage.setItem(PREVIEW_OPEN_KEY, JSON.stringify(map)) } catch { /* private mode / quota */ }
}

/** Preview tabs in the dock for this owner tab. Mirrors what PreviewPanel renders. */
export function ownedPreviewIds(tabs: Record<string, TerminalTab>, ownerTabId: string | null): string[] {
  if (!ownerTabId) return []
  return Object.values(tabs).filter((t) => t.region === 'right' && t.ownerTabId === ownerTabId).map((t) => t.id)
}

export function previewPlaceKey(homeOpen: boolean, domainId: string | null | undefined): string {
  return homeOpen ? PREVIEW_HOME_KEY : domainId ?? PREVIEW_NONE_KEY
}

export function usePreviewDock({ tabs, ownerTabId, domainId, homeOpen }: {
  tabs: Record<string, TerminalTab>
  /** The main tab whose dock is shown: the inspected agent's tab in Home, else the active tab. */
  ownerTabId: string | null
  domainId: string | null
  homeOpen: boolean
}) {
  const key = previewPlaceKey(homeOpen, domainId)
  const owned = ownedPreviewIds(tabs, ownerTabId)
  const hasPreview = owned.length > 0
  const [openByPlace, setOpenByPlace] = useState<Record<string, boolean>>(() => loadPreviewOpenMap())
  const [previewOpen, setPreviewOpen] = useState(() => (loadPreviewOpenMap()[key] ?? false) && hasPreview)

  // When the human last decided, so a slow explicit open that resolves after a
  // newer close cannot overrule it.
  const lastHumanChoiceAt = useRef(0)
  /** A human choice, remembered against the current place. */
  const setPreviewOpenUser = useCallback((v: boolean) => {
    lastHumanChoiceAt.current = now()
    setPreviewOpen(v)
    setOpenByPlace((prev) => {
      if ((prev[key] ?? false) === v) return prev
      const next = { ...prev, [key]: v }
      savePreviewOpenMap(next)
      return next
    })
  }, [key])

  // Every right-region tab id ever observed. A tab that disappears from one
  // broadcast and returns in the next is not new content.
  const seen = useRef<Set<string> | null>(null)
  if (seen.current === null) seen.current = new Set(Object.values(tabs).filter((t) => t.region === 'right').map((t) => t.id))
  const place = useRef({ key, ownerTabId })
  const openRef = useRef(openByPlace)
  openRef.current = openByPlace
  const ownedKey = owned.join('|')
  // An explicit open requested for a tab that was not on screen yet (see the reveal listener below).
  const pendingReveal = useRef<{ ownerTabId: string; requestedAt: number; at: number } | null>(null)
  useEffect(() => {
    const known = seen.current!
    const arrived = owned.filter((id) => !known.has(id))
    for (const t of Object.values(tabs)) if (t.region === 'right') known.add(t.id)
    if (place.current.key !== key || place.current.ownerTabId !== ownerTabId) {
      place.current = { key, ownerTabId }
      // The human asked to open this tab's dock just before it came on screen: honour it, unless they decided
      // something since or it is too old to be the same request.
      const p = pendingReveal.current
      if (p && p.ownerTabId === ownerTabId) {
        pendingReveal.current = null
        if (now() - p.at <= PREVIEW_REVEAL_PENDING_MS && p.requestedAt >= lastHumanChoiceAt.current) { setPreviewOpenUser(true); return }
      }
      // Entering a place or tab: restore what the human left, never more.
      setPreviewOpen((openRef.current[key] ?? false) && hasPreview)
      return
    }
    if (arrived.length && !homeOpen) setPreviewOpenUser(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ownerTabId, ownedKey, tabs, homeOpen])

  // Explicit human opens (terminal link click, Daily) reveal the dock anywhere,
  // Home included — but only for the owner they were requested for, and only if
  // the human has not decided anything since the request was made.
  const ownerRef = useRef(ownerTabId)
  ownerRef.current = ownerTabId
  useEffect(() => {
    const reveal = (e: Event) => {
      const detail = (e as CustomEvent<PreviewRevealDetail | undefined>).detail
      if (detail?.requestedAt !== undefined && detail.requestedAt < lastHumanChoiceAt.current) return
      if (detail?.ownerTabId && detail.ownerTabId !== ownerRef.current) {
        // Not this tab's dock now. A `follow` request is bringing it here (navigation is async): keep it for that
        // tab only. Any other request for another tab is dropped, as before.
        if (detail.follow) pendingReveal.current = { ownerTabId: detail.ownerTabId, requestedAt: detail.requestedAt ?? now(), at: now() }
        return
      }
      pendingReveal.current = null
      setPreviewOpenUser(true)
    }
    window.addEventListener(PREVIEW_REVEAL_EVENT, reveal)
    return () => window.removeEventListener(PREVIEW_REVEAL_EVENT, reveal)
  }, [setPreviewOpenUser])

  return { previewOpen, setPreviewOpen, setPreviewOpenUser, hasPreview, placeKey: key }
}

type PanelHandle = { isCollapsed(): boolean; expand(): void; collapse(): void }

/**
 * Keeps the always-mounted preview Panel in step with `previewOpen`, and tells
 * a HUMAN resize apart from everything else the panel library reports. The
 * library calls onExpand/onCollapse on its initial layout, on saved-layout
 * restore and on window constraints, as well as for our own expand/collapse.
 * Only a drag or keyboard resize on the handle is a human choice worth saving.
 * Any other expand while the dock should be closed is put back.
 */
export function usePreviewPanelSync(panelRef: RefObject<PanelHandle | null>, previewOpen: boolean, setPreviewOpen: (v: boolean) => void, setPreviewOpenUser: (v: boolean) => void) {
  const human = useRef(false)
  const openRef = useRef(previewOpen)
  openRef.current = previewOpen
  const apply = useCallback(() => {
    const p = panelRef.current
    if (!p) return
    const collapsed = p.isCollapsed()
    if (openRef.current && collapsed) p.expand()
    else if (!openRef.current && !collapsed) p.collapse()
  }, [panelRef])
  useLayoutEffect(apply, [previewOpen, apply])
  const decide = (open: boolean) => {
    if (human.current) { setPreviewOpenUser(open); return }
    if (open === openRef.current) return
    // Not the human: a collapse we accept as the visible state (without saving);
    // an unrequested expand is undone so a saved close stays closed.
    if (open) queueMicrotask(apply)
    else setPreviewOpen(false)
  }
  return {
    onExpand: () => decide(true),
    onCollapse: () => decide(false),
    handleProps: {
      onDragging: (dragging: boolean) => { human.current = dragging },
      // Capture phase: the library resizes in its own native keydown listener on
      // the handle, which runs before a bubbling React handler would mark intent.
      onKeyDownCapture: () => { human.current = true; setTimeout(() => { human.current = false }, 0) },
    },
  }
}
