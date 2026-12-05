import type { AgentNotice } from './agent-notification-policy'
import { declaredNeed } from './needs-you-class'
import { founderOnlyAsk, founderTopic } from './question-routing'

/**
 * 713: WHOSE ask is this, once it is in the founder's Needs you? His, unless it is a question a worker asked its LEAD.
 * An ask of his never moves or closes because its pane was archived, closed, slept or is gone: it stays, marked "Agent
 * gone", until he answers or dismisses it. Only a lead-owned one may follow 389's hand-over (archived-asks.ts), and it
 * is lead-owned only when all of this holds:
 *  - it is not a decision card;
 *  - neither its declared need nor ANY of its text (title, detail, reason, description) says money, a secret,
 *    publishing, legal, the real world, a review, a customer or a look/brand call;
 *  - a lead held it first and let its window lapse (or its asker closed first): `questionCoordinator` handed over by
 *    Workspace, not sent up by the lead. A lane escalation and a blocked assignment are their lead's work too.
 * Unknown stays his: so does any ask whose wording is incomplete (cut at an intake cap, or rebuilt after a restart),
 * because the part that is gone may be what made it his.
 */
export interface OwnedAsk {
  kind: 'escalation' | 'question' | 'judge' | 'obligation' | 'lane'
  question: string
  /** The toast payload(s): as asked and as shown. */
  payloads?: Array<object | undefined>
  /** Further text of the same ask that no payload carries (every requirement of a lane). */
  evidence?: string[]
}

/** The intake caps (api-server: an escalation's description, a toast's detail; agent-question: a turn's last paragraph).
 *  Text that long may be a prefix: notices raised before `contextTruncated` cannot say. */
export const INTAKE_CAPS = { context: 2000, detail: 500, turnAsk: 600 } as const

/** Why the wording of a pane's ask cannot be trusted to be whole, or null. A lane or assignment is read from its own record. */
function incomplete(p: Said): string | null {
  const n = p.agentNotice
  if (!n) return null
  if (n.sourceEvent === 'question-recovery') return 'its full wording did not survive a restart'
  if (n.humanRequest?.contextTruncated || (n.humanRequest?.context?.length ?? 0) >= INTAKE_CAPS.context) return 'its description is incomplete'
  if ((n.turnWait?.ask?.length ?? 0) >= INTAKE_CAPS.turnAsk) return 'its question is incomplete'
  if (typeof p.detail === 'string' && p.detail.length >= INTAKE_CAPS.detail) return 'its wording may be incomplete'
  return null
}

const REVIEW = /\b(?:your|the founder'?s) (?:review|sign[- ]?off|approval|ok(?:ay)?)\b|\bfor you to (?:review|approve|check|sign off)\b|\b(?:please|can you|could you|will you|would you) (?:review|approve|sign off)\b|\b(?:needs?|awaits?|awaiting|ready for) (?:your |a )?(?:review|sign[- ]?off)\b/i

/** An explicit "no review needed" is not a mention of one ("This does not need a review. Which shard first?"). Only the
 *  negated phrase is set aside, so anything else in the same text still counts; "no approval needed BEFORE / TO …" is a
 *  condition, not a negation, and stays. */
const NOUN = String.raw`(?:review|sign[- ]?off|approval|payment)`
const NO_TAIL = String.raw`\b(?!\s+(?:before|until|unless|to|for)\b)`
const NOT_NEEDED = new RegExp(String.raw`\b(?:does not|doesn't|do not|don't|will not|won't)\s+(?:need|require)\s+(?:a |an |any |your |the founder'?s )?${NOUN}${NO_TAIL}|\bno ${NOUN}\s+(?:is\s+)?(?:needed|required|necessary)${NO_TAIL}`, 'gi')

type Said = { title?: unknown; detail?: unknown; agentNotice?: AgentNotice }

/** Why this ask stays with the founder (journal and row words), or null when it is lead-owned. */
export function founderKeeps(ask: OwnedAsk): string | null {
  if (ask.kind === 'judge') return 'a decision card is yours'
  const payloads = (ask.payloads ?? []).filter(Boolean) as Said[]
  const notices = payloads.flatMap((p) => p.agentNotice ? [p.agentNotice] : [])
  for (const n of notices) {
    const need = declaredNeed(n)
    if (need && need !== 'decision') return `it is yours: ${need}`
  }
  const text = [ask.question, ...(ask.evidence ?? []), ...payloads.flatMap((p) => [p.title, p.detail, p.agentNotice?.humanRequest?.reason, p.agentNotice?.humanRequest?.context, p.agentNotice?.turnWait?.tail])]
    .filter((s): s is string => typeof s === 'string' && !!s).join('. \n').replace(NOT_NEEDED, ' ')
  const subject = founderOnlyAsk(text) ?? founderTopic(text) ?? (REVIEW.test(text) ? 'review' : null)
  if (subject) return `it is yours: ${subject}`
  if (ask.kind === 'lane' || ask.kind === 'obligation') return null
  const cut = payloads.map(incomplete).find(Boolean)
  if (cut) return `it is yours: ${cut}`
  const leadHeld = notices.some((n) => n.questionCoordinator?.stage === 'handed-to-human' && n.questionCoordinator.handedBy === 'workspace')
  return leadHeld ? null : 'it was asked of you, not of its lead'
}
