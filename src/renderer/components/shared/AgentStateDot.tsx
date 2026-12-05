import type { AgentPaneState } from '../../../shared/agent-busy'
import { AgentStateIcon } from './AgentStateIcon'

/**
 * An agent's state in a row's reserved slot.
 *
 * Why it exists: unvisited panes never paint (lazy render, deliberately), so
 * the sidebar gave no evidence an agent was alive — and the human concluded,
 * more than once, that nothing had started while 35 agents were running. The
 * rule this encodes is that "running but not yet drawn" (`starting`) must never
 * look like `gone`.
 *
 * 357: it was a coloured dot, one hue and border per state; at the bar's and a row's size those were "different
 * colored circles impossible to read" (founder, 4 Dec). It draws the state's glyph now (AgentStateIcon.tsx: the one
 * table), the colour a second cue. The name stays: it still fills the row's dot slot, so adding it shifts no labels.
 */

const LABEL: Record<AgentPaneState, string> = {
  // The only states that want a human: hard-stopped at a prompt, or finished its turn holding a question out to you.
  blocked: 'needs you',
  awaiting: 'asked you a question',
  working: 'working',
  // 308: no agent process yet, held by the live-agent budget. Not starting, not dead.
  queued: 'queued: budget full',
  // Alive, drawing itself. NOT the dead treatment.
  starting: 'starting',
  // Live background work (a Monitor, loop or pending wakeup) that will act again without you.
  monitoring: 'monitoring',
  // Never proved ready: not starting any more, and the process is alive.
  unknown: 'activity unknown',
  // 579: the process is alive and we cannot vouch for it. Health carries the red finding and the Restart.
  hung: 'hung, not responding',
  idle: 'idle',
  // The only state that means "no process".
  gone: 'not running',
}

export function AgentStateDot({
  state,
  slotClassName,
  title,
}: {
  state: AgentPaneState
  /** The row's reserved dot slot classes, so the label origin doesn't move. */
  slotClassName: string
  /** Extra context for the tooltip, e.g. the tab name. */
  title?: string
}) {
  const label = LABEL[state]
  return (
    <span
      className={`${slotClassName} agent-state-glyph`}
      data-state={state}
      title={title ? `${title} — ${label}` : label}
      aria-label={label}
      role="img"
    >
      <AgentStateIcon state={state} />
    </span>
  )
}

export function agentStateLabel(state: AgentPaneState): string {
  return LABEL[state]
}
