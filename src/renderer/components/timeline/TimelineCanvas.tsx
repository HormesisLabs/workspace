import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * Pure timeline visualization shared by the per-project plan timeline and the
 * cross-project workspace timeline. Renders dated items on a horizontal axis
 * (past on the left, today as a vertical accent line in the middle, future on
 * the right) and undated items in a "Backlog" tray below the axis.
 *
 * No data fetching, no IPC — the caller passes a fully-resolved list of items.
 * The component owns its zoom/hover state; the parent owns selection.
 */

export type TimelineStatus = 'past' | 'today' | 'future' | 'done'

export interface TimelineItem {
  id: string
  label: string
  /** null = item has no date → lands in the Backlog tray. */
  date: Date | null
  status: TimelineStatus
  /** Optional project context — color used for the dot when set. */
  project?: { id: string; name: string; color?: string }
  /** Free-form payload returned by onItemClick. */
  meta?: unknown
  /** Optional group membership. Items belonging to a group hide when the
   *  group is collapsed. Items without a groupId always render. */
  groupId?: string
}

export interface TimelineGroup {
  id: string
  label: string
  /** Item ids belonging to this group. Used to compute the bar's date span
   *  and to hide/show child dots on collapse. */
  itemIds: string[]
  /** Optional explicit color for the bar; falls back to muted token. */
  color?: string
}

interface Props {
  items: TimelineItem[]
  /** Optional hierarchical groups. Each group renders as a horizontal bar
   *  above the axis spanning min(itemIds.date)..max(itemIds.date). Bars
   *  are clickable to collapse/expand their child items. */
  groups?: TimelineGroup[]
  /** Visible window. Defaults: 14d past → 30d future from today. */
  range?: { from: Date; to: Date }
  onItemClick?: (item: TimelineItem) => void
  /** Header label rendered above the axis. */
  title?: string
  /** Right-aligned slot in the header for toggle buttons / actions. */
  headerSlot?: React.ReactNode
  /** Drag source: if provided, each item is draggable and this fires on
   *  drag start. Used so plan items remain draggable into Tasks panel. */
  onItemDragStart?: (item: TimelineItem, e: React.DragEvent<HTMLDivElement>) => void
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

function defaultRange(): { from: Date; to: Date } {
  const today = startOfDay(new Date())
  return {
    from: new Date(today.getTime() - 14 * ONE_DAY_MS),
    to: new Date(today.getTime() + 30 * ONE_DAY_MS),
  }
}

function formatShortDate(d: Date): string {
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Bucket items by their day so co-dated items can stack vertically. */
function stackByDay(items: TimelineItem[]): Map<number, TimelineItem[]> {
  const out = new Map<number, TimelineItem[]>()
  for (const it of items) {
    if (!it.date) continue
    const dayKey = startOfDay(it.date).getTime()
    const arr = out.get(dayKey) ?? []
    arr.push(it)
    out.set(dayKey, arr)
  }
  return out
}

export function TimelineCanvas({
  items,
  groups,
  range,
  onItemClick,
  title,
  headerSlot,
  onItemDragStart,
}: Props) {
  const { from: baseFrom, to: baseTo } = range ?? defaultRange()
  const today = startOfDay(new Date())
  // Pan offset (ms). Drag/shift-wheel shifts the visible window without
  // changing the base range — base stays as the "default home" we return
  // to on double-click. The effective window is base + offset.
  const [viewOffsetMs, setViewOffsetMs] = useState(0)
  const from = useMemo(() => new Date(baseFrom.getTime() + viewOffsetMs), [baseFrom, viewOffsetMs])
  const to = useMemo(() => new Date(baseTo.getTime() + viewOffsetMs), [baseTo, viewOffsetMs])
  const totalMs = to.getTime() - from.getTime()
  const [hovered, setHovered] = useState<string | null>(null)
  const axisRef = useRef<HTMLDivElement | null>(null)
  // Drag-to-pan state. We use refs (not React state) so the move handler
  // doesn't trigger renders on every pixel — only when offset commits.
  const dragRef = useRef<{ startX: number; startOffset: number } | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  // Collapse state lives in the component — keyed by group.id. Default
  // (no entry) = expanded, so users see data on first render.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const allCollapsed = useMemo(() => {
    if (!groups || groups.length === 0) return false
    return groups.every((g) => collapsed[g.id])
  }, [collapsed, groups])

  // ── Pan + zoom-reset interactions ───────────────────────────────────
  // Mousedown on the axis background starts a pan; mousemove translates
  // the offset; mouseup ends it. Dots have their own pointer handlers and
  // their HTML5 drag (for plan→tasks) preempts this since the mousedown
  // lands on them, not the background.
  useEffect(() => {
    if (!isDragging) return
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current || !axisRef.current) return
      const width = axisRef.current.clientWidth
      if (width <= 0) return
      const dxPx = e.clientX - dragRef.current.startX
      // Dragging RIGHT should move the view LEFT in time (revealing past),
      // so negate dxPx → ms.
      const dxMs = -(dxPx / width) * (baseTo.getTime() - baseFrom.getTime())
      setViewOffsetMs(dragRef.current.startOffset + dxMs)
    }
    const onUp = () => {
      dragRef.current = null
      setIsDragging(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [isDragging, baseFrom, baseTo])

  function handleAxisMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    // Only start a pan if the press lands on the axis background itself,
    // not on a child item or interactive element. e.target === currentTarget
    // narrows to "the bare axis div".
    if (e.target !== e.currentTarget) return
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startOffset: viewOffsetMs }
    setIsDragging(true)
  }

  function handleAxisWheel(e: React.WheelEvent<HTMLDivElement>) {
    // Trackpads: deltaX directly means horizontal scroll. Mice: shift+deltaY.
    const dx = e.deltaX !== 0 ? e.deltaX : e.shiftKey ? e.deltaY : 0
    if (dx === 0) return
    e.preventDefault()
    const width = e.currentTarget.clientWidth
    if (width <= 0) return
    const dxMs = (dx / width) * (baseTo.getTime() - baseFrom.getTime())
    setViewOffsetMs((v) => v + dxMs)
  }

  function handleAxisDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return
    setViewOffsetMs(0)
  }

  function toggleGroup(id: string) {
    setCollapsed((c) => ({ ...c, [id]: !c[id] }))
  }
  function setAllCollapsed(value: boolean) {
    if (!groups) return
    const next: Record<string, boolean> = {}
    for (const g of groups) next[g.id] = value
    setCollapsed(next)
  }

  // Compute bar spans for groups based on the date range of their items.
  const groupBars = useMemo(() => {
    if (!groups) return []
    const itemMap = new Map(items.map((it) => [it.id, it]))
    return groups
      .map((g) => {
        const dates: Date[] = []
        for (const id of g.itemIds) {
          const it = itemMap.get(id)
          if (it?.date) dates.push(it.date)
        }
        if (dates.length === 0) return null
        const min = new Date(Math.min(...dates.map((d) => d.getTime())))
        const max = new Date(Math.max(...dates.map((d) => d.getTime())))
        return { group: g, start: min, end: max }
      })
      .filter((g): g is { group: TimelineGroup; start: Date; end: Date } => !!g)
  }, [groups, items])

  // Item id → containing group id, for hiding items when their group collapses.
  const itemGroupMap = useMemo(() => {
    const m = new Map<string, string>()
    if (!groups) return m
    for (const g of groups) {
      for (const id of g.itemIds) m.set(id, g.id)
    }
    return m
  }, [groups])

  const { backlog, buckets } = useMemo(() => {
    const dated: TimelineItem[] = []
    const backlog: TimelineItem[] = []
    for (const it of items) {
      if (it.date) dated.push(it)
      else backlog.push(it)
    }
    backlog.sort((a, b) => {
      if ((a.status === 'done') !== (b.status === 'done')) {
        return a.status === 'done' ? 1 : -1
      }
      return a.label.localeCompare(b.label)
    })
    return { backlog, buckets: stackByDay(dated) }
  }, [items])

  // Positioning helper: map a date to a 0..1 horizontal ratio across the axis.
  const posFor = (d: Date): number => {
    const clamped = Math.max(from.getTime(), Math.min(to.getTime(), d.getTime()))
    return (clamped - from.getTime()) / totalMs
  }
  const todayPos = posFor(today)

  // Decade-of-days tick marks for orientation. ~5 ticks across the range.
  const ticks = useMemo(() => {
    const out: { date: Date; pos: number }[] = []
    const days = Math.round(totalMs / ONE_DAY_MS)
    const stride = Math.max(1, Math.round(days / 6))
    for (let i = 0; i <= days; i += stride) {
      const d = new Date(from.getTime() + i * ONE_DAY_MS)
      out.push({ date: d, pos: posFor(d) })
    }
    return out
  }, [from, to, totalMs])

  return (
    <div className="flex flex-col h-full bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]">
      {/* Header */}
      <header className="flex items-center justify-between px-3 h-8 border-b border-[rgb(var(--border))] flex-shrink-0">
        <span className="text-[10px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em]">
          {title ?? 'Timeline'}
        </span>
        <div className="flex items-center gap-1">
          {viewOffsetMs !== 0 && (
            <button
              onClick={() => setViewOffsetMs(0)}
              className="px-1.5 h-5 text-[9px] uppercase tracking-wider rounded text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
              title="Recenter on today (double-click axis also works)"
            >
              ↺ Today
            </button>
          )}
          {headerSlot}
        </div>
      </header>

      {/* Group bar strip — only when groups are provided. Each bar spans
          its earliest→latest dated child item. Click toggles its
          collapsed/expanded state, which hides/shows child dots below. */}
      {groupBars.length > 0 && (
        <div className="relative flex-shrink-0 px-4 pt-2 pb-1 border-b border-[rgb(var(--border))] bg-[rgb(var(--bg))]/30">
          {/* Expand-all/collapse-all */}
          <div className="absolute right-2 top-1.5 z-10">
            <button
              onClick={() => setAllCollapsed(!allCollapsed)}
              className="text-[9px] uppercase tracking-wider text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-1.5 h-4 rounded hover:bg-[rgb(var(--bg-elev))] transition-colors"
              title={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
            >
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          </div>
          <div
            className="relative overflow-hidden"
            style={{ height: `${Math.min(groupBars.length * 22 + 8, 200)}px` }}
          >
            {groupBars.map((gb, i) => {
              const startPos = posFor(gb.start)
              const endPos = posFor(gb.end)
              const width = Math.max(0.005, endPos - startPos)
              const isCollapsed = !!collapsed[gb.group.id]
              const barColor = gb.group.color ?? 'rgb(var(--fg-muted))'
              const leftPct = startPos * 100
              const widthPct = Math.max(0.5, width * 100)
              // Twin absolute children — label and bar — share the same
              // horizontal anchor (the bar's start). Label is row-top,
              // bar is row-bottom. Both clipped to the strip's bounds
              // via overflow-hidden on the parent.
              return (
                <div
                  key={gb.group.id}
                  className="contents"
                  onClick={() => toggleGroup(gb.group.id)}
                >
                  {/* Label */}
                  <span
                    className={`absolute text-[9px] font-semibold uppercase tracking-wider whitespace-nowrap transition-colors truncate cursor-pointer ${
                      isCollapsed
                        ? 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]'
                        : 'text-[rgb(var(--fg))]'
                    }`}
                    style={{
                      top: `${i * 22 + 2}px`,
                      left: `calc(${leftPct}% + 16px)`,
                      right: '12px',
                    }}
                    onClick={() => toggleGroup(gb.group.id)}
                    title={`${gb.group.label} · ${gb.group.itemIds.length} items · ${isCollapsed ? 'expand' : 'collapse'}`}
                  >
                    <span className={isCollapsed ? 'opacity-50' : 'opacity-90'}>
                      {isCollapsed ? '▸' : '▾'}
                    </span>{' '}
                    {gb.group.label}
                    <span
                      className={`ml-1 ${
                        isCollapsed ? 'text-[rgb(var(--fg-faint))] opacity-60' : 'text-[rgb(var(--fg-muted))]'
                      }`}
                    >
                      · {gb.group.itemIds.length}
                    </span>
                  </span>
                  {/* Bar — sibling of label, same row, width in % of
                      the strip itself (not parent-relative). */}
                  <div
                    className={`absolute rounded-sm transition-all cursor-pointer ${
                      isCollapsed ? 'opacity-25 h-1' : 'opacity-95 h-1.5'
                    } hover:opacity-100`}
                    style={{
                      top: `${i * 22 + 14}px`,
                      left: `calc(${leftPct}% + 16px)`,
                      width: `calc(${widthPct}% - 4px)`,
                      minWidth: '20px',
                      backgroundColor: barColor,
                    }}
                    onClick={() => toggleGroup(gb.group.id)}
                    title={`${gb.group.label} · ${gb.group.itemIds.length} items`}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Axis area — pannable. Mousedown on the axis background starts a
          drag; shift+wheel or horizontal trackpad also pans. Double-click
          recenters on today. Items / dots / group bars sit absolutely on
          top and have their own pointer handlers, so panning only fires
          on bare background. */}
      <div
        ref={axisRef}
        className={`relative flex-shrink-0 h-[160px] px-4 py-3 border-b border-[rgb(var(--border))] select-none ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onMouseDown={handleAxisMouseDown}
        onWheel={handleAxisWheel}
        onDoubleClick={handleAxisDoubleClick}
        title="Drag to pan · shift+wheel to scroll · double-click to recenter"
      >
        {/* Today vertical line */}
        <div
          className="absolute top-6 bottom-2 w-px bg-[rgb(var(--accent))]/60 pointer-events-none"
          style={{ left: `calc(${todayPos * 100}% + 16px - 0.5px)` }}
          aria-hidden
        />
        {/* Today label — anchored to the bottom edge of the axis area, so
            it never collides with the "Xd past" / "Xd ahead" bookends at top. */}
        <div
          className="absolute bottom-1 text-[9px] font-semibold text-[rgb(var(--accent))] uppercase tracking-wider pointer-events-none"
          style={{ left: `calc(${todayPos * 100}% + 16px)`, transform: 'translateX(-50%)' }}
        >
          today
        </div>

        {/* Horizontal axis line */}
        <div
          className="absolute left-4 right-4 h-px bg-[rgb(var(--border-strong))] pointer-events-none"
          style={{ top: '50%' }}
          aria-hidden
        />

        {/* Tick marks + date labels */}
        {ticks.map((t, i) => (
          <div
            key={i}
            className="absolute pointer-events-none text-[9px] text-[rgb(var(--fg-faint))]"
            style={{
              left: `calc(${t.pos * 100}% + 16px)`,
              top: 'calc(50% + 6px)',
              transform: 'translateX(-50%)',
            }}
          >
            {formatShortDate(t.date)}
          </div>
        ))}

        {/* Items, bucketed by day so same-day items stack vertically without
            overlapping. The first item lands on the axis; subsequent items
            offset above/below alternately. Items belonging to a collapsed
            group are filtered out so the axis stays focused on the visible
            scope. */}
        {Array.from(buckets.entries()).map(([dayKey, dayItems]) => {
          const dayDate = new Date(dayKey)
          const pos = posFor(dayDate)
          // Hide items whose group is collapsed AND items whose day is
          // outside the panned visible window. Without the range filter,
          // far-past/far-future items clamp to the axis edges and pile up.
          const inRange = dayDate.getTime() >= from.getTime() && dayDate.getTime() <= to.getTime()
          const visibleDayItems = inRange
            ? dayItems.filter((it) => {
                const gid = itemGroupMap.get(it.id)
                return !gid || !collapsed[gid]
              })
            : []
          return visibleDayItems.map((item, idx) => {
            // Alternate up/down stacking around the axis line.
            const offset = idx === 0 ? 0 : idx % 2 === 1 ? -(Math.ceil(idx / 2) * 14) : Math.ceil(idx / 2) * 14
            const dotColor =
              item.status === 'done'
                ? 'bg-[rgb(var(--fg-faint))]'
                : item.status === 'today'
                  ? 'bg-[rgb(var(--accent))]'
                  : item.status === 'past'
                    ? 'bg-[rgb(var(--fg-muted))]'
                    : 'bg-[rgb(var(--fg))]'
            // Dynamic project color → inline style (Tailwind JIT can't
            // interpolate arbitrary values from runtime variables).
            const ringStyle: React.CSSProperties | undefined = item.project?.color
              ? { boxShadow: `0 0 0 1.5px ${item.project.color}` }
              : undefined
            return (
              <div
                key={item.id}
                className={`absolute group cursor-pointer transition-transform ${
                  hovered === item.id ? 'z-30 scale-110' : 'z-10'
                }`}
                style={{
                  left: `calc(${pos * 100}% + 16px)`,
                  top: `calc(50% + ${offset}px)`,
                  transform: 'translate(-50%, -50%)',
                }}
                onMouseEnter={() => setHovered(item.id)}
                onMouseLeave={() => setHovered((h) => (h === item.id ? null : h))}
                onClick={() => onItemClick?.(item)}
                draggable={!!onItemDragStart}
                onDragStart={(e) => onItemDragStart?.(item, e)}
                role="button"
                aria-label={`${item.label} (${item.date?.toDateString() ?? 'undated'})`}
              >
                <div
                  className={`w-2 h-2 rounded-full ${dotColor} ${
                    item.status === 'done' ? 'opacity-50' : ''
                  }`}
                  style={ringStyle}
                />
                {/* Hover label */}
                {hovered === item.id && (
                  <div className="absolute left-1/2 top-full mt-1.5 -translate-x-1/2 whitespace-nowrap text-[10px] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded px-1.5 py-0.5 shadow-lg pointer-events-none">
                    <span className={item.status === 'done' ? 'line-through text-[rgb(var(--fg-faint))]' : ''}>
                      {item.label}
                    </span>
                    {item.project && (
                      <span className="ml-1.5 text-[rgb(var(--fg-faint))]">· {item.project.name}</span>
                    )}
                  </div>
                )}
              </div>
            )
          })
        })}

        {/* Range bookend labels */}
        <div className="absolute left-4 top-1 text-[9px] text-[rgb(var(--fg-faint))] uppercase tracking-wider pointer-events-none">
          {Math.round((today.getTime() - from.getTime()) / ONE_DAY_MS)}d past
        </div>
        <div className="absolute right-4 top-1 text-[9px] text-[rgb(var(--fg-faint))] uppercase tracking-wider pointer-events-none">
          {Math.round((to.getTime() - today.getTime()) / ONE_DAY_MS)}d ahead
        </div>
      </div>

      {/* Backlog tray — fills the rest of the canvas. Scrolls when full;
          stays visible (empty-state line) when nothing is undated. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2">
        <div className="text-[9px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em] mb-1.5">
          Backlog <span className="opacity-50">· {backlog.length}</span>
        </div>
        {backlog.length === 0 ? (
          <div className="text-[10px] text-[rgb(var(--fg-faint))] italic">
            Nothing undated.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
            {backlog.map((item) => (
              <div
                key={item.id}
                onClick={() => onItemClick?.(item)}
                draggable={!!onItemDragStart}
                onDragStart={(e) => onItemDragStart?.(item, e)}
                className={`flex items-center gap-1.5 px-1.5 py-0.5 rounded cursor-pointer hover:bg-[rgb(var(--bg-elev))] transition-colors ${
                  item.status === 'done' ? 'opacity-50' : ''
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    item.status === 'done'
                      ? 'bg-[rgb(var(--fg-faint))]'
                      : 'bg-[rgb(var(--fg-muted))]'
                  }`}
                  aria-hidden
                />
                <span
                  className={`text-[11px] truncate ${
                    item.status === 'done'
                      ? 'line-through text-[rgb(var(--fg-faint))]'
                      : 'text-[rgb(var(--fg-muted))]'
                  }`}
                >
                  {item.label}
                </span>
                {item.project && (
                  <span className="ml-auto text-[9px] text-[rgb(var(--fg-faint))]">
                    {item.project.name}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
