import type { AgentPaneState } from '../../shared/agent-busy'
import type { AgentAvailability } from '../../shared/agent-visible-status'
import type { HandoffWait } from '../../shared/handoff-wait'

/**
 * 416: ONE display state per agent pane, read by every surface that counts or marks agents (status-bar tallies, fleet
 * chip, Home toolbar, map card, sidebar row and group counts), so a number can never disagree with the cards drawn in
 * that state. The founder saw a hand beside an agent with nothing in Work, and leads "Working" on their cards while the
 * bar said 0 working: each surface mapped the same pane state its own way.
 *
 * - `needs-you`: the pane has an open Needs-you row he can act on now (the hand's set, `humanActions`). Nothing else is.
 * - `waiting`: stopped on an ask or a prompt that has no row: its lead or owner holds it, it only stated a wait, he
 *   typed there, he muted it, he closed the row. At most a quiet mark on its own card; never a hand, "!" or count of his.
 *   434 B: also an idle pane still waiting on a hand-off it sent to another agent (`handoffWait`).
 * - `monitoring`: at its prompt with live background work of its own (a Monitor, a loop, a scheduled wake-up). Founder's
 *   pick on judge card fc90687e (11 Oct): "Keep the word 'Monitoring', but everywhere". `working` is mid-task only.
 * - `starting`: its own state everywhere, never working (the agent, 11 Oct).
 */
export type DisplayState = 'needs-you' | 'waiting' | 'working' | 'monitoring' | 'starting' | 'idle' | 'asleep' | 'queued' | 'unknown' | 'gone'

/** Every display state, in the order the surfaces list them. The all-surfaces guard iterates this. */
export const DISPLAY_STATES: readonly DisplayState[] = ['needs-you', 'waiting', 'working', 'monitoring', 'starting', 'idle', 'asleep', 'queued', 'unknown', 'gone']

/** The one word table (lower case; a card capitalises its own). */
export const DISPLAY_WORD: Record<DisplayState, string> = {
  'needs-you': 'needs you', waiting: 'waiting', working: 'working', monitoring: 'monitoring', starting: 'starting',
  idle: 'idle', asleep: 'asleep', queued: 'queued', unknown: 'no updates yet', gone: 'exited',
}

/** `handoffWait` (434 B): main's record that this idle pane still waits on a hand-off it sent (shared/handoff-wait.ts); `true` where only that fact is known (the sidebar). */
export interface DisplayStateInput { state: AgentPaneState | 'asleep' | 'no-agent'; availability?: AgentAvailability | null; handoffWait?: HandoffWait | true | null }

/**
 * `hasRow`: the pane owns an open Needs-you item (Home's published hand set). The row outranks any availability (298:
 * "an obligation outranks both"; main never pairs them), then asleep (no process runs to be working or asking; 270),
 * then the budget queue (298), then the live state.
 */
export function displayStateOf(p: DisplayStateInput, hasRow: boolean): DisplayState {
  if (hasRow) return 'needs-you'
  if (p.availability === 'suspended' || p.state === 'asleep') return 'asleep'
  if (p.availability === 'launch-deferred' || p.state === 'queued') return 'queued'
  switch (p.state) {
    case 'blocked': case 'awaiting': return 'waiting'
    case 'working': return 'working'
    case 'monitoring': return 'monitoring'
    case 'starting': return 'starting'
    // 434 B: waiting is not idle. An agent at its prompt whose hand-off is still out reads `waiting`, never the word
    // for an agent that is done.
    case 'idle': return p.handoffWait ? 'waiting' : 'idle'
    case 'no-agent': return 'idle'
    case 'gone': return 'gone'
    default: return 'unknown'
  }
}

/** Counts per display state over a set of panes. */
export function countDisplayStates<T extends DisplayStateInput>(rows: readonly T[], hasRow: (row: T) => boolean): Record<DisplayState, number> {
  const out = Object.fromEntries(DISPLAY_STATES.map(s => [s, 0])) as Record<DisplayState, number>
  for (const r of rows) out[displayStateOf(r, hasRow(r))]++
  return out
}
