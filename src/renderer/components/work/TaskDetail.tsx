import { useEffect } from 'react'
import type { Task } from '../../../shared/types'
import { cleanInlineMarkdown } from '../../../shared/markdownText'
import { prettyPath } from '../../../shared/paths'

/**
 * Modal overlay shown when a kanban task card is clicked. Surfaces every
 * field that's normally truncated on the card: full title, description,
 * section, due date, source-line link, claude pane attachment, timestamps.
 * Esc / backdrop click closes. Delete + assign-claude buttons promote
 * common actions out of the hover row.
 */

interface Props {
  task: Task
  onClose: () => void
  onAssignClaude: (task: Task) => Promise<void> | void
  onDelete: (id: string) => Promise<void> | void
  canAssign: boolean
}

export function TaskDetail({ task, onClose, onAssignClaude, onDelete, canAssign }: Props) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const title = cleanInlineMarkdown(task.title)
  const section = task.section ? cleanInlineMarkdown(task.section) : null
  const sourceTooltip = task.sourceFile
    ? `${prettyPath(task.sourceFile)}${task.sourceLine != null ? `:${task.sourceLine}` : ''}`
    : null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(560px,92vw)] max-h-[80vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-[rgb(var(--border))] flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold text-[rgb(var(--fg))] leading-snug break-words">
              {title}
            </h2>
            <div className="mt-1.5 flex items-center flex-wrap gap-1.5 text-[10px]">
              <span
                className={`px-1.5 py-0.5 rounded font-mono uppercase tracking-wider ${
                  task.column === 'done'
                    ? 'bg-[rgb(var(--ok))]/15 text-[rgb(var(--ok))]'
                    : task.column === 'in_progress'
                      ? 'bg-[rgb(var(--accent))]/15 text-[rgb(var(--accent))]'
                      : 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg-muted))]'
                }`}
              >
                {task.column}
              </span>
              {section && (
                <span className="px-1.5 py-0.5 rounded font-semibold uppercase tracking-wider text-[rgb(var(--fg-faint))] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]">
                  {section}
                </span>
              )}
              {task.dueDate && (
                <span className="px-1.5 py-0.5 rounded font-mono text-[rgb(var(--fg-muted))]">
                  due {task.dueDate}
                </span>
              )}
              {task.claudePaneId && (
                <span className="px-1.5 py-0.5 rounded text-[rgb(var(--accent))]" title="Claude pane attached">
                  ✦ pane attached
                </span>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            title="Close (Esc)"
          >
            <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 text-xs text-[rgb(var(--fg-muted))]">
          {task.description && (
            <section>
              <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
                Description
              </div>
              <p className="whitespace-pre-wrap leading-relaxed">{task.description}</p>
            </section>
          )}

          {sourceTooltip && (
            <section>
              <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
                Source
              </div>
              <div
                className="font-mono text-[10px] text-[rgb(var(--fg-muted))] break-all"
                title="Where this task came from"
              >
                {sourceTooltip}
              </div>
            </section>
          )}

          <section className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
                Created
              </div>
              <div className="text-[10px] font-mono">{formatStamp(task.createdAt)}</div>
            </div>
            {task.completedAt && (
              <div>
                <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1">
                  Completed
                </div>
                <div className="text-[10px] font-mono">{formatStamp(task.completedAt)}</div>
              </div>
            )}
          </section>
        </div>

        <footer className="px-4 py-2 border-t border-[rgb(var(--border))] flex items-center justify-between gap-2">
          <button
            onClick={async () => {
              await onDelete(task.id)
              onClose()
            }}
            className="text-[11px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--err))] px-2 py-1 rounded transition-colors"
          >
            Delete
          </button>
          {canAssign && task.column !== 'done' && !task.claudePaneId && (
            <button
              onClick={async () => {
                await onAssignClaude(task)
                onClose()
              }}
              className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
            >
              ▶ Assign to Claude
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}

function formatStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
