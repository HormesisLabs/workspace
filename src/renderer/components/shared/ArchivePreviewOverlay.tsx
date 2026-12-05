import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  KEEP_LABELS,
  type ArchiveOutcome,
  type ArchivePreview,
  type ArchivePreviewItem,
  type ArchivedPaneItem,
  type KeepCode,
  type PtyUsageView,
} from '../../../shared/pane-archive'
import { useDomainStore } from '../../stores/domainStore'
import { refreshArchiveCounts } from '../../stores/archiveCounts'
import { archiveReasonLabel, formatArchivedAgo, formatIdle } from '../../lib/pane-archive'
import { ArchiveIcon, ChevronRightIcon } from './Icons'
import { ProviderMark } from './ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import { isAgentKind } from '../../utils/splitTree'

/**
 * "Archive idle panes" — the archive GC, made transparent.
 *
 * A DRY RUN FIRST. Opening this archives nothing: it shows what the GC would
 * archive (and why each one is eligible), what it keeps (and every reason it
 * keeps it), and what it archived recently (one click to undo). Only the
 * primary button acts, and it acts on exactly the previewed plan — main
 * re-checks each pane against the plan id, so a pane that became busy since
 * the preview is skipped with its reasons rather than archived blind.
 *
 * Opened from a tab's menu (scoped to its project) and from the status bar
 * (every project). Both go through openArchivePreview → ArchivePreviewHost, so
 * there is one overlay no matter how many places can open it.
 */

/** Window event the host listens for. detail: { projectId?: string | null }. */
export const ARCHIVE_PREVIEW_EVENT = 'workspace-open-archive-preview'

/** Open the preview, optionally scoped to one project. */
export function openArchivePreview(projectId?: string | null): void {
  window.dispatchEvent(
    new CustomEvent(ARCHIVE_PREVIEW_EVENT, { detail: { projectId: projectId ?? null } }),
  )
}

/** Mount once near the root; renders the overlay when something opens it. */
export function ArchivePreviewHost() {
  const [open, setOpen] = useState<{ projectId: string | null } | null>(null)
  useEffect(() => {
    const onOpen = (e: Event) => {
      const projectId = (e as CustomEvent<{ projectId?: string | null }>).detail?.projectId ?? null
      setOpen({ projectId })
    }
    window.addEventListener(ARCHIVE_PREVIEW_EVENT, onOpen)
    return () => window.removeEventListener(ARCHIVE_PREVIEW_EVENT, onOpen)
  }, [])
  const close = useCallback(() => setOpen(null), [])
  if (!open) return null
  return <ArchivePreviewOverlay projectId={open.projectId} onClose={close} />
}

const TIER_LABEL: Record<number, string> = {
  1: 'Idle timer',
  2: 'Terminal pressure',
  3: 'Over terminal budget',
}

export function ptyUsageLabel(pty: PtyUsageView): string {
  return pty.max != null ? `Terminals ${pty.used}/${pty.max}` : `Terminals ${pty.used}`
}

function ptyTone(pty: PtyUsageView): string {
  if (pty.level === 'full') return 'text-[rgb(var(--err))]'
  if (pty.level === 'high') return 'text-[rgb(var(--warn))]'
  return 'text-[rgb(var(--fg-muted))]'
}

export function ArchivePreviewOverlay({
  projectId,
  onClose,
}: {
  /** Scope to one project; null = every project. */
  projectId: string | null
  onClose: () => void
}) {
  const domains = useDomainStore((s) => s.domains)
  const projectName = useCallback(
    (id: string | null) => (id ? domains.find((d) => d.id === id)?.name ?? 'Unknown project' : 'No project'),
    [domains],
  )
  const [scope, setScope] = useState<string | null>(projectId)
  const [preview, setPreview] = useState<ArchivePreview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [outcomes, setOutcomes] = useState<ArchiveOutcome[] | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [unarchiving, setUnarchiving] = useState<Set<string>>(() => new Set())
  const [unarchiveErrors, setUnarchiveErrors] = useState<Record<string, string>>({})

  // Held in a ref so the Escape listener subscribes once — callers pass inline
  // arrows (same reasoning as TrashOverlay).
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // Only the latest request may land: switching scope while a preview is in
  // flight must not let the older answer overwrite the newer one.
  const seq = useRef(0)
  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoadError(null)
    try {
      const next = await window.workspace.archive.preview(scope ? { projectId: scope } : {})
      if (mine === seq.current) setPreview(next)
    } catch (err) {
      if (mine === seq.current) setLoadError(err instanceof Error ? err.message : String(err))
    }
  }, [scope])
  useEffect(() => {
    void load()
  }, [load])

  const runPlan = async () => {
    if (!preview || running || preview.willArchive.length === 0) return
    setRunning(true)
    setRunError(null)
    try {
      const res = await window.workspace.archive.run(
        preview.planId,
        preview.willArchive.map((p) => p.paneId),
      )
      setOutcomes(res?.results ?? [])
      if (res && !res.ok) setRunError(res.error || 'The archive run did not complete.')
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err))
    } finally {
      setRunning(false)
      void refreshArchiveCounts()
      // The plan is spent; show what the GC would do NOW.
      void load()
    }
  }

  const unarchive = async (item: ArchivedPaneItem) => {
    if (unarchiving.has(item.paneId)) return
    setUnarchiving((s) => new Set(s).add(item.paneId))
    setUnarchiveErrors((e) => {
      if (!(item.paneId in e)) return e
      const next = { ...e }
      delete next[item.paneId]
      return next
    })
    try {
      const res = await window.workspace.tabs.unarchivePane(item.tabId, item.paneId)
      if (!res?.ok) {
        setUnarchiveErrors((e) => ({ ...e, [item.paneId]: res?.error || 'Could not resume' }))
      } else {
        void refreshArchiveCounts()
        void load()
      }
    } catch (err) {
      setUnarchiveErrors((e) => ({ ...e, [item.paneId]: err instanceof Error ? err.message : String(err) }))
    } finally {
      setUnarchiving((s) => {
        const next = new Set(s)
        next.delete(item.paneId)
        return next
      })
    }
  }

  const n = preview?.willArchive.length ?? 0

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Archive idle panes"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:w-[min(680px,92vw)] h-full sm:h-auto sm:max-h-[85vh] flex flex-col bg-[rgb(var(--bg-panel))] sm:border border-[rgb(var(--border-strong))] sm:rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center gap-2">
          <ArchiveIcon size="sm" className="text-[rgb(var(--fg-muted))] flex-shrink-0" aria-hidden />
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))] truncate">
            Archive idle panes
          </h2>
          <span className="text-[11px] text-[rgb(var(--fg-faint))] truncate">
            {scope ? projectName(scope) : 'All projects'}
          </span>
          <span className="flex-1" />
          {projectId && (
            <button
              onClick={() => setScope((s) => (s ? null : projectId))}
              className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] whitespace-nowrap"
            >
              {scope ? 'All projects' : 'This project'}
            </button>
          )}
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] font-mono"
          >
            Esc
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-3 sm:px-4 py-3 min-h-0 space-y-4 text-[12px]">
          {loadError && (
            <div role="alert" className="text-[11px] text-[rgb(var(--err))] break-words">
              Could not load the preview: {loadError}
            </div>
          )}
          {!preview && !loadError && (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] py-6 text-center">Loading…</div>
          )}
          {preview && (
            <>
              <div className="space-y-1">
                <p className="text-[rgb(var(--fg))] leading-relaxed">{preview.summary}</p>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                  <span data-pty-level={preview.pty.level} className={`tabular-nums ${ptyTone(preview.pty)}`}>
                    {ptyUsageLabel(preview.pty)}
                  </span>
                  <span className="text-[rgb(var(--fg-faint))]">
                    {TIER_LABEL[preview.tier] ?? `Tier ${preview.tier}`} · idle over {formatIdle(preview.olderThanMs)}
                  </span>
                </p>
              </div>

              {(outcomes || runError) && <RunOutcomes outcomes={outcomes ?? []} error={runError} />}

              <Section title={`Will archive (${preview.willArchive.length})`}>
                {preview.willArchive.length === 0 ? (
                  <Empty>Nothing is idle enough to archive.</Empty>
                ) : (
                  <ul className="space-y-1.5">
                    {preview.willArchive.map((p) => (
                      <li key={p.paneId}>
                        <ItemHeading item={p} projectName={projectName} />
                        <div className="text-[11px] text-[rgb(var(--fg-faint))] flex flex-wrap gap-x-2">
                          <span>idle {formatIdle(p.idleMs)}</span>
                          {p.keepScore !== undefined && (
                            <span title="Lower is archived sooner">keep-score {p.keepScore.toFixed(1)}</span>
                          )}
                        </div>
                        {p.reasons.length > 0 && (
                          <ul className="mt-0.5 text-[11px] text-[rgb(var(--fg-muted))] list-disc pl-4">
                            {p.reasons.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title={`Keeping (${preview.keeping.length})`}>
                {preview.keeping.length === 0 ? (
                  <Empty>No panes are being kept.</Empty>
                ) : (
                  <KeepingGroups items={preview.keeping} projectName={projectName} />
                )}
              </Section>

              <Section title={`Archived recently (${preview.archivedRecently.length})`}>
                {preview.archivedRecently.length === 0 ? (
                  <Empty>Nothing archived recently.</Empty>
                ) : (
                  <ul className="space-y-1.5">
                    {preview.archivedRecently.map((a) => (
                      <li key={a.paneId} className="flex items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <ItemHeading item={a} projectName={projectName} />
                          <div className="text-[11px] text-[rgb(var(--fg-faint))]">
                            archived {formatArchivedAgo(a.archivedAt)} · {archiveReasonLabel(a.reason)}
                          </div>
                          {unarchiveErrors[a.paneId] && (
                            <div role="alert" className="text-[11px] text-[rgb(var(--err))] break-words">
                              {unarchiveErrors[a.paneId]}
                            </div>
                          )}
                        </div>
                        <button
                          onClick={() => void unarchive(a)}
                          disabled={unarchiving.has(a.paneId)}
                          aria-label={`Unarchive ${a.title}`}
                          className="flex-shrink-0 text-[11px] px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 disabled:opacity-50 transition-colors"
                        >
                          {unarchiving.has(a.paneId) ? 'Resuming…' : 'Unarchive'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </>
          )}
        </div>

        <footer className="px-3 sm:px-4 py-2.5 border-t border-[rgb(var(--border))] flex items-center gap-2">
          <span className="flex-1 text-[11px] text-[rgb(var(--fg-faint))] leading-snug">
            Archived panes keep their tab and conversation; opening one resumes it.
          </span>
          <button
            onClick={() => void runPlan()}
            disabled={!preview || n === 0 || running}
            className="flex-shrink-0 px-3 py-1.5 rounded-md text-[12px] font-medium bg-[rgb(var(--accent))] text-[rgb(var(--bg))] hover:opacity-90 disabled:opacity-40 disabled:cursor-default transition"
          >
            {running ? 'Archiving…' : `Archive ${n} pane${n === 1 ? '' : 's'}`}
          </button>
        </footer>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-[10px] uppercase tracking-[0.15em] text-[rgb(var(--fg-faint))] font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="text-[11px] text-[rgb(var(--fg-faint))] italic">{children}</div>
}

function ItemHeading({
  item,
  projectName,
}: {
  item: Pick<ArchivePreviewItem, 'title' | 'projectId' | 'group' | 'kind'>
  projectName: (id: string | null) => string
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 min-w-0">
      <span className="text-[rgb(var(--fg))] truncate max-w-full">
        {isAgentKind(item.kind) && <ProviderMark provider={item.kind} className="pm-gap" />}
        {item.title || 'untitled'}
      </span>
      <span className="text-[11px] text-[rgb(var(--fg-faint))] truncate">
        {projectName(item.projectId)}
        {item.group ? ` / ${item.group}` : ''}{isAgentKind(item.kind) ? '' : ` · ${item.kind}`}
      </span>
    </div>
  )
}

/**
 * Kept panes, grouped by their FIRST keep reason with a count — at ~35 agents a
 * flat list of "why each is kept" is a wall; "On screen (2) · Working (9) ·
 * Unsent draft (1)" is a scan. Each group expands to its panes, and each pane
 * lists every reason, not just the one it was filed under.
 */
function KeepingGroups({
  items,
  projectName,
}: {
  items: ArchivePreviewItem[]
  projectName: (id: string | null) => string
}) {
  const groups = useMemo(() => {
    const byCode = new Map<string, ArchivePreviewItem[]>()
    for (const it of items) {
      const code = it.keeps[0]?.code ?? 'unknown'
      const arr = byCode.get(code)
      if (arr) arr.push(it)
      else byCode.set(code, [it])
    }
    return [...byCode.entries()].sort((a, b) => b[1].length - a[1].length)
  }, [items])
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const toggle = (code: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  return (
    <ul className="space-y-0.5">
      {groups.map(([code, list]) => {
        const label = KEEP_LABELS[code as KeepCode] ?? 'Other'
        const isOpen = open.has(code)
        return (
          <li key={code}>
            <button
              onClick={() => toggle(code)}
              aria-expanded={isOpen}
              className="w-full flex items-center gap-1.5 py-1 text-left hover:bg-[rgb(var(--bg-elev))] rounded px-1 -mx-1"
            >
              <ChevronRightIcon
                size="xs"
                className={`flex-shrink-0 text-[rgb(var(--fg-faint))] transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`}
              />
              <span className="text-[rgb(var(--fg))]">{label}</span>
              <span className="text-[rgb(var(--fg-faint))] tabular-nums">({list.length})</span>
            </button>
            {isOpen && (
              <ul className="ml-4 pl-2 border-l border-[rgb(var(--border))] space-y-1.5 py-1">
                {list.map((p) => (
                  <li key={p.paneId}>
                    <ItemHeading item={p} projectName={projectName} />
                    <ul className="text-[11px] leading-snug">
                      {p.keeps.map((k, i) => (
                        <li key={`${k.code}-${i}`}>
                          <span className="text-[rgb(var(--fg-muted))]">{KEEP_LABELS[k.code] ?? k.code}</span>
                          {k.detail && <span className="text-[rgb(var(--fg-faint))]"> · {k.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function RunOutcomes({ outcomes, error }: { outcomes: ArchiveOutcome[]; error: string | null }) {
  const providerOf = useProviderOf()
  const archived = outcomes.filter((o) => o.outcome === 'archived').length
  const skipped = outcomes.filter((o) => o.outcome === 'skipped').length
  const failed = outcomes.filter((o) => o.outcome === 'failed').length
  return (
    <section
      aria-label="Last archive run"
      className="rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] px-3 py-2 space-y-1"
    >
      <div className="text-[11px] text-[rgb(var(--fg))]">
        Archived {archived}
        {skipped > 0 && ` · skipped ${skipped}`}
        {failed > 0 && ` · failed ${failed}`}
      </div>
      {error && (
        <div role="alert" className="text-[11px] text-[rgb(var(--err))] break-words">
          {error}
        </div>
      )}
      <ul className="space-y-0.5 text-[11px] leading-snug">
        {outcomes.map((o) => (
          <li key={o.paneId} data-outcome={o.outcome}>
            <span
              className={
                o.outcome === 'archived'
                  ? 'text-[rgb(var(--fg-muted))]'
                  : o.outcome === 'failed'
                    ? 'text-[rgb(var(--err))]'
                    : 'text-[rgb(var(--warn))]'
              }
            >
              {o.outcome}
            </span>{' '}
            <span className="text-[rgb(var(--fg))]">{providerOf(o.paneId) && <ProviderMark provider={providerOf(o.paneId)} className="pm-gap" />}{o.title || o.paneId}</span>
            {o.keeps && o.keeps.length > 0 ? (
              <span className="text-[rgb(var(--fg-faint))]">
                {' '}
                · {o.keeps.map((k) => `${KEEP_LABELS[k.code] ?? k.code}${k.detail ? ` (${k.detail})` : ''}`).join(', ')}
              </span>
            ) : (
              o.detail && <span className="text-[rgb(var(--fg-faint))]"> · {o.detail}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
