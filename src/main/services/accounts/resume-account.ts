/**
 * 652 item 1: which account a resumed Claude conversation runs on (pure; `resume-account-host.ts` reads the facts).
 * BirdBite, 18 Nov: `openClaudePane({ resumeSessionId, account })` woke the pane on its pinned account at its weekly
 * limit and ignored `account`, because the canonical resume (`tab-store resumeCanonicalProvider`) only relaunches the
 * pane as it was pinned.
 *
 * - A named account other than the pane's: move the pane there first (the account move's own rule: no card only for
 *   the caller's own agent and > 10 % left, `own-move.ts`), then resume.
 * - No account named, the pinned account at its limit and another with room: the same move to the account with the
 *   most fresh room, said in the reply. Not the caller's own agent: resume as before and name the better account.
 * - No pane holds the conversation: a new pane starts on the named account (or, holder at its limit, the one with the
 *   most room), with the conversation copied there first; Claude's `--resume` only looks under its own account.
 */
export interface ResumeAccountFacts {
  /** The pane that holds the conversation (asleep, archived or live), or null when a new pane will be opened. */
  pane: { accountId: string } | null
  /** The account whose folder holds the conversation now (no pane), or null when no account has it. */
  holderId: string | null
  /** `account` as asked: null when not given; 'unknown' when it names no account. */
  named: { id: string; label: string } | 'unknown' | null
  /** The pane's (or holder's) account is at its limit: why, in words. */
  currentBlocked: string | null
  /** The signed-in account with the most fresh room above 10 %, other than the current one. */
  best: { id: string; label: string; weekLeft: number } | null
  sameAccount(a: string, b: string): boolean
}

export type ResumeAccountPlan =
  | { kind: 'as-is' }
  | { kind: 'refuse'; error: string }
  /** Move the existing pane, then resume. `chosen`: the caller named it, or Workspace chose it for its room. */
  | { kind: 'move'; to: string; chosen: 'named' | 'headroom'; why?: string }
  /** Open the new pane on `to`, the conversation copied there from `from` first. */
  | { kind: 'open-on'; to: string; from: string | null; chosen: 'named' | 'headroom'; why?: string }

export function resumeAccountPlan(f: ResumeAccountFacts): ResumeAccountPlan {
  if (f.named === 'unknown') return { kind: 'refuse', error: 'unknown account (see workspace.accounts.list)' }
  const current = f.pane?.accountId ?? f.holderId
  const differs = (to: string) => !current || (to !== current && !f.sameAccount(current, to))
  if (f.named) {
    if (!differs(f.named.id)) return { kind: 'as-is' }
    return f.pane ? { kind: 'move', to: f.named.id, chosen: 'named' } : { kind: 'open-on', to: f.named.id, from: f.holderId, chosen: 'named' }
  }
  if (!current || !f.currentBlocked || !f.best || !differs(f.best.id)) return { kind: 'as-is' }
  const why = `its account ${f.currentBlocked}; ${f.best.label} has ${Math.round(f.best.weekLeft)} % of its week left`
  return f.pane ? { kind: 'move', to: f.best.id, chosen: 'headroom', why } : { kind: 'open-on', to: f.best.id, from: f.holderId, chosen: 'headroom', why }
}
