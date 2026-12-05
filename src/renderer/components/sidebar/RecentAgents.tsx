import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { asleepRowNeedsYou, NEEDS_YOU_ASLEEP_HOVER, SidebarAsleepRowGlyph, SidebarStateGlyph } from './SidebarStateGlyph'
import { useHandMap } from '../../views/home/dependency-badges-store'
import { leaves } from '../../utils/splitTree'
import { WaitingBadge } from '../shared/WaitingBadge'
import { ProviderMark } from '../shared/ProviderMark'
import { providerOfTab } from '../../lib/provider-of'
import { ArchiveIcon, KeepAliveIcon, SortIcon } from '../shared/Icons'
import { openArchivePreview } from '../shared/ArchivePreviewOverlay'
import { tabArchiveState, archivedRowTitle, asleepAgentLeaves } from '../../lib/pane-archive'
import { wakeAsleepTab } from '../../views/home/lead-and-wake'
import { useAgentPaneStates, useAgentPaneRows, useSuspendedSessionIds, mostSalientState } from '../../stores/agentPaneStates'
import {
  ACCENT_SLOT,
  ACCENT_RAIL,
  DOT_SLOT,
  SIDEBAR_ROW_BASE,
  SIDEBAR_ROW_IDLE,
  SIDEBAR_ROW_SELECTED,
  SIDEBAR_ROW_SECONDARY,
  SIDEBAR_ROW_SEPARATOR,
  SIDEBAR_ROW_HEIGHT_PX,
} from '../../layouts/sidebarSlots'
import { SectionHeader } from './SectionHeader'
import { ResizableSidebarSection } from './ResizableSidebarSection'
import { useAutoReveal } from '../../lib/auto-reveal'
import { useTerminalStore } from '../../stores/terminalStore'
import { SortMenu, SortMenuItem, SortMenuCheckItem } from './SortMenu'
import { SidebarTabMenu } from './SidebarTabMenu'
import {
  sortRecentRows,
  isRecentSortMode,
  RECENT_SORT_DEFAULT,
  RECENT_SORT_LABELS,
  RECENT_SORT_HINTS,
  RECENT_SORT_REVERSIBLE,
  type RecentSortMode,
} from '../../lib/recent-sort'
import type { Domain } from '../../../shared/types'
import { lastTaskHover } from '../../../shared/lead-title'

/**
 * "Recent" — the handful of agents the human last actually WORKED with, above
 * the project tree.
 *
 * Ordered by INTERACTION (typing into a pane, or activating its tab), never by
 * output: across ~35 panes a chatty background agent would otherwise evict the
 * one you just used, which is the opposite of what this list is for. The stamp
 * lives on the tab in main and is persisted, so the list survives a restart.
 *
 * Rows are ordered by project then title, NOT by recency — an MRU list
 * reshuffles under your cursor and destroys the spatial memory that makes a
 * short list quick to use. Recency decides only WHO is here (see
 * tabStore.listRecentAgentTabs), and membership has hysteresis so the set
 * doesn't churn either. The accent bar still marks the pane you're on, which is
 * what you actually need now that position no longer encodes recency.
 *
 * These rows are NAVIGATION, not selection. Only the active tab in the project
 * tree gets the fill + accent bar; a Recent row pointing at the active tab
 * shows the accent bar (you are here) and nothing else, so the tree keeps one
 * locus of focus.
 */

export interface RecentAgentRow {
  tabId: string
  domainId: string | null
  /** Resolved main-side; the row is ORDERED by this then title. */
  projectName?: string | null
  title: string
  /** N3 (359): a role lead's last task; its title is the lead's role name (`shared/lead-title.ts`). */
  task?: string
  lastInteractionAt: number
  sessionIds: string[]
}

/** Default rows VISIBLE without scrolling, when the user hasn't chosen. Recent
 *  earns its place by being a shortlist you scan without reading; if it showed
 *  fifty rows it would just be a worse project tree. Configurable via
 *  settings.ui.recentVisibleRows AND by dragging the handle below — both write
 *  the same value, because two ways to set one thing that disagree is worse
 *  than either alone. */
export const VISIBLE_ROWS = 5
/** Bounds mirrored from main (settings.ts owns them). The drag spans the FULL
 *  range — if the setting can reach 24, dragging must be able to reach 24, or
 *  the two controls disagree about what the same value can be. 0 rows is not in
 *  the range on purpose: collapsing entirely is the section header's job. */
export const MIN_ROWS = 2
export const MAX_ROWS = 24
/** Row height in px. Used to derive a FIXED max-height rather than letting the
 *  list size itself, and to snap the drag to whole rows so the list never shows
 *  a half-clipped row. Re-exported from the shared sidebar metrics: a Recent
 *  row and a tab row are the same object, so their height is one number. */
export const ROW_HEIGHT_PX = SIDEBAR_ROW_HEIGHT_PX
/** The bounded backing set — at least as large as the widest visible window,
 *  or dragging taller would reveal blank space instead of rows. Scrolling is
 *  the escape hatch for "it fell just off the list", not the normal way in. */
const LIMIT = Math.max(24, MAX_ROWS)
/** Refresh cadence for the list itself. The ORDER changes only when the human
 *  interacts, so this is slow on purpose; the dots update on their own faster
 *  poll. */
const REFRESH_MS = 5000

export function useRecentAgents(limit = LIMIT): RecentAgentRow[] {
  const [rows, setRows] = useState<RecentAgentRow[]>([])
  const load = useCallback(async () => {
    try {
      const next = await window.workspace.recentAgentTabs?.(limit)
      // 514: the same rows keep the same array; a fresh one every REFRESH_MS re-rendered the list with nothing new.
      if (next) setRows(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch {
      /* main not ready */
    }
  }, [limit])
  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), REFRESH_MS)
    // A tab closing or moving changes this list immediately — don't make the
    // user watch a dead row until the next poll.
    const unsub = window.workspace.tabs?.onChange?.(() => void load())
    return () => {
      clearInterval(id)
      unsub?.()
    }
  }, [load])
  return rows
}

/** Broadcast when the visible-row count changes, so every surface showing it
 *  updates at once. The drag handle and the settings control both write through
 *  setRecentVisibleRows — one value, two controls. If they could ever disagree,
 *  the design would be wrong. */
export const RECENT_ROWS_EVENT = 'workspace-recent-rows-changed'

/** Collapse state lives in localStorage like the sidebar's other expand/collapse
 *  memory (project rows, tab groups), so it survives a reload without a
 *  round-trip to main. */
const COLLAPSED_KEY = 'workspace.sidebar.recentCollapsed'

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/** Persist the row count and tell every listener. Clamped here too, so neither
 *  surface can push a value the settings layer would reject. */
export function setRecentVisibleRows(n: number): number {
  const rows = clampVisibleRows(n)
  void window.workspace.settings?.setUi?.({ recentVisibleRows: rows })
  window.dispatchEvent(new CustomEvent(RECENT_ROWS_EVENT, { detail: { rows } }))
  return rows
}

/** Clamp to the same bounds main enforces, so the handle can't write a value
 *  the settings layer would reject. */
export function clampVisibleRows(n: number): number {
  if (!Number.isFinite(n)) return VISIBLE_ROWS
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.round(n)))
}

export function RecentAgents({
  domains,
  activeTabId,
  onOpen,
  resizableSections = false,
}: {
  domains: Domain[]
  resizableSections?: boolean
  /** The tab currently on screen — gets the accent bar, nothing else. */
  activeTabId?: string | null
  onOpen: (row: RecentAgentRow) => void
}) {
  // ORDER only — membership is main's decision and is identical in every mode.
  const [sortMode, setSortMode] = useState<RecentSortMode>(RECENT_SORT_DEFAULT)
  const [sortReversed, setSortReversed] = useState(false)
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null)
  // Right-click on a ROW: the same tab menu the project tree offers — these
  // lists show the same objects, so the same row answers with the same menu.
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; tabId: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    void window.workspace.settings
      ?.get()
      .then((s) => {
        if (cancelled) return
        const m = s?.ui?.recentSort
        if (isRecentSortMode(m)) setSortMode(m)
        setSortReversed(s?.ui?.recentSortReversed === true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const pickSort = (m: RecentSortMode) => {
    // A fresh mode always starts in its natural direction — a reversal belongs
    // to the ordering it reversed, not to the list.
    setSortMode(m)
    setSortReversed(false)
    void window.workspace.settings?.setUi?.({ recentSort: m, recentSortReversed: false })
  }
  const toggleSortReversed = () => {
    setSortReversed((v) => {
      void window.workspace.settings?.setUi?.({ recentSortReversed: !v })
      return !v
    })
  }

  const unordered = useRecentAgents()
  const states = useAgentPaneStates()
  const suspendedIds = useSuspendedSessionIds()
  // The renderer's trees, for archive state: main's row carries session ids
  // only, and an archived pane's session id names a dead PTY.
  const tabsMap = useTerminalStore((st) => st.tabs)
  const paneRows = useAgentPaneRows()
  const hands = useHandMap()
  // Agent-activity half of the "last activity" sort. The human's own stamp is
  // already on each row; this is when each pane's AGENT last emitted anything.
  const lastOutputBySession = useMemo(() => {
    const out: Record<string, number> = {}
    for (const p of paneRows) if (p.lastOutputAt) out[p.sessionId] = p.lastOutputAt
    return out
  }, [paneRows])
  // 192: who each parked pane waits on (main sends it only while the pane is awaiting).
  const waitBySession = useMemo(() => {
    const out: Record<string, NonNullable<(typeof paneRows)[number]['waitingOn']>> = {}
    for (const p of paneRows) if (p.waitingOn) out[p.sessionId] = p.waitingOn
    return out
  }, [paneRows])
  // Order is derived, never stored: same rows in, same rows out. In 'activity'
  // mode the timestamps are bucketed (see lib/recent-sort), so this recomputing
  // on every poll cannot make the list twitch — the result only changes when a
  // pane genuinely crosses a bucket.
  const rows = useMemo(
    () => sortRecentRows(unordered, sortMode, lastOutputBySession, undefined, sortReversed),
    [unordered, sortMode, lastOutputBySession, sortReversed],
  )

  // Visible height comes from the persisted setting; the drag handle below
  // writes the same value back. Local state so the drag feels immediate, with
  // the write deferred to mouseup rather than fired per pixel.
  const [visibleRows, setVisibleRows] = useState(VISIBLE_ROWS)
  useEffect(() => {
    let cancelled = false
    void window.workspace.settings
      ?.get()
      .then((s) => {
        const n = s?.ui?.recentVisibleRows
        if (!cancelled && typeof n === 'number') setVisibleRows(clampVisibleRows(n))
      })
      .catch(() => undefined)
    // Live-update when the settings control changes it (and vice versa).
    const onChanged = (e: Event) => {
      const n = (e as CustomEvent<{ rows: number }>).detail?.rows
      if (typeof n === 'number') setVisibleRows(clampVisibleRows(n))
    }
    window.addEventListener(RECENT_ROWS_EVENT, onChanged)
    return () => {
      cancelled = true
      window.removeEventListener(RECENT_ROWS_EVENT, onChanged)
    }
  }, [])

  // Auto-reveal (opt-in, ui.revealActiveInRecent — ON by default here: this is
  // a short flat list whose job is "where am I", so scrolling it a row or two
  // moves nothing the human arranged).
  const [revealEnabled, setRevealEnabled] = useState(false)
  useEffect(() => {
    let cancelled = false
    void window.workspace.settings
      ?.get()
      .then((s) => {
        if (!cancelled) setRevealEnabled(s?.ui?.revealActiveInRecent ?? true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const listRef = useRef<HTMLDivElement | null>(null)
  useAutoReveal({
    enabled: revealEnabled,
    activeTabId: activeTabId ?? null,
    activationSource: useTerminalStore((st) => st.lastFocusSource),
    scroller: listRef.current,
    getRow: (tabId) =>
      listRef.current?.querySelector<HTMLElement>(`[data-recent-row="${tabId}"]`) ?? null,
  })

  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const toggleCollapsed = () => {
    setCollapsed((v) => {
      const next = !v
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        /* private mode / quota */
      }
      return next
    })
  }

  const dragRef = useRef<{ startY: number; startRows: number } | null>(null)
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { startY: e.clientY, startRows: visibleRows }
    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d) return
      // Snap to whole rows: a half-clipped row reads as a rendering bug.
      // Clamped, so the drag feels bounded at the limits instead of running
      // away — and so the project tree always keeps usable height.
      setVisibleRows(clampVisibleRows(d.startRows + (ev.clientY - d.startY) / ROW_HEIGHT_PX))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      dragRef.current = null
      // Persist once, at the end of the gesture — through the shared writer, so
      // the settings control sees the new value immediately.
      setVisibleRows((rowsNow) => {
        setRecentVisibleRows(rowsNow)
        return rowsNow
      })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Nothing interacted with yet (first run) → render nothing rather than an
  // empty header taking space above the tree.
  if (rows.length === 0) return null

  const content = (
    <>
      <SectionHeader
        label="Recent"
        count={rows.length}
        collapsed={collapsed}
        onToggle={toggleCollapsed}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setSortMenu({ x: e.clientX, y: e.clientY })
        }}
        // A right-click menu nobody can see is not a feature. The same menu
        // gets a VISIBLE control on the band — faint at rest so it doesn't
        // compete with the label, full strength on hover — because "where do
        // I change the order" should be answerable by looking.
        right={
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              setSortMenu({ x: r.right - 8, y: r.bottom + 2 })
            }}
            aria-haspopup="menu"
            aria-label="Sort and view options"
            title="Sort and view options"
            className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
          >
            <SortIcon size="xs" />
          </button>
        }
      />
      {sortMenu && (
        <SortMenu
          x={sortMenu.x}
          y={sortMenu.y}
          ariaLabel="Recent sort"
          modes={['stable', 'interaction', 'activity'] as const}
          labels={RECENT_SORT_LABELS}
          hints={RECENT_SORT_HINTS}
          mode={sortMode}
          reversed={sortReversed}
          reversibleModes={RECENT_SORT_REVERSIBLE}
          onToggleReversed={toggleSortReversed}
          onPick={pickSort}
          onClose={() => setSortMenu(null)}
        >
          {/* View options follow the platform convention of living in the
              list's own context menu, next to its ordering. */}
          <SortMenuCheckItem
            checked={revealEnabled}
            onToggle={(v) => {
              setRevealEnabled(v)
              void window.workspace.settings?.setUi?.({ revealActiveInRecent: v })
            }}
            title="Scroll this list to the tab you just switched to"
          >
            Reveal active tab
          </SortMenuCheckItem>
          <SortMenuItem
            onClick={() => {
              void window.workspace.clearRecent?.()
              setSortMenu(null)
            }}
            title="Forget which panes you have used recently"
          >
            Clear recent
          </SortMenuItem>
        </SortMenu>
      )}
      {rowMenu &&
        (() => {
          const st = useTerminalStore.getState()
          const tab = st.tabs[rowMenu.tabId]
          if (!tab) return null // row went stale between paint and click
          // The tab's OWN project's groups — exactly the list its tree row
          // would offer. Derived from the tabs map (not tabsByDomain) so this
          // needs no knowledge of the store's internal domain keying.
          const groupNames = [
            ...new Set(
              Object.values(st.tabs)
                .filter((t) => t.domainId === tab.domainId)
                .map((t) => t.group?.trim())
                .filter((g): g is string => !!g),
            ),
          ].sort((a, b) => a.localeCompare(b))
          return (
            <SidebarTabMenu
              x={rowMenu.x}
              y={rowMenu.y}
              tab={tab}
              groupNames={groupNames}
              onSetGroup={(g) => void st.setTabGroup(tab.id, g)}
              onCloseTab={() => void st.removeTab(tab.id)}
              // Rows fill this list, so aiming at "the list" always hits a row
              // and the section menu was unreachable in practice. Hand the
              // list's own menu back from the row menu, at the same point.
              onSortList={() => setSortMenu({ x: rowMenu.x, y: rowMenu.y })}
              onArchiveIdle={() => openArchivePreview(tab.domainId)}
              onClose={() => setRowMenu(null)}
            />
          )
        })()}
      {/* FIXED max-height + internal scroll. This must never grow into the
          project tree's vertical space: anything whose height varies with
          content pushes its neighbours around (the same trap the status bar
          was built to avoid). The height is derived from a row count, not
          measured, so it cannot drift with the contents. */}
      {!collapsed && (
        <>
      <div
        ref={listRef}
        data-recent-list
        // Right-click on the list's own space — the file-manager convention
        // (empty space in a folder offers the folder's view options). Rows
        // stopPropagation, so this fires only when the click misses them.
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setSortMenu({ x: e.clientX, y: e.clientY })
        }}
        className="sidebar-recent-list px-2 py-1 space-y-0.5 overflow-y-auto"
        style={{ maxHeight: resizableSections ? undefined : visibleRows * ROW_HEIGHT_PX + 8 }}
      >
        {rows.map((row) => {
          const project = domains.find((d) => d.id === row.domainId) ?? null
          const projectLabel = project?.name ?? row.projectName ?? 'No project'
          const tabTree = tabsMap[row.tabId]?.tree
          const provider = tabTree ? providerOfTab({ tree: tabTree }) : null
          const archive = tabTree ? tabArchiveState(tabTree) : null
          // Same rule as the project tree: archived sessions are dead PTYs and
          // would read 'gone' (red); a fully archived tab wears the archive
          // glyph instead, a mixed one shows its live agents' state.
          const liveSessionIds = archive
            ? row.sessionIds.filter((id) => !archive.archivedSessionIds.has(id))
            : row.sessionIds
          // r3 (Uma, VERDICT-r2): a suspended sibling's stale state never outranks a running agent's.
          const runningIds = liveSessionIds.filter((id) => !suspendedIds.has(id))
          const state = mostSalientState(runningIds.length ? runningIds : liveSessionIds, states)
          // The longest-waiting parked pane in this tab speaks for it.
          const wait = liveSessionIds.map((id) => waitBySession[id]).filter(Boolean).sort((a, b) => a.since - b.since)[0]
          const isActive = !!activeTabId && row.tabId === activeTabId
          const fullyArchived = !!archive?.fullyArchived
          // 270: an archived agent row is asleep: the moon, and the click that opens it also wakes it.
          const asleep = archive ? asleepAgentLeaves(archive) : []
          // 270 r2: every live session suspended until shown is asleep too; opening the row starts them.
          const suspended = liveSessionIds.length > 0 && liveSessionIds.every((id) => suspendedIds.has(id))
          const asleepRow = asleep.length > 0 || suspended
          // 416 r3: the row's panes, for its open items: the tab's leaves, and the panes main reports for its sessions
          // (a Recent row can be listed before its tab tree is hydrated).
          const paneIds = [...new Set([...(tabTree ? leaves(tabTree).map((l) => l.id) : []), ...paneRows.filter((p) => row.sessionIds.includes(p.sessionId)).map((p) => p.paneId)])]
          // A row that is only suspended and has an open item he can answer is not dimmed, and says so on hover.
          const needsOverSleep = suspended && asleepRowNeedsYou(hands, asleep.length > 0, paneIds)
          return (
            <button
              key={row.tabId}
              data-recent-row={row.tabId}
              onClick={() => { onOpen(row); if (asleep.length) wakeAsleepTab(row.tabId, asleep, row.title) }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setRowMenu({ x: e.clientX, y: e.clientY, tabId: row.tabId })
              }}
              title={
                (fullyArchived && archive
                  ? archivedRowTitle(`${projectLabel} · ${row.title}`, archive)
                  : needsOverSleep
                    ? `${projectLabel} · ${row.title} — ${NEEDS_YOU_ASLEEP_HOVER}`
                  : suspended
                    ? `${projectLabel} · ${row.title} — asleep. Its conversation is saved. Click to wake.`
                    : `${projectLabel} · ${row.title}`) + (row.task ? `\n${lastTaskHover(row.task)}` : '')
              }
              data-archived={fullyArchived || undefined}
              data-asleep={asleepRow || undefined}
              // Identical type scale, padding and gutter to a tab row in the
              // project tree — see SIDEBAR_ROW_BASE. These two lists show the
              // same objects in two arrangements; drawing them at different
              // sizes made Recent read as metadata about the tree instead of a
              // second view of it.
              //
              // And the ACTIVE pane gets the tree's Tier 1 treatment, not a
              // weaker echo of it. Exactly one TAB is the selection, marked
              // wherever it appears: the same tab in both lists is one thing
              // shown twice. Two DIFFERENT tabs looking selected is the thing
              // to avoid, and Tier 2 (a project's last-active tab) is
              // deliberately absent here — "where you'd return in that project"
              // means nothing in a cross-project list.
              className={`group ${SIDEBAR_ROW_BASE}${(fullyArchived || suspended) && !isActive && !needsOverSleep ? ' sidebar-row-archived' : ''} ${
                isActive ? SIDEBAR_ROW_SELECTED : SIDEBAR_ROW_IDLE
              }`}
            >
              {/* Same reserved slots as every other sidebar row, so these
                  labels share the tree's text origin. The rail and the heavier
                  text travel together for the selected tab; neither ever marks
                  mere recency. */}
              <span
                aria-hidden
                className={`${ACCENT_SLOT} rounded-full ${isActive ? ACCENT_RAIL : ''}`}
              />
              {asleepRow ? (
                <SidebarAsleepRowGlyph archived={asleep.length > 0} state={state} slotClassName={DOT_SLOT} title={row.title} paneIds={paneIds} />
              ) : fullyArchived ? (
                <span className={`${DOT_SLOT} flex items-center justify-center`} data-archived-glyph>
                  <ArchiveIcon size="xs" className="sidebar-archive-glyph flex-shrink-0" label="Archived" />
                </span>
              ) : (
                <SidebarStateGlyph state={state} slotClassName={DOT_SLOT} title={row.title} paneIds={paneIds} />
              )}
              {/* Project first: with 35 agents, several tabs share a title and
                  the project is what tells them apart. */}
              <span className="flex items-center gap-1 min-w-0 flex-shrink-0 max-w-[45%]">
                {/* The project is a muted text prefix (mock board 1): no icon column here,
                    so every Recent row starts its text at the tree's x. */}
                <span className={`truncate ${SIDEBAR_ROW_SECONDARY}`}>{projectLabel}</span>
              </span>
              <span aria-hidden className={`${SIDEBAR_ROW_SEPARATOR} flex-shrink-0`}>
                ·
              </span>
              <span className="truncate flex-1 text-left">
                {provider && <ProviderMark provider={provider} className="pm-gap" />}
                {row.title}
              </span>
              {wait && !fullyArchived && <WaitingBadge wait={wait} />}
              {archive?.keepAlive && (
                <KeepAliveIcon
                  size="xs"
                  className="sidebar-keep-alive"
                  data-keep-alive
                  label={`Kept alive: ${archive.keepAlive.reason}`}
                />
              )}
            </button>
          )
        })}
      </div>
      {/* Resize handle on the Recent / Projects boundary. Same idea as the
          sidebar's own width handle: a quiet strip that reveals on hover, with
          the standard resize cursor, rather than a bespoke widget.

          It writes ui.recentVisibleRows through setUiPrefs — the SAME value the
          settings control sets. Two ways to set one thing that can disagree is
          worse than either alone, so there is only one value and both surfaces
          move it. Dragging snaps to whole rows (no half-clipped row) and clamps
          at MIN/MAX, so it feels bounded and the project tree always keeps
          usable height. */}
      {!resizableSections && <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize recent agents list"
        onMouseDown={startResize}
        onDoubleClick={() => setVisibleRows(setRecentVisibleRows(VISIBLE_ROWS))}
        title="Drag to resize · double-click to reset"
        // Rendered and measured: this used to be 6px of INVISIBLE dead space
        // between the list and the Projects band — nothing told you it was
        // grabbable, which is most of "the handle is in the wrong place". Now
        // it draws the divider itself: a hairline at rest, the full grab area
        // lighting up on hover, with the cursor confirming it. The hit area is
        // taller than the line and sits entirely ABOVE the next section header,
        // so it never steals the header's collapse click.
        className="group h-2 flex items-center cursor-row-resize"
      >
        <span
          aria-hidden
          className="w-full h-px bg-[rgb(var(--border))] group-hover:h-1 group-hover:bg-[rgb(var(--accent))]/60 transition-all"
        />
      </div>}
        </>
      )}
    </>
  )
  return resizableSections ? <ResizableSidebarSection label="Recent" collapsed={collapsed} onCollapsedChange={v => { if (v !== collapsed) toggleCollapsed() }} defaultHeight={`${visibleRows * ROW_HEIGHT_PX + 44}px`}>{content}</ResizableSidebarSection> : <div>{content}</div>
}
