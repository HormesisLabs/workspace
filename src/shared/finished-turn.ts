/**
 * 429: a delegated worker's finished turn reaches the agent that handed it the work, once.
 *
 * Before: a turn that ended on a completion line (`DELIVERED`, `DONE`, `NOT DELIVERED`, `VERDICT`) closed its hand-off in
 * the ledger and told nobody; the sender found out by reading. On 13 Oct work sat twice for a long time that way.
 *
 * The trigger is the ledger close itself (`shared/delegation-close.ts`): a receipt closes once, so the line is sent
 * once, and a turn that ends mid-task has no completion line and closes nothing. This file is the pure part: which
 * closes become a line, for whom, and what the line says. Sending it (coalesced, hook-delivered, quiet) is
 * `lanes/lead-events.ts` `LeadBus.note`.
 */
import type { AgentInteraction, InteractionClose } from './agent-interactions'
import { textAllowed } from './text-allowed'

export interface FinishedLine {
  /** The pane that handed the work over: the only one that is told. */
  leadPaneId: string
  /** One line per sender and task (a task's several receipts close together). */
  key: string
  text: string
  /** 667c r2: the close recorded a failed outcome (NOT DELIVERED, a failed verdict). Kept apart from the text, which may
   *  be withheld: a failed hand-off is its sender's to act on whatever the line shows. */
  failed?: true
}

/** An open registered lane, as far as this rule needs it: its events already tell the lead what its cast does. */
export interface FinishedLaneCast { leadPaneId: string | null; ownerPaneId: string; reviewerPaneId: string }

/** Where the ledger cuts what it keeps as evidence: a turn's completion line at 200 characters (`delegation-close.ts`,
 *  `answer-line.ts`), a toast's title at 160. Evidence that long may be the START of a longer text. */
export const EVIDENCE_CUT = { turn: 200, toast: 160 } as const
export const FINISHED_LINE_MAX = EVIDENCE_CUT.turn
const NAME_MAX = 60

/** The words the close recorded: `turn: DELIVERED: …` / `toast: …`. A close made by a MESSAGE to the sender is not
 *  repeated to it. `whole` is false when the evidence reaches the ledger's cut: then only its start is known, and the
 *  allow test cannot judge a text by its start (r2, the agent: a 64-character hash cut at the boundary left a short prefix
 *  that passed). Nothing is shown from it. */
function closingWords(closed: InteractionClose): { words: string; whole: boolean } | undefined {
  const m = /^(turn|toast): (.*)$/s.exec(closed.evidence ?? '')
  return m ? { words: m[2].replace(/\s+/g, ' ').trim(), whole: m[2].length < EVIDENCE_CUT[m[1] as keyof typeof EVIDENCE_CUT] } : undefined
}

/**
 * The lines for a batch of closes that were just written.
 *  - only a close by the assignee's own words at a turn end or in its own toast (`by: 'delivered'`): Mark done, a pane
 *    being archived and a replacing brief are the sender's doing or finish nothing;
 *  - only when the receipt names a sender pane that is not the worker itself;
 *  - not when an open registered lane of that sender has the worker as owner or reviewer: `lanes.deliver` /
 *    `lanes.review` tell the lead that fact;
 *  - the completion line is shown only if it passes the 417 allow test (`textAllowed`: no path, no credential value,
 *    no URL with a query, no long unbroken run), whole or not at all, and never when the ledger may have cut it;
 *  - the worker's name is judged WHOLE by the same test, and only then shortened.
 */
export function finishedLines(input: {
  closed: ReadonlyArray<{ receipt: AgentInteraction; closed: InteractionClose }>
  /** The worker's name as Workspace shows it now, when its pane is live. */
  nameOf?: (worker: AgentInteraction['target']) => string | undefined
  lanes?: ReadonlyArray<FinishedLaneCast>
}): FinishedLine[] {
  const out = new Map<string, FinishedLine>()
  for (const { receipt, closed } of input.closed) {
    if (closed.by !== 'delivered') continue
    const said = closingWords(closed)
    if (said === undefined) continue
    const lead = receipt.source.paneId, worker = receipt.target.paneId
    if (!lead || lead === worker) continue
    if (worker && input.lanes?.some(l => l.leadPaneId === lead && (l.ownerPaneId === worker || l.reviewerPaneId === worker))) continue
    const key = `${lead}|${receipt.taskId ?? receipt.id}`
    if (out.has(key)) continue
    const named = (input.nameOf?.(receipt.target) ?? receipt.target.title ?? '').replace(/\s+/g, ' ').trim()
    const name = textAllowed(named) ? named.slice(0, NAME_MAX) : 'an agent'
    const task = receipt.taskId ? ` (${receipt.taskId})` : ''
    out.set(key, { leadPaneId: lead, key, text: `[finished] ${name}${task}${said.whole && textAllowed(said.words) ? `: ${said.words}` : ''}`, ...(closed.failed ? { failed: true as const } : {}) })
  }
  return [...out.values()]
}
