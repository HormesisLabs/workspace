import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeStatusBarFit } from './statusbar-fit-observer'
import {
  backlogCount,
  notificationCenter,
  pickBarLine,
  useNotificationState,
  type NotificationSeverity,
} from '../../stores/notificationCenter'
import { promptNeedsYou, workPromptsOf } from '../../views/home-work-model'
import { needsYouCount } from '../../views/home/needs-you'
import { usePendingJudgeCards } from '../judge/DecisionsPill'
import { useInboxEntries } from '../../stores/inboxStore'
import { useLanes } from '../../stores/lanes'
import { useWorkObligations } from '../../stores/workObligations'
import type { AgentStateCounts } from '../../../shared/agent-busy'
import { useAgentPaneRows, type AgentPaneRow } from '../../stores/agentPaneStates'
import { displayStateOf } from '../../lib/display-state'
import { paneHasRow, useHandMap, useHands } from '../../views/home/dependency-badges-store'
import type { HumanAction } from '../../views/home/human-actions'
import { AgentCountPopover, POPOVER_ATTR, tallyIcon, type TallyState } from './AgentCountPopover'
import { AgentStateIcon } from './AgentStateIcon'
import { TrialIndicator } from './TrialIndicator'
import { FEATURES } from '../../../shared/feature-flags'
import { FleetChip } from './FleetChip'
import { HealthPill } from './HealthPill'
import { HostChip } from './HostChip'
import { openDecisions } from '../judge/JudgeHost'
import { InterruptedChip } from './InterruptedChip'
import { formatAge } from '../../lib/format-age'
import { openHome } from '../../lib/open-home'
import { revealHomeNeedsYou } from '../../lib/home-work-slot'
import { AccountChips } from './AccountChips'
import { CodexUsageChips } from './CodexUsageChip'
import { AccountsFold } from './AccountsFold'
import { useArchivedCounts } from '../../stores/archiveCounts'
import { useTerminalStore } from '../../stores/terminalStore'
import { archivedPaneKey, excludeArchivedRows } from '../../lib/pane-archive'
import { openArchivePreview, ptyUsageLabel } from './ArchivePreviewOverlay'
import { ArchiveIcon } from './Icons'
import './StatusBar.css'
import { fitStatusBar } from './statusbar-fit'
import { installStatusBarResize } from './statusbar-resize'
import { ReportStrip } from '../reports/ReportStrip'
import { MonitorsChip } from '../reports/MonitorsChip'
import { startSleepSpans } from '../../stores/sleepSpans'

/**
 * Grace period before a hovered popover closes.
 *
 * The trigger and the panel are separate DOM subtrees — the panel is portalled
 * out of the status bar's `overflow-hidden` footer — with a pixel gap between
 * them. Any diagonal movement from the count toward the list therefore passes
 * through "outside both", and closing on that made the list impossible to
 * reach. Long enough to cross the gap, short enough that a genuine leave feels
 * immediate.
 */
const POPOVER_CLOSE_DELAY_MS = 200

/**
 * The bottom status strip.
 *
 * Why it exists: toasts stack over the bottom-right of the terminal — exactly
 * where Claude's composer and its permission prompts live — so a notification
 * could hide the very thing it was telling you to look at. This bar sits
 * OUTSIDE the terminal's box and takes its height once at layout time, so it
 * displaces content instead of covering it.
 *
 * HEIGHT IS FIXED AND MUST STAY FIXED. Every terminal pane is sized by
 * FitAddon against its container and refits from a ResizeObserver; a bar whose
 * height tracked its content would resize every visible pane on every
 * notification, and a refit landing mid-transition is what produces the
 * "compressed text" bug (see TerminalPane's refit guards). One row, one
 * height, ellipsis for anything too long.
 *
 * Contents, left to right:
 *   - a transient system notice ("Build finished"); never an agent notice, a
 *     project name or a Needs-you item (275 r3, PM ruling)
 *   - archived panes ("N archived", hidden at 0) and a terminal-budget warning
 *     when PTY usage is high — both open the archive preview
 *   - agent tallies: blocked / asked / working / idle — LIVE panes only; an
 *     archived pane holds no process and is counted as archived, never idle
 *   - "N need you": the count Needs you lists (views/home/needs-you.ts), never
 *     its items; it absorbed the decisions pill (275 r3)
 *   - the backlog opener: a bell + the count of sticky notices that are NOT
 *     Needs-you items ("Update ready", digests), no text (275 r3)
 *
 * 275 r3 (audit 286 #27/#28): ONE row, ONE item height, ONE type size —
 * `--hw-status-bar-h` / `--hw-status-item-h` in StatusBar.css, 11 px.
 */

/** Fixed once at layout time. ToastContainer imports the same height so its
 * cards remain 12px above the bar. Instruments never resize the terminal.
 * 275 r3: 32 (was 44 for 11–13 px content); StatusBar.css `--hw-status-bar-h` is the same number (tested). */
export const STATUS_BAR_HEIGHT_PX = 32

/**
 * 453 r3 (founder, "this alignment sucks": the bar led with "Workspace Health: Host overloaded: 16 GB free on disk (red
 * below 20 GB)"; the agent's Ruling 8): host and harness health are chips on the right — the Host chip keeps its
 * amber/red reading ("disk 16 GB") at every fold step, the Workspace pill its count — and their sentences live in the
 * Health panel, so these notices never take the notice segment. Matched as main's attention policy classes them
 * (attention-policy-host.ts: a "Workspace Health:" title is the health class); "⛔ Host overloaded" is the governor's.
 */
export function isHealthNotice(n: { title: string }): boolean {
  return /^Workspace Health:/.test(n.title) || /^⛔ Host overloaded/.test(n.title)
}

const SEVERITY_DOT: Record<NotificationSeverity, string> = {
  info: 'bg-[rgb(var(--fg-muted))]',
  warn: 'bg-[rgb(var(--warn))]',
  error: 'bg-[rgb(var(--err))]',
}

export { formatAge }

/**
 * Tallies DERIVED from the pane rows, not fetched separately.
 *
 * A count is a question, not an answer — hovering one lists the panes behind
 * it. Deriving both from the same rows is what guarantees the list can never
 * disagree with the number that opened it.
 *
 * Starting, unknown and exited are distinct from confirmed idle. Monitoring
 * (D30) is LIVE and has its own tally; none inflate working.
 */
export function countsFromRows(rows: AgentPaneRow[], hasRow: (row: AgentPaneRow) => boolean = () => false, hands?: readonly Pick<HumanAction, 'id' | 'paneId'>[]): AgentStateCounts & Partial<Record<'starting' | 'unknown' | 'gone' | 'asleep' | 'waiting' | 'held', number>> {
  const counts: ReturnType<typeof countsFromRows> = { running: 0, blocked: 0, awaiting: 0, monitoring: 0, idle: 0 }
  for (const r of rows) {
    const k = tallyOf(r, hasRow(r))
    counts[k] = (counts[k] ?? 0) + 1
  }
  // 416 (Reviewer r1 P2-3): what needs him is counted in ITEMS, as Needs you lists them: two questions from one pane are
  // 2, and an item whose pane is gone or not listed still counts. An item on a pane stopped on a prompt is "blocked",
  // every other one "asked", so blocked + asked is the "N need you" chip.
  if (hands) {
    const stateOf = new Map(rows.map(r => [r.paneId, r.state]))
    counts.blocked = hands.filter(h => !!h.paneId && stateOf.get(h.paneId) === 'blocked').length
    counts.awaiting = hands.length - counts.blocked
  }
  return counts
}

/**
 * Which tally a pane row belongs to: THE predicate behind both a tally's number and the list it opens, so the two can
 * never disagree. 416: it is the shared display state (lib/display-state.ts), the one every surface counts with:
 * blocked / asked only for a pane with a Needs-you row he can act on now (`hasRow`), a pane stopped on an ask with no
 * row is `held`, read "waiting" as its card reads (557; it read "on hold" while the FleetChip used "waiting" for Needs you, 298 r2 F1), monitoring is never working, starting is its own. 298: asleep and the budget queue
 * (`waiting`, read "queued") are no-process tallies.
 */
export function tallyOf(r: Pick<AgentPaneRow, 'state' | 'availability' | 'handoffWait'>, hasRow = false): TallyKey {
  const d = displayStateOf(r, hasRow)
  switch (d) {
    case 'needs-you': return r.state === 'blocked' ? 'blocked' : 'awaiting'
    case 'waiting': return 'held'
    case 'working': return 'running'
    case 'queued': return 'waiting'
    case 'asleep': case 'monitoring': case 'starting': case 'idle': case 'unknown': case 'gone': return d
  }
}

export type TallyKey = 'running' | 'blocked' | 'awaiting' | 'monitoring' | 'idle' | 'starting' | 'unknown' | 'gone' | 'asleep' | 'waiting' | 'held'

/**
 * One tally: the state's glyph (357: it was a coloured dot), the number, a label — and a way THROUGH. Hovering
 * lists the panes it counted; clicking a row jumps to that pane; clicking the
 * tally itself jumps straight there when there is exactly one match.
 *
 * Every tally uses this one component so blocked / working / idle cannot drift
 * apart. Each answers a different question the human actually asks at ~35
 * agents: what is waiting on me, what is progressing, and what have I left
 * lying around (that last one is how you find panes worth closing).
 */
/** The word a tally shows where it is not its state's name (298 r2: the budget tally reads "queued"; 557: held reads "waiting"). */
const TALLY_WORD: Partial<Record<string, string>> = { gone: 'exited', waiting: 'queued', held: 'waiting' }

function AgentTally({
  n,
  label,
  state,
  rows,
  onOpen,
  unit = 'agents',
}: {
  n: number
  label: string
  /** The state shown in the popover header; its glyph (AgentStateIcon.tsx) is the tally's. */
  state: TallyState
  /** The panes behind this number — filtered from the same rows it counted. */
  rows: AgentPaneRow[]
  onOpen: (row: AgentPaneRow) => void
  /** 416: `items` when n counts things that need him (blocked / asked), not agents; the list still shows their panes. */
  unit?: 'agents' | 'items'
}) {
  // HOVER previews, CLICK pins. Two modes rather than one boolean, because a
  // click is a deliberate "keep this open" and must not be undone by the
  // pointer wandering off — which is the whole reason the list was unreachable.
  const [mode, setMode] = useState<'closed' | 'hover' | 'pinned'>('closed')
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const open = mode !== 'closed' && anchor !== null
  const interactive = n > 0

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const close = () => {
    cancelClose()
    setMode('closed')
    setAnchor(null)
  }
  const show = (next: 'hover' | 'pinned') => {
    if (!interactive) return
    cancelClose()
    setAnchor(btnRef.current?.getBoundingClientRect() ?? null)
    setMode(next)
  }
  /** Pointer entered the trigger OR the panel — they are one region. */
  const enterRegion = () => {
    // Cancel first: the common case is arriving at the panel with a close
    // already pending from leaving the trigger a few ms ago.
    cancelClose()
    if (mode === 'closed') show('hover')
  }
  /**
   * Pointer left the trigger or the panel. A GRACE PERIOD, not an immediate
   * close: the two elements are separate DOM subtrees (the panel is portalled)
   * with a pixel gap between them, so any diagonal movement crosses "outside".
   * Re-entering either cancels this.
   */
  const leaveRegion = () => {
    if (mode !== 'hover') return // a pinned popover ignores the pointer
    cancelClose()
    closeTimer.current = setTimeout(close, POPOVER_CLOSE_DELAY_MS)
  }

  // A PINNED popover is dismissed deliberately: outside click, Escape, or
  // choosing a row. Bound only while pinned so there is no global listener
  // sitting there the rest of the time.
  useEffect(() => {
    if (mode !== 'pinned') return
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (!t) return
      // The panel is portalled, so `btnRef.contains` can never see it — the
      // data attribute is how a click inside the list counts as inside.
      if (btnRef.current?.contains(t) || t.closest(`[${POPOVER_ATTR}]`)) return
      close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  // Clear a pending timer if this tally unmounts mid-grace.
  useEffect(() => cancelClose, [])

  // Nothing left to point at — the count emptied under an open list. Same rule
  // as everywhere else today: a state needs its exits, and "the thing I was
  // showing is gone" is one of them.
  useEffect(() => {
    if (open && rows.length === 0) close()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, rows.length])

  const openRow = (row: AgentPaneRow) => {
    close()
    onOpen(row)
  }

  return (
    <span
      className={`relative${state === 'idle' ? ' throughput-tally-idle' : ''}`}
      data-zero={n === 0 || undefined}
      onMouseEnter={enterRegion}
      onMouseLeave={leaveRegion}
    >
      <button
        ref={btnRef}
        type="button"
        disabled={!interactive}
        onClick={() => {
          // One match → skip the list entirely, that's the whole errand.
          if (rows.length === 1) return onOpen(rows[0])
          // A click PINS. Clicking again unpins, so the count stays a toggle.
          if (mode === 'pinned') close()
          else show('pinned')
        }}
        className={`flex items-center gap-1 tabular-nums rounded px-1 -mx-1 py-0.5 ${
          interactive
            ? 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] cursor-pointer'
            : 'text-[rgb(var(--fg-faint))] cursor-default'
        }`}
        title={
          interactive
            ? `${n} ${label} ${unit === 'items' ? (n === 1 ? 'item that needs you' : 'items that need you') : `agent${n === 1 ? '' : 's'}`} — ${rows.length === 1 ? 'click to jump there' : 'hover to list them, click to keep the list open'}`
            : `No ${label} ${unit === 'items' ? 'items' : 'agents'}`
        }
        aria-label={`${n} ${label} ${unit === 'items' ? (n === 1 ? 'item' : 'items') : 'agents'}`}
      >
        {/* 485 A6: a non-zero tally only carries its state glyph ("0 blocked" carries none, the bar's gaps stay even).
            357: the glyph is the state's own shape (AgentStateIcon.tsx), not a coloured dot: ten dots read as ten circles. */}
        {n > 0 && <span aria-hidden className="statusbar-tally-glyph" data-state-icon={tallyIcon(state)}><AgentStateIcon state={tallyIcon(state)} /></span>}
        {n}
        <span className={state === 'idle' ? 'inline' : 'hidden sm:inline'}>{label}</span>
      </button>
      {open && (
        <AgentCountPopover
          state={state}
          rows={rows}
          anchor={anchor}
          onOpen={openRow}
          onPointerEnter={enterRegion}
          onPointerLeave={leaveRegion}
        />
      )}
    </span>
  )
}

/**
 * Archived panes and the terminal budget — kept OUT of the agent tallies.
 *
 * An archived pane is not idle: it holds no process, and counting it as idle
 * would both inflate "what have I left lying around" and hide that the archive
 * GC already dealt with it. So it gets its own item, and clicking it opens the
 * preview that explains what was archived and why.
 *
 * The PTY warning appears only when usage is high: a terminal count at rest is
 * noise, and at the limit it is the reason a new pane just failed to spawn.
 */
function ArchiveStatus() {
  const counts = useArchivedCounts()
  if (!counts) return null
  const { total, pty } = counts
  return (
    <>
      {pty.level !== 'ok' && (
        <button
          type="button"
          onClick={() => openArchivePreview()}
          data-pty-level={pty.level}
          className={`flex items-center gap-1 flex-shrink-0 tabular-nums rounded px-1 -mx-1 py-0.5 hover:bg-[rgb(var(--bg-elev))] ${
            pty.level === 'full' ? 'text-[rgb(var(--err))]' : 'text-[rgb(var(--warn))]'
          }`}
          title={`${ptyUsageLabel(pty)} — ${
            pty.level === 'full' ? 'new panes cannot start' : 'running low on terminals'
          }. Archive idle panes to free terminals; archived panes keep their conversation and resume when opened.`}
        >
          <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-current" />
          {ptyUsageLabel(pty)}
        </button>
      )}
      {total > 0 && (
        <button
          type="button"
          onClick={() => openArchivePreview()}
          className="flex items-center gap-1 flex-shrink-0 tabular-nums rounded px-1 -mx-1 py-0.5 text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]"
          title={`${total} archived pane${total === 1 ? '' : 's'} — saved, not running; each resumes when opened. Click to see what was archived and why.`}
          aria-label={`${total} archived panes`}
        >
          <ArchiveIcon size="xs" aria-hidden />
          {total}
          <span className="statusbar-archived-word hidden sm:inline">archived</span>
        </button>
      )}
    </>
  )
}

export function StatusBar({ activeTabId }: { activeTabId?: string | null }) {
  const state = useNotificationState()
  // Slow tick: keeps the age label climbing AND sweeps notifications past
  // their lifetime. A 12h-old "Claude needs you" is a past event pretending to
  // be current state — if that pane is still blocked, the blocked COUNT says
  // so, live.
  const [now, setNow] = useState(() => Date.now())
  // 431: the sweep's two hours are hours awake; the record of sleeps comes from main.
  useEffect(() => startSleepSpans(), [])
  useEffect(() => {
    const id = setInterval(() => {
      const t = Date.now()
      notificationCenter.expireStale(t)
      setNow(t)
    }, 10_000)
    return () => clearInterval(id)
  }, [])

  // LIVE panes only. Main's list already omits archived panes; the filter
  // covers the poll window after an archive, when the tree already says
  // archived but the last poll still listed the pane. The selector is a string
  // key, so tab title ticks don't re-render the bar; the same array comes back
  // when nothing is dropped, so instruments keyed on identity don't either.
  const archivedKey = useTerminalStore((st) => archivedPaneKey(st.tabs))
  const rawPaneRows = useAgentPaneRows()
  const paneRows = useMemo(() => excludeArchivedRows(rawPaneRows, archivedKey), [rawPaneRows, archivedKey])
  // 416: blocked / asked count only panes with a Needs-you row: the hand set Home publishes (one source with every hand).
  const hands = useHandMap(), items = useHands()
  const hasRow = (r: AgentPaneRow) => paneHasRow(hands, r.paneId)
  const counts = countsFromRows(paneRows, hasRow, items)
  const { running, blocked, awaiting, monitoring, idle } = counts
  // Reuse the ONE navigation path every other jump goes through (toast
  // click-through, Recent, workspace.layout.activateTab) rather than inventing
  // a second one.
  const openPane = (row: AgentPaneRow) => {
    window.dispatchEvent(
      new CustomEvent('workspace-navigate', {
        detail: { domainId: row.projectId ?? undefined, tabId: row.tabId, paneId: row.paneId },
      }),
    )
  }
  const rowsFor = (key: TallyKey) =>
    paneRows.filter((r) => tallyOf(r, hasRow(r)) === key)
  /**
   * Two rules, in this order, both about the same failure: a PAST EVENT posing
   * as CURRENT STATE.
   *
   *  1. LIVE STATE WINS. A "Claude done" from a minute ago is simply false if
   *     that pane is producing output now — it is not merely old, it is
   *     contradicted, so ageing it out on a timer is not enough.
   *  2. NEVER REPORT THE PANE YOU ARE LOOKING AT. Established for toasts in
   *     8904fd0: the prompt is right there on screen, so the notification is
   *     pure noise. The bar has to apply it too.
   */
  const liveState = new Map(paneRows.map((r) => [r.tabId, r.state]))
  const suppress = (n: { title?: string; source?: { tabId?: string } }) => {
    if (n.title && isHealthNotice({ title: n.title })) return true
    const tab = n.source?.tabId
    if (!tab) return false
    if (activeTabId && tab === activeTabId) return true
    return liveState.get(tab) === 'working'
  }
  // 275 r3: the line carries a transient system notice only — never an agent notice, a project name or a needs-you item.
  const current = pickBarLine(state, now, undefined, suppress)
  // 275 r3 (PM): the chip is the count Needs you lists — the same per-source rules as Home's Work list, judge cards
  // included (the old decisions pill counted them a second time).
  const judgeCards = usePendingJudgeCards()
  const inbox = useInboxEntries()
  const lanes = useLanes()
  const { obligations } = useWorkObligations()
  const needYou = needsYouCount({ prompts: workPromptsOf(state), judgeCards, obligations, inbox, lanes, now })
  const backlog = backlogCount(state, promptNeedsYou, now)

  const navigable = !!(current?.source?.domainId || current?.source?.tabId)

  // 206: what gives way when the bar is short of room, measured against its real content (statusbar-fit.ts):
  // on resize, and whenever what it shows changes. One fit per frame; the fit only sets an attribute on the
  // footer, which neither observer watches, and ends in the same state for the same content — no loop.
  const footerRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const footer = footerRef.current
    if (!footer) return undefined
    return installStatusBarResize(footer, fitStatusBar)
  }, [])
  useLayoutEffect(() => {
    const footer = footerRef.current
    if (!footer) return
    return observeStatusBarFit(footer, fitStatusBar)
  }, [])

  return (
    <footer
      ref={footerRef}
      className="throughput-statusbar flex items-center px-3 leading-none border-t border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] text-[rgb(var(--fg-muted))] select-none flex-shrink-0 overflow-hidden"
      aria-label="Workspace status"
      // 444 r2: where an account popover's focus goes when its chip is hidden and no account chip is shown.
      tabIndex={-1}
    >
      {/* The notification takes the flexible middle; the counts sit on the
          RIGHT, where they were before and where the human reads them. The
          active PROJECT used to lead this row and no longer does: the sidebar
          already shows it, so repeating it spent the bar's scarcest space on
          the one thing you cannot fail to know. Removing that chip and moving
          the counts were separable changes; only the first was wanted. */}
      {/* 436: the notice and the report strip share one box; 453: the bar's notice segment (statusbar-fit.ts, StatusBar.css),
          gone when there is neither a notice nor a strip (r3 ruling 1). */}
      <div className="statusbar-lead">
      {current ? (
        <button
          type="button"
          data-testid="statusbar-notice"
          onClick={() => {
            // A judge notice opens the decisions (§14), never the pane: the decision is made there.
            if (current.judge?.cardId) return openDecisions({ cardId: current.judge.cardId })
            if (navigable) {
              window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: current.source }))
            }
            notificationCenter.resolve(current.id)
          }}
          className={`statusbar-notice flex items-center gap-1.5 min-w-0 flex-1 text-left rounded px-1 -mx-1 py-0.5 ${
            navigable ? 'hover:bg-[rgb(var(--bg-elev))] cursor-pointer' : 'cursor-default'
          }`}
          title={
            navigable
              ? `${current.title}${current.detail ? ` — ${current.detail}` : ''} (click to jump)`
              : current.title
          }
        >
          <span aria-hidden className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${SEVERITY_DOT[current.severity]}`} />
          <span className="truncate text-[rgb(var(--fg))]">{current.title}</span>
          <span className="flex-shrink-0 text-[rgb(var(--fg-faint))] tabular-nums">
            {formatAge(now - current.createdAt)}
          </span>
        </button>
      ) : (
        <span className="statusbar-notice-empty flex-1 min-w-0" />
      )}

      {/* 338: today's report highlights, right after the notice line; the first segment to give way (items wrap out of sight). */}
      <ReportStrip />
      </div>

      {/* Trial countdown. Renders nothing when licensed, when the licensing
          flag is off, or before status loads — so this slot is empty in every
          build that isn't actually running a trial. It sits LEFT of the
          tallies: the tallies and the bell are muscle memory at this point and
          must not shift position as the trial state changes. */}
      {/* 453 r3: the monitors' segment — monitors are a chip of their own, never the notice (Ruling 7). */}
      <span className="statusbar-monitors"><MonitorsChip /></span>

      {/* 453: the accounts' box, the bar's centre segment (statusbar-fit.ts); the fold chip shows only at the accounts'
          fold steps. */}
      <span className="statusbar-accounts">
      {FEATURES.accounts && <AccountChips rows={paneRows} />}
      <CodexUsageChips rows={paneRows} />
      <AccountsFold />
      </span>
      <span className="statusbar-health">
      {/* Host (201): the MACHINE — load, memory, disk — from the governor's sample. In both builds since 381 (hostHealth). */}
      {FEATURES.hostHealth && <HostChip />}

      {/* Workspace Health: harness problems main found in its last check
          (terminals, stuck states, blocked-on-you, graph stalls, handoffs,
          restart fallout, notification noise). Left of the tallies so their
          position stays muscle memory. Labelled "Workspace" beside "Host".
          A public build's report is main's publicHealthReport (381). */}
      {FEATURES.hostHealth && <HealthPill />}

      </span>
      <span className="statusbar-counters">
      <FleetChip rows={paneRows} hasRow={hasRow} items={items.length} />
      <TrialIndicator />
      <ArchiveStatus />

      {/* Restart-resume (D38): agents whose turn the restart cut off, with
          Continue / Continue all. Absent when nothing is interrupted. */}
      <InterruptedChip />

      {/* Agent tallies — the numbers this workspace otherwise needed `ps` for. */}
      {/* `relative` here, and the popover anchors bottom-full inside each tally
          — it opens UPWARD so it never covers Claude's composer, which is the
          entire reason this bar exists. */}
      <span className="throughput-status-tallies relative flex-shrink-0" role="group" aria-label="Agent status counts">
        <AgentTally
          n={blocked}
          label="blocked"
          unit="items"
          state="blocked"
          rows={rowsFor('blocked')}
          onOpen={openPane}
        />
        {/* "asked" sits NEXT TO blocked, not next to idle: both are the
            human's queue, and the whole point of #93 is that this one used to
            be filed under idle where nobody ever looked. Same amber as
            blocked — one colour for "on you"; the hand and the "!" tell them apart (357). */}
        <AgentTally
          n={awaiting}
          label="asked"
          unit="items"
          state="awaiting"
          rows={rowsFor('awaiting')}
          onOpen={openPane}
        />
        <AgentTally
          n={running}
          // "working", not "running": every live pane is a running PROCESS —
          // this tally answers whether the agent is mid-task, and the word
          // should say so (it also matches the state name everywhere else).
          label="working"
          state="working"
          rows={rowsFor('running')}
          onOpen={openPane}
        />
        {/* Live, not idle (D30): agents whose own Monitor, loop or pending
            wakeup will act again. Hidden at zero, like nothing else here needs. */}
        {monitoring > 0 && (
          <AgentTally
            n={monitoring}
            label="monitoring"
            state="monitoring"
            rows={rowsFor('monitoring')}
            onOpen={openPane}
          />
        )}
        {/* 298: asleep (no process, conversation saved) and waiting (agent budget full) are their own tallies, never "starting".
            r2 (verdict F1): the budget tally reads "queued". 557: `held` reads "waiting", the word on its card. */}
        {/* 357 (PM ruling, 4 Dec): most actionable first: needs you, asked → working, monitoring, starting → waiting, queued →
            idle, unknown, exited, asleep. Idle sits behind every state that is going somewhere. */}
        {(['starting', 'held', 'waiting'] as const).map(state => counts[state] ? <AgentTally key={state} n={counts[state]!} label={TALLY_WORD[state] ?? state} state={state} rows={rowsFor(state)} onOpen={openPane}/> : null)}
        <AgentTally
          n={idle}
          label="idle"
          state="idle"
          rows={rowsFor('idle')}
          onOpen={openPane}
        />
        {(['unknown', 'gone', 'asleep'] as const).map(state => counts[state] ? <AgentTally key={state} n={counts[state]!} label={TALLY_WORD[state] ?? state} state={state} rows={rowsFor(state)} onOpen={openPane}/> : null)}
      </span>

      {/* 275 (founder, 1 Oct): the human's queue is a COUNT here, never its items — no item text, no agent names, no
          ticker. One small chip, absent at zero, that opens Needs you (Home's Work rail). r3: it counts exactly what
          Needs you lists, pending decisions included (the decisions pill is folded into it). */}
      {needYou > 0 && (
        <button
          type="button"
          data-needs-you-chip
          className="statusbar-needs-you"
          onClick={() => { void openHome(); revealHomeNeedsYou() }}
          title={`${needYou} ${needYou === 1 ? 'item needs' : 'items need'} you — open Needs you`}
          aria-label={`${needYou} need you — open Needs you`}
        >
          <span aria-hidden className="statusbar-needs-you-hand"><AgentStateIcon state="blocked" /></span>
          <span className="tabular-nums">{needYou > 99 ? '99+' : needYou}</span> need you
        </button>
      )}

      {/* 275 r3 (PM): the quiet way back to sticky notices nobody has to answer ("Update ready — Restart now", digests,
          Capacity, "Graph … stopped"): they fold out of the toast stack after their flash. A bell and a count, no text;
          absent at zero. It toggles the toast backlog, as the bell always did. */}
      {backlog > 0 && (
        <button
          type="button"
          data-notification-bell
          className="statusbar-backlog"
          onClick={() => notificationCenter.toggleExpanded()}
          title={`${backlog} other notification${backlog === 1 ? '' : 's'} — click to ${state.expanded ? 'hide' : 'show'}`}
          aria-label={`${state.expanded ? 'Hide' : 'Show'} ${backlog} other notifications`}
          aria-expanded={state.expanded}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
          <span className="tabular-nums">{backlog > 9 ? '9+' : backlog}</span>
        </button>
      )}
      </span>
    </footer>
  )
}
