import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { roles } from '../agent-roles'
import { agentLivenessHost } from '../agent-liveness-wiring'
import { liveAccountBlockers } from '../accounts/routing-host'
import { accountStore } from '../accounts/profiles'
import { checkSpawnAdmission } from '../accounts/spawn-admission'
import { loginExpiredProblem } from '../accounts/login-health'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { codexUsage } from '../codex-usage'
import { getPerformancePrefsSync } from '../settings'
import { reviewerPaneStatus, reviewerRoleOf, type ReviewerCandidate } from './standing-reviewer'
import type { LaneRecord } from './schema'

// Only covers the async lookup-to-assignment interval; durable occupancy is the lane cast.
const reservations = new Map<string, { lane: string; until: number; starting?: boolean }>()

/** 648: one reviewer pane's live facts, through the pure rule (`standing-reviewer.ts` `reviewerPaneStatus`). */
function paneStatus(paneId: string, startingReserved: boolean, snapshot?: ReturnType<typeof ptyManager.getMoveSnapshot>): { blocked?: string; waiting?: string } {
  const found = tabStore.findPaneById(paneId)
  if (!found) return { blocked: 'reviewer pane is gone' }
  const leaf = found.leaf, sessionId = leaf.sessionId
  const state = snapshot !== undefined ? snapshot : sessionId ? ptyManager.getMoveSnapshot(sessionId) : null
  return reviewerPaneStatus({
    archived: !!leaf.archived,
    stoppedWhenParked: !!leaf.archived && tabStore.stoppedWhenParked(paneId),
    snapshot: state,
    dialog: !!sessionId && !!ptyManager.agentDialog(sessionId),
    budgetHeld: !!sessionId && !!ptyManager.budgetHold(sessionId),
    heavyHeld: !!sessionId && !!ptyManager.heavyHold(sessionId),
    provenLive: !!sessionId && agentLivenessHost().livenessOf(sessionId)?.liveness === 'live',
    startingReserved,
  })
}

/**
 * 648: is this reviewer on its way to the brief that waits for it (asleep and being woken, queued for a live slot,
 * starting, finishing a turn)? The lane service asks when a reviewer's start budget runs out, and on every tick after:
 * a reviewer on its way is waited for; one that is ready, blocked or gone is not (null). Sync: pane facts only.
 */
export function reviewerWaitOf(paneId: string): string | null {
  return paneStatus(paneId, false).waiting ?? null
}
export function reviewerStarted(paneId: string): void {
  const r = reservations.get(paneId)
  if (r) r.starting = false
}
export async function reviewerCapacity(lane: LaneRecord, lanes: () => LaneRecord[]) {
  const usage = await codexUsage.read()
  const home = usage.homes.find(h => h.agentsHere)
  const reading = home?.reading
  const exhausted = reading?.ok ? reading.windows.find(w => !w.expired && w.usedPercent >= 100) : undefined
  const quotaStop = agentLivenessHost().providerStatuses().find(s => s.provider === 'codex' && s.retryAt && s.retryAt > Date.now())
  const codexBlock = quotaStop ? `${quotaStop.reason}; resets ${quotaStop.retryAt}` : exhausted ? `Codex quota exhausted; resets ${exhausted.resetsAt ?? 'unknown'}`
    : undefined
  // 726: the account blockers are per ACCOUNT, so a folder whose sign-in ran out while its sibling works was picked
  // (twice on 30 Nov: the agent, then the agent, each stopped at "Please run /login"). The folder must also pass the spawn
  // admission `ptyManager.create` applies (`spawn-admission.ts`), which refuses an expired folder or one at Claude's
  // sign-in screen: the pick is a folder the spawn accepts.
  const claudeProfile = () => {
    const blockers = liveAccountBlockers()
    return accountStore().snapshot().profiles.find(p => !blockers.has(p.id) && !checkSpawnAdmission(p.id))?.id
  }
  /** 726: a reviewer already on a folder whose sign-in is known expired would stop at "Please run /login". */
  const folderBlock = (id: string): string | undefined => {
    const profile = accountStore().get?.(id)
    return profile ? loginExpiredProblem(profile) ?? undefined : undefined
  }
  const canSpawn = (kind: 'codex' | 'claude') =>
    (getPerformancePrefsSync().liveAgentBudget === 0 || ptyManager.getSuspensionCounts().liveAgents + ptyManager.budgetQueueLength() < getPerformancePrefsSync().liveAgentBudget) &&
    (kind === 'codex' ? !codexBlock && reading?.ok === true && !reading.stale : !!claudeProfile())
  const candidates = (): ReviewerCandidate[] => {
    const ids = new Set(roles().list().filter(r => r.projectId === lane.project && r.role.startsWith(reviewerRoleOf(lane.project))).map(r => r.paneId).filter((id): id is string => !!id))
    for (const pane of tabStore.listActiveAgentPanes()) {
      if (pane.domainId === lane.project && pane.agentIdentity?.role === 'Reviewer') ids.add(pane.paneId)
    }
    // Explicitly assigned reviewers are authorized too, even without a standing role alias.
    ids.add(lane.reviewer.paneId)
    if (lane.additionalReviewer) ids.add(lane.additionalReviewer.paneId)
    const blockers = liveAccountBlockers()
    const out: ReviewerCandidate[] = []
    for (const paneId of ids) {
      const found = tabStore.findPaneById(paneId)
      if (!found || tabStore.getTabDomainId(found.tabId) !== lane.project) continue
      const leaf = found.leaf, kind = leaf.paneKind
      if (kind !== 'codex' && kind !== 'claude') continue
      const sessionId = leaf.sessionId
      const state = sessionId ? ptyManager.getMoveSnapshot(sessionId) : null
      const account = leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
      const quota = kind === 'codex' ? codexBlock : blockers.get(account)?.words ?? folderBlock(account)
      // 648: an open REVIEW occupies a reviewer (626: one at a time); being named on a lane still being built does not.
      // BirdBite named one Codex reviewer for lanes B and F: each delivery found it "occupied" by the other, undelivered.
      const occupied = lanes().some(r => r.id !== lane.id && ['delivered', 'reviewing'].includes(r.state) &&
        [r.reviewer, r.additionalReviewer].some(p => p?.paneId === paneId) && !r.reviews?.some(v => v.paneId === paneId))
      const reservation = reservations.get(paneId)
      const starting = !!(reservation?.lane === lane.id && reservation.starting && reservation.until > Date.now())
      // 648: the pane's own status (stopped, asleep, queued, starting, working …) is the pure rule's. A quota wall blocks
      // whatever it is doing. Another open review makes it wait: only this lane's own reviewer is waited for (`ranked`).
      const own = paneStatus(paneId, starting, state)
      const status = quota ? { blocked: quota } : occupied && !own.blocked ? { waiting: 'reviewing another lane' } : own
      out.push({ paneId, sessionId: sessionId ?? null, name: leaf.agentIdentity?.name ?? paneId, kind, ...status })
    }
    return out
  }
  return { candidates, canSpawn, claudeProfile,
    fallbackAllowed: (kind: 'codex' | 'claude') => kind !== 'codex' || !!codexBlock || (reading?.ok === true && !reading.stale),
    blockedReason: (kind: 'codex' | 'claude') => kind === 'codex' ? codexBlock : !claudeProfile() ? 'no Claude account with fresh capacity' : undefined,
    reserve: (paneId: string, starting = false) => {
      const now = Date.now()
      for (const [id, r] of reservations) if (r.until <= now) reservations.delete(id)
      let held = reservations.get(paneId)
      // 648 (measured in the real Codex rig): a reservation covers only its lane's lookup. Once that lane stored the pane
      // (its open review then occupies it) or is no longer open (dropped, passed), it holds nothing: lane A's 120 s
      // reservation refused its own idle reviewer to lane W, delivered 12 s after A was dropped.
      if (held && held.lane !== lane.id && !lanes().some(r => r.id === held!.lane && ![r.reviewer, r.additionalReviewer].some(p => p?.paneId === paneId))) {
        reservations.delete(paneId)
        held = undefined
      }
      if (held && held.lane !== lane.id) return false
      reservations.set(paneId, { lane: lane.id, until: held?.until ?? now + 120_000, starting: starting || held?.starting })
      return true
    },
  }
}
