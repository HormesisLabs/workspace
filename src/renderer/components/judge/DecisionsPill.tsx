import type { JudgeCard } from '../../../shared/judge'
import { useJudgeCards } from '../../stores/judgeCards'
import { JudgeIcon } from '../shared/Icons'
import { openDecisions } from './JudgeHost'

/** Live pending judge cards (all projects), from the judge store: the list once, then every JUDGE_UPDATED.
 *  The one source for every count and row that says "decisions wait on you" (§14b). 416: one shared copy
 *  (stores/judgeCards.ts), so the app-level hand set and every surface read the same cards. */
export function usePendingJudgeCards(): JudgeCard[] {
  return useJudgeCards() as JudgeCard[]
}
export function usePendingDecisions(): number {
  return usePendingJudgeCards().length
}

/**
 * The status bar's way in to every pending decision (hr-live-2 §14): gavel + count, lit in the alert colour,
 * absent at zero. One click opens the card, or the decision deck when several wait.
 */
export function DecisionsPill() {
  const n = usePendingDecisions()
  if (n <= 0) return null
  const label = `${n} ${n === 1 ? 'decision waits' : 'decisions wait'} on you — open`
  return (
    <button type="button" className="judge-decisions-pill" data-decisions={n} onClick={() => openDecisions({})} aria-label={label} title={label}>
      <JudgeIcon size="xs" />
      <span>{n > 99 ? '99+' : n}</span>
    </button>
  )
}
