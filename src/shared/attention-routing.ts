import { finalMessageAsksQuestion, questionSummary } from './agent-question'

/**
 * Attention routing, standalone slice (tmp/next158/attention-policy/BRIEF.md,
 * the 06:40 and 07:50 incidents): WHO an agent's ask reaches. The founder's
 * rule, verbatim: "the founder gets only native permission prompts, judge
 * cards, escalations and his own leads' explicit questions". A worker's
 * question goes to its project's lead; a lead's question reaches the founder
 * unless the founder is already in that conversation; everything else is on
 * the board (Needs you rows), never a native notification.
 *
 * Pure. The full router (channels now / next-sitting / digest / board / mute,
 * rules written from the item, learning) comes with attention-policy s1; this
 * slice fixes the two things that woke the founder today and records `why`
 * on every notification so the s1 route menu has something to show.
 */

export type AttentionClass = 'question' | 'escalation' | 'permission' | 'judge' | 'failure' | 'routine'
export type AttentionTarget = 'founder' | 'lead' | 'board'

export interface AttentionAsker {
  paneId: string | null
  name: string
  role: 'lead' | 'worker' | 'unknown'
  projectId: string | null
}

export interface AttentionLead {
  paneId: string
  sessionId: string
  name: string
}

export interface AttentionMute {
  class: AttentionClass
  /** Narrow to a project, a pane, or both; absent = every source of that class. */
  projectId?: string | null
  paneId?: string | null
  /** Epoch ms; expired mutes are ignored (and pruned on write). */
  until: number
  /** Who wrote it, for "why did this reach me". */
  note?: string
}

export interface AttentionAsk {
  class: AttentionClass
  asker: AttentionAsker
  /** The project's lead(s) other than the asker, most recently active first. */
  leads: AttentionLead[]
  /** The human typed into the asker's pane within the recent window: they are in that conversation. */
  humanInConversation: boolean
  mutes?: AttentionMute[]
  now: number
}

export interface AttentionRoute {
  to: AttentionTarget
  lead?: AttentionLead
  /** Machine-readable rule id, stable for the audit log and the s1 rule table. */
  rule: string
  /** One sentence for the notification: "why did this reach you". */
  why: string
}

/** How long after the human's last keystroke in a pane its lead's question counts as "you are already there". */
export const IN_CONVERSATION_MS = 10 * 60_000

export function activeMute(ask: Pick<AttentionAsk, 'class' | 'asker' | 'mutes' | 'now'>): AttentionMute | null {
  for (const m of ask.mutes ?? []) {
    if (m.until <= ask.now || m.class !== ask.class) continue
    if (m.paneId && m.paneId !== ask.asker.paneId) continue
    if (m.projectId && m.projectId !== ask.asker.projectId) continue
    return m
  }
  return null
}

export function routeAttention(ask: AttentionAsk): AttentionRoute {
  const who = ask.asker.name || 'an agent'
  // Native permission prompts and judge cards are the human's by definition: leads cannot answer them.
  // (193: a Claude prompt a lead can answer never gets here — permission-approvals.ts holds it back first.)
  if (ask.class === 'permission') return { to: 'founder', rule: 'permission', why: 'a native permission prompt: only you can answer it' }
  if (ask.class === 'judge') return { to: 'founder', rule: 'judge', why: 'a judge card: a decision only you make' }
  if (ask.class === 'failure' || ask.class === 'routine') return { to: 'board', rule: ask.class, why: `${ask.class === 'failure' ? 'a failure' : 'a routine notice'} from ${who}: on the board, not an interruption` }
  // An explicit escalation (workspace.tasks.escalate) is human-bound whoever raised it: the agent said so.
  if (ask.class === 'escalation') return { to: 'founder', rule: ask.asker.role === 'lead' ? 'lead-escalation' : 'escalation', why: `${who} escalated to you explicitly${ask.asker.role !== 'lead' && ask.leads[0] ? ` (its lead is ${ask.leads[0].name}: use Send to route it there)` : ''}` }
  const mute = activeMute(ask)
  if (mute) return { to: 'board', rule: 'mute', why: `you muted ${mute.class}s${mute.paneId ? ` from ${who}` : mute.projectId ? ' from this project' : ''} until ${new Date(mute.until).toTimeString().slice(0, 5)}` }
  const lead = ask.leads[0]
  if (ask.asker.role === 'lead') {
    if (ask.humanInConversation) return { to: 'board', rule: 'lead-in-conversation', why: `${who} is your lead and you were just typing in that pane: the answer is on your screen, no notification` }
    return { to: 'founder', rule: 'lead-question', why: `${who} is your lead and asked you a question` }
  }
  if (lead) return { to: 'lead', lead, rule: 'worker-question-to-lead', why: `${who} is not a lead: its question goes to ${lead.name}, its lead, who escalates to you only if needed` }
  return { to: 'board', rule: 'worker-question-no-lead', why: `${who} is not a lead and its project has no lead pane: its question waits on the board` }
}

/**
 * Is this Stop-hook turn a QUESTION FOR A HUMAN? The text rule (`agent-question.ts`)
 * plus the incident rules: the agent must be idle after the turn (a Stop is),
 * no tool call may follow (a Stop with a final assistant message has none), and
 * a turn that merely ends on a status line, a plan or "next I will…" is not one.
 * The synthetic fixture exercises 60 question-ending turns.
 */
export function classifyTurnQuestion(message: string | undefined | null): { question: boolean; reason: string; summary: string } {
  if (!finalMessageAsksQuestion(message)) return { question: false, reason: 'the turn does not end on a question', summary: '' }
  const summary = questionSummary(message)
  // "Next I will…?" / "Now running…?" / a progress ratio before the mark: the agent is narrating, not asking.
  if (/^(next|now|then|running|resuming|continuing|progress|status)\b[^?]*\?$/i.test(summary) && !/\byou\b|\byour\b|\bshall\b|\bshould\b|\bwant\b|\bok\b|\bokay\b/i.test(summary)) return { question: false, reason: 'a progress line that happens to end with a question mark', summary }
  return { question: true, reason: 'the last thing the agent wrote is a question and its turn ended there', summary }
}

/** The one line a lead receives when a worker's ask is routed to it (draft-safe inbox, ≤ 80 tokens). */
export function leadRelayLine(ask: { askerName: string; className: AttentionClass; summary: string; paneId: string | null }): string {
  const head = `[attention] ${ask.askerName} ${ask.className === 'escalation' ? 'escalated' : 'asks'}: ${ask.summary || '(see its pane)'}`
  const tail = ` — answer in its pane${ask.paneId ? ` (${ask.paneId.slice(0, 8)})` : ''}; escalate to the founder only if you cannot decide.`
  const max = 240
  return head.length + tail.length <= max ? head + tail : `${head.slice(0, max - tail.length - 1)}…${tail}`
}
