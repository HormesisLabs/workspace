import { useEffect, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { swatchForColorId } from '../../../shared/tabColors'
import { toast, toastError } from '../../lib/toast'
import { prettyPath } from '../../../shared/paths'

/**
 * Archived projects browser. Lists every domain with isActive=false and
 * lets the user un-archive (sends them back to the sidebar) or delete
 * permanently. Reached from Settings → General → "Show archived…".
 */

interface Props {
  onClose: () => void
}

export function ArchivedProjectsOverlay({ onClose }: Props) {
  const [archived, setArchived] = useState<Domain[] | null>(null)

  useEffect(() => {
    let cancelled = false
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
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
        // Archived = inactive but NOT trashed. Trashed projects live in the
        // separate Trash drawer, even though they're also inactive.
        setArchived(all.filter((d) => !d.isActive && !d.trashedAt))
      } catch (err) {
        if (!cancelled) toastError('Failed to load archived projects', err)
      }
    }
  }, [onClose])

  async function unarchive(d: Domain) {
    try {
      await window.workspace.updateDomain({ domainId: d.id, isActive: true })
      setArchived((curr) => (curr ?? []).filter((x) => x.id !== d.id))
      toast({ severity: 'info', title: `Unarchived ${d.name}`, ttlMs: 2500 })
    } catch (err) {
      toastError('Unarchive failed', err)
    }
  }

  // Delete here sends the project to the Trash (recoverable) — like Windows'
  // "Delete → Recycle Bin". Permanent deletion happens only from Settings → Trash.
  async function del(d: Domain) {
    try {
      await window.workspace.updateDomain({
        domainId: d.id,
        isActive: false,
        trashedAt: new Date().toISOString(),
      })
      setArchived((curr) => (curr ?? []).filter((x) => x.id !== d.id))
      toast({ severity: 'info', title: `Moved ${d.name} to Trash`, ttlMs: 2500 })
    } catch (err) {
      toastError('Move to Trash failed', err)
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
            Archived projects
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
          {archived === null ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] py-6 text-center">Loading…</div>
          ) : archived.length === 0 ? (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] py-6 text-center italic">
              Nothing archived. Right-click any project and pick Archive to send it here.
            </div>
          ) : (
            <ul className="space-y-1">
              {archived.map((d) => (
                <li
                  key={d.id}
                  className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-[rgb(var(--bg-elev))] group"
                >
                  {d.iconDataUrl ? (
                    <img src={d.iconDataUrl} alt="" className="w-4 h-4 rounded object-contain flex-shrink-0 opacity-70" />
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
                      onClick={() => void unarchive(d)}
                      className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
                    >
                      Restore
                    </button>
                    <button
                      onClick={() => void del(d)}
                      className="text-[10px] px-2 py-0.5 rounded border border-[rgb(var(--err))]/40 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10 transition-colors"
                    >
                      Delete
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
