import { useEffect, useRef, useState } from 'react'
import type { PaneArchive } from '../../../shared/splitTree'
import { ArchiveIcon } from '../shared/Icons'
import { archiveReasonLabel, formatArchivedAgo } from '../../lib/pane-archive'
import { refreshArchiveCounts } from '../../stores/archiveCounts'

/** 653: a key that wakes an asleep pane: a printable character or Enter, never a shortcut (Cmd/Ctrl/Alt). */
export function isWakeKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false
  return e.key === 'Enter' || e.key.length === 1
}

/**
 * Shown in place of a TerminalPane while its leaf is ARCHIVED: the pane keeps
 * its place, title and conversation, but holds no PTY — so there is nothing to
 * mount an xterm against (the leaf's sessionId names a dead PTY).
 *
 * Resuming is `tabs.unarchivePane`. Main then gives the leaf a fresh sessionId
 * and clears `archived`; PaneFrame swaps this placeholder for a TerminalPane,
 * which mounts as a FRESH spawn — its spawn curtain covers the resume and no
 * journal replay happens. Nothing here has to coordinate that hand-off.
 *
 * Resumes only on a click on the placeholder or Resume button, or (653) a key
 * typed into it. Visibility is presentation, not authorization: restoring a
 * split tab can make dozens of old panes visible at once. Main owns the ranked
 * startup execution shortlist.
 *
 * 653: at critical memory main may put an idle pane to sleep while it is on
 * screen. When that pane was the one the human was in (`active`) and its
 * terminal's focus went nowhere, the placeholder takes the keyboard, so the
 * next key the human types wakes it (the key itself is not sent: there is no
 * terminal yet). It never takes focus from anything else.
 */
export function PaneArchived({
  tabId,
  paneId,
  archived,
  visible,
  archivedOnScreen,
  active,
}: {
  tabId: string
  paneId: string
  archived: PaneArchive
  /** The pane's tab is on screen. false → true is a REVEAL. */
  visible: boolean
  /** The pane was showing a live terminal on screen when it was archived. */
  archivedOnScreen?: boolean
  /** 653: the tab's active pane, on screen (the one the human is in). */
  active?: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  // 653: slept under the human's eyes while they were in it: keep the keyboard here (focus otherwise falls to the page).
  useEffect(() => {
    if (!archivedOnScreen || !active) return
    const current = document.activeElement
    if (current && current !== document.body) return
    root.current?.focus({ preventScroll: true })
  }, [archivedOnScreen, active])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A ref, not the `busy` state: two wake triggers in the same tick (a reveal
  // and a click, or StrictMode's double effect) must still make ONE call.
  const inFlight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const wake = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    let resumed = false
    try {
      const res = await window.workspace.tabs.unarchivePane(tabId, paneId)
      if (!res?.ok) {
        if (mounted.current) setError(res?.error || 'Could not resume this pane.')
        return
      }
      // Success: the tab-changed broadcast swaps this placeholder out. Keep
      // "Resuming…" up until it does rather than flashing the idle state.
      resumed = true
      void refreshArchiveCounts()
      // Belt and braces: if the broadcast never lands, don't strand the
      // button on "Resuming…" — hand the human the control back.
      setTimeout(() => {
        if (mounted.current) setBusy(false)
      }, 10_000)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      inFlight.current = false
      if (mounted.current && !resumed) setBusy(false)
    }
  }

  // The relative time climbs while the placeholder is on screen. Hidden panes
  // don't tick — nobody is reading them.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [visible])

  return (
    <div
      ref={root}
      data-pane-archived={paneId}
      tabIndex={-1}
      onClick={() => void wake()}
      onKeyDown={(e) => {
        if (!isWakeKey(e)) return
        e.preventDefault()
        void wake()
      }}
      className="pane-archived absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6 cursor-pointer outline-none"
      title="Archived: saved, not running. Click to resume it."
    >
      <ArchiveIcon size="lg" className="text-[rgb(var(--fg-faint))]" aria-hidden />
      <div className="text-[rgb(var(--fg-muted))] text-xs leading-relaxed max-w-xs">
        Archived {formatArchivedAgo(archived.at, now)} · {archiveReasonLabel(archived.reason)}
      </div>
      {error && (
        <div role="alert" className="text-[11px] leading-relaxed text-[rgb(var(--err))] max-w-sm break-words">
          {error}
        </div>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          void wake()
        }}
        disabled={busy}
        className="px-3 py-1 rounded-md text-[11px] font-medium border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/12 disabled:opacity-50 transition"
      >
        {busy ? 'Resuming…' : error ? 'Retry' : 'Resume'}
      </button>
    </div>
  )
}
