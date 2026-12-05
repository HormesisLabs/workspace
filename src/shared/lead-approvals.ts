/**
 * 296: a worker's permission prompt waiting on its lead, as the lead's card shows it. Main fills it from the open
 * approval episodes in the lead stage (permission-approvals.ts `forLead`); it rides on the lead's agent-pane row.
 */
export interface LeadPendingApproval {
  id: string
  /** The worker that is stopped on the prompt. */
  worker: string
  /** The exact command (cut to COMMAND_MAX here; the lead's message and the pane have it whole). */
  command: string
  /** When it leaves the lead for the founder (epoch ms). */
  decideBy: number
}

export const LEAD_APPROVAL_COMMAND_MAX = 200

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

/** The rows for one lead, soonest deadline first. */
export function leadPendingApprovals(eps: readonly { id: string; pane: { name: string }; action: string; stageDeadlineAt: number }[]): LeadPendingApproval[] {
  return eps
    .map((e) => ({ id: e.id, worker: e.pane.name, command: e.action.length > LEAD_APPROVAL_COMMAND_MAX ? `${e.action.slice(0, LEAD_APPROVAL_COMMAND_MAX)}…` : e.action, decideBy: e.stageDeadlineAt }))
    .sort((a, b) => a.decideBy - b.decideBy)
}

/** The chip: a count on the card, and who / what / until when in its tooltip and label. */
export function leadApprovalChip(list: readonly LeadPendingApproval[]): { count: number; text: string; label: string } | null {
  if (!list.length) return null
  const lines = list.map((a) => `${a.worker} waits for your approval to run: ${a.command} — goes to the founder at ${clock(a.decideBy)}`)
  return { count: list.length, text: String(list.length), label: `${list.length === 1 ? '1 approval waits' : `${list.length} approvals wait`} for this lead.\n${lines.join('\n')}` }
}
