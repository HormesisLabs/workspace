import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { canonicalCandidate, type ResumeIntent } from '../canonical-resume'
import { assertPrimaryForGlobalWrite } from '../instance'
import { restoreSessionInRootSync } from '../transcript-archive/core'
import { claudeFolderMayBeInScope } from '../history-scope'
import { accountStore } from './profiles'
import { signInProblem } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { headroomFor } from './account-facts'
import { sameAccountLive } from './account-groups-host'
import { liveAccountBlockers } from './routing-host'
import { copyConversation } from './switch'
import { ownMoveVerdictFor, provenCaller, requestAgentMove } from './move-when-idle-host'
import { resumeAccountPlan, type ResumeAccountPlan } from './resume-account'

const logger = getLogger('accounts')

/** A blocker that means the account cannot take the resumed turn now ("at its limit"). */
const AT_LIMIT = new Set(['limit-stop', 'zero-week', 'zero-five-hour', 'low-week', 'signed-out'])

/** What the reply carries about the account (`account` on the openClaudePane result). */
export interface ResumeAccountNote { id: string; label: string; chosen: 'named' | 'headroom' | 'pinned'; from?: string; why?: string; note?: string }

export type ResumeAccountOutcome =
  | { stop: { status: number; body: Record<string, unknown> } }
  /** Go on with the resume. `account`: open a NEW pane on this account (the conversation is already there). */
  | { stop?: undefined; account?: string; note?: ResumeAccountNote }

/**
 * 652 item 1: before the canonical resume (api-server `/api/panes`), put the conversation on the account it should run
 * on. Runs only for a Claude resume intent; the route's synchronous selection-to-spawn section starts after it.
 */
export async function prepareResumeAccount(input: { intent: ResumeIntent; account?: unknown; callerPaneId: string | null; token?: string }): Promise<ResumeAccountOutcome> {
  if (input.intent.provider !== 'claude') return {}
  const store = accountStore()
  const sessionId = input.intent.root
  const canonical = canonicalCandidate(tabStore.providerRootCandidates(input.intent))
  const leaf = canonical ? tabStore.findPaneById(canonical.paneId)?.leaf : undefined
  const pane = canonical && leaf ? { paneId: canonical.paneId, accountId: leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID } : null
  const holder = pane ? null : store.profileForClaudeSession(sessionId)
  const named = input.account === undefined || input.account === null || input.account === '' ? null
    : (typeof input.account === 'string' && store.resolve(input.account)) || 'unknown'
  const current = pane?.accountId ?? holder?.id ?? null
  const blockers = current ? liveAccountBlockers() : new Map<string, { code: string; words: string }>()
  const blocked = current ? blockers.get(current) : undefined
  const plan = resumeAccountPlan({
    pane, holderId: holder?.id ?? null,
    named: named === 'unknown' || named === null ? named : { id: named.id, label: named.label },
    currentBlocked: blocked && AT_LIMIT.has(blocked.code) ? blocked.words : null,
    best: current ? bestWithRoom(current, blockers) : null,
    sameAccount: (a, b) => sameAccountLive(a, b),
  })
  return execute(plan, { sessionId, pane, current, caller: provenCaller(input.callerPaneId, input.token) })
}

async function execute(plan: ResumeAccountPlan, ctx: { sessionId: string; pane: { paneId: string; accountId: string } | null; current: string | null; caller: ReturnType<typeof provenCaller> }): Promise<ResumeAccountOutcome> {
  const store = accountStore()
  const label = (id: string) => store.get(id)?.label ?? id
  if (plan.kind === 'as-is') return {}
  if (plan.kind === 'refuse') return { stop: { status: 400, body: { error: `account: ${plan.error}` } } }
  if (plan.kind === 'open-on') {
    // No pane holds it: a new pane starts on `to`, so the conversation must be there first.
    if (plan.from) {
      const copied = copyInto(ctx.sessionId, plan.from, plan.to)
      if (!copied.ok) return { stop: { status: 409, body: { error: `could not copy the conversation to "${label(plan.to)}": ${copied.error}` } } }
    }
    logger.info(`resume ${ctx.sessionId}: new pane on ${plan.to} (${plan.chosen}${plan.why ? `: ${plan.why}` : ''}), conversation copied from ${plan.from ?? 'nowhere'}`)
    return { account: plan.to, note: { id: plan.to, label: label(plan.to), chosen: plan.chosen, ...(ctx.current ? { from: label(ctx.current) } : {}), ...(plan.why ? { why: plan.why } : {}) } }
  }
  // An existing pane: an account move of that agent, by the move's own rule.
  const pane = ctx.pane!
  if (plan.chosen === 'headroom') {
    // Workspace's own pick: only for the caller's own agent; anyone else's resumes as before, told where the room is.
    const own = await ownMoveVerdictFor(ctx.caller, pane.paneId, plan.to)
    if (!own.ok) return { note: { id: pane.accountId, label: label(pane.accountId), chosen: 'pinned', note: `${plan.why}. Not moved: ${own.why === 'not-owner' || own.why === 'self' ? 'not your own agent' : own.why}; workspace.agents.switchAccount asks the founder.` } }
    // The same move as switchAccount (it checks ownership again and names the lead on the agent).
    const moved = await requestAgentMove({ paneId: pane.paneId, account: plan.to, caller: ctx.caller })
    if (!moved.ok) return { stop: { status: 409, body: { error: `not resumed: the move to "${label(plan.to)}" was refused: ${moved.error}`, ...('busy' in moved && moved.busy ? { busy: true } : {}) } } }
    if ('queued' in moved && moved.queued) return { stop: { status: 202, body: { ok: true, resumed: false, paneId: pane.paneId, pending: moved.pending, notice: moved.notice } } }
    return { note: { id: plan.to, label: label(plan.to), chosen: 'headroom', from: label(pane.accountId), why: plan.why } }
  }
  const r = await requestAgentMove({ paneId: pane.paneId, account: plan.to, caller: ctx.caller })
  if (r.ok && 'queued' in r && r.queued) {
    // The founder's card: nothing wakes on the old account meanwhile; resume again once the move ran.
    return { stop: { status: 202, body: { ok: true, resumed: false, paneId: pane.paneId, pending: r.pending, notice: `${r.notice} The pane stays asleep until then; resume it again after the move.` } } }
  }
  if (!r.ok) return { stop: { status: 409, body: { error: `not resumed on "${label(plan.to)}": ${r.error}`, ...('busy' in r && r.busy ? { busy: true } : {}) } } }
  return { note: { id: plan.to, label: label(plan.to), chosen: 'named', from: label(pane.accountId) } }
}

/** The signed-in account with the most fresh room above 10 % (week), no live blocker, not `current`'s login. */
function bestWithRoom(current: string, blockers: Map<string, { code: string }>): { id: string; label: string; weekLeft: number } | null {
  let best: { id: string; label: string; weekLeft: number } | null = null
  for (const p of accountStore().snapshot().profiles) {
    if (p.id === current || sameAccountLive(current, p.id) || signInProblem(p) || loginExpiredProblem(p) || blockers.has(p.id)) continue
    const h = headroomFor(p.id)
    if (h.stale || h.weekLeftPercent === null || h.weekLeftPercent <= 10) continue
    if (!best || h.weekLeftPercent > best.weekLeft) best = { id: p.id, label: p.label, weekLeft: h.weekLeftPercent }
  }
  return best
}

/** Copy the conversation (and its subagents) from `fromId`'s folder into `toId`'s, keeping its project folder. */
function copyInto(sessionId: string, fromId: string, toId: string): { ok: true } | { ok: false; error: string } {
  const store = accountStore()
  const from = store.get(fromId), to = store.get(toId)
  if (!from || !to) return { ok: false, error: 'unknown account' }
  const root = join(store.claudeDirFor(from), 'projects')
  try {
    // F4c (652 r2, Codex): a secondary instance (a demo) never touches a conversation outside its own projects, not even
    // to restore an archived copy: only in-scope folders are looked at, and only the one holding it is restored.
    const inScope = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && claudeFolderMayBeInScope(e.name)).map((e) => e.name) : []
    const folder = inScope.find((f) => existsSync(join(root, f, `${sessionId}.jsonl`)) || existsSync(join(root, f, `${sessionId}.jsonl.gz`)))
    if (!folder) return { ok: false, error: `no ${sessionId}.jsonl in this instance's projects under "${from.label}"` }
    restoreSessionInRootSync(root, sessionId, [folder])
    if (!existsSync(join(root, folder, `${sessionId}.jsonl`))) return { ok: false, error: `${sessionId}.jsonl could not be restored under "${from.label}"` }
    assertPrimaryForGlobalWrite('Copy a resumed conversation to the account it resumes on')
    copyConversation(join(root, folder, `${sessionId}.jsonl`), sessionId, store.claudeDirFor(to), undefined, 'adopt')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
