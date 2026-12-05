import { useEffect, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { swatchForColorId } from '../../../shared/tabColors'
import { toast, toastError } from '../../lib/toast'
import { prettyPath } from '../../../shared/paths'
import { SectionHeader } from '../sidebar/SectionHeader'
import { ResizableSidebarSection } from '../sidebar/ResizableSidebarSection'

/**
 * Collapsible "Archive" drawer that lives at the bottom of the projects
 * sidebar (under the active project list). Click the header to expand it
 * downward and reveal archived projects, each with Restore / Delete.
 *
 * Self-contained data: fetches `listDomains({ includeArchived: true })`
 * filtered to `!isActive`, and refreshes on every DOMAINS_UPDATED broadcast
 * (so archiving/restoring a project elsewhere updates the count + list with
 * no manual wiring). Mirrors ArchivedProjectsOverlay's actions; that modal
 * still exists (Settings → General → "Show archived…") as a second path.
 */

export function SidebarArchiveSection() {
  const [archived, setArchived] = useState<Domain[] | null>(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function refresh() {
      try {
        const all = (await window.workspace.listDomains({ includeArchived: true })) as Domain[]
        if (cancelled) return
        // Archived = inactive but NOT trashed. Trashed projects live in the
        // separate Trash drawer (Settings → Show trash…).
        setArchived(all.filter((d) => !d.isActive && !d.trashedAt))
      } catch (err) {
        if (!cancelled) toastError('Failed to load archived projects', err)
      }
    }

    void refresh()
    // Archiving/restoring/deleting all emit DOMAINS_UPDATED; re-pull so the
    // count + list track the sidebar without manual refresh calls.
    const unsub = window.workspace.onDomainsUpdated(() => void refresh())
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  async function unarchive(d: Domain) {
    try {
      await window.workspace.updateDomain({ domainId: d.id, isActive: true })
      toast({ severity: 'info', title: `Restored ${d.name}`, ttlMs: 2500 })
    } catch (err) {
      toastError('Restore failed', err)
    }
  }

  // Delete sends the project to the Trash (recoverable) — like Windows'
  // "Delete → Recycle Bin". Permanent deletion happens only from Settings → Trash.
  async function del(d: Domain) {
    try {
      await window.workspace.updateDomain({
        domainId: d.id,
        isActive: false,
        trashedAt: new Date().toISOString(),
      })
      toast({ severity: 'info', title: `Moved ${d.name} to Trash`, ttlMs: 2500 })
    } catch (err) {
      toastError('Move to Trash failed', err)
    }
  }

  const count = archived?.length ?? 0
  // Hide the drawer entirely until we know there's at least one archived
  // project — no point showing an empty "Archive (0)" row in the common case.
  if (count === 0) return null

  return (
    <ResizableSidebarSection label="Archive" collapsed={!expanded} onCollapsedChange={v => setExpanded(!v)} defaultHeight="20vh">
      {/* §15: the same header as Recent / Projects / Work (chevron, label and count column on one grid). */}
      <SectionHeader label="Archive" collapsed={!expanded} onToggle={() => setExpanded((v) => !v)} count={count} />

      {expanded && (
        <ul className="max-h-[40vh] overflow-y-auto px-2 pb-2 space-y-1">
          {(archived ?? []).map((d) => (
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
    </ResizableSidebarSection>
  )
}
