import { createPortal } from 'react-dom'
import { AgentStateDot, agentStateLabel } from './AgentStateDot'
import { ProviderMark } from './ProviderMark'
import { AgentStateIcon, type AgentStateIconKey } from './AgentStateIcon'
import { ACCENT_SLOT, CHIP_ICON_SLOT, DOT_SLOT, ROW_GAP } from '../../layouts/sidebarSlots'
import type { AgentPaneRow, AgentPaneState } from '../../stores/agentPaneStates'
import { QueueHolders } from './QueueHolders'
import { QueueList } from './QueueList'

/**
 * The list behind a status-bar count.
 *
 * A COUNT IS A QUESTION, NOT AN ANSWER. "2 blocked" is immediately "which two,
 * take me there" — a number with no way through is a dead end, and at ~35
 * agents that is most of the bar's value thrown away. Anything the UI counts
 * should lead somewhere.
 *
 * ONE component for every state rather than three variants, so blocked, working
 * and idle cannot drift apart. Each answers a different real question:
 *   blocked — what is waiting on me
 *   working — what is actually progressing
 *   idle    — what have I left lying around (this is how you find panes worth
 *             closing, which is what keeps the memory ceiling in check)
 *
 * Rows are fed from the same poll that produced the number (see
 * stores/agentPaneStates), so the list can never disagree with the count.
 *
 * RENDERED THROUGH A PORTAL, and that is not cosmetic. The status bar's footer
 * is `overflow-hidden` — load-bearing, because its height must never change —
 * so an absolutely-positioned child opening upward was clipped to nothing. The
 * popover was in the DOM and invisible, which is why clicking a count "did
 * nothing" while every test passed. Fixed positioning against the tally's own
 * rect keeps it out of that clip.
 */

/** Capped on purpose: this is a filtered jump-to, not a third tab list. If you
 *  need to browse, the tree and the Recent list are right there. */
const MAX_ROWS = 12

/** A status-bar tally: an agent state, or one of 298's two no-process tallies (asleep; waiting on the agent budget), or
 *  416's `held`: stopped on an ask that is not the founder's to answer now (no Needs-you row). */
export type TallyState = AgentPaneState | 'asleep' | 'waiting' | 'held'

/** The tally's glyph: the budget queue is `waiting` as a tally and `queued` as a pane state, one glyph. */
export const tallyIcon = (state: TallyState): AgentStateIconKey => state === 'waiting' ? 'queued' : state

const tallyLabel = (state: TallyState): string =>
  state === 'asleep' ? 'asleep' : state === 'waiting' ? 'queued' : state === 'held' ? 'waiting' : agentStateLabel(state)

/** Why is this pane in this state? "Blocked" alone still leaves you guessing,
 *  so say what we actually know. We know needs-input (Claude's Notification
 *  hook) and not-running (no live PTY); we do NOT currently distinguish
 *  "errored" from "exited", so this doesn't pretend to. */
function reasonFor(state: TallyState): string {
  switch (state) {
    // 298: no agent process by design. Neither is a launch in progress, so neither is ever listed as "coming up".
    case 'asleep':
      return 'its conversation is saved: opening it starts it'
    case 'waiting':
    case 'queued':
      return 'live-agent budget full: starts by itself when a slot frees'
    case 'blocked':
      return 'waiting for you'
    case 'awaiting':
      return 'ended its turn asking you something'
    // 416: no Needs-you row: its lead or owner holds the ask, or it is not one you answer now.
    case 'held':
      return 'stopped on an ask that is not waiting on you'
    case 'working':
      return 'streaming a response'
    case 'idle':
      return 'at its prompt, nothing pending'
    case 'monitoring':
      return 'at its prompt with background work: a monitor, loop or pending wakeup'
    case 'unknown':
      return 'never reported a ready prompt'
    case 'hung':
      return 'says it is working, but has shown nothing for a long time'
    case 'starting':
      return 'coming up'
    case 'gone':
      return 'no live process'
  }
}

const WIDTH_PX = 320
/** 709: the queued panel is wider: it carries the holders' reasons. */
const QUEUE_WIDTH_PX = 460

/**
 * Marks the panel for the outside-click check. The panel is PORTALLED, so it is
 * not a descendant of the trigger and `contains()` on the trigger can never
 * find it — this attribute is how a click inside the popover is recognised as
 * inside.
 */
export const POPOVER_ATTR = 'data-agent-count-popover'

export function AgentCountPopover({
  state,
  rows,
  anchor,
  onOpen,
  onPointerEnter,
  onPointerLeave,
}: {
  state: TallyState
  /** Already filtered to `state` by the caller — the same rows the count used. */
  rows: AgentPaneRow[]
  /** The tally's on-screen box, so the panel can sit above it while living
   *  outside the status bar's clipped subtree. */
  anchor: DOMRect | null
  onOpen: (row: AgentPaneRow) => void
  /** The panel is part of the SAME hover region as the trigger. React does
   *  propagate a portal's events to its React parent, so the trigger's handlers
   *  would fire anyway — these are attached EXPLICITLY so the region does not
   *  depend on that, which is subtle and easy to break by moving where the
   *  panel is rendered. The close delay in StatusBar is what actually rescues
   *  the gesture; this makes the intent legible. */
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}) {
  if (rows.length === 0) return null
  const shown = rows.slice(0, MAX_ROWS)
  const hidden = rows.length - shown.length

  // Opens UPWARD from the tally: the status bar exists so things stop covering
  // Claude's composer, and a panel dropping over the terminal would undo that.
  const viewportH = typeof window === 'undefined' ? 0 : window.innerHeight
  const viewportW = typeof window === 'undefined' ? 0 : window.innerWidth
  const widthPx = state === 'waiting' ? QUEUE_WIDTH_PX : WIDTH_PX
  const style: React.CSSProperties = anchor
    ? {
        position: 'fixed',
        bottom: Math.max(8, viewportH - anchor.top + 6),
        left: Math.min(Math.max(8, anchor.left - widthPx / 2), Math.max(8, viewportW - widthPx - 8)),
        width: widthPx,
      }
    : { position: 'fixed', bottom: 32, right: 8, width: widthPx }

  const panel = (
    <div
      style={style}
      {...{ [POPOVER_ATTR]: '' }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      className="z-50 max-w-[90vw] rounded border border-[rgb(var(--border-strong))] bg-[rgb(var(--bg-elev))] shadow-lg overflow-hidden"
      role="dialog"
      aria-label={`${tallyLabel(state)} agents`}
    >
      <div className="px-2.5 py-1 border-b border-[rgb(var(--border))] text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
        {tallyLabel(state)} — {reasonFor(state)}
      </div>
      {state === 'waiting' ? <QueueList rows={rows} onOpen={onOpen} /> : <div className="py-1 max-h-[220px] overflow-y-auto">
        {shown.map((row) => (
          <button
            key={row.sessionId}
            onClick={() => onOpen(row)}
            title={`${row.projectName ?? 'No project'} · ${row.title}`}
            className={`w-full flex items-center ${ROW_GAP} pl-2 pr-2 py-[3px] text-[11px] text-left text-[rgb(var(--fg))]/85 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))] transition-colors`}
          >
            {/* Same reserved slots as the Recent list and the tab tree, so the
                columns line up wherever an agent row appears. */}
            <span aria-hidden className={`${ACCENT_SLOT} rounded-full`} />
            {/* 357: a row wears the glyph of the tally it was counted in (the bar's own), so the list reads as the number
                that opened it: a stopped pane with no Needs-you row is the hourglass here, never the hand. A hung pane
                (counted with "activity unknown") keeps its own mark and words. */}
            {row.state === 'hung' && state === 'unknown'
              ? <AgentStateDot state="hung" slotClassName={DOT_SLOT} title={row.title} />
              : <span className={`${DOT_SLOT} sidebar-state-glyph`} data-state={state} role="img" aria-label={tallyLabel(state)} title={`${row.title} — ${tallyLabel(state)}`}><AgentStateIcon state={tallyIcon(state)} /></span>}
            <span className="flex items-center gap-1 min-w-0 flex-shrink-0 max-w-[45%]">
              <span className={CHIP_ICON_SLOT} aria-hidden />
              <span className="truncate text-[rgb(var(--fg-muted))]">
                {row.projectName ?? 'No project'}
              </span>
            </span>
            <span aria-hidden className="text-[rgb(var(--fg-faint))] flex-shrink-0">
              ·
            </span>
            <span className="truncate flex-1"><ProviderMark provider={row.provider} className="pm-gap" />{row.title}</span>
          </button>
        ))}
        {hidden > 0 && (
          <div className="px-2.5 pt-1 text-[10px] text-[rgb(var(--fg-faint))]">
            +{hidden} more — open the sidebar to see them all
          </div>
        )}
      </div>}
      {/* 709: the queued tally says who holds the slots and why, with one-click Sleep / Restart. */}
      {state === 'waiting' && <QueueHolders queued={rows} />}
    </div>
  )

  // Portalled to the body — see the header. Inside the bar it would be clipped.
  return typeof document === 'undefined' ? panel : createPortal(panel, document.body)
}
