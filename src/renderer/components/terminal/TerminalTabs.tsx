import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TerminalTab } from '../../stores/terminalStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { leaves, type PaneKind, type SplitDirection } from '../../utils/splitTree'
import { TAB_COLORS, swatchForColorId } from '../../utils/tabColors'
import { useCollapsedGroups, useGroupColors } from '../../utils/groupPrefs'
import { VIEW_TAB_META } from '../../utils/viewTabMeta'
import { GroupContextMenu } from '../shared/GroupContextMenu'
import { ProviderMark } from '../shared/ProviderMark'
import { providerOfTab } from '../../lib/provider-of'
import { TabContextMenu } from './TabContextMenu'
import { kbd } from '../../lib/platform'
import { useAgentAvailable } from '../../lib/agent-availability'
import { DRAG_GUTTER } from '../../lib/dragRegion'
import { useShowGroupsInTabStrip } from '../../lib/show-groups-in-strip'
import { leadRoleTitle, lastTaskHover } from '../../../shared/lead-title'
import { FEATURES } from '../../../shared/feature-flags'

interface Props {
  tabs: TerminalTab[]
  activeId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  /** Optional — when omitted, the new-tab "+" button is hidden (e.g. the
   *  preview panel, where tabs are opened by previewing files, not by "+"). */
  onNew?: (kind?: PaneKind) => void
  /** Optional — when provided, the new-tab menu also shows "Add to current tab"
   *  options that split the active pane. Undefined disables the section. */
  onSplit?: (direction: SplitDirection, kind: PaneKind) => void
  onTile?: (rows: number, cols: number) => void
  /** Called with the new id ordering after a drag-drop completes. */
  onReorder?: (newOrder: string[]) => void
  /** Domains list — used by tab right-click "move to project" submenu. */
  domains?: import('../../../shared/types').Domain[]
  /** Optional element rendered immediately after the last tab, inside the
   *  scrollable tab list — a Chrome-style "+" lives here in the preview panel. */
  renderTrailing?: ReactNode
  /** Project this strip belongs to. Scopes group collapse state and color
   *  overrides to the same per-domain keys the sidebar tree uses, so the two
   *  surfaces show the same groups the same way. Omitted by the right-side
   *  preview panel, whose tabs aren't project-scoped — those groups fall back
   *  to a shared bucket. */
  domainId?: string
}

// Cap layouts at 9 panes — beyond that, individual terminals are too small
// to be useful and the system gets sluggish.
const LAYOUTS: Array<{ rows: number; cols: number; label: string }> = [
  { rows: 1, cols: 2, label: '1 × 2' },
  { rows: 2, cols: 1, label: '2 × 1' },
  { rows: 2, cols: 2, label: '2 × 2' },
  { rows: 1, cols: 3, label: '1 × 3' },
  { rows: 3, cols: 1, label: '3 × 1' },
  { rows: 2, cols: 3, label: '2 × 3' },
  { rows: 3, cols: 3, label: '3 × 3' },
]

/** The strip reads presentation fields only; archived-tier metadata is not a layout input. */
export function TerminalTabs(props: Props) {
  const latest = useRef(props); latest.current = props
  const callbacks = useMemo(() => ({
    onSelect: (id: string) => latest.current.onSelect(id),
    onClose: (id: string) => latest.current.onClose(id),
    onNew: (kind?: PaneKind) => latest.current.onNew?.(kind),
    onSplit: (direction: SplitDirection, kind: PaneKind) => latest.current.onSplit?.(direction, kind),
    onTile: (rows: number, cols: number) => latest.current.onTile?.(rows, cols),
    onReorder: (ids: string[]) => latest.current.onReorder?.(ids),
  }), [])
  // N3 (359): the chip's name reads a lead's identity and the human's names (`leadRoleTitle`), so they are part of the key.
  const presentation = JSON.stringify(props.tabs.map(tab => [tab.id, tab.title, tab.userRenamed, tab.cwd, tab.domainId, tab.colorId, tab.group,
    leaves(tab.tree).map(leaf => [leaf.id, leaf.paneKind, leaf.viewKind, leaf.userTitle, leaf.agentIdentity?.name, leaf.agentIdentity?.role, leaf.agentIdentity?.source])]))
  // The row is intentionally stable when fields that the strip never reads change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tabs = useMemo(() => props.tabs, [presentation])
  return <StableTerminalTabs {...props} tabs={tabs} onSelect={callbacks.onSelect} onClose={callbacks.onClose}
    onNew={props.onNew ? callbacks.onNew : undefined} onSplit={props.onSplit ? callbacks.onSplit : undefined}
    onTile={props.onTile ? callbacks.onTile : undefined} onReorder={props.onReorder ? callbacks.onReorder : undefined} />
}
const StableTerminalTabs = memo(TerminalTabsView)

function TerminalTabsView({ tabs, activeId, onSelect, onClose, onNew, onSplit, onTile, onReorder, domains, renderTrailing, domainId }: Props) {
  const [layoutOpen, setLayoutOpen] = useState(false)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  // Codex entries grey out when the `codex` CLI isn't on PATH (availability
  // is probed once per app run in main). Claude gets no such gate — the
  // workspace is Claude-first and its install status has richer UI elsewhere.
  const codexAvailable = useAgentAvailable('codex')
  const antigravityAvailable = useAgentAvailable('antigravity')
  // Reorder drag state — which tab we're dragging, and which insertion slot
  // the pointer is over. Slot N means "drop before tab at index N"; slot
  // tabs.length means "drop after the last tab".
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropSlot, setDropSlot] = useState<number | null>(null)

  // Group state is scoped per project and shared with the sidebar tree via
  // `groupPrefs` — recolor a group in either surface and both repaint. Collapse
  // is per-surface: folding a group here is about reclaiming horizontal width,
  // which has nothing to do with folding its subtree in the sidebar.
  const groupScope = domainId ?? '__panel__'
  const groupColors = useGroupColors(groupScope)
  const { collapsed, toggle: toggleGroup } = useCollapsedGroups('strip', groupScope)
  const setTabGroupInStore = useTerminalStore((s) => s.setTabGroup)
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; group: string } | null>(null)

  // Render the strip with each group's members CONTIGUOUS — pulled together at
  // the position of the group's first member, ungrouped tabs kept in place. The
  // drop-index math below operates on array position, so a group stored
  // non-contiguously (a stray tab wedged between members) would otherwise make
  // intra-group reorder gestures land on the wrong slot. For an already-
  // contiguous strip (the normal case) this is identical to `tabs`.
  const orderedTabs = useMemo(() => {
    const seen = new Set<string>()
    const out: TerminalTab[] = []
    for (const t of tabs) {
      const g = t.group?.trim()
      if (!g) {
        out.push(t)
        continue
      }
      if (seen.has(g)) continue
      seen.add(g)
      for (const m of tabs) if (m.group?.trim() === g) out.push(m)
    }
    return out
  }, [tabs])

  // GROUPS IN THE STRIP ARE OPT-IN (ui.showGroupsInTabStrip, default off).
  //
  // They were here once and were removed (eeacc54): the pills ate horizontal
  // width and competed with the tabs. The counter-argument is equally real —
  // the sidebar draws a group folder while the strip shows the same tabs flat,
  // so a project with an open group reads as ungrouped up top. Rather than
  // pick a winner, the flag decides, and OFF is the default so the look that
  // was chosen deliberately is what you keep.
  //
  // The gate lives in stripItems and nowhere else. With it off every tab
  // becomes a loose item, which is byte-for-byte the flat strip — one render
  // path, not two that can drift. Everything downstream (drop-slot maths,
  // lastVisibleIndex, the chip props) is defined over the full ordered list
  // and is indifferent to which shape it got.
  const showGroups = useShowGroupsInTabStrip()

  // What the strip actually draws: loose tabs stand alone, and each group folds
  // into ONE item sitting at its first member. Every member keeps its
  // `orderedTabs` index, so all the drop-slot arithmetic below is defined over
  // the FULL list and never shifts when a group collapses — that coupling is
  // what made the previous version of this drop the group UI.
  const stripItems = useMemo<StripItem[]>(() => {
    const items: StripItem[] = []
    const seen = new Set<string>()
    orderedTabs.forEach((tab, index) => {
      const g = showGroups ? tab.group?.trim() : undefined
      if (!g) {
        items.push({ kind: 'tab', tab, index })
        return
      }
      if (seen.has(g)) return
      seen.add(g)
      items.push({
        kind: 'group',
        name: g,
        members: orderedTabs
          .map((t, i) => ({ tab: t, index: i }))
          .filter((m) => m.tab.group?.trim() === g),
      })
    })
    return items
  }, [orderedTabs, showGroups])

  // The "drop at the very end" bar hangs off the last tab that's actually on
  // screen. Anchoring it to `orderedTabs.length - 1` breaks when the final tab
  // sits inside a collapsed group: nothing is rendered there, so the drop
  // target gives no feedback. A collapsed group still shows its active member
  // (see GroupStrip), which is why that case counts as visible.
  const lastVisibleIndex = useMemo(() => {
    for (let i = orderedTabs.length - 1; i >= 0; i--) {
      const g = orderedTabs[i].group?.trim()
      if (!g || !collapsed.has(g) || orderedTabs[i].id === activeId) return i
    }
    return -1
  }, [orderedTabs, collapsed, activeId])

  // Horizontal-scroll state for the tab strip. Tabs never shrink (see the
  // `flexShrink: 0` on each chip); once their combined width exceeds the strip
  // the overflow scrolls, and the ‹ › arrows below appear to page through it.
  const stripRef = useRef<HTMLDivElement>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  const updateScrollState = useCallback(() => {
    const el = stripRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    // 1px slack absorbs sub-pixel rounding so the arrows don't flicker at the ends.
    setCanScrollLeft(el.scrollLeft > 1)
    setCanScrollRight(el.scrollLeft < maxScroll - 1)
  }, [])

  // Archive/work-clock changes replace a tab's tree without changing its chip.
  // Only the chip's width inputs invalidate the synchronous overflow read.
  const stripGeometry = useMemo(() => JSON.stringify(orderedTabs.map(tab => {
    const panes = leaves(tab.tree)
    return [tab.id, tab.title, tab.group, panes.length, providerOfTab(tab),
      panes.length === 1 && panes[0].paneKind === 'view' ? panes[0].viewKind : null]
  })), [orderedTabs])

  // Recompute when the strip resizes (window/panel) or the tab set changes
  // (add/remove/rename, group collapse) — both move the overflow boundary.
  // useLayoutEffect so the arrows are correct on the first painted frame
  // (a plain effect would flash them in a frame late on mount/overflow change).
  useLayoutEffect(() => {
    updateScrollState()
  }, [updateScrollState, stripGeometry, collapsed, showGroups, activeId])

  useLayoutEffect(() => {
    const el = stripRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateScrollState())
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateScrollState])

  function scrollStrip(dir: -1 | 1) {
    // Page by most of the visible width, leaving a sliver of overlap for context.
    stripRef.current?.scrollBy({ left: dir * stripRef.current.clientWidth * 0.8, behavior: 'smooth' })
  }

  function handleDrop(slot: number) {
    if (!onReorder || !draggingId) return
    const fromIndex = orderedTabs.findIndex((t) => t.id === draggingId)
    if (fromIndex === -1) return
    const without = orderedTabs.filter((t) => t.id !== draggingId).map((t) => t.id)
    // When dragging FROM before the slot, removing the source shifts the
    // target slot down by one. After-last (slot === length) maps to end.
    const adjusted = fromIndex < slot ? slot - 1 : slot
    const newOrder = [
      ...without.slice(0, adjusted),
      draggingId,
      ...without.slice(adjusted),
    ]
    if (!newOrder.every((id, i) => orderedTabs[i]?.id === id)) onReorder(newOrder)
    setDraggingId(null)
    setDropSlot(null)
  }

  const groupNames = Array.from(
    new Set(tabs.map((t) => t.group?.trim()).filter((g): g is string => !!g)),
  ).sort((a, b) => a.localeCompare(b))

  // One prop bundle per chip, built the same way whether the chip is loose or
  // inside a group — the two used to be separate copies of ~25 props and drifted.
  const chipProps = (tab: TerminalTab, index: number) => ({
    tab,
    isActive: tab.id === activeId,
    onSelect: () => onSelect(tab.id),
    onClose: () => onClose(tab.id),
    siblingTabIds: orderedTabs.map((t) => t.id).filter((id) => id !== tab.id),
    domains,
    groupNames,
    draggable: !!onReorder,
    isDragging: draggingId === tab.id,
    dropIndicator:
      dropSlot === index
        ? ('before' as const)
        : dropSlot === orderedTabs.length && index === lastVisibleIndex
          ? ('after' as const)
          : null,
    onDragStart: () => {
      setDraggingId(tab.id)
      setDropSlot(null)
    },
    onDragEnd: () => {
      setDraggingId(null)
      setDropSlot(null)
    },
    onDragOverHalf: (half: 'before' | 'after') => {
      if (!draggingId) return
      setDropSlot(half === 'before' ? index : index + 1)
    },
    onDrop: (half: 'before' | 'after') => handleDrop(half === 'before' ? index : index + 1),
  })

  return (
    <div className="hw-top-row hw-top-rule-strong tab-strip draggable-region flex items-center bg-[rgb(var(--bg-panel))] select-none relative">
      {/* Strip + edge arrows share a relative box so the arrows overlay the
          tab edges instead of taking flex space — mounting an arrow no longer
          changes the strip's width (no content jump, no stale scroll target,
          no boundary flicker). */}
      <div className="relative flex-1 min-w-0 self-stretch flex items-center">
        <div
          ref={stripRef}
        onScroll={updateScrollState}
        onWheel={(e) => {
          const el = stripRef.current
          if (!el || el.scrollWidth <= el.clientWidth) return
          // Translate a vertical mouse wheel into horizontal paging so a plain
          // wheel scrolls the strip. Trackpad horizontal (deltaX) is already
          // handled natively by overflow-x.
          if (e.deltaY !== 0) el.scrollLeft += e.deltaY
        }}
        className="flex-1 flex items-center gap-0.5 overflow-x-auto scrollbar-none"
      >
        {/* Groups render as a tinted box wrapping their members, mirroring the
            folder in the sidebar tree — same name, same color, same membership.
            Loose tabs sit at the top level exactly as before. */}
        {stripItems.map((item) =>
          item.kind === 'tab' ? (
            <TabChip key={item.tab.id} {...chipProps(item.tab, item.index)} />
          ) : (
            <GroupStrip
              key={`g:${item.name}`}
              name={item.name}
              members={item.members}
              color={groupColors.resolve(item.name)}
              collapsed={collapsed.has(item.name)}
              activeId={activeId}
              onToggle={() => toggleGroup(item.name)}
              onContextMenu={(x, y) => setGroupMenu({ x, y, group: item.name })}
              onDropTab={(tabId) => {
                // Dropping onto the group tags the tab; `orderedTabs` then pulls
                // it in beside its new siblings, so no reorder call is needed.
                const t = useTerminalStore.getState().tabs[tabId]
                if (t && t.group?.trim() !== item.name) void setTabGroupInStore(tabId, item.name)
              }}
              renderChip={(tab, index) => <TabChip key={tab.id} {...chipProps(tab, index)} />}
            />
          ),
        )}
        {/* Chrome-style trailing slot — sits right after the last tab and
            scrolls with the list (e.g. the preview panel's "+" menu). */}
        {renderTrailing && <div className="flex-shrink-0 flex items-center">{renderTrailing}</div>}
        {/* Tail drop zone — fills remaining space so you can drag a tab
            past the last group/tab to ungroup it and move it to the end. */}
        <div
          className="flex-1 min-w-[32px] self-stretch"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setDropSlot(orderedTabs.length)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropSlot(null)
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
            e.preventDefault()
            const tabId = e.dataTransfer.getData('application/x-hormesis-tab')
            if (tabId) {
              // Ungroup the tab if it was in a group
              const tab = tabs.find((t) => t.id === tabId)
              if (tab?.group) {
                const setTabGroup = useTerminalStore.getState().setTabGroup
                setTabGroup(tabId, null)
              }
              handleDrop(orderedTabs.length)
            }
          }}
        />
        </div>
        {canScrollLeft && <ScrollArrow dir="left" onClick={() => scrollStrip(-1)} />}
        {canScrollRight && <ScrollArrow dir="right" onClick={() => scrollStrip(1)} />}
      </div>

      {/* Window grab handle. The strip IS the title bar on macOS, and it is
          draggable everywhere a tab is not — which is generous with six tabs
          and gone with sixteen: the chips are 29px in a 36px strip, so all
          that is left above them is 3.5px, and the top few pixels of the
          window belong to the OS resize edge anyway. This reserves a fixed
          run outside the scroller so a full strip still has somewhere to
          grab. See lib/dragRegion.ts for why width and not height. */}
      <div className={DRAG_GUTTER} data-drag-gutter aria-hidden />

      <div className="relative flex items-center gap-0.5">
        {onTile && (
          <button
            onClick={() => setLayoutOpen((v) => !v)}
            className="flex-shrink-0 px-1.5 h-6 flex items-center justify-center rounded-md text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title="Tile panes to grid"
          >
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <rect x="0.5" y="0.5" width="4" height="4" stroke="currentColor" />
              <rect x="6.5" y="0.5" width="4" height="4" stroke="currentColor" />
              <rect x="0.5" y="6.5" width="4" height="4" stroke="currentColor" />
              <rect x="6.5" y="6.5" width="4" height="4" stroke="currentColor" />
            </svg>
          </button>
        )}

        {onNew && (
          <button
            onClick={() => onNew()}
            onContextMenu={(e) => {
              e.preventDefault()
              setNewMenuOpen(true)
            }}
            className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-md text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title={`New terminal tab (${kbd('⌘T')}) — right-click for options`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M6 2V10M2 6H10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        )}

        {onNew && (
          <button
            onClick={() => setNewMenuOpen((v) => !v)}
            className="flex-shrink-0 w-3.5 h-6 flex items-center justify-center rounded-md text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title="New tab options"
          >
            <svg width="7" height="7" viewBox="0 0 7 7" fill="none">
              <path d="M1.5 2.5L3.5 4.5L5.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}

        {onNew && newMenuOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setNewMenuOpen(false)} />
            <div className="absolute right-0 top-7 z-50 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl p-1 min-w-[220px]">
              <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] px-2 py-1">
                New tab
              </div>
              <MenuItem
                glyph="▸"
                color="text-[rgb(var(--ok))]"
                label="Shell"
                hint={kbd('⌘T')}
                onClick={() => {
                  onNew('shell')
                  setNewMenuOpen(false)
                }}
              />
              <MenuItem
                glyph="✦"
                color="text-[rgb(var(--accent))]"
                label="Claude"
                hint="auto-resume"
                onClick={() => {
                  onNew('claude')
                  setNewMenuOpen(false)
                }}
              />
              <MenuItem
                glyph="◆"
                color="text-sky-300/80"
                label="Codex"
                hint="openai"
                disabled={!codexAvailable}
                title={codexAvailable ? undefined : 'Codex CLI not found on PATH'}
                onClick={() => {
                  onNew('codex')
                  setNewMenuOpen(false)
                }}
              />
              {FEATURES.antigravity && (
                <MenuItem
                  glyph="▲"
                  color="text-emerald-300/80"
                  label="Antigravity"
                  hint="agy"
                  disabled={!antigravityAvailable}
                  title={antigravityAvailable ? undefined : 'Antigravity CLI not found on PATH'}
                  onClick={() => {
                    onNew('antigravity')
                    setNewMenuOpen(false)
                  }}
                />
              )}
              <MenuItem
                glyph="⌁"
                color="text-cyan-300/80"
                label="SSH…"
                hint="remote"
                onClick={() => {
                  onNew('ssh')
                  setNewMenuOpen(false)
                }}
              />

              {onSplit && (
                <>
                  <div className="h-px bg-[rgb(var(--border))] my-1" />
                  <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] px-2 py-1">
                    Add to current tab
                  </div>
                  <MenuItem
                    glyph="▸"
                    color="text-[rgb(var(--ok))]"
                    label="Shell · split right"
                    hint={kbd('⌘D')}
                    onClick={() => {
                      onSplit('right', 'shell')
                      setNewMenuOpen(false)
                    }}
                  />
                  <MenuItem
                    glyph="▸"
                    color="text-[rgb(var(--ok))]"
                    label="Shell · split down"
                    hint={kbd('⌘⇧D')}
                    onClick={() => {
                      onSplit('down', 'shell')
                      setNewMenuOpen(false)
                    }}
                  />
                  <MenuItem
                    glyph="✦"
                    color="text-[rgb(var(--accent))]"
                    label="Claude · split right"
                    hint={kbd('⌘⌥D')}
                    onClick={() => {
                      onSplit('right', 'claude')
                      setNewMenuOpen(false)
                    }}
                  />
                  <MenuItem
                    glyph="✦"
                    color="text-[rgb(var(--accent))]"
                    label="Claude · split down"
                    hint={kbd('⌘⌥⇧D')}
                    onClick={() => {
                      onSplit('down', 'claude')
                      setNewMenuOpen(false)
                    }}
                  />
                  <MenuItem
                    glyph="◆"
                    color="text-sky-300/80"
                    label="Codex · split right"
                    disabled={!codexAvailable}
                    title={codexAvailable ? undefined : 'Codex CLI not found on PATH'}
                    onClick={() => {
                      onSplit('right', 'codex')
                      setNewMenuOpen(false)
                    }}
                  />
                  <MenuItem
                    glyph="◆"
                    color="text-sky-300/80"
                    label="Codex · split down"
                    disabled={!codexAvailable}
                    title={codexAvailable ? undefined : 'Codex CLI not found on PATH'}
                    onClick={() => {
                      onSplit('down', 'codex')
                      setNewMenuOpen(false)
                    }}
                  />
                  {FEATURES.antigravity && (
                    <>
                      <MenuItem
                        glyph="▲"
                        color="text-emerald-300/80"
                        label="Antigravity · split right"
                        disabled={!antigravityAvailable}
                        title={antigravityAvailable ? undefined : 'Antigravity CLI not found on PATH'}
                        onClick={() => {
                          onSplit('right', 'antigravity')
                          setNewMenuOpen(false)
                        }}
                      />
                      <MenuItem
                        glyph="▲"
                        color="text-emerald-300/80"
                        label="Antigravity · split down"
                        disabled={!antigravityAvailable}
                        title={antigravityAvailable ? undefined : 'Antigravity CLI not found on PATH'}
                        onClick={() => {
                          onSplit('down', 'antigravity')
                          setNewMenuOpen(false)
                        }}
                      />
                    </>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {layoutOpen && onTile && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setLayoutOpen(false)} />
            <div className="absolute right-0 top-7 z-50 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl p-1 min-w-[140px]">
              <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] px-2 py-1">
                Tile panes
              </div>
              {LAYOUTS.map((l) => (
                <button
                  key={l.label}
                  onClick={() => {
                    onTile(l.rows, l.cols)
                    setLayoutOpen(false)
                  }}
                  className="w-full flex items-center justify-between px-2 py-1 text-xs text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))] rounded transition-colors"
                >
                  <span>{l.label}</span>
                  <span className="text-[10px] text-[rgb(var(--fg-faint))]">{l.rows * l.cols} panes</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Same menu the sidebar's group header opens — rename, recolor, dissolve
          — so a group behaves identically wherever you right-click it. */}
      {groupMenu && (
        <GroupContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          group={groupMenu.group}
          currentColorId={groupColors.colorIdOf(groupMenu.group)}
          onRename={(next) => {
            for (const t of tabs) {
              if (t.group?.trim() === groupMenu.group) void setTabGroupInStore(t.id, next)
            }
          }}
          onDissolve={() => {
            for (const t of tabs) {
              if (t.group?.trim() === groupMenu.group) void setTabGroupInStore(t.id, null)
            }
          }}
          onSetColor={(colorId) => groupColors.setColor(groupMenu.group, colorId)}
          onClose={() => setGroupMenu(null)}
        />
      )}
    </div>
  )
}

// ── Tab groups in the strip ───────────────────────────────────────────────

type StripItem =
  | { kind: 'tab'; tab: TerminalTab; index: number }
  | { kind: 'group'; name: string; members: Array<{ tab: TerminalTab; index: number }> }

/**
 * A group's run of tabs, wrapped in a tinted box with a header chip.
 *
 * The header stays deliberately quiet — a color dot, the name at muted weight,
 * and a count — because in a horizontal strip a loud group label competes with
 * the tabs it labels. Collapsing folds the run away to reclaim width, which is
 * the whole reason groups earn their place up here.
 */
function GroupStrip({
  name,
  members,
  color,
  collapsed,
  activeId,
  onToggle,
  onContextMenu,
  onDropTab,
  renderChip,
}: {
  name: string
  members: Array<{ tab: TerminalTab; index: number }>
  color: string
  collapsed: boolean
  activeId: string | null
  onToggle: () => void
  onContextMenu: (x: number, y: number) => void
  onDropTab: (tabId: string) => void
  renderChip: (tab: TerminalTab, index: number) => ReactNode
}) {
  const [dragOver, setDragOver] = useState(false)
  const containsActive = members.some((m) => m.tab.id === activeId)
  // A collapsed group still shows its active member. Hiding it would leave the
  // strip with nothing highlighted while that very tab fills the pane below —
  // you'd be looking at a terminal the tab bar claims isn't open.
  const shown = collapsed ? members.filter((m) => m.tab.id === activeId) : members

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      setDragOver(true)
    },
    onDragLeave: (e: React.DragEvent) => {
      if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return
      setDragOver(false)
    },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
      e.preventDefault()
      e.stopPropagation()
      const tabId = e.dataTransfer.getData('application/x-hormesis-tab')
      if (tabId) onDropTab(tabId)
      setDragOver(false)
    },
  }

  return (
    <div
      className="flex flex-shrink-0 items-center gap-0.5 rounded-md pl-0.5 pr-1 py-[2px] relative"
      style={{
        backgroundColor: `${color}1A`,
        boxShadow: `inset 0 0 0 1px ${dragOver ? color : `${color}33`}`,
      }}
      {...dropHandlers}
    >
      <button
        onClick={onToggle}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContextMenu(e.clientX, e.clientY)
        }}
        className={`flex items-center gap-1.5 px-1.5 py-1 text-[10px] rounded transition-colors cursor-pointer select-none flex-shrink-0 max-w-[140px] hover:bg-[rgb(var(--bg-panel))]/50 ${
          containsActive ? 'text-[rgb(var(--fg))] font-semibold' : 'text-[rgb(var(--fg-muted))] font-medium'
        }`}
        title={`${collapsed ? 'Expand' : 'Collapse'} group “${name}” (${members.length} tab${
          members.length !== 1 ? 's' : ''
        }) — drop a tab here to add it, right-click to rename or recolor`}
      >
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
        {/* Horizontal disclosure: ▸ collapsed (the run is folded away to the
            right), ◂ expanded (click folds it back into the header). A ▾ here
            read as a dropdown and didn't match the strip's sideways growth. */}
        <svg
          width="8"
          height="8"
          viewBox="0 0 8 8"
          fill="none"
          className={`flex-shrink-0 transition-transform ${collapsed ? '' : 'rotate-180'}`}
        >
          <path d="M2 1L6 4L2 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="truncate tracking-wide">{name}</span>
        <span
          className="flex-shrink-0 text-[9px] font-mono px-1 rounded tabular-nums"
          style={{ backgroundColor: `${color}30`, color }}
        >
          {members.length}
        </span>
      </button>
      {shown.map((m) => renderChip(m.tab, m.index))}
    </div>
  )
}

// ── Single tab ────────────────────────────────────────────────────────────

interface TabChipProps {
  tab: TerminalTab
  isActive: boolean
  onSelect: () => void
  onClose: () => void
  /** Context-menu support — sibling tabs (for "close others") and the
   *  domain list (for "move to project"). When omitted, the menu still
   *  renders but those actions are disabled. */
  siblingTabIds?: string[]
  domains?: import('../../../shared/types').Domain[]
  /** Distinct group names already used in this project (for "Move to group"). */
  groupNames?: string[]
  /** Drag-reorder support — all optional. When `draggable` is true, the chip
   *  becomes HTML5-draggable and emits hover/drop signals to the parent. */
  draggable?: boolean
  isDragging?: boolean
  dropIndicator?: 'before' | 'after' | null
  onDragStart?: () => void
  onDragEnd?: () => void
  onDragOverHalf?: (half: 'before' | 'after') => void
  onDrop?: (half: 'before' | 'after') => void
}

function TabChip({
  tab,
  isActive,
  onSelect,
  onClose,
  siblingTabIds,
  domains,
  groupNames,
  draggable,
  isDragging,
  dropIndicator,
  onDragStart,
  onDragEnd,
  onDragOverHalf,
  onDrop,
}: TabChipProps) {
  const renameTabByUser = useTerminalStore((s) => s.renameTabByUser)
  const setTabColor = useTerminalStore((s) => s.setTabColor)
  const setTabGroup = useTerminalStore((s) => s.setTabGroup)

  const [editing, setEditing] = useState(false)
  // N3 (359): a role lead's chip is named by its role; its title (the last task) moves to the hover (a chip is too
  // narrow to carry it as well).
  const roleTitle = leadRoleTitle(tab)
  const shown = roleTitle?.label ?? tab.title
  const [draft, setDraft] = useState(shown)
  const [colorPickerOpen, setColorPickerOpen] = useState(false)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const treeLeaves = leaves(tab.tree)
  const paneCount = treeLeaves.length
  // A view-pane tab is one whose sole leaf renders an app view (Tasks/Daily).
  // Split tabs (paneCount > 1) are treated as regular terminals.
  const soleLeaf = paneCount === 1 ? treeLeaves[0] : undefined
  const provider = providerOfTab(tab)
  const viewMeta =
    soleLeaf?.paneKind === 'view' && soleLeaf.viewKind
      ? VIEW_TAB_META[soleLeaf.viewKind]
      : undefined
  // View tabs show their fixed category accent; terminal tabs use the
  // user/palette color.
  const swatch = viewMeta?.accent ?? swatchForColorId(tab.colorId)

  useEffect(() => {
    // Live titles may change while an agent works; the human owns the draft.
    if (!editing) setDraft(shown)
  }, [shown, editing])

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [editing])

  // When this tab becomes active, make sure it's on-screen — selecting a tab
  // that's scrolled out of view (keyboard shortcut, new tab) pages the strip
  // to it. `inline: 'nearest'` scrolls horizontally only if needed.
  useEffect(() => {
    if (isActive) rootRef.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [isActive])

  function commit() {
    setEditing(false)
    const trimmed = draft.trim()
    // Confirming an unchanged label still claims it against future OSC titles.
    void renameTabByUser(tab.id, trimmed)
  }

  function cancel() {
    setEditing(false)
    setDraft(shown)
  }

  function handleDragOver(e: React.DragEvent) {
    if (!draggable || !onDragOverHalf) return
    // Only react if our own reorder drag is in flight (the dataTransfer has
    // our payload type). Skip when external drags (e.g. plan items) pass over.
    if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const half: 'before' | 'after' =
      e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    onDragOverHalf(half)
  }

  function handleDropEvent(e: React.DragEvent) {
    if (!draggable || !onDrop) return
    if (!e.dataTransfer.types.includes('application/x-hormesis-tab')) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const half: 'before' | 'after' =
      e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    onDrop(half)
  }

  return (
    <div
      ref={rootRef}
      role="tab"
      aria-selected={isActive}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setCtxMenu({ x: e.clientX, y: e.clientY })
      }}
      draggable={draggable && !editing}
      onDragStart={(e) => {
        if (!draggable) return
        e.dataTransfer.effectAllowed = 'move'
        // Use a custom mime so we can distinguish our tab drags from any
        // future drag sources (e.g. plan items dragging onto the tasks panel).
        e.dataTransfer.setData('application/x-hormesis-tab', tab.id)
        onDragStart?.()
      }}
      onDragEnd={onDragEnd}
      onDragOver={handleDragOver}
      onDrop={handleDropEvent}
      onClick={() => !editing && onSelect()}
      className={`group flex items-center gap-2 pl-3 pr-2.5 py-1.5 text-xs cursor-pointer transition-colors relative overflow-hidden ${
        isActive
          // Active tab merges with the pane chrome below: flat bottom +
          // 1px negative margin so it punches through the strip's
          // border-b, visually connecting to the content area. Chrome /
          // VS Code use the same trick. Top corners stay rounded.
          ? 'text-[rgb(var(--fg))] rounded-t-md mb-[-1px] pb-[7px]'
          : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] rounded-md'
      } ${isDragging ? 'opacity-40' : ''}`}
      style={{
        minWidth: 0,
        maxWidth: 240,
        // Tabs keep their content width and never shrink — once they overflow
        // the strip, the ‹ › arrows scroll to reach the hidden ones.
        flexShrink: 0,
        // Tab body uses its assigned color as a substantial background
        // tint — idle ~30% alpha, active ~62%. At lower alphas the
        // warm-dark palette (amber/ochre/sage/moss/terracotta etc.)
        // all reads as "slightly warm brown" and adjacent tabs blend
        // together. These values make each color clearly distinct
        // across the strip while keeping foreground text readable.
        // Hex 8-digit alpha (Chromium native): `#RRGGBBAA`.
        // View tabs (Tasks/Daily) carry a stronger idle tint so they stand
        // out from the terminal tabs around them even when not selected.
        backgroundColor: `${swatch}${isActive ? 'A0' : viewMeta ? '70' : '4D'}`,
        // View tabs also get a full accent ring so they read as a distinct
        // *kind* of tab, not just a differently-colored terminal. Inset
        // box-shadow keeps layout identical to terminal tabs.
        boxShadow: viewMeta
          ? `inset 0 0 0 1px ${swatch}${isActive ? 'FF' : 'B0'}`
          : undefined,
      }}
      title={roleTitle?.task ? `${lastTaskHover(roleTitle.task)}\n${tab.cwd}` : tab.cwd}
    >
      {/* Drop indicators — a 2px warm-gold vertical bar at the leading or
          trailing edge of the tab, only visible while another tab is being
          dragged over this one. */}
      {dropIndicator === 'before' && (
        <span
          aria-hidden
          className="absolute left-[-1px] top-0 bottom-0 w-0.5 bg-[rgb(var(--accent))] rounded-sm pointer-events-none"
        />
      )}
      {dropIndicator === 'after' && (
        <span
          aria-hidden
          className="absolute right-[-1px] top-0 bottom-0 w-0.5 bg-[rgb(var(--accent))] rounded-sm pointer-events-none"
        />
      )}
      {/* Left accent stripe — tab's color, 2px wide. Combined with the
          background tint, makes tabs distinguishable at a glance even
          across long strips. Active state lifts opacity. Click opens
          the color picker. */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          // View tabs have a fixed category accent — the picker would set a
          // color that never shows, so it's disabled for them.
          if (viewMeta) return
          setColorPickerOpen((v) => !v)
        }}
        className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-sm transition-opacity"
        style={{
          backgroundColor: swatch,
          opacity: isActive ? 1 : 0.65,
          cursor: viewMeta ? 'default' : undefined,
        }}
        title={viewMeta ? undefined : 'Change tab color'}
        aria-label={viewMeta ? undefined : 'Change tab color'}
      />

      {viewMeta && !editing && (
        <span
          className="flex-shrink-0 flex items-center"
          style={{ color: swatch, opacity: isActive ? 1 : 0.85 }}
          aria-hidden
        >
          <viewMeta.Icon />
        </span>
      )}

      {/* 357: before a name the mark keeps ONE gap, 0.3em, here too (the chip's own 8 px flex gap made it 0.67em). */}
      {provider && <ProviderMark provider={provider} className="pm-in-gap-2" />}

      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') commit()
            else if (e.key === 'Escape') cancel()
          }}
          onBlur={commit}
          onClick={(e) => e.stopPropagation()}
          className="bg-transparent border-b border-[rgb(var(--accent))] focus:outline-none text-xs flex-1 min-w-0 py-0.5"
          spellCheck={false}
        />
      ) : (
        <span
          onDoubleClick={(e) => {
            e.stopPropagation()
            setEditing(true)
          }}
          className={`truncate ${viewMeta ? 'font-semibold tracking-wide' : ''}`}
        >
          {shown || 'untitled'}
        </span>
      )}

      {paneCount > 1 && !editing && (
        <span
          className="flex-shrink-0 text-[9px] font-mono px-1 rounded bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg-muted))]"
          title={`${paneCount} panes`}
        >
          ⊞{paneCount}
        </span>
      )}

      {!editing && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          className={`flex-shrink-0 w-3.5 h-3.5 flex items-center justify-center rounded-sm text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--border-strong))] transition-opacity ${
            isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
          title="Close tab"
        >
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
            <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      )}

      {colorPickerOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setColorPickerOpen(false)} />
          <div
            className="absolute left-0 top-7 z-50 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] mb-1.5">
              Tab color
            </div>
            <div className="grid grid-cols-4 gap-1">
              {TAB_COLORS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    setTabColor(tab.id, c.id)
                    setColorPickerOpen(false)
                  }}
                  className={`w-5 h-5 rounded transition-transform hover:scale-110 ${
                    c.id === tab.colorId ? 'ring-1 ring-offset-1 ring-offset-[rgb(var(--bg-elev))] ring-[rgb(var(--fg))]' : ''
                  }`}
                  style={{ backgroundColor: c.swatch }}
                  title={c.name}
                  aria-label={c.name}
                />
              ))}
            </div>
          </div>
        </>
      )}

      {ctxMenu && (
        <TabContextMenu
          tabId={tab.id}
          tabTitle={tab.title}
          tabColorId={tab.colorId ?? null}
          projectId={tab.domainId}
          siblingTabIds={siblingTabIds ?? []}
          domains={domains ?? []}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onClose={() => setCtxMenu(null)}
          onRename={() => setEditing(true)}
          onSetColor={(c) => setTabColor(tab.id, c)}
          onCloseTab={onClose}
          onCloseOthers={() => {
            for (const id of siblingTabIds ?? []) {
              if (id !== tab.id) {
                void window.workspace.tabs.remove(id).catch(() => undefined)
              }
            }
          }}
          onMoveToProject={async (domainId) => {
            try {
              await window.workspace.tabs.moveToDomain(tab.id, domainId)
            } catch (err) {
              console.error('[TabChip] moveToDomain failed', err)
            }
          }}
          currentGroup={tab.group ?? null}
          existingGroups={groupNames ?? []}
          onSetGroup={(g) => setTabGroup(tab.id, g)}
          onRestartTab={async () => {
            try {
              await window.workspace.tabs.restartTab(tab.id)
            } catch (err) {
              console.error('[TabChip] restartTab failed', err)
            }
          }}
        />
      )}
    </div>
  )
}

// ── Group header chip ─────────────────────────────────────────────────────


// ── Overflow scroll arrow ─────────────────────────────────────────────────
//
// Absolutely positioned over the strip's leading/trailing edge (not a flex
// sibling), so showing or hiding an arrow never changes the strip's width.
// That's what keeps a click from jumping the content and keeps the smooth-
// scroll page distance (0.8 × clientWidth) accurate. A gradient fades the tab
// beneath the arrow so the chevron stays legible over it.

function ScrollArrow({ dir, onClick }: { dir: 'left' | 'right'; onClick: () => void }) {
  const left = dir === 'left'
  return (
    <button
      onClick={onClick}
      aria-label={left ? 'Scroll tabs left' : 'Scroll tabs right'}
      title={left ? 'Scroll tabs left' : 'Scroll tabs right'}
      className={`absolute inset-y-0 z-10 flex items-center text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] transition-colors ${
        left ? 'left-0 justify-start pl-0.5 pr-3' : 'right-0 justify-end pl-3 pr-0.5'
      }`}
      style={{ background: `linear-gradient(to ${left ? 'right' : 'left'}, rgb(var(--bg-panel)) 55%, transparent)` }}
    >
      {/* One chevron path, mirrored for the right arrow. */}
      <svg width="7" height="7" viewBox="0 0 8 8" fill="none" className={left ? '' : 'rotate-180'}>
        <path d="M5 1L2 4L5 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )
}

function MenuItem({
  glyph,
  color,
  label,
  hint,
  disabled,
  title,
  onClick,
}: {
  glyph: string
  color: string
  label: string
  hint?: string
  /** Greyed out + non-clickable (e.g. the agent's CLI isn't installed). */
  disabled?: boolean
  /** Tooltip — used to explain WHY an item is disabled. */
  title?: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`w-full flex items-center gap-2 px-2 py-1 text-xs rounded transition-colors ${
        disabled
          ? 'text-[rgb(var(--fg-faint))] opacity-50 cursor-not-allowed'
          : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))]'
      }`}
    >
      <span className={`text-[11px] ${disabled ? '' : color}`}>{glyph}</span>
      <span className="flex-1 text-left">{label}</span>
      {hint && <span className="text-[10px] text-[rgb(var(--fg-faint))] font-mono">{hint}</span>}
    </button>
  )
}
