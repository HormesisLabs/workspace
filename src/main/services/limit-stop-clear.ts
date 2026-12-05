/** Lead cleanup is evidence checked; an unreadable transcript is not recovery. */
export interface LimitClearDeps {
  isLead(callerSessionId: string): boolean
  pane(paneId: string): { sessionId: string; accountMovedAt?: number; archived?: boolean } | null
  read(paneId: string): Promise<{ found: boolean; stopAt?: number }>
  clear(paneId: string): void
}
export async function clearStaleLimitNotice(paneId: unknown, caller: string | null, deps: LimitClearDeps): Promise<{ ok: boolean; status: number; error?: string }> {
  if (!caller || !deps.isLead(caller)) return { ok: false, status: 403, error: 'Only a recorded lead can clear stale limit notices' }
  if (typeof paneId !== 'string' || !paneId) return { ok: false, status: 400, error: 'paneId is required' }
  const before = deps.pane(paneId)
  if (before && !before.archived) {
    const result = await deps.read(paneId)
    const after = deps.pane(paneId)
    if (!after || after.sessionId !== before.sessionId || after.accountMovedAt !== before.accountMovedAt) return { ok: false, status: 409, error: 'The pane changed during the check; retry' }
    if (!after.archived) {
      if (!result.found) return { ok: false, status: 409, error: 'The transcript could not be checked; no notice was cleared' }
      if (result.stopAt !== undefined && result.stopAt > (after.accountMovedAt ?? 0)) return { ok: false, status: 409, error: 'The agent is still stopped at its usage limit' }
    }
  }
  deps.clear(paneId)
  return { ok: true, status: 200 }
}
