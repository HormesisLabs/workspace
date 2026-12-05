import { useState, type ReactNode } from 'react'
import type { TerminalTab } from '../../stores/terminalStore'
import { tabArchiveState, formatArchivedAgo, latestArchive } from '../../lib/pane-archive'
import { refreshArchiveCounts } from '../../stores/archiveCounts'
import { ChevronRightIcon, ArchiveIcon } from '../shared/Icons'
import { CARET_SLOT } from '../../layouts/sidebarSlots'
import './sidebar-badges.css'

/**
 * A group's retired agents (docs/PLAN-AUTO-RETIRE.md): one collapsed row at
 * the foot of the group — "Retired · N" — so the group still says who worked
 * in it without the retired rows pushing the live ones down. Opening it lists
 * them; each row's Resume unarchives its panes (the same call as the tab
 * menu's) and then opens the tab. Collapsed by default, not persisted: a look
 * inside is a look, not a layout choice.
 */
export function RetiredRow({ tabs, depth, renderTab, onOpen }: {
  tabs: TerminalTab[]
  depth: number
  /** The group's own tab row, so retired rows look exactly like their neighbours. */
  renderTab: (tab: TerminalTab, trailing: ReactNode) => ReactNode
  onOpen: (tabId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (tabs.length === 0) return null
  const resume = async (tab: TerminalTab) => {
    if (busy) return
    setBusy(tab.id)
    setError(null)
    try {
      const errors: string[] = []
      for (const leaf of tabArchiveState(tab.tree).archived) {
        try {
          const res = await window.workspace.tabs.unarchivePane(tab.id, leaf.id)
          if (!res?.ok) errors.push(res?.error || 'Could not resume')
        } catch (err) { errors.push(String(err)) }
      }
      void refreshArchiveCounts()
      if (errors.length) setError(`${tab.title}: ${errors[0]}`)
      else onOpen(tab.id)
    } finally { setBusy(null) }
  }
  const n = tabs.length
  return (
    <div className="sidebar-retired" data-retired-row data-count={n}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`${n} retired agent${n === 1 ? '' : 's'} — idle past the retire window, record kept; Resume brings one back`}
        className="sb-row rounded-md text-sm transition-colors text-[rgb(var(--fg))]/60 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/70"
      >
        <span className={`sb-chev ${CARET_SLOT} flex items-center justify-center`}>
          <ChevronRightIcon size="xs" className={`text-[rgb(var(--fg-faint))] transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        </span>
        <span className="sb-icon"><ArchiveIcon size="sm" className="text-[rgb(var(--fg-faint))]" /></span>
        <span className="sb-label sb-type-group truncate text-left">Retired</span>
        <span className="sb-trail sb-type-count text-[rgb(var(--fg-faint))]">{n}</span>
      </button>
      {open && (
        <div className="sb-level py-0.5" style={{ ['--sb-indent' as string]: `${16 * (depth + 1)}px` }}>
          {tabs.map((t) => {
            const at = latestArchive(tabArchiveState(t.tree))?.at
            return renderTab(t, (
              <span
                role="button" tabIndex={0} className="sidebar-retired-resume" data-busy={busy === t.id || undefined}
                title={`Resume ${t.title}${at ? ` · retired ${formatArchivedAgo(at)}` : ''}`}
                aria-label={`Resume ${t.title}`}
                onClick={(e) => { e.stopPropagation(); void resume(t) }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); void resume(t) } }}
              >{busy === t.id ? '…' : 'Resume'}</span>
            ))
          })}
          {error && <p role="alert" className="sidebar-retired-error">{error}</p>}
        </div>
      )}
    </div>
  )
}
