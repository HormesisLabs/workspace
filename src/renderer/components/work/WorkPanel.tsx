import { useCallback, useEffect, useState } from 'react'
import type { Domain, Task } from '../../../shared/types'
import { KanbanView } from './views/KanbanView'
import { ListView } from './views/ListView'
import { TimelineView } from './views/TimelineView'
import { kbd } from '../../lib/platform'
import { TaskDetail } from './TaskDetail'
import { claudeEnvPrefix, claudeThemeFlag } from '../../../shared/claude'
import { currentAppliedTheme } from '../../lib/theme'
import { prettyPath } from '../../../shared/paths'

/**
 * Unified workflow surface. Replaces the previous TasksPanel (⌘J kanban)
 * and PlanPanel (⌘⇧P markdown) — they showed the same items after sync
 * which was confusing. One panel, three lenses over the same data:
 *
 *   - Kanban: tasks-table view; columns are workflow state. Source of
 *     truth for `column` mutations.
 *   - List:   PLAN.md as rendered markdown. Checkboxes write `[x]` back
 *     to PLAN.md via plan-files IPC. Drag items into Kanban to import.
 *   - Timeline: dated items on a horizontal axis with section bars.
 *
 * View choice persists per-project in localStorage so each project
 * remembers its preferred lens.
 */

type View = 'kanban' | 'list' | 'timeline'
type Status = 'todo' | 'in_progress' | 'done'

interface Props {
  domain: Domain
  onClose: () => void
  /** Optional initial view; otherwise restored from localStorage or
   *  defaults to 'kanban'. */
  initialView?: View
}

const VIEW_KEY = (domainId: string) => `workspace.workPanel.view.${domainId}`
const FILTER_KEY = (domainId: string) => `workspace.workPanel.statusFilter.${domainId}`

function restoreView(domainId: string, fallback: View): View {
  try {
    const stored = localStorage.getItem(VIEW_KEY(domainId))
    if (stored === 'kanban' || stored === 'list' || stored === 'timeline') return stored
  } catch {
    // localStorage unavailable
  }
  return fallback
}

function restoreVisibleStatuses(domainId: string): Set<Status> {
  try {
    const raw = localStorage.getItem(FILTER_KEY(domainId))
    if (!raw) return new Set(['todo', 'in_progress', 'done'])
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return new Set(['todo', 'in_progress', 'done'])
    return new Set(arr.filter((v): v is Status => v === 'todo' || v === 'in_progress' || v === 'done'))
  } catch {
    return new Set(['todo', 'in_progress', 'done'])
  }
}

function saveVisibleStatuses(domainId: string, set: Set<Status>): void {
  try {
    localStorage.setItem(FILTER_KEY(domainId), JSON.stringify(Array.from(set)))
  } catch {
    // ignore
  }
}

export function WorkPanel({ domain, onClose, initialView }: Props) {
  const [view, setView] = useState<View>(() => initialView ?? restoreView(domain.id, 'kanban'))
  const [visibleStatuses, setVisibleStatuses] = useState<Set<Status>>(() =>
    restoreVisibleStatuses(domain.id),
  )
  const [tasks, setTasks] = useState<Task[]>([])
  const [planContent, setPlanContent] = useState<string | null>(null)
  const [planExists, setPlanExists] = useState(false)
  const [planLoaded, setPlanLoaded] = useState(false)
  const [creating, setCreating] = useState(false)
  const [detailTask, setDetailTask] = useState<Task | null>(null)

  const planPath = domain.projectPath ? `${domain.projectPath}/PLAN.md` : null

  // Persist view choice
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY(domain.id), view)
    } catch {
      // ignore
    }
  }, [view, domain.id])

  // Re-pick view + filter when the project changes (different per-project memory)
  useEffect(() => {
    setView(restoreView(domain.id, 'kanban'))
    setVisibleStatuses(restoreVisibleStatuses(domain.id))
  }, [domain.id])

  const toggleStatus = useCallback(
    (s: Status) => {
      setVisibleStatuses((prev) => {
        const next = new Set(prev)
        if (next.has(s)) next.delete(s)
        else next.add(s)
        saveVisibleStatuses(domain.id, next)
        return next
      })
    },
    [domain.id],
  )

  // Tasks loader — refreshable so kanban mutations and PLAN.md drift both flow through.
  const refreshTasks = useCallback(async () => {
    const data = await window.workspace.listTasks({ domainId: domain.id })
    setTasks(data as Task[])
  }, [domain.id])

  // Plan loader
  const refreshPlan = useCallback(async () => {
    if (!planPath) {
      setPlanLoaded(true)
      setPlanExists(false)
      return
    }
    setPlanLoaded(false)
    try {
      const [exists, text] = await Promise.all([
        window.workspace.plan.exists(planPath),
        window.workspace.plan.load(planPath),
      ])
      setPlanExists(exists)
      setPlanContent(text)
    } finally {
      setPlanLoaded(true)
    }
  }, [planPath])

  useEffect(() => {
    refreshTasks()
    refreshPlan()
  }, [refreshTasks, refreshPlan])

  // Listen for cross-process broadcasts (the file watcher reconciles
  // tasks then fires DOMAINS_UPDATED as a generic "data changed" signal).
  // We piggyback on that to refresh both surfaces.
  useEffect(() => {
    const unsub = window.workspace.onDomainsUpdated(() => {
      refreshTasks()
      refreshPlan()
    })
    return () => {
      unsub()
    }
  }, [refreshTasks, refreshPlan])

  const createStarterPlan = useCallback(async () => {
    if (!planPath || creating) return
    setCreating(true)
    const starter = `# ${domain.name} — Plan\n\n## Now\n- [ ] First task — describe what's actually next\n\n## Soon\n- [ ] Something in the queue\n\n## Later\n- [ ] Bigger ideas, less urgent\n`
    const ok = await window.workspace.plan.save(planPath, starter)
    if (ok) {
      setPlanContent(starter)
      setPlanExists(true)
    }
    setCreating(false)
  }, [planPath, creating, domain.name])

  // Toggle a `[ ] / [x]` in PLAN.md by line number. We rewrite the file
  // through plan-files.save (which mtime-checks via savePlanFile's atomic
  // write). The watcher then reconciles the tasks table.
  const handleToggleCheckbox = useCallback(
    async (line: number, nowChecked: boolean) => {
      if (!planPath || !planContent) return
      const lines = planContent.split('\n')
      const idx = line - 1
      if (idx < 0 || idx >= lines.length) return
      const raw = lines[idx]
      // Only flip well-formed checkbox lines. `nowChecked` decides the
      // target state explicitly so a double-click never gets stuck.
      const updated = nowChecked
        ? raw.replace(/^(\s*[-*]\s+)\[\s?\]/, '$1[x]')
        : raw.replace(/^(\s*[-*]\s+)\[[xX]\]/, '$1[ ]')
      if (updated === raw) return
      lines[idx] = updated
      const next = lines.join('\n')
      const ok = await window.workspace.plan.save(planPath, next)
      if (ok) setPlanContent(next)
    },
    [planPath, planContent],
  )

  // Hand off task detail callbacks — the modal uses the same handlers
  // the kanban hover row uses, so behavior stays consistent.
  const handleDeleteTask = useCallback(
    async (id: string) => {
      await window.workspace.deleteTask({ id })
      await refreshTasks()
    },
    [refreshTasks],
  )

  const handleAssignClaudeFromDetail = useCallback(
    async (task: Task) => {
      const cwd = domain.projectPath
      if (!cwd) return
      const prompt = (task.title.trim() + (task.description ? `\n\n${task.description.trim()}` : '')).trim()
      const autoCommand = [claudeEnvPrefix(currentAppliedTheme()), `claude ${claudeThemeFlag(currentAppliedTheme())} '${prompt.replace(/'/g, `'\\''`)}'`].filter(Boolean).join(' ')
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
      await refreshTasks()
    },
    [domain.id, domain.projectPath, refreshTasks],
  )

  return (
    <div className="flex flex-col h-full bg-[rgb(var(--bg-panel))] border-l border-[rgb(var(--border))]">
      {/* Header */}
      <header className="draggable-region select-none h-9 flex items-center justify-between px-3 border-b border-[rgb(var(--border))] flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-semibold text-[rgb(var(--fg-faint))] uppercase tracking-[0.2em]">
            Work
          </span>
          <span className="text-[10px] text-[rgb(var(--fg-faint))] truncate">{domain.name}</span>
        </div>
        <div className="flex items-center gap-1">
          {view === 'kanban' && (
            <StatusFilter visible={visibleStatuses} onToggle={toggleStatus} />
          )}
          <ViewToggle current={view} onChange={setView} hasPlan={planExists} />
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title={`Close (${kbd('⌘J')})`}
          >
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* Body */}
      {view === 'kanban' && (
        <KanbanView
          domain={domain}
          tasks={tasks}
          visibleStatuses={visibleStatuses}
          onRefresh={refreshTasks}
          onOpenDetail={setDetailTask}
        />
      )}
      {view === 'list' && planPath && (
        !planLoaded ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))]">
            Loading plan…
          </div>
        ) : !planExists || !planContent ? (
          <div className="flex-1 flex flex-col items-center justify-center text-xs text-[rgb(var(--fg-faint))] gap-3 px-3 text-center">
            <p className="leading-relaxed">
              No <code className="font-mono">PLAN.md</code> in this project yet.
            </p>
            <p className="font-mono text-[10px] text-[rgb(var(--fg-faint))] truncate w-full">
              {prettyPath(planPath)}
            </p>
            <button
              onClick={createStarterPlan}
              disabled={creating}
              className="text-xs px-3 py-1.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-50"
            >
              {creating ? 'Creating…' : 'Create PLAN.md'}
            </button>
          </div>
        ) : (
          <ListView content={planContent} sourceFile={planPath} onToggleCheckbox={handleToggleCheckbox} />
        )
      )}
      {view === 'list' && !planPath && (
        <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))] px-3 text-center">
          This project has no folder on disk — plans live alongside the project.
        </div>
      )}
      {view === 'timeline' && planPath && planExists && planContent && (
        <TimelineView
          content={planContent}
          sourceFile={planPath}
          title={`${domain.name} timeline`}
        />
      )}
      {view === 'timeline' && (!planPath || !planExists || !planContent) && (
        <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))] px-3 text-center">
          Timeline needs a PLAN.md with dated items (use the List view to create one).
        </div>
      )}

      {detailTask && (
        <TaskDetail
          task={detailTask}
          onClose={() => setDetailTask(null)}
          onAssignClaude={handleAssignClaudeFromDetail}
          onDelete={handleDeleteTask}
          canAssign={!!domain.projectPath}
        />
      )}
    </div>
  )
}

function StatusFilter({
  visible,
  onToggle,
}: {
  visible: Set<Status>
  onToggle: (s: Status) => void
}) {
  const all: Array<{ id: Status; label: string }> = [
    { id: 'todo', label: 'Todo' },
    { id: 'in_progress', label: 'Doing' },
    { id: 'done', label: 'Done' },
  ]
  return (
    <div
      className="flex items-center gap-0.5 p-0.5 rounded bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] mr-1"
      title="Show / hide tasks by status"
    >
      {all.map((s) => {
        const on = visible.has(s.id)
        return (
          <button
            key={s.id}
            onClick={() => onToggle(s.id)}
            className={`px-1.5 h-4 text-[9px] uppercase tracking-wider rounded transition-colors ${
              on
                ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))] opacity-50'
            }`}
            title={on ? `Hide ${s.label}` : `Show ${s.label}`}
            aria-pressed={on}
          >
            {s.label}
          </button>
        )
      })}
    </div>
  )
}

function ViewToggle({
  current,
  onChange,
  hasPlan,
}: {
  current: View
  onChange: (v: View) => void
  hasPlan: boolean
}) {
  // Timeline view hidden for now (per user, 2026-05-16) — too busy in
  // this state and the kanban + list cover the visible surfaces. Re-add
  // the entry to restore. Underlying TimelineCanvas/List components stay.
  const opts: Array<{ id: View; label: string; disabled?: boolean; tip?: string }> = [
    { id: 'kanban', label: 'Kanban' },
    { id: 'list', label: 'List', disabled: !hasPlan, tip: hasPlan ? undefined : 'Needs PLAN.md' },
  ]
  return (
    <div className="flex items-center gap-0.5 p-0.5 rounded bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]">
      {opts.map((o) => (
        <button
          key={o.id}
          onClick={() => !o.disabled && onChange(o.id)}
          disabled={o.disabled}
          title={o.tip}
          className={`px-1.5 h-4 text-[9px] uppercase tracking-wider rounded transition-colors ${
            o.disabled
              ? 'text-[rgb(var(--fg-faint))]/40 cursor-not-allowed'
              : current === o.id
                ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
