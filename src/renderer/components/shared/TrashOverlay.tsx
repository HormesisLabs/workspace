import { useEffect, useRef, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { swatchForColorId } from '../../../shared/tabColors'
import { toast, toastError } from '../../lib/toast'
import { confirmDialog } from '../../lib/confirm'
import { prettyPath } from '../../../shared/paths'

/**
 * Trash browser. Lists every domain that was moved to the Trash (trashedAt set)
 * and lets the user restore it to the sidebar or delete it permanently. This is
 * the ONLY place a project is ever destroyed for good. Reached from
 * Settings → General → "Show trash…".
 */

interface Props {
  onClose: () => void
}

export function TrashOverlay({ onClose }: Props) {
  const [trashed, setTrashed] = useState<Domain[] | null>(null)
  // Hold onClose in a ref so the mount effect (keydown listener + one fetch)
  // runs ONCE — the parent passes an inline arrow, so depending on it directly
  // would re-subscribe + re-fetch on every parent re-render.
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    void refresh().catch(() => undefined)
    return () => {
      cancelled = true
      document.removeEventListener('keydown', onKey)
    }

    async function refresh() {
      try {
        const all = (await window.workspace.listDomains({ includeArchived: true })) as Domain[]
        if (cancelled) return
        setTrashed(all.filter((d) => !!d.trashedAt))
      } catch (err) {
        if (!cancelled) toastError('Failed to load Trash', err)
      }
    }
  }, [])

  async function restore(d: Domain) {
    try {
      await window.workspace.updateDomain({ domainId: d.id, isActive: true, trashedAt: null })
      setTrashed((curr) => (curr ?? []).filter((x) => x.id !== d.id))
      toast({ severity: 'info', title: `Restored ${d.name}`, ttlMs: 2500 })
    } catch (err) {
      toastError('Restore failed', err)
    }
  }

  async function deleteForever(d: Domain) {
    if (
      !(await confirmDialog({
        title: 'Delete permanently?',
        message: `Permanently delete "${d.name}"? This removes the project and its tabs, tasks, and signals from the database. This cannot be undone.`,
        confirmLabel: 'Delete permanently',
        cancelLabel: 'Cancel',
        tone: 'danger',
      }))
    )
      return
    try {
      await window.workspace.deleteDomain({ domainId: d.id, hard: true })
      setTrashed((curr) => (curr ?? []).filter((x) => x.id !== d.id))
      toast({ severity: 'info', title: `Deleted ${d.name}`, ttlMs: 2500 })
    } catch (err) {
      toastError('Delete failed', err)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(520px,92vw)] max-h-[80vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
            Trash
          </h2>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] font-mono"
          >
            Esc
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-3 py-2 min-h-0">
          {trashed === null ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] py-6 text-center">Loading…</div>
          ) : trashed.length === 0 ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] py-6 text-center italic">
              Trash is empty. Deleting a project moves it here, where you can restore it or delete it
              for good.
            </div>
          ) : (
            <ul className="space-y-1">
              {trashed.map((d) => (
                <li
                  key={d.id}
                  className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-[rgb(var(--bg-elev))] group"
                >
                  {d.iconDataUrl ? (
                    <img
                      src={d.iconDataUrl}
                      alt=""
                      className="w-4 h-4 rounded object-contain flex-shrink-0 opacity-70"
                    />
                  ) : d.colorId ? (
                    <span
                      className="w-3 h-3 rounded-sm flex-shrink-0 opacity-70"
                      style={{ backgroundColor: swatchForColorId(d.colorId) }}
                    />
                  ) : (
                    <span className="w-3 h-3 rounded-sm flex-shrink-0 bg-[rgb(var(--fg-faint))]/30" />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-[12px] text-[rgb(var(--fg-muted))] truncate">{d.name}</div>
                    {d.projectPath && (
                      <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate">
                        {prettyPath(d.projectPath)}
                      </div>
                    )}
                  </div>
                  <div className="flex-shrink-0 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      onClick={() => void restore(d)}
                      className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
                    >
                      Restore
                    </button>
                    <button
                      onClick={() => void deleteForever(d)}
                      className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--err))]/40 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10 transition-colors"
                    >
                      Delete permanently
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
