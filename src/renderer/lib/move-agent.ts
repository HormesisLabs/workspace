import type { AccountSwitchResult, LowQuotaRefusal, MoveAllResult, MoveWhenIdleResult } from '../../shared/accounts'
import { lowCreditTitle } from '../../shared/refill-text'
import { confirmDialog } from './confirm'

/**
 * Move a Claude agent to another account, from any human surface (a pane's
 * menu, an account's agent list). An unsent draft is the one refusal the human
 * may override: they are told what is lost and choose. A BUSY agent (working,
 * blocked, starting, or at its prompt with monitors running) gets the other
 * option: queue the move for its next idle boundary (move-when-idle). Success
 * is announced by main (toast with the prompt-cache notice); a refusal becomes
 * a local toast.
 */
export async function moveAgentWithConfirm(paneId: string, accountId: string, label: string): Promise<boolean> {
  let confirmLowQuota: number | undefined
  const move = (discardDraft: boolean) =>
    window.workspace.accounts.moveAgent(paneId, accountId, discardDraft || confirmLowQuota !== undefined ? { ...(discardDraft ? { discardDraft: true } : {}), ...(confirmLowQuota !== undefined ? { confirmLowQuota } : {}) } : undefined)
      .catch((err: unknown): AccountSwitchResult => ({ ok: false, code: 'failed', error: String(err) }))
  let result = await move(false)
  // The target is nearly out of its week: the human sees the number and says so, or not (158 incident).
  if (!result.ok && result.lowQuota) {
    const ok = await confirmLowQuotaDialog(label, result.lowQuota, result.error)
    if (!ok) return false
    confirmLowQuota = result.lowQuota.percentLeft
    result = await move(false)
  }
  if (!result.ok && result.draft) {
    const discard = await confirmDialog({
      title: `Move to ${label}?`,
      message: 'This pane has a message you typed but did not send. Moving restarts the agent on the other account, and the unsent text is discarded. The conversation itself is kept.',
      confirmLabel: 'Move anyway (draft discarded)',
      cancelLabel: 'Keep draft',
      tone: 'danger',
    })
    if (!discard) return false
    result = await move(true)
  }
  if (!result.ok && result.busy) {
    const queue = await confirmDialog({
      title: `Move to ${label} when idle?`,
      message: `${result.error.replace(/^not moved: /, '')}\n\nWorkspace can queue the move and run it the next time the agent is at its prompt with nothing unsent and no subagent running. Its background monitors stop with the restart; it is told to re-arm them. The queued move gives up after 6 hours.`,
      confirmLabel: 'Move when idle',
      cancelLabel: 'Not now',
    })
    if (!queue) return false
    return moveAgentWhenIdle(paneId, accountId, label, confirmLowQuota)
  }
  if (!result.ok) {
    localToast('warn', `Not moved to ${label}`, result.error)
    return false
  }
  return true
}

/** Queue a move for the agent's next idle boundary (the menu's "when idle"
 *  items and the busy-refusal offer). Runs at once when the agent is idle. */
export async function moveAgentWhenIdle(paneId: string, accountId: string, label: string, confirmLowQuota?: number): Promise<boolean> {
  let result = await window.workspace.accounts.moveAgentWhenIdle(paneId, accountId, { confirmLowQuota })
    .catch((err: unknown): MoveWhenIdleResult => ({ ok: false, error: String(err) }))
  if (!result.ok && result.lowQuota) {
    const ok = await confirmLowQuotaDialog(label, result.lowQuota, result.error)
    if (!ok) return false
    result = await window.workspace.accounts.moveAgentWhenIdle(paneId, accountId, { confirmLowQuota: result.lowQuota.percentLeft })
      .catch((err: unknown): MoveWhenIdleResult => ({ ok: false, error: String(err) }))
  }
  if (!result.ok) {
    localToast('warn', `Not queued for ${label}`, result.error)
    return false
  }
  if (result.queued) localToast('info', `Will move to ${label} when idle`, result.notice)
  return true
}

/** The chip's Cancel. `too-late` (the move is already running) is said, not swallowed. */
export async function cancelPendingMoveWithToast(paneId: string): Promise<boolean> {
  const r = await window.workspace.accounts.cancelPendingMove(paneId).catch((err: unknown) => ({ ok: false as const, state: 'none' as const, error: String(err) }))
  if (!r.ok) localToast('warn', r.state === 'too-late' ? 'Too late to cancel: the move is running' : 'Nothing to cancel', r.error)
  return r.ok
}

/** The explicit OK for a target with < 10 % of its week left: the number is in the button. */
async function confirmLowQuotaDialog(label: string, q: LowQuotaRefusal, error: string): Promise<boolean> {
  return confirmDialog({
    title: lowCreditTitle(label, q.percentLeft, q.resetsAt),
    message: `${error.replace(/^not (moved|queued): /, '')}\n\nAgents moved there will stall until the week resets. Move anyway?`,
    confirmLabel: `Move anyway · ${q.percentLeft} % left`,
    cancelLabel: 'Keep it where it is',
    tone: 'danger',
  })
}

/**
 * "Move all agents to…" (606): ONE question for the whole batch. A target under the < 10 % line asks
 * "Move all anyway · N % left" (asleep agents skip the gate, so only live ones count); any other target
 * asks the plain question. On OK every member is sent with the number the human saw. Cancel moves none.
 * Returns the batch result, or null when the human said no.
 */
export async function moveAllWithConfirm(fromId: string, to: { id: string; label: string }, count: number): Promise<MoveAllResult | null> {
  const api = window.workspace.accounts
  const fail = (err: unknown): MoveAllResult => ({ ok: false, error: String(err), queued: 0, moved: 0, failed: [] })
  const check = await api.moveAllWhenIdle(fromId, to.id, { check: true }).catch(fail)
  if (!check.ok) return check
  let confirmLowQuota: number | undefined
  if (check.lowQuota) {
    if (!(await confirmMoveAllLowCredit(to.label, check.lowQuota, check.members ?? count))) return null
    confirmLowQuota = check.lowQuota.percentLeft
  } else {
    const ok = await confirmDialog({
      title: `Move all agents to ${to.label}?`,
      message: `${count} agent${count === 1 ? '' : 's'} move at their next idle moment; working ones finish first.`,
      confirmLabel: 'Move all',
      cancelLabel: 'Keep them where they are',
    })
    if (!ok) return null
  }
  let r = await api.moveAllWhenIdle(fromId, to.id, confirmLowQuota !== undefined ? { confirmLowQuota } : undefined).catch(fail)
  // The reading moved between the question and the click (or crossed the line): ask again with the new number.
  if (!r.ok && r.lowQuota && r.lowQuota.percentLeft > 0) {
    if (!(await confirmMoveAllLowCredit(to.label, r.lowQuota, r.members ?? count))) return null
    r = await api.moveAllWhenIdle(fromId, to.id, { confirmLowQuota: r.lowQuota.percentLeft }).catch(fail)
  }
  return r
}

async function confirmMoveAllLowCredit(label: string, q: NonNullable<MoveAllResult['lowQuota']>, members: number): Promise<boolean> {
  const asleep = members - q.gated
  return confirmDialog({
    title: lowCreditTitle(label, q.percentLeft, q.resetsAt),
    message: `${q.gated} agent${q.gated === 1 ? '' : 's'} moved there will stall until it refills; working ones move when their turn finishes.${asleep > 0 ? ` ${asleep} asleep agent${asleep === 1 ? '' : 's'} move${asleep === 1 ? 's' : ''} too and use${asleep === 1 ? 's' : ''} nothing until woken.` : ''}`,
    confirmLabel: `Move all anyway · ${q.percentLeft} % left`,
    cancelLabel: 'Keep them where they are',
    tone: 'danger',
  })
}

function localToast(severity: 'info' | 'warn', title: string, detail: string): void {
  window.dispatchEvent(new CustomEvent('workspace-local-toast', {
    detail: { id: `move-account-${Date.now()}`, severity, title, detail, ttlMs: 8000 },
  }))
}
