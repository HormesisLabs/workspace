import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Domain } from '../../../shared/types'
import { ConversationViewer } from './ConversationViewer'
import { ClaudeStatsOverlay } from './ClaudeStatsOverlay'
import { toast, toastError } from '../../lib/toast'
import { confirmDialog } from '../../lib/confirm'
import { typeSubmitIntoTerminal } from '../../lib/type-submit'
import { kbd } from '../../lib/platform'
import { claudeEnvPrefix, claudeThemeFlag } from '../../../shared/claude'
import { currentAppliedTheme } from '../../lib/theme'
import { useTerminalStore } from '../../stores/terminalStore'
import { bestDomainForCwd } from '../../../shared/cwd-domain'
import { prettyPath, basename } from '../../../shared/paths'
import { stripAnsi } from '../../lib/ansi-strip'
import { swatchForColorId } from '../../../shared/tabColors'
import { ProjectIcon } from './Icons'
import { ProviderMark, toProvider, type Provider } from './ProviderMark'
import { useProviderOf } from '../../lib/provider-of'

// ── Shared agent-count store ────────────────────────────────────────
// Lightweight external store so other components (e.g. the sidebar
// button) can read live agent counts without duplicating the poll.
interface AgentCounts {
  total: number
  workspace: number
  external: number
  firstScanDone: boolean
}
let _counts: AgentCounts = { total: 0, workspace: 0, external: 0, firstScanDone: false }
const _listeners = new Set<() => void>()
function setAgentCounts(c: AgentCounts) {
  _counts = c
  for (const l of _listeners) l()
}
/** Subscribe to live agent counts computed by ActiveAgentsPill's poll. */
export function useAgentCounts(): AgentCounts {
  return useSyncExternalStore(
    (cb) => { _listeners.add(cb); return () => { _listeners.delete(cb) } },
    () => _counts,
  )
}

/**
 * Always-on "✦ N agents" indicator for the sidebar. Click → popover
 * listing every alive Claude process anywhere on the machine, grouped
 * by project (or "Unmatched" if cwd doesn't map to a known domain).
 *
 * Pulls from two sources:
 *   - `workspace.agents.active()` — workspace-owned panes (pane id,
 *     conversation id, tab title)
 *   - `workspace.listActiveClaudeProcesses()` — every claude process
 *     anywhere (workspace, iTerm, Task subagents)
 *
 * Workspace panes get a "Jump" action that switches the active domain
 * to that project. External processes get an "Attach" action that
 * spawns a workspace pane with `claude --resume <id>` and SIGTERMs the
 * external one — the same migration flow as ⌘⇧R, just inline.
 */

interface WorkspacePane {
  tabId: string
  paneId: string
  sessionId: string
  claudeSessionId: string | null
  domainId: string | null
  cwd: string
  title: string | null
  tabTitle: string
  tabColorId: string | null
  /** Last PTY output time (ms) — drives most-recently-active ordering. */
  lastActivityMs: number
}

interface ExternalProcess {
  /** Adapter that claimed this process — 'claude' | 'codex' | future agents.
   *  Defaults to 'claude' for back-compat if the field is missing. */
  agent?: string
  pid: number
  cwd: string | null
  ppid: number | null
  command: string
  sessionId?: string | null
  /** True when this process descends from the HW main pid. The pill uses
   *  this to bucket "workspace vs external" — the prior sessionId-set
   *  dedup broke after claude v2.1.152 stopped holding `.jsonl` files
   *  open. Undefined on Windows (ancestry walk not wired there yet);
   *  we fall back to the legacy sessionId-set dedup in that case. */
  workspaceOwned?: boolean
  /** Session `.jsonl` mtime (ms) — when this agent last wrote to its
   *  conversation. Drives most-recently-active ordering. Null if unresolved. */
  lastActivityMs?: number | null
}

interface Props {
  domains: Domain[]
  onSelectDomain: (d: Domain) => void
  /** Incrementing counter — each bump toggles the overlay. Used by the sidebar
   *  buttons so the overlay opens/closes without expanding the sidebar. */
  openTrigger?: number
  /** Incrementing counter that CLOSES the overlay — the counterpart to
   *  openTrigger, so an agent that raised the radar can also lower it. */
  closeTrigger?: number
  /** When false the trigger button row is hidden (component stays mounted for
   *  its overlay + polling). Defaults to true. */
  showButton?: boolean
}

// 15s feels live enough for "what's running anywhere" without the
// every-6s subprocess-spawn cost (ps + lsof per claude process). The
// TAB_CHANGED listener still triggers an immediate refresh whenever
// the workspace's own panes change, so the in-workspace UX stays
// instantaneous; this interval just bounds external-process staleness.
const POLL_INTERVAL_MS = 15_000
const LS_COLLAPSED_KEY = 'workspace.agentsPill.collapsedGroups'
const LS_WORKTREES_SEEDED = 'workspace.agentsPill.worktreesSeeded'

function loadCollapsed(): Set<string> {
  let set = new Set<string>()
  try {
    const raw = localStorage.getItem(LS_COLLAPSED_KEY)
    if (raw) {
      const arr = JSON.parse(raw)
      if (Array.isArray(arr)) set = new Set(arr)
    }
    // Default the noisy Worktrees group to collapsed — but only once, so the
    // user's later choice to expand it sticks.
    if (!localStorage.getItem(LS_WORKTREES_SEEDED)) {
      set.add('ws-__worktrees__')
      localStorage.setItem(LS_COLLAPSED_KEY, JSON.stringify([...set]))
      localStorage.setItem(LS_WORKTREES_SEEDED, '1')
    }
  } catch {
    /* quota / private mode */
  }
  return set
}

interface RegisteredAgent {
  name: string
  description: string | null
  tools: string | null
  configPath: string
  mtimeMs: number
}

function ActiveAgentsPillInner({ domains, onSelectDomain, openTrigger, closeTrigger, showButton = true }: Props) {
  const setActiveTab = useTerminalStore((s) => s.setActiveTab)
  const setActivePane = useTerminalStore((s) => s.setActivePane)
  const providerOf = useProviderOf()
  // All domains INCLUDING archived/trashed. The `domains` prop is active-only,
  // so without this an agent running in an archived project shows "No project"
  // and Jump can't find it. Refetched on every DOMAINS_UPDATED broadcast.
  const [allDomains, setAllDomains] = useState<Domain[]>(domains)
  useEffect(() => {
    let cancelled = false
    async function refresh() {
      try {
        const all = (await window.workspace.listDomains({ includeArchived: true })) as Domain[]
        if (!cancelled) setAllDomains(all)
      } catch {
        /* keep the active-only prop as fallback */
      }
    }
    void refresh()
    const unsub = window.workspace.onDomainsUpdated(() => void refresh())
    return () => {
      cancelled = true
      unsub()
    }
  }, [])
  const [open, setOpen] = useState(false)

  // Reactive trigger — the sidebar Agents button increments this to OPEN the
  // overlay. Explicit open (not a blind toggle) so it's idempotent and can't
  // desync against ⌘⇧A / the pill button: clicking the sidebar button while the
  // overlay is already open (e.g. opened via ⌘⇧A) keeps it open instead of
  // closing it. Close via Esc, the backdrop, ⌘⇧A, or the pill button.
  useEffect(() => {
    if (openTrigger && openTrigger > 0) setOpen(true)
  }, [openTrigger])
  useEffect(() => {
    if (closeTrigger && closeTrigger > 0) setOpen(false)
  }, [closeTrigger])

  const [workspacePanes, setWorkspacePanes] = useState<WorkspacePane[]>([])
  const [externals, setExternals] = useState<ExternalProcess[]>([])
  const [registered, setRegistered] = useState<RegisteredAgent[]>([])
  // Render immediately with empty state. Previously we waited for the
  // first refresh to complete before showing anything — but if lsof
  // hits a snag (slow under load, sandboxed perms, EMFILE) the pill
  // could stay hidden indefinitely. The empty "0 agents" state is the
  // correct default; we always want the button rendered so the user
  // can click into it and see the popover summary strip even if the
  // process scan is still in flight.
  const [loaded, setLoaded] = useState(true)
  // Separate "first scan completed" — used to show a "…" placeholder instead
  // of a misleading "0 agents" while the first ps+lsof sweep is in flight on
  // cold start. (Subsequent polls update silently.)
  const [firstScanDone, setFirstScanDone] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed())

  function toggleCollapsed(groupId: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      try {
        localStorage.setItem(LS_COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {
        /* quota / private mode */
      }
      return next
    })
  }

  // When non-null, mounts a read-only viewer for the given session.
  const [watching, setWatching] = useState<
    { sessionId: string; cwd?: string; title: string; badge?: string } | null
  >(null)
  // Live-output viewer (raw PTY scrollback + stream) for panes that have no
  // captured conversation id, so Watch still works on worktree / ad-hoc claudes.
  const [watchingLive, setWatchingLive] = useState<
    { sessionId: string; paneId: string; title: string } | null
  >(null)
  // Queue-input modal target.
  const [queueing, setQueueing] = useState<{ sessionId: string; targetLabel: string } | null>(null)
  // Stats overlay open/closed.
  const [statsOpen, setStatsOpen] = useState(false)

  // Esc closes the agents overlay.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  // ⌘⇧A toggles the agents overlay (mirrors ⌘⇧R for Claude sessions).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null
    let pendingDebounce: ReturnType<typeof setTimeout> | null = null

    async function refresh() {
      try {
        const [panes, procs, regs] = await Promise.all([
          window.workspace.agents.active(),
          window.workspace.listActiveClaudeProcesses(),
          window.workspace.agents.listRegistered(),
        ])
        if (cancelled) return
        setWorkspacePanes(panes)
        setExternals(procs)
        setRegistered(regs)
        setLoaded(true)
        setFirstScanDone(true)
      } catch {
        if (cancelled) return
        setLoaded(true)
        setFirstScanDone(true)
      }
    }

    // `tabs.onChange` fires on every single tab mutation including OSC-driven
    // title updates that arrive many times per second while a Claude pane is
    // streaming. Calling refresh() on each one spawns `ps + lsof` per claude
    // process and pegs the CPU.
    //
    // Debounce broadcasts into at most one refresh per second; the interval
    // poll below covers slower changes that never broadcast.
    const onChangeDebounced = () => {
      if (pendingDebounce) return
      pendingDebounce = setTimeout(() => {
        pendingDebounce = null
        if (!cancelled) refresh()
      }, 1_000)
    }

    // Skip the interval poll while the window is hidden — each refresh spawns
    // `ps + lsof` on the main process, and there's no point doing it when the
    // user isn't looking. Refresh once immediately when the window comes back.
    const tick = () => {
      if (document.hidden) return
      refresh()
    }
    const onVisibility = () => {
      if (!document.hidden) refresh()
    }

    refresh()
    timer = setInterval(tick, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    const unsub = window.workspace.tabs.onChange(onChangeDebounced)
    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
      if (pendingDebounce) clearTimeout(pendingDebounce)
      document.removeEventListener('visibilitychange', onVisibility)
      unsub()
    }
  }, [])

  // Bucket externals: anything HW spawned shouldn't show up here (it's
  // already in the workspace list via tab-store). The authoritative
  // signal is the `workspaceOwned` flag set in main by walking the
  // process tree — works regardless of whether the adapter can resolve
  // a sessionId for the process. We fall back to the legacy sessionId
  // dedup only on Windows (where ancestry isn't computed yet — the
  // flag will be undefined).
  const workspaceSessionIds = new Set(
    workspacePanes.map((p) => p.claudeSessionId).filter((id): id is string => !!id),
  )
  const externalOnly = externals.filter((p) => {
    if (p.workspaceOwned === true) return false
    if (p.workspaceOwned === false) return true
    // Legacy fallback (Windows / older main binary mid-upgrade).
    return !p.sessionId || !workspaceSessionIds.has(p.sessionId)
  })

  // Bucket workspace panes by domain. Resolve names from allDomains so archived
  // projects' agents show their real project name, not "No project".
  const domainById = new Map(allDomains.map((d) => [d.id, d]))
  const byDomain = new Map<string, WorkspacePane[]>()
  for (const p of workspacePanes) {
    // Project panes group by domain; the rest split into a Worktrees bucket
    // (agent worktree dirs) vs a catch-all "No project", so real projects and
    // the noisy worktree agents don't pile into one group.
    const key = p.domainId ?? (isWorktreeCwd(p.cwd) ? '__worktrees__' : '__none__')
    const arr = byDomain.get(key) ?? []
    arr.push(p)
    byDomain.set(key, arr)
  }

  // Bucket external processes by best-match domain via cwd prefix
  const externalsByDomain = new Map<string, ExternalProcess[]>()
  for (const p of externalOnly) {
    const cwd = p.cwd ?? ''
    let bestDomain: Domain | null = null
    let bestLen = 0
    for (const d of domains) {
      if (!d.projectPath) continue
      if (cwd === d.projectPath || cwd.startsWith(d.projectPath + '/')) {
        if (d.projectPath.length > bestLen) {
          bestDomain = d
          bestLen = d.projectPath.length
        }
      }
    }
    const key = bestDomain?.id ?? '__unmatched__'
    const arr = externalsByDomain.get(key) ?? []
    arr.push(p)
    externalsByDomain.set(key, arr)
  }

  // ── Most-recently-active ordering ──────────────────────────────────────
  // Within each group, the agent that last did something floats to the top;
  // and the groups themselves are ordered by their most-recently-active member
  // ("generally"), so the project you're actively working in leads the list.
  const paneActivity = (p: WorkspacePane) => p.lastActivityMs ?? 0
  const procActivity = (p: ExternalProcess) => p.lastActivityMs ?? 0
  const maxBy = <T,>(arr: T[], f: (x: T) => number) =>
    arr.reduce((m, x) => Math.max(m, f(x)), 0)

  for (const arr of byDomain.values()) arr.sort((a, b) => paneActivity(b) - paneActivity(a))
  for (const arr of externalsByDomain.values())
    arr.sort((a, b) => procActivity(b) - procActivity(a))
  const registeredSorted = [...registered].sort((a, b) => b.mtimeMs - a.mtimeMs)

  const byDomainSorted = Array.from(byDomain.entries()).sort(
    ([, a], [, b]) => maxBy(b, paneActivity) - maxBy(a, paneActivity),
  )
  const externalsByDomainSorted = Array.from(externalsByDomain.entries()).sort(
    ([, a], [, b]) => maxBy(b, procActivity) - maxBy(a, procActivity),
  )

  const workspaceCount = workspacePanes.length
  const externalCount = externalOnly.length
  const total = workspaceCount + externalCount

  // Publish counts to the shared store so the sidebar button can read them.
  useEffect(() => {
    setAgentCounts({ total, workspace: workspaceCount, external: externalCount, firstScanDone })
  }, [total, workspaceCount, externalCount, firstScanDone])

  /**
   * Queue input into a workspace pane's PTY. The pane is hosting a
   * claude (background agent or otherwise); we type the user's text and
   * submit it with a discrete Enter (typeSubmitIntoTerminal — a glued
   * newline would be swallowed as paste content and never submit).
   * claude consumes it whenever its input loop is next idle.
   */
  async function handleQueueSubmit(prompt: string) {
    if (!queueing || !prompt.trim()) {
      setQueueing(null)
      return
    }
    const pane = workspacePanes.find((p) => p.sessionId === queueing.sessionId)
    if (pane) {
      // Fire-and-forget: delivery can park until the target agent is ready
      // (up to ~60s for a still-booting pane), and the modal shouldn't hang
      // open that long. Success/failure toasts land when delivery settles.
      const targetLabel = queueing.targetLabel
      typeSubmitIntoTerminal(pane.sessionId, prompt)
        .then(() => toast({ severity: 'info', title: `Queued → ${targetLabel}`, ttlMs: 2500 }))
        .catch((err) => {
          console.error('[ActiveAgentsPill] queue input failed', err)
          toastError('Queue input failed', err)
        })
    } else {
      toastError('Queue input failed', new Error('Pane no longer alive'))
    }
    setQueueing(null)
  }

  async function handleAttach(proc: ExternalProcess) {
    if (!proc.sessionId) {
      console.warn('[ActiveAgentsPill] cannot attach — no sessionId resolved for', proc.pid)
      return
    }
    const cwd = proc.cwd ?? '~'
    // Find a domain by cwd to spawn under
    let bestDomain: Domain | null = null
    let bestLen = 0
    for (const d of domains) {
      if (!d.projectPath) continue
      if (cwd === d.projectPath || cwd.startsWith(d.projectPath + '/')) {
        if (d.projectPath.length > bestLen) {
          bestDomain = d
          bestLen = d.projectPath.length
        }
      }
    }
    try {
      const sessionId = await window.workspace.createTerminal({
        cwd,
        domainId: bestDomain?.id,
        kind: 'claude',
        autoCommand: [claudeEnvPrefix(currentAppliedTheme()), `claude --resume ${proc.sessionId}`, claudeThemeFlag(currentAppliedTheme())].filter(Boolean).join(' '),
      })
      await window.workspace.tabs.add({
        sessionId,
        domainId: bestDomain?.id ?? null,
        cwd,
        title: `▶ resumed`.slice(0, 60),
        paneKind: 'claude',
      })
      // SIGTERM the external one so we don't end up with two claudes
      // attached to the same conversation file.
      await window.workspace.killClaudeProcess(proc.pid)
      if (bestDomain) onSelectDomain(bestDomain)
      setOpen(false)
    } catch (err) {
      console.error('[ActiveAgentsPill] attach failed', err)
      toastError('Attach failed', err)
    }
  }

  async function handleJump(pane: WorkspacePane) {
    // Switch to the project AND activate the exact tab + pane the agent runs
    // in. Selecting the domain alone lands on whatever tab was last active
    // (often a plain shell), not the Claude pane the user clicked Jump on.
    let d = pane.domainId ? domainById.get(pane.domainId) ?? null : null
    // No project on the tab itself (a worktree / ad-hoc claude). The main grid
    // only renders a *selected* project, so adopt the tab into the project that
    // owns its cwd — otherwise Jump would have nowhere to land.
    if (!d) {
      const matched = bestDomainForCwd(pane.cwd, allDomains)
      if (matched) {
        await window.workspace.tabs
          .moveToDomain(pane.tabId, matched.id)
          .catch(() => undefined)
        d = matched
      }
    }
    // The project may be archived/trashed (you can archive a project whose
    // Claude pane is still running). Restore it so it reappears in the sidebar
    // — otherwise Jump lands on a pane whose project is hidden.
    if (d && (!d.isActive || d.trashedAt)) {
      await window.workspace
        .updateDomain({ domainId: d.id, isActive: true, trashedAt: null })
        .catch(() => undefined)
    }
    if (d) onSelectDomain(d)
    void setActiveTab(d?.id ?? pane.domainId ?? null, pane.tabId)
    void setActivePane(pane.tabId, pane.paneId)
    setOpen(false)
  }

  async function handleStop(pane: WorkspacePane) {
    if (
      !(await confirmDialog({
        title: 'Stop agent?',
        message: `Stop "${paneLabel(pane)}"? This closes the pane and ends the agent running in it.`,
        confirmLabel: 'Stop',
        cancelLabel: 'Cancel',
        tone: 'danger',
      }))
    )
      return
    try {
      await window.workspace.tabs.closePane({ tabId: pane.tabId, paneId: pane.paneId })
      toast({ severity: 'info', title: `Stopped ${paneLabel(pane)}`, ttlMs: 2000 })
    } catch (err) {
      toastError('Stop failed', err)
    }
  }

  // We always render — see the useState comment above. The `loaded`
  // state is kept around for cases where we may want to differentiate
  // "first scan in progress" UI later (e.g. a subtle spinner on the
  // dot). For now it's unused at render-time.
  void loaded

  return (
    <>
      {showButton && (
      <button
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 pl-3 pr-2 py-1.5 rounded text-xs transition-colors ${
          open
            ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))] ring-1 ring-[rgb(var(--accent))]/30'
            : total > 0
              ? 'text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/60'
              : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/60'
        }`}
        title={
          total === 0
            ? 'No Claude agents currently running'
            : `${total} active · ${workspaceCount} in workspace${externalCount > 0 ? ` · ${externalCount} external` : ''}\nClick to inspect, watch, or attach.`
        }
      >
        <span className="flex items-center gap-2 min-w-0">
          {/* Live dot in a w-4 column to align with sidebar icon columns */}
          <span className="w-4 flex-shrink-0 flex items-center justify-center" aria-hidden>
            <span className="relative w-2 h-2">
              <span
                className={`absolute inset-0 rounded-full ${
                  total > 0 ? 'bg-[rgb(var(--accent))]' : 'bg-[rgb(var(--fg-faint))]/40'
                }`}
              />
              {total > 0 && (
                <span className="absolute inset-0 rounded-full bg-[rgb(var(--accent))] animate-ping opacity-60" />
              )}
            </span>
          </span>
          <span className="flex items-baseline gap-1 min-w-0">
            <span className="font-medium tabular-nums">{total}</span>
            <span className="text-[rgb(var(--fg-muted))]">
              agent{total === 1 ? '' : 's'}
            </span>
            {firstScanDone && total > 0 && externalCount > 0 && (
              <span className="text-[9px] text-[rgb(var(--fg-faint))] truncate">
                · {workspaceCount} ws · {externalCount} ext
              </span>
            )}
            {!firstScanDone && (
              // aria-hidden so the button's accessible name stays "N agents"
              // — the visual cue is the only thing changing during the scan.
              <span
                className="text-[9px] text-[rgb(var(--fg-faint))] truncate italic"
                aria-hidden
              >
                scanning…
              </span>
            )}
          </span>
        </span>
        <span className="text-[9px] font-mono text-[rgb(var(--fg-faint))] flex-shrink-0" aria-hidden>
          {kbd('⌘⇧A')}
        </span>
      </button>
      )}

      {watching && (
        <ConversationViewer
          sessionId={watching.sessionId}
          cwd={watching.cwd}
          title={watching.title}
          badge={watching.badge}
          onClose={() => setWatching(null)}
        />
      )}

      {watchingLive && (
        <LiveOutputViewer
          sessionId={watchingLive.sessionId}
          paneId={watchingLive.paneId}
          title={watchingLive.title}
          onClose={() => setWatchingLive(null)}
        />
      )}

      {statsOpen && (
        <ClaudeStatsOverlay domains={domains} onClose={() => setStatsOpen(false)} />
      )}

      {queueing && (
        <QueueInputModal
          targetLabel={queueing.targetLabel}
          onSubmit={handleQueueSubmit}
          onCancel={() => setQueueing(null)}
        />
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
        <div
          className="w-[560px] max-w-[92vw] max-h-[80vh] rounded-lg border border-[rgb(var(--border-strong))] bg-[rgb(var(--bg-elev))] overflow-hidden shadow-2xl flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Summary strip — gives the overlay an identity and a fast-skim
              count even before the user reads the groups below. */}
          <div className="px-2.5 py-1.5 border-b border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))]/40 flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-2 text-[10px] text-[rgb(var(--fg-muted))] min-w-0">
              <span className="font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
                Agents
              </span>
              {total > 0 && (
                <span className="tabular-nums truncate">
                  {workspaceCount} ws · {externalCount} ext
                  {registered.length > 0 && ` · ${registered.length} reg`}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                onClick={() => {
                  setStatsOpen(true)
                  setOpen(false)
                }}
                title="Claude usage stats — tokens, cost, per project"
                className="text-[9px] uppercase tracking-wider text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--accent))] transition-colors"
              >
                Stats
              </button>
              <span className="text-[8px] text-[rgb(var(--fg-faint))] tabular-nums" title="Refresh interval">
                {Math.round(POLL_INTERVAL_MS / 1000)}s poll
              </span>
              <button
                onClick={() => setOpen(false)}
                title="Close (Esc)"
                className="text-[9px] font-mono text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5 transition-colors"
              >
                Esc
              </button>
            </div>
          </div>
          {total === 0 && registered.length === 0 ? (
            <div className="px-3 py-4 text-[11px] text-[rgb(var(--fg-faint))] italic text-center">
              No Claude agents running anywhere.
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto">
              {/* Workspace panes by domain — most-recently-active first */}
              {byDomainSorted.map(([domainKey, panes]) => {
                const isWorktrees = domainKey === '__worktrees__'
                const d =
                  domainKey === '__none__' || isWorktrees ? null : domainById.get(domainKey)
                return (
                  <Group
                    key={`ws-${domainKey}`}
                    groupId={`ws-${domainKey}`}
                    label={isWorktrees ? 'Worktrees' : d?.name ?? 'No project'}
                    sublabel={isWorktrees ? 'agent worktrees' : 'in workspace'}
                    domain={isWorktrees ? null : d ?? null}
                    count={panes.length}
                    collapsed={collapsed.has(`ws-${domainKey}`)}
                    onToggle={toggleCollapsed}
                  >
                    {panes.map((p) => (
                      <AgentRow
                        key={p.paneId}
                        primary={paneLabel(p)}
                        provider={providerOf(p.paneId) ?? undefined}
                        secondary={p.claudeSessionId?.slice(0, 8)}
                        cwd={p.cwd}
                        actions={[
                          {
                            label: 'Watch',
                            tooltip: p.claudeSessionId
                              ? 'Read-only conversation tail'
                              : 'Read-only live output',
                            onClick: () => {
                              if (p.claudeSessionId) {
                                setWatching({
                                  sessionId: p.claudeSessionId,
                                  cwd: p.cwd,
                                  title: paneLabel(p),
                                  badge: 'workspace pane',
                                })
                              } else {
                                setWatchingLive({
                                  sessionId: p.sessionId,
                                  paneId: p.paneId,
                                  title: paneLabel(p),
                                })
                              }
                              setOpen(false)
                            },
                          },
                          {
                            label: 'Queue',
                            tooltip: 'Type input into this pane (queues if claude is busy)',
                            onClick: () => {
                              setQueueing({ sessionId: p.sessionId, targetLabel: paneLabel(p) })
                              setOpen(false)
                            },
                          },
                          p.domainId || bestDomainForCwd(p.cwd, allDomains)
                            ? {
                                label: 'Jump',
                                tooltip: p.domainId
                                  ? 'Switch to this Claude pane'
                                  : 'Adopt this pane into its project and open it',
                                onClick: () => void handleJump(p),
                              }
                            : null,
                          {
                            label: 'Stop',
                            danger: true,
                            tooltip: 'Close this pane (ends the agent running in it)',
                            onClick: () => void handleStop(p),
                          },
                        ]}
                      />
                    ))}
                  </Group>
                )
              })}
              {/* External processes by best-match domain */}
              {registeredSorted.length > 0 && (
                <Group
                  groupId="registered"
                  label="Registered background agents"
                  count={registeredSorted.length}
                  collapsed={collapsed.has('registered')}
                  onToggle={toggleCollapsed}
                >
                  {registeredSorted.map((a) => {
                    // Find a workspace pane whose tabTitle / leaf title
                    // hints this agent is running there. Heuristic only —
                    // claude doesn't expose "which subagent is active in
                    // this session" reliably yet.
                    const hostingPane = workspacePanes.find(
                      (p) =>
                        (p.title ?? '').toLowerCase().includes(a.name.toLowerCase()) ||
                        p.tabTitle.toLowerCase().includes(a.name.toLowerCase()),
                    )
                    return (
                      <AgentRow
                        key={a.name}
                        primary={a.name}
                        secondary={a.description ?? a.tools ?? null}
                        cwd={a.configPath}
                        actions={[
                          hostingPane
                            ? {
                                label: 'Queue',
                                tooltip: `Queue input into ${cleanTitle(hostingPane.tabTitle)}`,
                                onClick: () => {
                                  setQueueing({
                                    sessionId: hostingPane.sessionId,
                                    targetLabel: a.name,
                                  })
                                  setOpen(false)
                                },
                              }
                            : null,
                        ]}
                      />
                    )
                  })}
                </Group>
              )}
              {externalsByDomainSorted.map(([domainKey, procs]) => {
                const d = domainKey === '__unmatched__' ? null : domainById.get(domainKey)
                return (
                  <Group
                    key={`ext-${domainKey}`}
                    groupId={`ext-${domainKey}`}
                    label={d?.name ?? 'Unmatched'}
                    sublabel="external (iTerm / sub-agent)"
                    domain={d ?? null}
                    count={procs.length}
                    collapsed={collapsed.has(`ext-${domainKey}`)}
                    onToggle={toggleCollapsed}
                  >
                    {procs.map((p) => (
                      <AgentRow
                        key={p.pid}
                        primary={`pid ${p.pid}${p.ppid ? ` (parent ${p.ppid})` : ''}`}
                        provider={toProvider(p.agent)}
                        secondary={p.sessionId?.slice(0, 8)}
                        cwd={p.cwd ?? '?'}
                        actions={[
                          p.sessionId
                            ? {
                                label: 'Watch',
                                tooltip: 'Read-only — safe while it runs',
                                onClick: () => {
                                  setWatching({
                                    sessionId: p.sessionId!,
                                    cwd: p.cwd ?? undefined,
                                    title: `pid ${p.pid}`,
                                    badge: 'sub-agent / iTerm',
                                  })
                                  setOpen(false)
                                },
                              }
                            : null,
                          p.sessionId
                            ? { label: 'Attach', tooltip: 'Take over — SIGTERMs the original', onClick: () => handleAttach(p) }
                            : null,
                        ]}
                      />
                    ))}
                  </Group>
                )
              })}
            </div>
          )}
        </div>
        </div>
      )}
    </>
  )
}

// Memoize so parent re-renders (TerminalGrid tab switch, SettingsOverlay
// mount, OSC title updates upstream) don't cascade into a full re-render
// of the pill + its popover. We re-render only when `domains` or
// `onSelectDomain` reference-change.
export const ActiveAgentsPill = memo(ActiveAgentsPillInner)

function cleanTitle(t: string): string {
  return t.replace(/^[▶✦⌁·\s]+/, '').slice(0, 60) || 'session'
}

/** True if a cwd lives inside an agent worktree (`.../.claude/worktrees/...`). */
function isWorktreeCwd(cwd: string): boolean {
  return /[\\/]\.claude[\\/]worktrees[\\/]/.test(cwd)
}

/** A readable row label: the tab's real title when it has one, else the folder
 *  name — worktree / ad-hoc panes' tab title is often just the full cwd path. */
function paneLabel(p: WorkspacePane): string {
  const t = cleanTitle(p.tabTitle)
  if (!t || t === 'session' || /[\\/]/.test(t)) return basename(p.cwd) || t
  return t
}

/**
 * Read-only viewer for a pane that has no captured conversation id: shows the
 * on-disk scrollback backlog (stripped of ANSI) plus the live PTY stream. The
 * fallback for "Watch" on worktree / ad-hoc claudes the conversation tail can't
 * resolve.
 */
function LiveOutputViewer({
  sessionId,
  paneId,
  title,
  onClose,
}: {
  sessionId: string
  paneId: string
  title: string
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const provider = useProviderOf()(paneId)
  const bodyRef = useRef<HTMLPreElement>(null)
  // Only auto-scroll when the user is pinned to the bottom, so reading older
  // output isn't yanked away by new lines.
  const atBottomRef = useRef(true)

  useEffect(() => {
    let cancelled = false
    window.workspace
      .readScrollback(paneId)
      .then((r) => {
        if (!cancelled && r?.data) setText((prev) => stripAnsi(r.data) + prev)
      })
      .catch(() => undefined)
    const unsub = window.workspace.onTerminalOutput((id, data) => {
      if (id !== sessionId) return
      setText((prev) => (prev + stripAnsi(data)).slice(-100_000))
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      unsub()
      document.removeEventListener('keydown', onKey)
    }
  }, [sessionId, paneId, onClose])

  useEffect(() => {
    const el = bodyRef.current
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [text])

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(760px,92vw)] h-[70vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-2 border-b border-[rgb(var(--border))] flex items-center justify-between flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-[rgb(var(--fg))] truncate">{provider && <ProviderMark provider={provider} className="pm-gap" />}{title}</h2>
            <p className="text-[9px] uppercase tracking-wider text-[rgb(var(--fg-faint))]">
              live output · read-only
            </p>
          </div>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[9px] font-mono text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] border border-[rgb(var(--border))] rounded px-1.5 py-0.5"
          >
            Esc
          </button>
        </header>
        <pre
          ref={bodyRef}
          onScroll={(e) => {
            const el = e.currentTarget
            atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          }}
          className="flex-1 min-h-0 overflow-auto m-0 px-4 py-3 text-[11px] leading-snug font-mono text-[rgb(var(--fg-muted))] whitespace-pre-wrap break-words"
        >
          {text || 'Waiting for output…'}
        </pre>
      </div>
    </div>
  )
}

function QueueInputModal({
  targetLabel,
  onSubmit,
  onCancel,
}: {
  targetLabel: string
  onSubmit: (text: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState('')
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onCancel])
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        className="w-[min(480px,92vw)] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))]">
          <h2 className="text-xs font-semibold text-[rgb(var(--fg))]">
            Queue input → <span className="font-mono text-[rgb(var(--accent))]">{targetLabel}</span>
          </h2>
          <p className="text-[10px] text-[rgb(var(--fg-muted))] mt-0.5">
            Types this text + newline into the pane. Claude consumes it when idle.
          </p>
        </header>
        <div className="px-4 py-3">
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                onSubmit(text)
              }
            }}
            placeholder="What should it do next?"
            rows={4}
            className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border))] rounded px-2 py-1.5 text-xs text-[rgb(var(--fg))] font-mono focus:outline-none focus:border-[rgb(var(--accent))]/50 resize-none"
          />
          <div className="text-[9px] text-[rgb(var(--fg-faint))] mt-1">
            {kbd('⌘↵')} to send · Esc to cancel
          </div>
        </div>
        <footer className="px-4 py-2 border-t border-[rgb(var(--border))] flex items-center justify-end gap-2">
          <button
            onClick={onCancel}
            className="text-[11px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] px-2 py-1 rounded transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => onSubmit(text)}
            disabled={!text.trim()}
            className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
          >
            Queue
          </button>
        </footer>
      </div>
    </div>
  )
}

function Group({
  groupId,
  label,
  sublabel,
  count,
  collapsed,
  onToggle,
  domain,
  children,
}: {
  groupId: string
  label: string
  sublabel?: string
  count?: number
  collapsed: boolean
  onToggle: (groupId: string) => void
  /** The project this group belongs to, when it is one. Drives the icon, so a
   *  row here is recognisable by the same mark as in the sidebar — scanning a
   *  long radar list by project name alone is slow, and the sidebar has already
   *  taught the eye these icons. Absent for the synthetic groups (Worktrees,
   *  Unmatched, Registered). */
  domain?: Domain | null
  children: React.ReactNode
}) {
  return (
    <section className="border-b border-[rgb(var(--border))] last:border-b-0">
      <button
        onClick={() => onToggle(groupId)}
        title={collapsed ? 'Expand' : 'Collapse'}
        className="w-full px-2.5 py-1 flex items-center gap-1.5 bg-[rgb(var(--bg-panel))]/50 hover:bg-[rgb(var(--bg-panel))]/80 transition-colors text-left"
      >
        <svg
          width="7"
          height="7"
          viewBox="0 0 8 8"
          fill="none"
          className={`flex-shrink-0 opacity-50 transition-transform ${collapsed ? '-rotate-90' : ''}`}
          aria-hidden
        >
          <path d="M1.5 2.5L4 5L6.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {domain?.iconDataUrl ? (
          <img src={domain.iconDataUrl} alt="" className="w-3.5 h-3.5 rounded-sm object-contain flex-shrink-0" />
        ) : domain ? (
          <ProjectIcon
            size="xs"
            className={!domain.colorId ? 'text-[rgb(var(--fg-faint))] flex-shrink-0' : 'flex-shrink-0'}
            style={domain.colorId ? { color: swatchForColorId(domain.colorId) } : undefined}
          />
        ) : null}
        <span className="text-[9px] uppercase tracking-[0.2em] font-semibold text-[rgb(var(--fg-muted))] truncate min-w-0">
          {label}
        </span>
        {typeof count === 'number' && (
          <span className="text-[9px] tabular-nums text-[rgb(var(--fg-faint))] flex-shrink-0">
            {count}
          </span>
        )}
        {sublabel && (
          <span className="text-[8px] uppercase tracking-wider text-[rgb(var(--fg-faint))] truncate ml-auto">
            {sublabel}
          </span>
        )}
      </button>
      {!collapsed && <div>{children}</div>}
    </section>
  )
}

interface AgentRowAction {
  label: string
  tooltip?: string
  onClick: () => void
  /** Render as a destructive action (red) — e.g. Stop. */
  danger?: boolean
}

function AgentRow({
  primary,
  provider,
  secondary,
  cwd,
  actions,
}: {
  primary: string
  /** 196: an agent row wears its provider mark; omitted for rows that are not agents (subagent definitions). */
  provider?: Provider
  secondary?: string | null
  cwd: string
  actions: Array<AgentRowAction | null>
}) {
  const visible = actions.filter((a): a is AgentRowAction => !!a)
  return (
    <div className="group flex items-center gap-2 px-2.5 py-1.5 hover:bg-[rgb(var(--bg-panel))]/40 transition-colors">
      <div className="flex-1 min-w-0">
        <div className="text-[11px] text-[rgb(var(--fg))] truncate">{provider && <ProviderMark provider={provider} className="pm-gap" />}{primary}</div>
        <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate">
          {secondary ? `${secondary} · ` : ''}
          {prettyPath(cwd)}
        </div>
      </div>
      <div className="flex-shrink-0 flex items-center gap-1 opacity-60 group-hover:opacity-100 transition-opacity">
        {visible.map((a, i) => (
          <button
            key={i}
            onClick={a.onClick}
            title={a.tooltip ?? a.label}
            className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
              a.danger
                ? 'border-[rgb(var(--err))]/40 text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10'
                : 'border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>
  )
}
