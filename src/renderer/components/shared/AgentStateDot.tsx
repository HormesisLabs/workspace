import type { AgentPaneState } from '../../../shared/agent-busy'

/**
 * The one place an agent's state becomes a colour.
 *
 * Why it exists: unvisited panes never paint (lazy render, deliberately), so
 * the sidebar gave no evidence an agent was alive — and the human concluded,
 * more than once, that nothing had started while 35 agents were running. The
 * rule this encodes is that "running but not yet drawn" (`starting`) must never
 * look like `gone`.
 *
 * It renders into the row's reserved dot slot, so adding it shifts no labels.
 */

const STATE_STYLE: Record<AgentPaneState, { className: string; label: string }> = {
  // Amber + ring: the only state that wants a human. Loudest thing in the tree.
  blocked: {
    className: 'bg-[rgb(var(--warn))] ring-2 ring-[rgb(var(--warn))]/30',
    label: 'needs you',
  },
  // Same amber as blocked, WITHOUT the ring. Sharing the hue is the point:
  // amber means "this one is on you", and a human scanning 35 dots should not
  // have to learn a second colour to find their queue. The ring is what
  // separates them up close — blocked is hard-stopped at a prompt, awaiting
  // finished its turn holding a question out to you.
  awaiting: {
    className: 'bg-[rgb(var(--warn))]',
    label: 'asked you a question',
  },
  // Accent + pulse: motion reads as "work happening" without a spinner.
  working: {
    className: 'bg-[rgb(var(--accent))] animate-pulse',
    label: 'working',
  },
  // 308: dashed and faint: no agent process yet, held by the live-agent budget. Not starting, not dead.
  queued: {
    className: 'bg-transparent border border-dashed border-[rgb(var(--muted))]',
    label: 'queued: budget full',
  },
  // Hollow accent: alive, drawing itself. NOT the dead treatment.
  starting: {
    className: 'bg-transparent border border-[rgb(var(--accent))]',
    label: 'starting',
  },
  // Solid accent, no pulse: live background work (a Monitor, loop or pending
  // wakeup) that will act again without you — alive like working, calm like idle.
  monitoring: {
    className: 'bg-[rgb(var(--accent))]/60 ring-1 ring-[rgb(var(--accent))]/50',
    label: 'monitoring',
  },
  // Hollow and faint: never proved ready. Not accent (it is not starting any
  // more) and not the error hue (the process is alive).
  unknown: {
    className: 'bg-transparent border border-[rgb(var(--fg-faint))]',
    label: 'activity unknown',
  },
  // 579: unknown's language, hollow and faint, because the process is alive and we cannot vouch for it. Dashed, because no two
  // states may look alike. Health carries the red finding and the Restart.
  hung: {
    className: 'bg-transparent border border-dashed border-[rgb(var(--fg-faint))]',
    label: 'hung, not responding',
  },
  // Quiet but present.
  idle: {
    className: 'bg-[rgb(var(--fg-faint))]',
    label: 'idle',
  },
  // The only state that means "no process". Hollow like `starting`, but in the
  // error hue — at 8px a grey ring and an accent ring are nearly the same dot,
  // and these two are exactly the pair that must never be confused.
  gone: {
    className: 'bg-transparent border border-[rgb(var(--err))]/70',
    label: 'not running',
  },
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
  const s = STATE_STYLE[state]
  return (
    <span
      className={`${slotClassName} rounded-full ${s.className}`}
      title={title ? `${title} — ${s.label}` : s.label}
      aria-label={s.label}
      role="img"
    />
  )
}

export function agentStateLabel(state: AgentPaneState): string {
  return STATE_STYLE[state].label
}
