import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Domain, Task } from '../../../../shared/types'
import { cleanInlineMarkdown } from '../../../../shared/markdownText'
import { claudeEnvPrefix, claudeThemeFlag, shellQuote } from '../../../../shared/claude'
import { currentAppliedTheme } from '../../../lib/theme'

const COLLAPSE_KEY = (domainId: string) => `workspace.workPanel.collapsedColumns.${domainId}`
const SECTION_COLLAPSE_KEY = (domainId: string) =>
  `workspace.workPanel.collapsedSections.${domainId}`

function loadCollapsed(domainId: string): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY(domainId))
    if (!raw) return new Set()
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return new Set()
    return new Set(arr.filter((v): v is string => typeof v === 'string'))
  } catch {
    return new Set()
  }
}

function saveCollapsed(domainId: string, set: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSE_KEY(domainId), JSON.stringify(Array.from(set)))
  } catch {
    // localStorage unavailable
  }
}

function loadCollapsedSections(domainId: string): Set<string> {
  try {
    const raw = localStorage.getItem(SECTION_COLLAPSE_KEY(domainId))
    if (!raw) return new Set()
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return new Set()
    return new Set(arr.filter((v): v is string => typeof v === 'string'))
  } catch {
    return new Set()
  }
}

function saveCollapsedSections(domainId: string, set: Set<string>): void {
  try {
    localStorage.setItem(SECTION_COLLAPSE_KEY(domainId), JSON.stringify(Array.from(set)))
  } catch {
    // ignore
  }
}

// Sentinel section name for tasks that don't have one.
const NO_SECTION = '__none__'

/**
 * Group tasks by section, preserving the order in which sections are
 * first encountered. Tasks without a section bucket into a trailing
 * 'Other' group.
 */
function groupBySection(tasks: Task[]): Array<{ sectionKey: string; tasks: Task[] }> {
  const order: string[] = []
  const buckets = new Map<string, Task[]>()
  for (const t of tasks) {
    const key = t.section ?? NO_SECTION
    if (!buckets.has(key)) {
      buckets.set(key, [])
      order.push(key)
    }
    buckets.get(key)!.push(t)
  }
  // Sort within each section: dueDate ascending (nulls last), then createdAt.
  for (const arr of buckets.values()) {
    arr.sort((a, b) => {
      const dueA = a.dueDate ?? null
      const dueB = b.dueDate ?? null
      if (dueA && !dueB) return -1
      if (!dueA && dueB) return 1
      if (dueA && dueB && dueA !== dueB) return dueA.localeCompare(dueB)
      return a.createdAt.localeCompare(b.createdAt)
    })
  }
  // Push 'Other' (NO_SECTION) bucket to the end if present.
  const idx = order.indexOf(NO_SECTION)
  if (idx >= 0 && idx !== order.length - 1) {
    order.splice(idx, 1)
    order.push(NO_SECTION)
  }
  return order.map((sectionKey) => ({ sectionKey, tasks: buckets.get(sectionKey) ?? [] }))
}

/**
 * Kanban view for the unified Work panel. Three columns (todo/in_progress/done)
 * grouped by `task.column`. Click a card body to open the detail overlay.
 * Drag from the Plan list view drops here. ▶ Assign Claude spawns a pane
 * and attaches it to the task. Section + due date render on each card.
 *
 * This is a port of the original TasksPanel body, with the panel chrome
 * stripped — the Work panel owns the header now. Card click semantics
 * changed: clicking the card opens detail; the small ✕/▶/▸ buttons keep
 * their existing behavior.
 */

type Column = 'todo' | 'in_progress' | 'done'

const COLUMN_LABELS: Record<Column, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
}

const COLUMN_TINT: Record<Column, string> = {
  todo: 'text-blue-300/80 border-blue-500/30 bg-blue-500/5',
  in_progress: 'text-amber-300/80 border-amber-500/30 bg-amber-500/5',
  done: 'text-emerald-300/80 border-emerald-500/30 bg-emerald-500/5',
}

interface Props {
  domain: Domain
  tasks: Task[]
  /** Status filter from the Work panel header. Columns whose status is
   *  not in this set are hidden entirely (not just rendered empty). */
  visibleStatuses: Set<'todo' | 'in_progress' | 'done'>
  onRefresh: () => Promise<void>
  onOpenDetail: (task: Task) => void
}


function promptFromTask(task: Task): string {
  const title = task.title.trim()
  const desc = (task.description ?? '').trim()
  return desc ? `${title}\n\n${desc}` : title
}

export function KanbanView({ domain, tasks, visibleStatuses, onRefresh, onOpenDetail }: Props) {
  const [dragHover, setDragHover] = useState(false)
  // Per-project collapsed-column state. localStorage-backed so each
  // project remembers which lanes the user folded away.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed(domain.id))
  // Per-project collapsed-section state. Global across columns — folding
  // "Phase 5.5" once collapses it in todo, doing, AND done.
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() =>
    loadCollapsedSections(domain.id),
  )

  useEffect(() => {
    setCollapsed(loadCollapsed(domain.id))
    setCollapsedSections(loadCollapsedSections(domain.id))
  }, [domain.id])

  const toggleCollapsed = useCallback(
    (col: Column) => {
      setCollapsed((prev) => {
        const next = new Set(prev)
        if (next.has(col)) next.delete(col)
        else next.add(col)
        saveCollapsed(domain.id, next)
        return next
      })
    },
    [domain.id],
  )

  const toggleSection = useCallback(
    (sectionKey: string) => {
      setCollapsedSections((prev) => {
        const next = new Set(prev)
        if (next.has(sectionKey)) next.delete(sectionKey)
        else next.add(sectionKey)
        saveCollapsedSections(domain.id, next)
        return next
      })
    },
    [domain.id],
  )

  // Execution-lane filter: All / 🧑 You (human) / 🤖 Coding (agent). 'either'
  // (untagged) tasks only appear under All — the filter surfaces explicitly-
  // laned work, which is the whole point ("show me just what's on me").
  const [laneFilter, setLaneFilter] = useState<'all' | 'human' | 'agent'>('all')
  const laneCounts = useMemo(() => {
    let human = 0
    let agent = 0
    for (const t of tasks) {
      if (t.executor === 'human') human++
      else if (t.executor === 'agent') agent++
    }
    return { human, agent }
  }, [tasks])

  const handleSetExecutor = useCallback(
    async (id: string, executor: 'human' | 'agent' | 'either') => {
      await window.workspace.updateTask({ id, executor })
      await onRefresh()
    },
    [onRefresh],
  )

  const byColumn = useMemo(() => {
    const groups: Record<Column, Task[]> = { todo: [], in_progress: [], done: [] }
    const laned =
      laneFilter === 'all' ? tasks : tasks.filter((t) => (t.executor ?? 'either') === laneFilter)
    for (const t of laned) {
      const col = (t.column as Column) in groups ? (t.column as Column) : 'todo'
      groups[col].push(t)
    }
    for (const k of Object.keys(groups) as Column[]) {
      groups[k].sort(
        (a, b) =>
          a.columnPosition - b.columnPosition || a.createdAt.localeCompare(b.createdAt),
      )
    }
    return groups
  }, [tasks, laneFilter])

  const handleAdd = useCallback(
    async (title: string, column: Column) => {
      if (!title.trim()) return
      await window.workspace.createTask({
        domainId: domain.id,
        title: title.trim(),
        column,
      })
      await onRefresh()
    },
    [domain.id, onRefresh],
  )

  const handleMove = useCallback(
    async (id: string, newColumn: Column) => {
      await window.workspace.updateTask({ id, column: newColumn, status: newColumn })
      await onRefresh()
    },
    [onRefresh],
  )

  const handleDelete = useCallback(
    async (id: string) => {
      await window.workspace.deleteTask({ id })
      await onRefresh()
    },
    [onRefresh],
  )

  const handleAssignClaude = useCallback(
    async (task: Task) => {
      const cwd = domain.projectPath
      if (!cwd) {
        console.warn('[KanbanView] no projectPath; cannot assign Claude')
        return
      }
      const prompt = promptFromTask(task)
      const autoCommand = [claudeEnvPrefix(currentAppliedTheme()), `claude ${claudeThemeFlag(currentAppliedTheme())} ${shellQuote(prompt)}`].filter(Boolean).join(' ')
      try {
        const sessionId = await window.workspace.createTerminal({
          cwd,
          domainId: domain.id,
          kind: 'claude',
          autoCommand,
        })
        const tab = (await window.workspace.tabs.add({
          sessionId,
          domainId: domain.id,
          cwd,
          title: `▶ ${task.title}`.slice(0, 60),
          paneKind: 'claude',
        })) as { id: string; activePaneId: string } | null
        await window.workspace.updateTask({
          id: task.id,
          column: task.column === 'done' ? task.column : 'in_progress',
          status: task.column === 'done' ? task.status : 'in_progress',
          claudePaneId: tab?.activePaneId ?? null,
        })
        await onRefresh()
      } catch (err) {
        console.error('[KanbanView] assign-Claude failed', err)
      }
    },
    [domain.id, domain.projectPath, onRefresh],
  )

  function handleDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('application/x-hormesis-plan-item')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (!dragHover) setDragHover(true)
  }

  function handleDragLeave(e: React.DragEvent) {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setDragHover(false)
  }

  async function handleDrop(e: React.DragEvent) {
    setDragHover(false)
    const raw = e.dataTransfer.getData('application/x-hormesis-plan-item')
    if (!raw) return
    e.preventDefault()
    try {
      const payload = JSON.parse(raw) as { text: string; sourceFile: string; line: number }
      await window.workspace.createTask({
        domainId: domain.id,
        title: payload.text,
        column: 'todo',
      })
      await onRefresh()
    } catch (err) {
      console.error('[KanbanView] failed to import plan item', err)
    }
  }

  return (
    <div
      className={`flex-1 overflow-y-auto p-2 space-y-3 transition-colors ${
        dragHover ? 'bg-[rgb(var(--accent))]/5' : ''
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Execution-lane filter — separates PO/human work from coding work. */}
      <div className="flex items-center gap-1 text-[10px]">
        <LaneFilterButton active={laneFilter === 'all'} onClick={() => setLaneFilter('all')}>
          All
        </LaneFilterButton>
        <LaneFilterButton active={laneFilter === 'human'} onClick={() => setLaneFilter('human')}>
          🧑 You{laneCounts.human ? ` ${laneCounts.human}` : ''}
        </LaneFilterButton>
        <LaneFilterButton active={laneFilter === 'agent'} onClick={() => setLaneFilter('agent')}>
          🤖 Coding{laneCounts.agent ? ` ${laneCounts.agent}` : ''}
        </LaneFilterButton>
      </div>
      {(['todo', 'in_progress', 'done'] as const)
        .filter((col) => visibleStatuses.has(col))
        .map((col) => (
        <TaskColumn
          key={col}
          column={col}
          tasks={byColumn[col]}
          collapsed={collapsed.has(col)}
          collapsedSections={collapsedSections}
          onToggleCollapse={() => toggleCollapsed(col)}
          onToggleSection={toggleSection}
          onAdd={(title) => handleAdd(title, col)}
          onMove={handleMove}
          onDelete={handleDelete}
          onAssign={handleAssignClaude}
          onSetExecutor={handleSetExecutor}
          onOpenDetail={onOpenDetail}
          canAssign={!!domain.projectPath}
        />
      ))}
    </div>
  )
}

function LaneFilterButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className={`px-1.5 py-0.5 rounded transition-colors ${
        active
          ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
          : 'text-gray-500 hover:text-gray-300'
      }`}
    >
      {children}
    </button>
  )
}

interface TaskColumnProps {
  column: Column
  tasks: Task[]
  collapsed: boolean
  collapsedSections: Set<string>
  onToggleCollapse: () => void
  onToggleSection: (sectionKey: string) => void
  onAdd: (title: string) => void
  onMove: (id: string, newColumn: Column) => void
  onDelete: (id: string) => void
  onAssign: (task: Task) => void
  onSetExecutor: (id: string, executor: 'human' | 'agent' | 'either') => void
  onOpenDetail: (task: Task) => void
  canAssign: boolean
}

function TaskColumn({
  column,
  tasks,
  collapsed,
  collapsedSections,
  onToggleCollapse,
  onToggleSection,
  onAdd,
  onMove,
  onDelete,
  onAssign,
  onSetExecutor,
  onOpenDetail,
  canAssign,
}: TaskColumnProps) {
  const [addOpen, setAddOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const grouped = useMemo(() => groupBySection(tasks), [tasks])

  function submit() {
    if (draft.trim()) {
      onAdd(draft)
      setDraft('')
      setAddOpen(false)
    }
  }

  return (
    <section className={`rounded-lg border ${COLUMN_TINT[column]} px-2 py-1.5`}>
      {/* Header — entire row is the click target so it's easy to hit.
          A stroke chevron (NOT a glyph) flips between expanded/collapsed. */}
      <header className="flex items-center justify-between mb-1 gap-1">
        <button
          onClick={onToggleCollapse}
          className="flex-1 flex items-center gap-1.5 -ml-0.5 group"
          aria-expanded={!collapsed}
          title={collapsed ? `Expand ${COLUMN_LABELS[column]}` : `Collapse ${COLUMN_LABELS[column]}`}
        >
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            fill="none"
            className={`flex-shrink-0 opacity-60 group-hover:opacity-100 transition-transform ${
              collapsed ? '' : 'rotate-90'
            }`}
            aria-hidden
          >
            <path d="M2.5 1.5L5.5 4L2.5 6.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-[10px] font-semibold uppercase tracking-wider">
            {COLUMN_LABELS[column]} <span className="opacity-50">· {tasks.length}</span>
          </span>
        </button>
        {!collapsed && (
          <button
            onClick={() => setAddOpen(true)}
            className="text-xs opacity-60 hover:opacity-100 transition-opacity flex-shrink-0"
            title="Add task"
          >
            +
          </button>
        )}
      </header>

      {!collapsed && (
        <div className="space-y-1">
          {grouped.map(({ sectionKey, tasks: sectionTasks }) => {
            const isOther = sectionKey === NO_SECTION
            // Single-section columns (one section or all-Other) skip the
            // subheader so we don't add a useless row.
            const showHeader = grouped.length > 1
            // A headerless (single) section must never be treated as collapsed:
            // collapsedSections is shared across columns, so a key collapsed in
            // a multi-section column would otherwise hide this column's only
            // section with no toggle to re-expand it.
            const sectionCollapsed = showHeader && collapsedSections.has(sectionKey)
            return (
              <div key={sectionKey} className="space-y-1">
                {showHeader && (
                  <button
                    onClick={() => onToggleSection(sectionKey)}
                    className="w-full flex items-center gap-1.5 px-1 py-0.5 -mx-1 rounded text-[9px] font-semibold uppercase tracking-wider text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-elev))]/40 transition-colors"
                    aria-expanded={!sectionCollapsed}
                  >
                    <svg
                      width="7"
                      height="7"
                      viewBox="0 0 8 8"
                      fill="none"
                      className={`flex-shrink-0 opacity-70 transition-transform ${
                        sectionCollapsed ? '' : 'rotate-90'
                      }`}
                      aria-hidden
                    >
                      <path d="M2.5 1.5L5.5 4L2.5 6.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="truncate">{isOther ? 'Other' : cleanInlineMarkdown(sectionKey)}</span>
                    <span className="opacity-50">· {sectionTasks.length}</span>
                  </button>
                )}
                {!sectionCollapsed && sectionTasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    column={column}
                    onMove={onMove}
                    onDelete={onDelete}
                    onAssign={onAssign}
                    onSetExecutor={onSetExecutor}
                    onOpenDetail={onOpenDetail}
                    canAssign={canAssign}
                  />
                ))}
              </div>
            )
          })}
          {addOpen && (
            <div className="bg-[#15151f] rounded-md border border-[#2a2a3a] px-2 py-1.5">
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit()
                  else if (e.key === 'Escape') {
                    setDraft('')
                    setAddOpen(false)
                  }
                }}
                onBlur={() => {
                  if (draft.trim()) submit()
                  else setAddOpen(false)
                }}
                placeholder="What needs doing?"
                className="w-full bg-transparent text-xs text-gray-200 placeholder-gray-600 focus:outline-none"
              />
            </div>
          )}
          {!addOpen && tasks.length === 0 && (
            <button
              onClick={() => setAddOpen(true)}
              className="w-full text-left text-xs text-gray-600 hover:text-gray-400 px-2 py-1 rounded hover:bg-[#15151f] transition-colors"
            >
              + Add task
            </button>
          )}
        </div>
      )}
    </section>
  )
}

interface TaskCardProps {
  task: Task
  column: Column
  onMove: (id: string, newColumn: Column) => void
  onDelete: (id: string) => void
  onAssign: (task: Task) => void
  onSetExecutor: (id: string, executor: 'human' | 'agent' | 'either') => void
  onOpenDetail: (task: Task) => void
  canAssign: boolean
}

/** Cycle the execution lane on badge click: either → human → agent → either. */
const NEXT_EXECUTOR: Record<string, 'human' | 'agent' | 'either'> = {
  either: 'human',
  human: 'agent',
  agent: 'either',
}

function ExecutorBadge({
  executor,
  onCycle,
}: {
  executor: 'human' | 'agent' | 'either'
  onCycle: () => void
}) {
  const label = executor === 'human' ? '🧑' : executor === 'agent' ? '🤖' : '◦'
  const title =
    executor === 'human'
      ? 'Human / PO task — click to change lane'
      : executor === 'agent'
        ? 'Coding task — click to change lane'
        : 'No lane set — click to assign (human → coding → none)'
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        onCycle()
      }}
      title={title}
      className={`flex-shrink-0 w-4 h-4 mt-0.5 flex items-center justify-center rounded text-[10px] leading-none transition-colors ${
        executor === 'human'
          ? 'bg-amber-500/15'
          : executor === 'agent'
            ? 'bg-sky-500/10'
            : 'opacity-40 hover:opacity-100'
      }`}
    >
      {label}
    </button>
  )
}

function TaskCard({ task, column, onMove, onDelete, onAssign, onSetExecutor, onOpenDetail, canAssign }: TaskCardProps) {
  const executor = (task.executor ?? 'either') as 'human' | 'agent' | 'either'
  const nextColumn: Column | null =
    column === 'todo' ? 'in_progress' : column === 'in_progress' ? 'done' : null
  const prevColumn: Column | null =
    column === 'done' ? 'in_progress' : column === 'in_progress' ? 'todo' : null

  return (
    <div
      className="group bg-[#15151f] rounded-md border border-[#1f1f2e] hover:border-[#2a2a3a] transition-colors cursor-pointer"
      onClick={() => onOpenDetail(task)}
    >
      <div className="flex items-start gap-1.5 px-2 py-1.5">
        {column !== 'done' ? (
          <button
            onClick={(e) => {
              e.stopPropagation()
              if (nextColumn) onMove(task.id, nextColumn)
            }}
            className="flex-shrink-0 w-3.5 h-3.5 mt-0.5 rounded-full border border-gray-600 hover:border-emerald-400 hover:bg-emerald-500/10 transition-colors"
            title={`Move to ${nextColumn}`}
          />
        ) : (
          <button
            onClick={(e) => {
              e.stopPropagation()
              if (prevColumn) onMove(task.id, prevColumn)
            }}
            className="flex-shrink-0 w-3.5 h-3.5 mt-0.5 rounded-full border border-emerald-500 bg-emerald-500 flex items-center justify-center transition-colors"
            title="Move back"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M1.5 4L3.25 5.5L6.5 2.5" stroke="#0a0a0f" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        )}
        <ExecutorBadge executor={executor} onCycle={() => onSetExecutor(task.id, NEXT_EXECUTOR[executor])} />
        <span
          className={`flex-1 text-xs leading-snug ${
            column === 'done' ? 'text-gray-500 line-through' : 'text-gray-200'
          }`}
        >
          {cleanInlineMarkdown(task.title)}
          {task.claudePaneId && column !== 'done' && (
            <span
              className="ml-1.5 text-[10px] text-[rgb(var(--accent))] animate-pulse"
              title="A Claude pane is attached"
              aria-label="Claude attached"
            >
              ✦
            </span>
          )}
        </span>
        <div className="flex flex-shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
          {column !== 'done' && canAssign && (
            <button
              onClick={() => onAssign(task)}
              className="w-4 h-4 text-gray-500 hover:text-[rgb(var(--accent))] hover:bg-[#1f1f2e] rounded flex items-center justify-center"
              title="Assign to Claude"
            >
              <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                <path d="M2 1.5L6.5 4L2 6.5Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          {prevColumn && (
            <button
              onClick={() => onMove(task.id, prevColumn)}
              className="w-4 h-4 text-gray-500 hover:text-gray-200 hover:bg-[#1f1f2e] rounded flex items-center justify-center"
              title="Move left"
            >
              <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
                <path d="M5 1L2 4L5 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <button
            onClick={() => onDelete(task.id)}
            className="w-4 h-4 text-gray-500 hover:text-red-400 hover:bg-[#1f1f2e] rounded flex items-center justify-center"
            title="Delete"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
      {(task.section || task.dueDate) && (
        <div className="pl-7 pr-2 pb-1.5 flex items-center gap-1.5 flex-wrap">
          {task.section && (
            <span
              className="text-[9px] font-semibold uppercase tracking-wider text-[rgb(var(--fg-faint))] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5 truncate max-w-[180px]"
              title={`Section: ${cleanInlineMarkdown(task.section)}`}
            >
              {cleanInlineMarkdown(task.section)}
            </span>
          )}
          {task.dueDate && (
            <span className="text-[9px] font-mono text-[rgb(var(--fg-muted))]" title={`Due ${task.dueDate}`}>
              {formatDue(task.dueDate)}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function formatDue(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(
    undefined,
    sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  )
}

// Suppress unused warning — useEffect kept in imports for any future polling.
void useEffect
