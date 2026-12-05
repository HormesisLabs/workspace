import { useCallback, useEffect, useState, useMemo } from 'react'
import type { Domain, Task } from '../../../shared/types'
import { cleanInlineMarkdown } from '../../../shared/markdownText'
import { claudeEnvPrefix, claudeThemeFlag, shellQuote } from '../../../shared/claude'
import { currentAppliedTheme } from '../../lib/theme'

interface Props {
  domain: Domain
  onClose: () => void
}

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

// POSIX-safe single-quote wrap. The autoCommand is typed into a zsh prompt
// (see pty-manager.ts), so any quotes/newlines/$/`/etc. in the task text must
// be escaped against the shell, not just against Claude. Single-quote escape
// is the simplest POSIX-correct option: nothing is interpreted inside '…'
// except a literal ' itself, which we close-escape-open.

function promptFromTask(task: Task): string {
  const title = task.title.trim()
  const desc = (task.description ?? '').trim()
  return desc ? `${title}\n\n${desc}` : title
}

export function TasksPanel({ domain, onClose }: Props) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [dragHover, setDragHover] = useState(false)

  const refresh = useCallback(async () => {
    const data = await window.workspace.listTasks({ domainId: domain.id })
    setTasks(data as Task[])
    setLoading(false)
  }, [domain.id])

  useEffect(() => {
    setLoading(true)
    refresh()
  }, [refresh])

  const byColumn = useMemo(() => {
    const groups: Record<Column, Task[]> = { todo: [], in_progress: [], done: [] }
    for (const t of tasks) {
      const col = (t.column as Column) in groups ? (t.column as Column) : 'todo'
      groups[col].push(t)
    }
    // Sort by columnPosition, then createdAt
    for (const k of Object.keys(groups) as Column[]) {
      groups[k].sort((a, b) => a.columnPosition - b.columnPosition || a.createdAt.localeCompare(b.createdAt))
    }
    return groups
  }, [tasks])

  const handleAdd = useCallback(
    async (title: string, column: Column) => {
      if (!title.trim()) return
      await window.workspace.createTask({
        domainId: domain.id,
        title: title.trim(),
        column,
      })
      await refresh()
    },
    [domain.id, refresh],
  )

  const handleMove = useCallback(
    async (id: string, newColumn: Column) => {
      await window.workspace.updateTask({
        id,
        column: newColumn,
        status: newColumn,
      })
      await refresh()
    },
    [refresh],
  )

  const handleDelete = useCallback(
    async (id: string) => {
      await window.workspace.deleteTask({ id })
      await refresh()
    },
    [refresh],
  )

  // Open a Claude pane in this project with the task's text as the first
  // user message. Moves the task to in_progress so the kanban reflects that
  // work is now underway. We spawn via the same renderer-side flow used by
  // ⌘T / ⌘⌥D (createTerminal → tabs.add), not the HTTP MCP endpoint — the
  // user is right here, no need for the loopback round-trip.
  const handleAssignClaude = useCallback(
    async (task: Task) => {
      const cwd = domain.projectPath
      if (!cwd) {
        console.warn('[TasksPanel] cannot assign Claude: project has no projectPath')
        return
      }
      const prompt = promptFromTask(task)
      // Theme flag matches the app, same as createTab. Without it, this pane
      // would silently use Claude's stored global theme.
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
        // Persist the live pane back-reference so the kanban can render
        // a ✦ marker. Bumps to in_progress in the same call.
        await window.workspace.updateTask({
          id: task.id,
          column: task.column === 'done' ? task.column : 'in_progress',
          status: task.column === 'done' ? task.status : 'in_progress',
          claudePaneId: tab?.activePaneId ?? null,
        })
        await refresh()
      } catch (err) {
        console.error('[TasksPanel] assign-Claude failed', err)
      }
    },
    [domain.id, domain.projectPath, refresh],
  )

  // Drag-from-plan support — accept a plan item, create a task from it,
  // keep a back-reference to the source file:line in the description.
  function handleDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('application/x-hormesis-plan-item')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (!dragHover) setDragHover(true)
  }

  function handleDragLeave(e: React.DragEvent) {
    // Ignore events from child elements bubbling.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setDragHover(false)
  }

  async function handleDrop(e: React.DragEvent) {
    setDragHover(false)
    const raw = e.dataTransfer.getData('application/x-hormesis-plan-item')
    if (!raw) return
    e.preventDefault()
    try {
      const payload = JSON.parse(raw) as {
        text: string
        sourceFile: string
        line: number
      }
      await window.workspace.createTask({
        domainId: domain.id,
        title: payload.text,
        column: 'todo',
      })
      // NOTE: we'd thread the back-reference (sourceFile:line) through
      // updateTask once the API supports a `description` param. For now the
      // title alone is enough — the user dragged it, they know where it
      // came from.
      await refresh()
    } catch (err) {
      console.error('[TasksPanel] failed to import plan item', err)
    }
  }

  return (
    <div
      className={`flex flex-col h-full bg-[#0d0d14] border-l border-[#1f1f2e] transition-colors ${
        dragHover ? 'bg-[rgb(var(--accent))]/5' : ''
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="draggable-region select-none h-10 flex items-center justify-between px-3 border-b border-[rgb(var(--border))]">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-gray-300 uppercase tracking-wider">Tasks</span>
          <span className="text-[10px] text-gray-600">{domain.name}</span>
        </div>
        <button
          onClick={onClose}
          className="w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-gray-200 hover:bg-[#1a1a26] transition-colors"
          title="Close panel (Cmd+J)"
        >
          <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
            <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {loading ? (
          <div className="text-center text-gray-600 text-xs py-8">Loading tasks…</div>
        ) : (
          (['todo', 'in_progress', 'done'] as const).map((col) => (
            <TaskColumn
              key={col}
              column={col}
              tasks={byColumn[col]}
              onAdd={(title) => handleAdd(title, col)}
              onMove={handleMove}
              onDelete={handleDelete}
              onAssign={handleAssignClaude}
              canAssign={!!domain.projectPath}
            />
          ))
        )}
      </div>
    </div>
  )
}

interface TaskColumnProps {
  column: Column
  tasks: Task[]
  onAdd: (title: string) => void
  onMove: (id: string, newColumn: Column) => void
  onDelete: (id: string) => void
  onAssign: (task: Task) => void
  canAssign: boolean
}

function TaskColumn({ column, tasks, onAdd, onMove, onDelete, onAssign, canAssign }: TaskColumnProps) {
  const [addOpen, setAddOpen] = useState(false)
  const [draft, setDraft] = useState('')

  function submit() {
    if (draft.trim()) {
      onAdd(draft)
      setDraft('')
      setAddOpen(false)
    }
  }

  return (
    <section className={`rounded-lg border ${COLUMN_TINT[column]} px-2 py-1.5`}>
      <header className="flex items-center justify-between mb-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider">
          {COLUMN_LABELS[column]} <span className="opacity-50">· {tasks.length}</span>
        </span>
        <button
          onClick={() => setAddOpen(true)}
          className="text-xs opacity-60 hover:opacity-100 transition-opacity"
          title="Add task"
        >
          +
        </button>
      </header>

      <div className="space-y-1">
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            column={column}
            onMove={onMove}
            onDelete={onDelete}
            onAssign={onAssign}
            canAssign={canAssign}
          />
        ))}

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
    </section>
  )
}

interface TaskCardProps {
  task: Task
  column: Column
  onMove: (id: string, newColumn: Column) => void
  onDelete: (id: string) => void
  onAssign: (task: Task) => void
  canAssign: boolean
}

function TaskCard({ task, column, onMove, onDelete, onAssign, canAssign }: TaskCardProps) {
  const nextColumn: Column | null =
    column === 'todo' ? 'in_progress' : column === 'in_progress' ? 'done' : null
  const prevColumn: Column | null =
    column === 'done' ? 'in_progress' : column === 'in_progress' ? 'todo' : null

  return (
    <div className="group bg-[#15151f] rounded-md border border-[#1f1f2e] px-2 py-1.5 hover:border-[#2a2a3a] transition-colors">
      <div className="flex items-start gap-1.5">
        {column !== 'done' ? (
          <button
            onClick={() => nextColumn && onMove(task.id, nextColumn)}
            className="flex-shrink-0 w-3.5 h-3.5 mt-0.5 rounded-full border border-gray-600 hover:border-emerald-400 hover:bg-emerald-500/10 transition-colors"
            title={`Move to ${nextColumn}`}
          />
        ) : (
          <button
            onClick={() => prevColumn && onMove(task.id, prevColumn)}
            className="flex-shrink-0 w-3.5 h-3.5 mt-0.5 rounded-full border border-emerald-500 bg-emerald-500 flex items-center justify-center transition-colors"
            title="Move back"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M1.5 4L3.25 5.5L6.5 2.5" stroke="#0a0a0f" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        )}

        <span
          className={`flex-1 text-xs leading-snug ${
            column === 'done' ? 'text-gray-500 line-through' : 'text-gray-200'
          }`}
        >
          {cleanInlineMarkdown(task.title)}
          {task.claudePaneId && column !== 'done' && (
            <span
              className="ml-1.5 text-[10px] text-[rgb(var(--accent))] animate-pulse"
              title="A Claude pane is attached to this task"
              aria-label="Claude attached"
            >
              ✦
            </span>
          )}
        </span>

        <div className="flex flex-shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {column !== 'done' && canAssign && (
            <button
              onClick={() => onAssign(task)}
              className="w-4 h-4 text-gray-500 hover:text-[rgb(var(--accent))] hover:bg-[#1f1f2e] rounded flex items-center justify-center"
              title="Assign to Claude (opens a pane with this task as the prompt)"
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

      {/* Metadata strip — section chip + due date. Only renders when at
          least one is present. The chip uses a small, dense visual so
          it survives in narrow kanban columns. */}
      {(task.section || task.dueDate) && (
        <div className="mt-1 pl-5 flex items-center gap-1.5 flex-wrap">
          {task.section && (
            <span
              className="text-[9px] font-semibold uppercase tracking-wider text-[rgb(var(--fg-faint))] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5 truncate max-w-[180px]"
              title={`Section: ${cleanInlineMarkdown(task.section)}`}
            >
              {cleanInlineMarkdown(task.section)}
            </span>
          )}
          {task.dueDate && (
            <span
              className="text-[9px] font-mono text-[rgb(var(--fg-muted))]"
              title={`Due ${task.dueDate}`}
            >
              {formatDue(task.dueDate)}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function formatDue(iso: string): string {
  // Show as MMM D for nearby dates, MMM D YYYY when in another year.
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(undefined, sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' })
}
