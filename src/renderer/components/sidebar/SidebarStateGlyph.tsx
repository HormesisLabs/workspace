import { HomeIcon } from '../icons/HomeIcon'
import type { AgentPaneState } from '../../../shared/agent-busy'
import { paneHasRow, useHandMap } from '../../views/home/dependency-badges-store'
import { displayStateOf } from '../../lib/display-state'
import { useHandoffWaitingPaneIds } from '../../stores/agentPaneStates'

/**
 * An agent row's state as the approved sheet draws it (mock board 1, §18.2):
 * the circle family at 12 px. Filled = working, hollow = idle, dotted = no
 * updates yet, amber "!" = needs you (blocked at a prompt or asking). It sits
 * in the row's reserved slot, so a state change never moves the label.
 */

const LABEL: Record<AgentPaneState, string> = {
  blocked: 'needs you', awaiting: 'asked you a question', working: 'working', starting: 'starting', queued: 'queued: budget full', monitoring: 'monitoring',
  unknown: 'no updates yet', hung: 'hung, not responding', idle: 'idle', gone: 'not running',
}

/** Amber circle with "!" — the needs-you glyph the sheet uses on agent rows. */
export function NeedsGlyph({ size = 12, className }: { size?: number; className?: string }) {
  return <svg className={`hi${className ? ` ${className}` : ''}`} data-icon="needs" data-tone="warn" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <circle cx={12} cy={12} r={9} fill="currentColor" stroke="none" />
    <path d="M12 7.5v5.5M12 16.5h.01" fill="none" stroke="rgb(var(--bg))" strokeWidth={2.6} strokeLinecap="round" />
  </svg>
}

/** 270: an asleep agent row (fully archived tab) wears the moon in the same reserved slot, so the label never moves.
 *  The row itself carries the hover ("Asleep: its conversation is saved. Click to wake."); this carries the state. */
export function SidebarAsleepGlyph({ slotClassName }: { slotClassName: string }) {
  return <span className={`${slotClassName} sidebar-state-glyph`} data-state="asleep" data-archived-glyph role="img" aria-label="asleep"><HomeIcon id="asleep" size={12} /></span>
}

/**
 * 416 r3 (Nils V., r2): the glyph of a sidebar ROW that is asleep, for both callers (the project tree and Recent), so
 * neither decides it alone. The rule is status-line's `glyphKind`: an ARCHIVED row is always the moon; a row that is
 * only SUSPENDED wears needs-you while one of its panes has an open item he can answer, and the moon otherwise.
 */
export function SidebarAsleepRowGlyph({ archived, state, slotClassName, title, paneIds }: { archived: boolean; state: AgentPaneState; slotClassName: string; title?: string; paneIds: readonly (string | undefined)[] }) {
  const hands = useHandMap()
  if (asleepRowNeedsYou(hands, archived, paneIds)) return <SidebarStateGlyph state={state} slotClassName={slotClassName} title={title} paneIds={paneIds} />
  return <SidebarAsleepGlyph slotClassName={`${slotClassName} flex items-center justify-center`} />
}

/** The same decision for the ROW around that glyph (the agent, 13 Oct: "something that waits for him must not look
 *  switched off"): such a row is drawn at full strength and its hover says both facts, needs-you first. */
export function asleepRowNeedsYou(hands: ReturnType<typeof useHandMap>, archived: boolean, paneIds: readonly (string | undefined)[]): boolean {
  return !archived && paneIds.some(id => paneHasRow(hands, id))
}
/** Fixed words for that row's hover, after its name. */
export const NEEDS_YOU_ASLEEP_HOVER = 'Needs you · asleep, click to open'

/** 416: a pane stopped on an ask with no Needs-you row (its lead or owner holds it, or it is not his now): the quiet
 *  hourglass, never the amber "!". The "!" means what the hand means: something here he can answer now. */
const HELD_LABEL = 'waiting: nothing for you to answer here'
/** 434 B: an idle pane waiting on a hand-off it sent. */
const HANDOFF_LABEL = 'waiting on another agent'

export function SidebarStateGlyph({ state, slotClassName, title, paneIds }: { state: AgentPaneState; slotClassName: string; title?: string; paneIds?: readonly (string | undefined)[] }) {
  const hands = useHandMap()
  // 434 B: an idle row whose pane still waits on a hand-off it sent is waiting, as on every other surface.
  const handoff = useHandoffWaitingPaneIds()
  const handoffWait = (paneIds ?? []).some(id => !!id && handoff.has(id))
  // 416 (Reviewer r1 P2-2): the one mapping (lib/display-state.ts): an open item he can answer outranks ANY live state
  // (working, monitoring, idle…), and a stopped pane without one is held, quiet.
  const shown = displayStateOf({ state, handoffWait: handoffWait || null }, (paneIds ?? []).some(id => paneHasRow(hands, id)))
  const held = shown === 'waiting', needs = shown === 'needs-you'
  const label = held ? (state === 'idle' ? HANDOFF_LABEL : HELD_LABEL) : needs ? (state === 'awaiting' ? LABEL.awaiting : LABEL.blocked) : LABEL[state]
  const inner = held ? <HomeIcon id="waits-agent" size={12} tone="muted" />
    : needs ? <NeedsGlyph />
    : state === 'blocked' || state === 'awaiting' ? <NeedsGlyph /> // unreachable: a stopped pane is needs-you or held
    : state === 'gone' ? <svg className="hi" data-icon="gone" data-tone="err" width={12} height={12} viewBox="0 0 24 24" aria-hidden><circle cx={12} cy={12} r={7} strokeWidth={2} /></svg>
    : <HomeIcon id={state === 'unknown' || state === 'hung' ? 'no-updates' : state} size={12} />
  // 553: working is a steady accent glyph. The endless per-row pulse (Tailwind animate-pulse) made every working row a
  // compositor layer and promoted what overlapped it (the founder's trace: 1,703 layers, Layerize 10.8 ms a frame), and
  // each 2 s iteration ran React's root animationiteration dispatch (3.4 ms each, ~6.4/s with 13 working agents).
  return <span className={`${slotClassName} sidebar-state-glyph`} data-state={held ? 'held' : state}{...(needs ? { 'data-needs-you': '' } : {})} role="img" aria-label={label} title={title ? `${title}: ${label}` : label}>{inner}</span>
}
