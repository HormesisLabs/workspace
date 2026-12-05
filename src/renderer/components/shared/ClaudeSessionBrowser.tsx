import { useEffect, useMemo, useRef, useState } from 'react'
import { fuzzyFilter } from '../../utils/fuzzy'
import { Sigil } from './Sigil'
import { ProjectIcon } from './Icons'
import { ProviderMark, toProvider } from './ProviderMark'
import type { Domain } from '../../../shared/types'
import { basename, prettyPath } from '../../../shared/paths'
import './session-browser.css'

interface ClaudeSession {
  sessionId: string
  cwd: string
  createdAt: string
  lastActiveAt: string
  preview: string
  messageCount: number
  filePath: string
  /** Which agent recorded this session — 'claude' | 'codex' | ... Drives the
   *  per-row badge + accent so the merged history is separable at a glance.
   *  Optional for back-compat; falls back to a neutral badge when absent. */
  agent?: string
}

// Per-agent visual identity for session rows. Claude keeps the workspace's gold
// accent; Codex gets green so the two are distinguishable in the merged list.
// The label is what the badge shows and what the fuzzy filter matches, so typing
// "codex" narrows to Codex sessions.
const AGENT_META: Record<string, { label: string; rgbVar: string }> = {
  claude: { label: 'Claude', rgbVar: '--accent' },
  codex: { label: 'Codex', rgbVar: '--ok' },
}
function agentMeta(agent?: string): { label: string; rgbVar: string } {
  return (agent && AGENT_META[agent]) || { label: agent ?? 'agent', rgbVar: '--fg-faint' }
}

interface ActiveProcess {
  pid: number
  cwd: string | null
  ppid: number | null
  command: string
  sessionId?: string | null
  agent?: string
  /** True when HW itself spawned this process (resolved via process
   *  ancestry in main). Those are the workspace's own panes — surfaced in
   *  the agents bar, so the browser drops them and only lists externals. */
  workspaceOwned?: boolean
}

/** A pane the workspace itself is hosting. We don't render these — they live
 *  in the agents bar — but we join them against the running processes by
 *  `claudeSessionId` to drop workspace panes from the external list even when
 *  ancestry isn't resolvable. */
interface WorkspacePane {
  tabId: string
  paneId: string
  claudeSessionId: string | null
  domainId: string | null
  cwd: string
  title: string | null
  tabTitle: string
}

interface Props {
  domains: Domain[]
  onResume: (session: ClaudeSession, opts: { takeOver: boolean }) => void
  /** Migrate an external Claude into the workspace: open the same session here
   *  and SIGTERM the original process. `targetDomainId` overrides the
   *  cwd-matched default — pass null to leave the new pane unassigned. */
  onMigrate: (params: { sessionId: string; cwd: string; killPid: number; targetDomainId: string | null; agent?: string }) => void
  /** Adopt an external Claude: open the same session in a managed pane but
   *  LEAVE the original process running (the non-destructive sibling of
   *  Migrate). Same `targetDomainId` override semantics. */
  onAdopt: (params: { sessionId: string; cwd: string; targetDomainId: string | null; agent?: string }) => void
  onClose: () => void
  /** 665: the empty list's way on. A newcomer has no sessions to resume, so the list offers a new agent instead of
   *  ending at "esc close". Without it the empty list shows its line only. */
  onStartNew?: () => void
}

const RECENT_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

// How the session list is laid out. `created`/`accessed` lay sessions out like
// a Chrome history — grouped under day headers (Today, Yesterday, …) — keyed on
// the file's creation time vs. its last-modified time respectively. `dir` keeps
// the older project/directory grouping.
type FilterMode = 'created' | 'accessed' | 'dir'

const FILTER_OPTIONS: { mode: FilterMode; label: string; desc: string }[] = [
  { mode: 'created', label: 'Date created', desc: 'By day, newest first' },
  { mode: 'accessed', label: 'Last accessed', desc: 'By day last used' },
  { mode: 'dir', label: 'Directory', desc: 'Grouped by project' },
]
const FILTER_SHORT: Record<FilterMode, string> = {
  created: 'date created',
  accessed: 'last used',
  dir: 'directory',
}

const FILTER_STORAGE_KEY = 'claudeSessions.filterMode'
const DRAWER_STORAGE_KEY = 'claudeSessions.runningDrawerOpen'

function loadFilterMode(): FilterMode {
  const stored = localStorage.getItem(FILTER_STORAGE_KEY)
  if (stored === 'created' || stored === 'accessed' || stored === 'dir') return stored
  // Migrate the old boolean toggle: directory grouping → 'dir', else default.
  if (localStorage.getItem('claudeSessions.groupByDir') === 'true') return 'dir'
  return 'created'
}

interface SessionGroup {
  key: string
  label: string
  sublabel?: string
  sessions: ClaudeSession[]
}

export function ClaudeSessionBrowser({ domains, onResume, onMigrate, onAdopt, onClose, onStartNew }: Props) {
  const [query, setQuery] = useState('')
  const [sessions, setSessions] = useState<ClaudeSession[] | null>(null)
  // 665 r2: a scan that FAILED is not an empty list. It says so, offers the scan again, and never offers a new agent
  // (Enter in the search box must not start one on the strength of a list that was never read).
  const [scanFailed, setScanFailed] = useState(false)
  const [scanAttempt, setScanAttempt] = useState(0)
  const [activeProcesses, setActiveProcesses] = useState<ActiveProcess[]>([])
  const [workspacePanes, setWorkspacePanes] = useState<WorkspacePane[]>([])
  const [highlightedIdx, setHighlightedIdx] = useState(0)
  // Per-process override for the destination project. Keyed by pid.
  // `undefined` = use auto-detected match; `null` = explicitly unassigned;
  // string = a specific domain id.
  const [targetOverrides, setTargetOverrides] = useState<Record<number, string | null>>({})
  const [pickerOpenForPid, setPickerOpenForPid] = useState<number | null>(null)
  // How sessions are grouped — remembered across opens. Defaults to date-created.
  const [filterMode, setFilterMode] = useState<FilterMode>(loadFilterMode)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  // The "running elsewhere" drawer on the right — remembered across opens.
  const [drawerOpen, setDrawerOpen] = useState(
    () => localStorage.getItem(DRAWER_STORAGE_KEY) === 'true',
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const selectFilter = (mode: FilterMode) => {
    setFilterMode(mode)
    localStorage.setItem(FILTER_STORAGE_KEY, mode)
    setFilterMenuOpen(false)
  }

  const toggleDrawer = () => {
    setDrawerOpen((o) => {
      const next = !o
      localStorage.setItem(DRAWER_STORAGE_KEY, String(next))
      return next
    })
  }

  // ── Load sessions + active processes + workspace panes on mount ──
  // Each call runs independently and updates state as soon as it returns.
  useEffect(() => {
    let cancelled = false

    window.workspace
      .listClaudeSessions({ limit: 200 })
      .then((s) => {
        if (cancelled) return
        setScanFailed(false)
        setSessions(s)
      })
      .catch((err) => {
        console.error('[ClaudeSessionBrowser] listClaudeSessions failed', err)
        if (cancelled) return
        setScanFailed(true)
        setSessions([])
      })

    window.workspace
      .listActiveClaudeProcesses()
      .then((p) => {
        if (cancelled) return
        setActiveProcesses(p)
      })
      .catch((err) => {
        console.error('[ClaudeSessionBrowser] listActiveClaudeProcesses failed', err)
        if (!cancelled) setActiveProcesses([])
      })

    // The workspace's own panes — used only to drop workspace-owned processes
    // from the external list (matched by claudeSessionId).
    window.workspace.agents
      .active()
      .then((panes) => {
        if (cancelled) return
        setWorkspacePanes(panes)
      })
      .catch((err) => {
        console.error('[ClaudeSessionBrowser] agents.active failed', err)
        if (!cancelled) setWorkspacePanes([])
      })

    return () => {
      cancelled = true
    }
  }, [scanAttempt])

  // Map cwd → domain (so we can colour-tag rows by the domain they belong to)
  const domainByCwd = useMemo(() => {
    const map = new Map<string, Domain>()
    for (const d of domains) {
      if (d.projectPath) map.set(d.projectPath, d)
    }
    return map
  }, [domains])

  // claudeSessionId → workspace pane (for dropping workspace panes from the
  // external list when ancestry isn't resolvable, e.g. on Windows).
  const paneBySessionId = useMemo(() => {
    const map = new Map<string, WorkspacePane>()
    for (const p of workspacePanes) {
      if (p.claudeSessionId) map.set(p.claudeSessionId, p)
    }
    return map
  }, [workspacePanes])

  // sessionId → history session, a source of cwd for `--resume` processes that
  // the scan couldn't resolve a working directory for (Windows).
  const sessionById = useMemo(() => {
    const map = new Map<string, ClaudeSession>()
    for (const s of sessions ?? []) map.set(s.sessionId, s)
    return map
  }, [sessions])

  // Filter
  const filtered = useMemo(() => {
    if (!sessions) return []
    if (!query.trim()) return sessions
    return fuzzyFilter(query, sessions, (s) => {
      const domain = domainByCwd.get(s.cwd)
      return `${agentMeta(s.agent).label} ${domain?.name ?? ''} ${s.cwd} ${s.preview}`
    }).map((r) => r.item)
  }, [query, sessions, domainByCwd])

  // The drawer only surfaces *external* claudes — anything HW spawned, or that
  // matches one of our panes by session id, is dropped (it's in the agents bar).
  const externalProcs = useMemo(
    () =>
      activeProcesses.filter((p) => {
        if (p.workspaceOwned === true) return false
        if (p.sessionId && paneBySessionId.has(p.sessionId)) return false
        return true
      }),
    [activeProcesses, paneBySessionId],
  )

  // Lay the filtered sessions out into groups according to the active mode.
  // `created`/`accessed` bucket by calendar day (Chrome-history style), newest
  // day first; `dir` buckets by directory, most-recently-active project first.
  // `ordered` is the flattened render order — keyboard nav + data-idx index into
  // it so navigation stays correct in every mode.
  const groups = useMemo<SessionGroup[]>(() => {
    if (filterMode === 'dir') {
      const byCwd = new Map<string, ClaudeSession[]>()
      for (const s of filtered) {
        const arr = byCwd.get(s.cwd)
        if (arr) arr.push(s)
        else byCwd.set(s.cwd, [s])
      }
      const recency = (s: ClaudeSession) => new Date(s.lastActiveAt).getTime()
      return Array.from(byCwd.entries())
        .map(([cwd, list]) => ({
          key: cwd,
          label: domainByCwd.get(cwd)?.name ?? cwdBasename(cwd),
          sublabel: prettyPath(cwd),
          sessions: list,
          mostRecent: Math.max(...list.map(recency)),
        }))
        .sort((a, b) => b.mostRecent - a.mostRecent)
        .map(({ mostRecent: _drop, ...g }) => g)
    }

    // Date modes: sort sessions newest-first by the relevant timestamp, then
    // bucket by day. Insertion order of a Map is preserved, so iterating the
    // already-sorted sessions yields day groups in newest-first order for free.
    const tsOf = (s: ClaudeSession) =>
      new Date(filterMode === 'created' ? s.createdAt : s.lastActiveAt).getTime()
    const sorted = [...filtered].sort((a, b) => tsOf(b) - tsOf(a))
    const byDay = new Map<string, ClaudeSession[]>()
    for (const s of sorted) {
      const key = dayKey(new Date(filterMode === 'created' ? s.createdAt : s.lastActiveAt))
      const arr = byDay.get(key)
      if (arr) arr.push(s)
      else byDay.set(key, [s])
    }
    return Array.from(byDay.values()).map((list) => ({
      key: dayKey(new Date(filterMode === 'created' ? list[0].createdAt : list[0].lastActiveAt)),
      label: dateBucketLabel(new Date(filterMode === 'created' ? list[0].createdAt : list[0].lastActiveAt)),
      sessions: list,
    }))
  }, [filterMode, filtered, domainByCwd])

  const ordered = useMemo(() => groups.flatMap((g) => g.sessions), [groups])

  // Reset highlight when filter or grouping changes
  useEffect(() => setHighlightedIdx(0), [query, filterMode])

  // Focus the input on mount
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Scroll highlighted into view
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlightedIdx}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [highlightedIdx])

  // Global Esc handler
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onClose])

  /** 665: the scan is done, nothing was typed and there is no session: the list offers a new agent. */
  const canStartNew = !!onStartNew && sessions !== null && !scanFailed && !query && ordered.length === 0

  function handleInputKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlightedIdx((i) => Math.min(i + 1, ordered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightedIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const session = ordered[highlightedIdx]
      // 665: with no session at all, Enter takes the one action the list offers.
      if (!session) { if (canStartNew) onStartNew?.(); return }
      onResume(session, { takeOver: false })
    }
  }

  // One resumable-session row. `i` is the index into `ordered` so keyboard
  // highlight + scroll-into-view line up across every layout.
  const renderRow = (session: ClaudeSession, i: number) => {
    const domain = domainByCwd.get(session.cwd)
    // In date modes the day header carries the date, so the row just shows the
    // wall-clock time of the relevant event. In dir mode, show "Nh ago" instead.
    const stampIso = filterMode === 'created' ? session.createdAt : session.lastActiveAt
    const isRecent = Date.now() - new Date(session.lastActiveAt).getTime() < RECENT_THRESHOLD_MS
    // Per-agent accent: highlighted rows use the workspace accent; otherwise a
    // faint agent-tinted left stripe so Claude (gold) and Codex (green) rows
    // read as different at a glance even before the badge.
    const meta = agentMeta(session.agent)
    return (
      <button
        key={session.sessionId}
        data-idx={i}
        onMouseEnter={() => setHighlightedIdx(i)}
        onClick={() => onResume(session, { takeOver: false })}
        style={{
          borderLeftColor:
            i === highlightedIdx ? 'rgb(var(--accent))' : `rgb(var(${meta.rgbVar}) / 0.5)`,
        }}
        className={`w-full flex items-start gap-2 px-3 py-2 text-sm transition-colors border-l-2 ${
          i === highlightedIdx
            ? 'bg-[rgb(var(--bg-panel))]'
            : 'hover:bg-[rgb(var(--bg-panel))]'
        }`}
      >
        <ProjectIcon
          size="sm"
          style={i === highlightedIdx ? undefined : { color: `rgb(var(${meta.rgbVar}))` }}
          className={`flex-shrink-0 mt-0.5 ${
            i === highlightedIdx ? 'text-[rgb(var(--accent))]' : ''
          }`}
        />
        <div className="flex-1 min-w-0 text-left">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[rgb(var(--fg))] truncate">
              <ProviderMark provider={toProvider(session.agent)} className="pm-gap" />
              {domain?.name ?? cwdBasename(session.cwd)}
            </span>
            {filterMode === 'dir' && isRecent && (
              <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] flex-shrink-0">
                {relativeTime(session.lastActiveAt)}
              </span>
            )}
            {filterMode !== 'dir' && (
              <span
                className="text-[9px] font-mono text-[rgb(var(--fg-faint))] flex-shrink-0"
                title={new Date(stampIso).toLocaleString()}
              >
                {formatClock(stampIso)}
              </span>
            )}
          </div>
          <div className="text-xs text-[rgb(var(--fg-muted))] truncate mt-0.5">{session.preview}</div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[10px] text-[rgb(var(--fg-faint))] font-mono truncate">
              {prettyPath(session.cwd)}
            </span>
            {session.messageCount > 0 && (
              <span className="text-[10px] text-[rgb(var(--fg-faint))]">
                · {session.messageCount} entries
              </span>
            )}
          </div>
        </div>
      </button>
    )
  }

  // An external claude (not spawned by HW). Gets the destination picker +
  // Migrate action — when we could resolve a session id and a cwd (the latter
  // recovered from session history for `--resume` processes).
  const renderExternalCard = (p: ActiveProcess) => {
    const effectiveCwd =
      p.cwd ?? (p.sessionId ? sessionById.get(p.sessionId)?.cwd : undefined) ?? null
    const cwdDomain = effectiveCwd ? domainByCwd.get(effectiveCwd) : undefined
    const label = cwdDomain?.name ?? (effectiveCwd ? cwdBasename(effectiveCwd) : `pid ${p.pid}`)

    const matchedDomain = cwdDomain
    const overrideId = targetOverrides[p.pid]
    const effectiveTargetId = overrideId !== undefined ? overrideId : matchedDomain?.id ?? null
    const targetDomain = effectiveTargetId
      ? domains.find((d) => d.id === effectiveTargetId) ?? null
      : null
    const targetLabel = targetDomain?.name ?? 'Unassigned'
    const canMigrate = !!(p.sessionId && effectiveCwd)
    const isPickerOpen = pickerOpenForPid === p.pid

    return (
      <div
        key={p.pid}
        className="px-3 py-2 border-b border-[rgb(var(--border))]/60 text-sm"
      >
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--ok))] flex-shrink-0" title="Process is running" />
          <span className="text-xs font-semibold text-[rgb(var(--fg))] truncate flex-1 min-w-0">
            <ProviderMark provider={toProvider(p.agent)} className="pm-gap" />
            {label}
          </span>
          <span
            className="text-[9px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 bg-[rgb(var(--fg-faint))]/15 text-[rgb(var(--fg-muted))]"
            title="Started outside the workspace"
          >
            external
          </span>
        </div>

        <div className="text-[10px] text-[rgb(var(--fg-faint))] font-mono truncate mt-1">
          pid {p.pid} · {effectiveCwd ? prettyPath(effectiveCwd) : 'unknown folder'}
          {p.sessionId && ` · ${p.sessionId.slice(0, 8)}`}
        </div>

        <div className="flex flex-col gap-1.5 mt-2 relative">
          {/* Destination picker — defaults to the cwd-matched project but can
              be redirected to any other workspace, or unassigned. */}
          <button
            onClick={(e) => {
              e.stopPropagation()
              setPickerOpenForPid(isPickerOpen ? null : p.pid)
            }}
            className="text-[10px] font-mono px-2 py-1 rounded border border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors flex items-center gap-1 w-full"
            title="Pick destination workspace"
          >
            <span className="truncate">→ {targetLabel}</span>
            <svg width="7" height="7" viewBox="0 0 7 7" fill="none" className="opacity-60 flex-shrink-0 ml-auto">
              <path d="M1.5 2.5L3.5 4.5L5.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          <div className="flex items-center gap-1.5">
            {/* Adopt — bring the session in, leave the original running (safe). */}
            <button
              onClick={() => {
                if (canMigrate) {
                  onAdopt({
                    sessionId: p.sessionId!,
                    cwd: effectiveCwd!,
                    targetDomainId: effectiveTargetId,
                    agent: p.agent,
                  })
                }
              }}
              disabled={!canMigrate}
              className={`text-[10px] font-mono px-2 py-1 rounded border transition-colors flex-1 ${
                canMigrate
                  ? 'border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
                  : 'border-[rgb(var(--border))] text-[rgb(var(--fg-faint))] cursor-not-allowed opacity-50'
              }`}
              title={
                canMigrate
                  ? 'Open this session in a managed pane, leave the original running'
                  : effectiveCwd
                    ? 'Could not resolve session id'
                    : 'Could not resolve working directory'
              }
            >
              Adopt
            </button>

            {/* Migrate — bring it in AND kill the original (destructive move). */}
            <button
              onClick={() => {
                if (canMigrate) {
                  onMigrate({
                    sessionId: p.sessionId!,
                    cwd: effectiveCwd!,
                    killPid: p.pid,
                    targetDomainId: effectiveTargetId,
                    agent: p.agent,
                  })
                }
              }}
              disabled={!canMigrate}
              className={`text-[10px] font-mono px-2 py-1 rounded border transition-colors flex-1 ${
                canMigrate
                  ? 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]'
                  : 'border-[rgb(var(--border))] text-[rgb(var(--fg-faint))] cursor-not-allowed opacity-50'
              }`}
              title={
                canMigrate
                  ? 'Move this session into the workspace, kill the original'
                  : effectiveCwd
                    ? 'Could not resolve session id'
                    : 'Could not resolve working directory'
              }
            >
              Migrate →
            </button>
          </div>

          {isPickerOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setPickerOpenForPid(null)} />
              <div
                className="absolute left-0 right-0 top-full mt-1 z-50 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl py-1 max-h-[240px] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] px-3 py-1">
                  Move to workspace
                </div>
                <button
                  onClick={() => {
                    setTargetOverrides((m) => ({ ...m, [p.pid]: null }))
                    setPickerOpenForPid(null)
                  }}
                  className={`w-full text-left text-xs px-3 py-1 transition-colors ${
                    effectiveTargetId === null
                      ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                      : 'text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-panel))]'
                  }`}
                >
                  <span className="italic">Unassigned</span>
                </button>
                {domains
                  .filter((d) => d.projectPath || d.parentId !== null)
                  .map((d) => (
                    <button
                      key={d.id}
                      onClick={() => {
                        setTargetOverrides((m) => ({ ...m, [p.pid]: d.id }))
                        setPickerOpenForPid(null)
                      }}
                      className={`w-full text-left text-xs px-3 py-1 transition-colors flex items-center justify-between gap-2 ${
                        effectiveTargetId === d.id
                          ? 'bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg))]'
                          : 'text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-panel))]'
                      }`}
                    >
                      <span className="truncate">{d.name}</span>
                      {matchedDomain?.id === d.id && (
                        <span className="text-[9px] text-[rgb(var(--accent))] font-mono flex-shrink-0">
                          cwd
                        </span>
                      )}
                    </button>
                  ))}
              </div>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-start justify-center pt-[12vh]"
      onClick={onClose}
    >
      <div
        className={`${
          drawerOpen ? 'w-[960px]' : 'w-[640px]'
        } max-w-[92vw] max-h-[80vh] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden flex flex-col transition-[width] duration-150`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-[rgb(var(--border))] px-3 py-2">
          <Sigil size={16} className="text-[rgb(var(--accent))] flex-shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKey}
            placeholder="Resume a conversation…"
            className="w-full bg-transparent text-sm text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] py-1.5 focus:outline-none"
          />
          {sessions !== null && (
            <span className="text-[10px] font-mono text-[rgb(var(--fg-faint))] flex-shrink-0">
              {filtered.length}/{sessions.length}
            </span>
          )}

          {/* Grouping dropdown — choose how the history is laid out. */}
          <div className="relative flex-shrink-0">
            <button
              onClick={() => setFilterMenuOpen((o) => !o)}
              title="Group sessions by…"
              aria-haspopup="menu"
              aria-expanded={filterMenuOpen}
              className={`text-[10px] font-mono px-2 py-1 rounded border transition-colors flex items-center gap-1 ${
                filterMenuOpen
                  ? 'border-[rgb(var(--accent))]/50 text-[rgb(var(--accent))] bg-[rgb(var(--accent))]/10'
                  : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
              }`}
            >
              <span>⊞ {FILTER_SHORT[filterMode]}</span>
              <svg width="7" height="7" viewBox="0 0 7 7" fill="none" className="opacity-60">
                <path d="M1.5 2.5L3.5 4.5L5.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {filterMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setFilterMenuOpen(false)} />
                <div
                  role="menu"
                  className="absolute right-0 top-8 z-50 bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border-strong))] rounded-md shadow-xl py-1 min-w-[200px]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="text-[9px] text-[rgb(var(--fg-faint))] uppercase font-semibold tracking-[0.2em] px-3 py-1">
                    Group by
                  </div>
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      role="menuitemradio"
                      aria-checked={filterMode === opt.mode}
                      onClick={() => selectFilter(opt.mode)}
                      className={`w-full text-left px-3 py-1.5 transition-colors flex items-center justify-between gap-3 ${
                        filterMode === opt.mode
                          ? 'bg-[rgb(var(--bg-panel))]'
                          : 'hover:bg-[rgb(var(--bg-panel))]'
                      }`}
                    >
                      <span className="flex flex-col">
                        <span
                          className={`text-xs ${
                            filterMode === opt.mode
                              ? 'text-[rgb(var(--accent))] font-semibold'
                              : 'text-[rgb(var(--fg))]'
                          }`}
                        >
                          {opt.label}
                        </span>
                        <span className="text-[10px] text-[rgb(var(--fg-faint))]">{opt.desc}</span>
                      </span>
                      {filterMode === opt.mode && (
                        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" className="text-[rgb(var(--accent))] flex-shrink-0">
                          <path d="M2.5 6.5L5 9L9.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Running-elsewhere drawer toggle. */}
          <button
            onClick={toggleDrawer}
            title="Show Claude sessions running outside this workspace"
            aria-pressed={drawerOpen}
            className={`flex-shrink-0 text-[10px] font-mono px-2 py-1 rounded border transition-colors flex items-center gap-1 ${
              drawerOpen
                ? 'border-[rgb(var(--accent))]/50 text-[rgb(var(--accent))] bg-[rgb(var(--accent))]/10'
                : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))]'
            }`}
          >
            <span>⚡ running</span>
            {externalProcs.length > 0 && (
              <span className="px-1 rounded bg-[rgb(var(--ok))]/20 text-[rgb(var(--ok))]">
                {externalProcs.length}
              </span>
            )}
          </button>
        </div>

        {/* Body — history on the left, running-elsewhere drawer on the right. */}
        <div className="flex-1 min-h-0 flex">
          {/* History list */}
          <div ref={listRef} className="flex-1 min-w-0 overflow-y-auto py-1">
            {sessions === null ? (
              <div className="px-3 py-8 text-center text-xs text-[rgb(var(--fg-faint))]">
                Scanning Claude & Codex sessions…
              </div>
            ) : ordered.length === 0 ? (
              <div className="session-browser-empty" data-test="session-browser-empty" role={scanFailed ? 'alert' : undefined}>
                <span>{scanFailed ? "Couldn't read the sessions on this computer." : query ? 'No matching sessions.' : 'No sessions yet.'}</span>
                {scanFailed && (
                  <button type="button" className="session-browser-start" data-test="session-browser-retry" onClick={() => { setSessions(null); setScanAttempt((n) => n + 1); inputRef.current?.focus() /* the button goes away: the keyboard stays in the search box */ }}>
                    Try again
                  </button>
                )}
                {canStartNew && (
                  <button type="button" className="session-browser-start" data-test="session-browser-start-new" onClick={onStartNew}>
                    Start a new agent
                  </button>
                )}
              </div>
            ) : (
              // A running counter assigns each row its index into `ordered` so
              // keyboard nav stays aligned across every group.
              (() => {
                let idx = -1
                return groups.map((g) => (
                  <div key={g.key}>
                    <div className="sticky top-0 z-10 bg-[rgb(var(--bg-elev))] px-3 py-1 flex items-center gap-2 border-b border-[rgb(var(--border))]/60">
                      <span className="text-[10px] font-semibold text-[rgb(var(--fg-muted))] truncate">
                        {g.label}
                      </span>
                      {g.sublabel && (
                        <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] truncate">
                          {g.sublabel}
                        </span>
                      )}
                      <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] ml-auto flex-shrink-0">
                        {g.sessions.length}
                      </span>
                    </div>
                    {g.sessions.map((session) => {
                      idx += 1
                      return renderRow(session, idx)
                    })}
                  </div>
                ))
              })()
            )}
          </div>

          {/* Running-elsewhere drawer */}
          {drawerOpen && (
            <aside className="w-[300px] flex-shrink-0 border-l border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] overflow-y-auto flex flex-col">
              <div className="px-3 py-2 border-b border-[rgb(var(--border))] flex items-center gap-2 sticky top-0 bg-[rgb(var(--bg-panel))] z-10">
                <span
                  className="text-[9px] uppercase tracking-[0.2em] font-semibold text-[rgb(var(--fg-muted))]"
                  title="Claude sessions running outside this workspace (e.g. in a terminal). Your own panes live in the agents bar."
                >
                  Running elsewhere
                </span>
                <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] ml-auto">
                  {externalProcs.length}
                </span>
              </div>
              {externalProcs.length === 0 ? (
                <div className="px-3 py-8 text-center text-[11px] text-[rgb(var(--fg-faint))] leading-relaxed">
                  No external Claude sessions.
                  <br />
                  <span className="text-[rgb(var(--fg-faint))]/70">
                    Your own panes are in the agents bar.
                  </span>
                </div>
              ) : (
                externalProcs.map(renderExternalCard)
              )}
            </aside>
          )}
        </div>

        {/* Footer */}
        <footer className="border-t border-[rgb(var(--border))] px-3 py-1.5 flex items-center gap-3 text-[10px] text-[rgb(var(--fg-faint))]">
          <span><kbd className="font-mono">↑↓</kbd> navigate</span>
          <span><kbd className="font-mono">↵</kbd> {canStartNew ? 'start a new agent' : 'resume here'}</span>
          <span><kbd className="font-mono">esc</kbd> close</span>
        </footer>
      </div>
    </div>
  )
}

// Cross-platform last path segment — splits on both `/` and `\` (was `/`-only,
// so Windows cwds like `D:\HORMESIS\HormesisWorkspace` showed in full).
function cwdBasename(cwd: string): string {
  return basename(cwd)
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const days = Math.floor(hr / 24)
  return `${days}d ago`
}

// Stable per-calendar-day key (local time) used to bucket sessions.
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

// Chrome-history-style day header: Today / Yesterday / weekday within the last
// week / month+day this year / full date for older sessions.
function dateBucketLabel(d: Date): string {
  if (isNaN(d.getTime())) return 'Unknown date'
  const now = new Date()
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)
  if (dayDiff === 0) return 'Today'
  if (dayDiff === 1) return 'Yesterday'
  if (dayDiff > 1 && dayDiff < 7) {
    return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric' })
  }
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
}

function formatClock(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}
