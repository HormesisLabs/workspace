import { useEffect, useRef, useState } from 'react'
import type { TerminalTab } from '../../stores/terminalStore'
import { GROUP_PRESETS } from '../../../shared/group-presets'
import { GroupPresetIcon, hasGroupPresetGlyph } from '../shared/Icons'
import { KEEP_LABELS, type ArchiveOutcome } from '../../../shared/pane-archive'
import { tabArchiveState } from '../../lib/pane-archive'
import { refreshArchiveCounts } from '../../stores/archiveCounts'
import { leaves, findLeaf, isAgentKind } from '../../utils/splitTree'
import { ProviderMark, toProvider } from '../shared/ProviderMark'
import { providerOfTab } from '../../lib/provider-of'

/**
 * Right-click menu for a TAB row: move to an existing group, create a new
 * one, ungroup, or close the tab.
 *
 * ONE component for the project tree and the Recent list — the same reasoning
 * as SectionHeader and SortMenu: the two lists show the same objects, so the
 * same row must answer a right-click with the same menu wherever it appears.
 * A tab's groups are its own PROJECT's groups either way; the caller supplies
 * them, so Recent (cross-project) offers exactly what the tree would.
 *
 * The menu is ITEM actions, and sorting is a property of the LIST — different
 * scopes, correctly separated (right-click a file in any file manager and you
 * get file actions, not the folder's view options). But a dense list has no
 * empty space left to right-click, so the list's own menu was effectively
 * unreachable: you aimed at the list and always hit a row. Hence `onSortList` —
 * one clearly-scoped way OUT to the list menu, under a divider and worded for
 * the list ("Sort this list…"), rather than transplanting the sort options
 * into the item menu where they would read as acting on the row.
 *
 * ARCHIVE items act on the tab's archivable panes (claude / codex / shell —
 * never a view, never SSH) and call main directly: the menu already holds the
 * tab, and a refusal has to be shown HERE, next to the click that caused it —
 * "Archive" doing nothing silently is exactly the opacity the archive GC must
 * not have. "Archive idle panes…" is the one list-scoped archive action, so it
 * sits past its own divider like "Sort this list…".
 */
export function SidebarTabMenu({
  x,
  y,
  tab,
  groupNames,
  onSetGroup,
  onCloseTab,
  onSortList,
  onArchiveIdle,
  onClose,
}: {
  x: number
  y: number
  tab: TerminalTab
  groupNames: string[]
  onSetGroup: (group: string | null) => void
  onCloseTab: () => void
  /** Opens the enclosing LIST's sort/view menu. Omit where the list has none. */
  onSortList?: () => void
  /** Opens the archive preview scoped to this tab's project. Omit to hide. */
  onArchiveIdle?: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Two-level menu: the top level shows ACTIONS only; the group list + new-group
  // input live behind "Move to group…" so the menu doesn't open as a wall of
  // group names.
  const [mode, setMode] = useState<'menu' | 'group' | 'refused'>('menu')
  const provider = providerOfTab(tab)
  const [draft, setDraft] = useState('')
  // Every pane Archive asked about was kept — shown in place of the menu.
  const [refusals, setRefusals] = useState<ArchiveOutcome[]>([])
  const [restoreMessage, setRestoreMessage] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const archive = tabArchiveState(tab.tree)
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  const current = tab.group?.trim() || null
  const width = mode === 'refused' ? 260 : 200
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - 360 - 8))

  const archivePanes = async () => {
    if (pending) return
    setPending(true)
    setActionError(null)
    try {
      const results: ArchiveOutcome[] = []
      for (const leaf of archive.live) {
        try {
          results.push(await window.workspace.tabs.archivePane(tab.id, leaf.id))
        } catch (err) {
          results.push({ paneId: leaf.id, title: leaf.userTitle ?? leaf.title, outcome: 'failed', detail: String(err) })
        }
      }
      void refreshArchiveCounts()
      if (results.length > 0 && results.every((r) => r.outcome !== 'archived')) {
        // Nothing archived: say why, in the menu, instead of closing on a no-op.
        setRefusals(results)
        setMode('refused')
        return
      }
      onClose()
    } finally {
      setPending(false)
    }
  }
  const unarchivePanes = async () => {
    if (pending) return
    setPending(true)
    setActionError(null)
    try {
      const errors: string[] = []
      for (const leaf of archive.archived) {
        try {
          const res = await window.workspace.tabs.unarchivePane(tab.id, leaf.id)
          if (!res?.ok) errors.push(res?.error || 'Could not resume')
        } catch (err) {
          errors.push(String(err))
        }
      }
      void refreshArchiveCounts()
      if (errors.length > 0) setActionError(errors[0])
      else onClose()
    } finally {
      setPending(false)
    }
  }
  const toggleKeepAlive = async () => {
    if (pending) return
    setPending(true)
    setActionError(null)
    try {
      const on = !archive.keepAlive
      const res = await window.workspace.tabs.setKeepAlive(tab.id, null, on, on ? 'Kept alive from the tab menu' : undefined)
      if (res && !res.ok) setActionError(res.error || 'Could not change keep-alive')
      else onClose()
    } catch (err) {
      setActionError(String(err))
    } finally {
      setPending(false)
    }
  }
  const item =
    'w-full text-left px-2.5 py-1 hover:bg-[rgb(var(--bg-elev))] transition-colors'
  return (
    <div
      ref={ref}
      style={{ left, top, width }}
      className="fixed z-[60] bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded shadow-2xl py-1 text-[11px] text-[rgb(var(--fg))] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="px-2.5 pt-0.5 pb-1 text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))] truncate border-b border-[rgb(var(--border))] mb-1">
        {provider && <ProviderMark provider={provider} className="pm-gap" />}
        {tab.title || 'untitled'}
      </div>

      {mode === 'menu' && (
        <>
          {tab.graphRun ? <div className="px-2.5 py-1 text-[11px] text-[rgb(var(--fg-muted))]">Graph: {tab.graphRun.name}</div> : <button onClick={() => setMode('group')} className={item}>
            {current ? `Group: ${current} …` : 'Move to group…'}
          </button>}
          {current && !tab.graphRun && (
            <button
              onClick={() => {
                onSetGroup(null)
                onClose()
              }}
              className={`${item} text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))]`}
            >
              Ungroup
            </button>
          )}
          {/* Archive: release the tab's processes, keep the tab. Hidden
              when there is nothing left to archive (or nothing archivable at
              all — a view tab holds no process). */}
          {archive.archivable.length > 0 && (
            <>
              <div className="my-1 h-px bg-[rgb(var(--border))]" />
              {!archive.allArchivableArchived && (
                <button
                  onClick={() => void archivePanes()}
                  disabled={pending}
                  title="Stop this tab's processes; keep the tab and its conversation. Opening it resumes."
                  className={`${item} disabled:opacity-50`}
                >
                  Archive
                </button>
              )}
              {leaves(tab.tree).some(p => p.paneKind === 'claude' && p.claudeSessionId) && <button className={`${item} disabled:opacity-50`} disabled={pending} onClick={async () => {
                setPending(true); setActionError(null); setRestoreMessage('')
                try {
                  let count = 0
                  for (const p of leaves(tab.tree)) if (p.paneKind === 'claude' && p.claudeSessionId) count += (await window.workspace.transcriptArchive.restore(tab.id, p.id)).restored
                  setRestoreMessage(count ? `Restored ${count} transcript files.` : 'Transcripts are already available.')
                } catch (e) { setActionError(`Couldn’t restore transcript. ${String(e)}`) } finally { setPending(false) }
              }}>{pending ? 'Restoring…' : 'Restore transcript'}</button>}
              {archive.anyArchived && (
                <button
                  onClick={() => void unarchivePanes()}
                  disabled={pending}
                  title="Resume this tab's archived panes now"
                  className={`${item} disabled:opacity-50`}
                >
                  Unarchive
                </button>
              )}
              <button
                onClick={() => void toggleKeepAlive()}
                disabled={pending}
                title={
                  archive.keepAlive
                    ? `Kept alive: ${archive.keepAlive.reason}. The archive GC may archive this tab again once off.`
                    : 'Never archive this tab automatically'
                }
                className={`${item} disabled:opacity-50`}
              >
                {archive.keepAlive ? 'Stop keeping alive' : 'Keep alive'}
              </button>
              {restoreMessage && <div role="status" className="px-2.5 py-1 text-[10px] leading-snug">{restoreMessage}</div>}
              {actionError && (
                <div role="alert" className="px-2.5 py-1 text-[10px] leading-snug text-[rgb(var(--err))] break-words">
                  {actionError}
                </div>
              )}
            </>
          )}
          <div className="my-1 h-px bg-[rgb(var(--border))]" />
          <button
            onClick={() => {
              onCloseTab()
              onClose()
            }}
            className="w-full text-left px-2.5 py-1 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10"
          >
            Close tab
          </button>
          {/* The way out to the LIST's menu. Last, under its own divider, and
              named for what it acts on — everything above this line acts on
              the tab, everything past it acts on the list around it. */}
          {/* List-scoped archive action: what the GC WOULD archive in this
              tab's project, previewed before anything happens. */}
          {onArchiveIdle && (
            <>
              <div className="my-1 h-px bg-[rgb(var(--border))]" />
              <button
                onClick={() => {
                  onClose()
                  onArchiveIdle()
                }}
                title="Preview which idle panes in this project would be archived, and why the rest are kept"
                className={`${item} text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]`}
              >
                Archive idle panes…
              </button>
            </>
          )}
          {onSortList && (
            <>
              <div className="my-1 h-px bg-[rgb(var(--border))]" />
              <button
                onClick={() => {
                  onClose()
                  onSortList()
                }}
                title="Ordering and view options for this list"
                className={`${item} text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] flex items-center justify-between`}
              >
                <span>Sort this list…</span>
                <span aria-hidden className="text-[9px] text-[rgb(var(--fg-faint))]">
                  ›
                </span>
              </button>
            </>
          )}
        </>
      )}

      {mode === 'refused' && (
        <div role="alert" className="px-2.5 py-1 space-y-1.5">
          <div className="text-[11px] text-[rgb(var(--fg))]">
            Not archived — {refusals.length === 1 ? 'this pane is' : 'these panes are'} kept:
          </div>
          <ul className="max-h-[220px] overflow-y-auto space-y-1.5">
            {refusals.map((r) => (
              <li key={r.paneId} className="text-[10px] leading-snug">
                {refusals.length > 1 && (
                  <div className="text-[rgb(var(--fg-muted))] truncate">
                    {isAgentKind(findLeaf(tab.tree, r.paneId)?.paneKind) && <ProviderMark provider={toProvider(findLeaf(tab.tree, r.paneId)?.paneKind)} className="pm-gap" />}
                    {r.title || r.paneId}
                  </div>
                )}
                {r.keeps && r.keeps.length > 0 ? (
                  <ul className="space-y-0.5">
                    {r.keeps.map((k) => (
                      <li key={k.code}>
                        <span className="text-[rgb(var(--fg))]">{KEEP_LABELS[k.code] ?? k.code}</span>
                        {k.detail && <span className="text-[rgb(var(--fg-faint))]"> · {k.detail}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-[rgb(var(--fg-faint))] break-words">{r.detail}</div>
                )}
              </li>
            ))}
          </ul>
          <button
            onClick={() => setMode('menu')}
            className="py-0.5 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </div>
      )}

      {mode === 'group' && (
        <>
          {groupNames.length > 0 && (
            <div className="max-h-[140px] overflow-y-auto">
              {groupNames.map((g) => (
                <button
                  key={g}
                  onClick={() => {
                    onSetGroup(g)
                    onClose()
                  }}
                  className={`${item} flex items-center justify-between ${
                    g === current ? 'text-[rgb(var(--accent))]' : ''
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    {hasGroupPresetGlyph(g) && (
                      <GroupPresetIcon name={g} size="xs" className="flex-shrink-0" />
                    )}
                    <span className="truncate">{g}</span>
                  </span>
                  {g === current && <span className="text-[9px]">✓</span>}
                </button>
              ))}
            </div>
          )}
          {/* Preset identities the project hasn't used yet — the common
              categories come pre-named and pre-iconed so every project doesn't
              invent its own spelling of "frontend". Purely a shortcut: the
              free-form input below still creates anything. */}
          {(() => {
            const taken = new Set(groupNames.map((g) => g.toLowerCase()))
            const unused = GROUP_PRESETS.filter((p) => !taken.has(p.name.toLowerCase()))
            if (unused.length === 0) return null
            return (
              <>
                <div className="px-2.5 pt-1 pb-0.5 text-[9px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))]">
                  Presets
                </div>
                <div className="max-h-[150px] overflow-y-auto">
                  {unused.map((p) => (
                    <button
                      key={p.name}
                      title={p.hint}
                      onClick={() => {
                        onSetGroup(p.name)
                        onClose()
                      }}
                      className={`${item} flex items-center gap-1.5`}
                    >
                      <GroupPresetIcon
                        name={p.name}
                        size="xs"
                        className="flex-shrink-0 text-[rgb(var(--fg-muted))]"
                      />
                      <span className="truncate">{p.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )
          })()}
          <div className="px-2.5 py-1">
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim()) {
                  onSetGroup(draft.trim())
                  onClose()
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setDraft('')
                  setMode('menu')
                }
              }}
              placeholder="New group…"
              className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1 text-[11px] focus:outline-none focus:border-[rgb(var(--accent))]/60"
            />
          </div>
          <button
            onClick={() => {
              setDraft('')
              setMode('menu')
            }}
            className="px-2.5 py-0.5 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]"
          >
            ← Back
          </button>
        </>
      )}
    </div>
  )
}
