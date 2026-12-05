import { useMemo, useState } from 'react'

/**
 * Vertical, chronological replacement for the canvas-based timeline.
 * Same shape of data as `TimelineCanvas` (items + groups), but rendered
 * as a clickable list grouped by section/project. No pan, no axis math,
 * no fancy stacking — just a readable list of "what's due when".
 *
 * Sections:
 *   - Past (items dated before today) — collapsed by default if non-empty
 *   - Today's date row (accent separator)
 *   - Upcoming (today + future) — expanded by default
 *   - Backlog (undated items) — collapsed by default
 *
 * Within each section, items are grouped by their `groupId` (which maps
 * to a `TimelineGroup`) and rendered with the group label as a sub-header.
 */

export type TimelineStatus = 'past' | 'today' | 'future' | 'done'

export interface TimelineItem {
  id: string
  label: string
  date: Date | null
  status: TimelineStatus
  project?: { id: string; name: string; color?: string }
  meta?: unknown
  groupId?: string
}

export interface TimelineGroup {
  id: string
  label: string
  itemIds: string[]
  color?: string
}

interface Props {
  items: TimelineItem[]
  groups?: TimelineGroup[]
  onItemClick?: (item: TimelineItem) => void
  onItemDragStart?: (item: TimelineItem, e: React.DragEvent<HTMLDivElement>) => void
  title?: string
  headerSlot?: React.ReactNode
}

function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

function formatShortDate(d: Date): string {
  const today = startOfDay(new Date()).getTime()
  const dayMs = startOfDay(d).getTime()
  const deltaDays = Math.round((dayMs - today) / 86_400_000)
  if (deltaDays === 0) return 'today'
  if (deltaDays === 1) return 'tomorrow'
  if (deltaDays === -1) return 'yesterday'
  if (deltaDays > 0 && deltaDays < 7) return `+${deltaDays}d`
  if (deltaDays < 0 && deltaDays > -7) return `${deltaDays}d`
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(
    undefined,
    sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  )
}

function dotClasses(status: TimelineStatus): string {
  switch (status) {
    case 'done':
      return 'bg-[rgb(var(--fg-faint))]/50'
    case 'today':
      return 'bg-[rgb(var(--accent))]'
    case 'past':
      return 'bg-[rgb(var(--fg-muted))]'
    default:
      return 'bg-[rgb(var(--fg))]'
  }
}

export function TimelineList({
  items,
  groups,
  onItemClick,
  onItemDragStart,
  title,
  headerSlot,
}: Props) {
  const today = startOfDay(new Date())

  // Bucket items into past / upcoming / backlog
  const { past, upcoming, backlog } = useMemo(() => {
    const past: TimelineItem[] = []
    const upcoming: TimelineItem[] = []
    const backlog: TimelineItem[] = []
    for (const it of items) {
      if (!it.date) {
        backlog.push(it)
        continue
      }
      const day = startOfDay(it.date).getTime()
      if (day < today.getTime()) past.push(it)
      else upcoming.push(it)
    }
    past.sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0)) // newest-first
    upcoming.sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0)) // soonest-first
    backlog.sort((a, b) => {
      if ((a.status === 'done') !== (b.status === 'done')) return a.status === 'done' ? 1 : -1
      return a.label.localeCompare(b.label)
    })
    return { past, upcoming, backlog }
  }, [items, today])

  // Group lookup so we can show the group label as a sub-header
  const groupLabelById = useMemo(() => {
    if (!groups) return new Map<string, string>()
    return new Map(groups.map((g) => [g.id, g.label]))
  }, [groups])

  const [collapsed, setCollapsed] = useState<{ past: boolean; backlog: boolean }>({
    past: true, // hide past by default — it's history, not the focus
    backlog: false,
  })

  return (
    <div className="flex flex-col h-full bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]">
      <header className="flex items-center justify-between px-3 h-8 border-b border-[rgb(var(--border))] flex-shrink-0">
        <span className="text-[10px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em]">
          {title ?? 'Timeline'}
        </span>
        <div className="flex items-center gap-1">{headerSlot}</div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2">
        {/* Past */}
        {past.length > 0 && (
          <SectionHeader
            label={`Past · ${past.length}`}
            collapsed={collapsed.past}
            onToggle={() => setCollapsed((c) => ({ ...c, past: !c.past }))}
          />
        )}
        {past.length > 0 && !collapsed.past && (
          <GroupedRows
            items={past}
            groupLabelById={groupLabelById}
            onItemClick={onItemClick}
            onItemDragStart={onItemDragStart}
          />
        )}

        {/* Today separator */}
        <div className="my-2 flex items-center gap-2 select-none">
          <div className="flex-1 h-px bg-[rgb(var(--accent))]/40" />
          <span className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--accent))]">
            today · {today.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </span>
          <div className="flex-1 h-px bg-[rgb(var(--accent))]/40" />
        </div>

        {/* Upcoming */}
        {upcoming.length === 0 ? (
          <div className="text-[10px] text-[rgb(var(--fg-faint))] italic py-2 text-center">
            Nothing scheduled.
          </div>
        ) : (
          <GroupedRows
            items={upcoming}
            groupLabelById={groupLabelById}
            onItemClick={onItemClick}
            onItemDragStart={onItemDragStart}
          />
        )}

        {/* Backlog (undated) */}
        {backlog.length > 0 && (
          <>
            <div className="mt-3" />
            <SectionHeader
              label={`Backlog (undated) · ${backlog.length}`}
              collapsed={collapsed.backlog}
              onToggle={() => setCollapsed((c) => ({ ...c, backlog: !c.backlog }))}
            />
            {!collapsed.backlog && (
              <GroupedRows
                items={backlog}
                groupLabelById={groupLabelById}
                onItemClick={onItemClick}
                onItemDragStart={onItemDragStart}
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}

function SectionHeader({
  label,
  collapsed,
  onToggle,
}: {
  label: string
  collapsed: boolean
  onToggle: () => void
}) {
  return (
    <button
      onClick={onToggle}
      className="w-full flex items-center gap-1.5 py-1 text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))] transition-colors"
      aria-expanded={!collapsed}
    >
      <svg
        width="7"
        height="7"
        viewBox="0 0 8 8"
        fill="none"
        className={`flex-shrink-0 opacity-70 transition-transform ${collapsed ? '' : 'rotate-90'}`}
        aria-hidden
      >
        <path d="M2.5 1.5L5.5 4L2.5 6.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>{label}</span>
    </button>
  )
}

function GroupedRows({
  items,
  groupLabelById,
  onItemClick,
  onItemDragStart,
}: {
  items: TimelineItem[]
  groupLabelById: Map<string, string>
  onItemClick?: (item: TimelineItem) => void
  onItemDragStart?: (item: TimelineItem, e: React.DragEvent<HTMLDivElement>) => void
}) {
  // Preserve input order (already sorted by caller) but group consecutive
  // items sharing a groupId under a small subheader. If an item has no
  // groupId, it renders as a plain row.
  const blocks: Array<{ groupLabel: string | null; items: TimelineItem[] }> = []
  for (const it of items) {
    const lab = it.groupId ? groupLabelById.get(it.groupId) ?? null : null
    const last = blocks[blocks.length - 1]
    if (last && last.groupLabel === lab) last.items.push(it)
    else blocks.push({ groupLabel: lab, items: [it] })
  }
  return (
    <div className="space-y-0.5">
      {blocks.map((blk, idx) => (
        <div key={idx}>
          {blk.groupLabel && (
            <div className="text-[9px] font-semibold uppercase tracking-wider text-[rgb(var(--fg-faint))] mt-1.5 mb-0.5">
              {blk.groupLabel}
            </div>
          )}
          {blk.items.map((it) => (
            <Row key={it.id} item={it} onClick={onItemClick} onDragStart={onItemDragStart} />
          ))}
        </div>
      ))}
    </div>
  )
}

function Row({
  item,
  onClick,
  onDragStart,
}: {
  item: TimelineItem
  onClick?: (item: TimelineItem) => void
  onDragStart?: (item: TimelineItem, e: React.DragEvent<HTMLDivElement>) => void
}) {
  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick ? () => onClick(item) : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onClick(item)
              }
            }
          : undefined
      }
      draggable={!!onDragStart}
      onDragStart={onDragStart ? (e) => onDragStart(item, e) : undefined}
      className={`group flex items-center gap-2 px-1.5 py-1 rounded transition-colors ${
        onClick ? 'cursor-pointer hover:bg-[rgb(var(--bg-elev))]' : ''
      } ${onDragStart ? 'active:cursor-grabbing' : ''}`}
      title={item.label + (item.project ? ` · ${item.project.name}` : '')}
    >
      <span
        className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${dotClasses(item.status)} ${
          item.status === 'done' ? 'opacity-60' : ''
        }`}
        style={
          item.project?.color && item.status !== 'done'
            ? { backgroundColor: item.project.color }
            : undefined
        }
        aria-hidden
      />
      <span
        className={`flex-1 text-[11px] truncate ${
          item.status === 'done'
            ? 'text-[rgb(var(--fg-faint))] line-through'
            : 'text-[rgb(var(--fg-muted))] group-hover:text-[rgb(var(--fg))]'
        }`}
      >
        {item.label}
      </span>
      {item.project && (
        <span className="flex-shrink-0 text-[9px] text-[rgb(var(--fg-faint))]">
          {item.project.name}
        </span>
      )}
      {item.date && (
        <span
          className={`flex-shrink-0 text-[9px] font-mono ${
            item.status === 'today'
              ? 'text-[rgb(var(--accent))]'
              : 'text-[rgb(var(--fg-faint))]'
          }`}
          title={item.date.toDateString()}
        >
          {formatShortDate(item.date)}
        </span>
      )}
    </div>
  )
}
