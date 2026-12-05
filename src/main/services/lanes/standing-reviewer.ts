import type { LaneParty, LaneRecord } from './schema'

/**
 * 435 S5b: the project's STANDING reviewer for automatic lanes (PLAN §2 "a standing reviewer pane per project, reused
 * like any role"; 562: the opposite model to the author, with no silent same-model fallback).
 * Resolved LAZILY, at an automatic lane's first delivery (the agent, Q1: memory and agent count are tight, and many
 * workers never deliver):
 *   - a live pane holding the role `Reviewer · <project>` is reused (never the delivering worker itself);
 *   - otherwise one pane is spawned in the lane's base checkout, claims the role, and gets one short role brief.
 * The decision is here, over injected ports (tests drive it); `host.ts` supplies the live ones.
 */

export const reviewerRoleOf = (project: string | null): string => `Reviewer · ${project ?? 'workspace'}`

export interface ReviewerSelection {
  exclude?: string[]
  stillWanted?: () => boolean
}
export interface ReviewerCandidate extends LaneParty {
  kind: 'codex' | 'claude'
  /** It cannot take a brief by itself (a stop, a dialog, a draft, a quota wall, another review). Never picked. */
  blocked?: string
  /** 648: it takes a brief by itself, later: `asleep` (the brief wakes it), queued for a live slot, waking, starting,
   *  working. Picked only after every live idle reviewer: the lane's own reviewer, then an asleep one. */
  waiting?: string
}

/** 648: the lanes host puts every reviewer to sleep after its verdict (`host.ts` `archiveFinishedReviewers`); the next
 *  delivery's brief wakes it. */
export const REVIEWER_ASLEEP = 'asleep'

/** 648: the live facts of one reviewer pane, as the host reads them (`reviewer-capacity-host.ts`). */
export interface ReviewerPaneFacts {
  archived: boolean
  /** Put to sleep at red memory while stopped at its limit or a sign-in prompt (640 r2, `tabStore.stoppedWhenParked`). */
  stoppedWhenParked: boolean
  snapshot: { state: string; draft: boolean; suspended: boolean; capacityStop?: { kind: 'usage' | 'model' | 'login' } } | null
  dialog: boolean
  budgetHeld: boolean
  heavyHeld: boolean
  provenLive: boolean
  /** 626: a pane spawned for this delivery, until its brief is handed over. */
  startingReserved: boolean
}

/**
 * 648: blocked (it will not take a brief by itself) or waiting (it will, later) or neither (ready now). Pure.
 * 640 reads a pane stopped at its usage limit or a sign-in prompt as `idle` so it can be MOVED; to a reviewer pick that
 * idle is a stop. An asleep reviewer is not blocked: the delivery brief wakes it (645's note: each reviewer sleeps
 * 10–30 s after its verdict, so the standing reviewer is asleep at almost every next delivery).
 */
export function reviewerPaneStatus(f: ReviewerPaneFacts): { blocked?: string; waiting?: string } {
  if (f.archived) return f.stoppedWhenParked ? { blocked: 'reviewer asleep at its limit or sign-in' } : { waiting: REVIEWER_ASLEEP }
  const s = f.snapshot
  if (!s) return { blocked: 'reviewer absent' }
  if (s.capacityStop) return { blocked: s.capacityStop.kind === 'login' ? 'reviewer stopped at a sign-in prompt' : 'reviewer stopped at its usage limit' }
  if (s.draft) return { blocked: 'reviewer has a draft' }
  if (f.dialog) return { blocked: 'reviewer has a blocking dialog' }
  // A slot hold is a deferred (suspended) launch's (pty-manager `budgetHold`, `heavyHold`).
  if (s.state === 'queued' || (s.suspended && f.budgetHeld)) return { waiting: 'queued for a live slot' }
  if (s.suspended && f.heavyHeld) return { waiting: 'queued for a heavy slot' }
  if (f.startingReserved) return {}
  if (s.suspended) return { waiting: 'waking' }
  if (s.state === 'starting' || s.state === 'working') return { waiting: s.state }
  if (s.state !== 'idle') return { blocked: `reviewer ${s.state}` }
  return f.provenLive ? {} : { blocked: 'reviewer not proven live' }
}
export interface StandingReviewerPorts {
  /** Live host eligibility, including role/project, quota, draft and workload checks. */
  candidates?(): ReviewerCandidate[]
  canSpawn?(kind: 'codex' | 'claude'): boolean
  blockedReason?(kind: 'codex' | 'claude'): string | undefined
  fallbackAllowed?(kind: 'codex' | 'claude'): boolean
  reserve?(paneId: string, starting?: boolean): boolean

  /** The pane holding a workspace role, when one does. */
  holderOf(role: string): string | null
  /** An existing pane, including an archived pane (the delivery brief wakes it), with its identity; null otherwise. */
  live(paneId: string): LaneParty | null
  kindOf?(paneId: string): 'codex' | 'claude' | null
  /** Can a Codex pane be reached here (the provider is in use and available)? */
  codexAvailable(): boolean
  spawn(input: { kind: 'codex' | 'claude'; cwd: string; projectId: string | null; title: string; role: string }): Promise<(LaneParty & { sessionId: string }) | null>
  claim(role: string, party: LaneParty, projectId: string | null): void
  brief(sessionId: string, text: string): Promise<void>
}

export function reviewerRoleBrief(lane: LaneRecord, role: string): string {
  return [
    `You are this project's standing reviewer (${role}): you review isolated workers' branch lanes.`,
    `Each delivery reaches you as a lane brief with the branch, the pinned commit and the diff command (the first is lane ${lane.id}).`,
    'Review exactly that commit, in a copy of your own; never fix the author\'s code and never merge.',
    'Close each review with workspace.lanes.review({ id, verdict, reviewPath, required }). Your guide: workspace.guide({ role: \'checker\' }).',
    'Until a delivery brief arrives, wait.',
  ].join(' ')
}

export type Found = { ok: true; party: LaneParty; spawned: boolean; waiver?: string } | { ok: false; error: string }

/** S5b r3: the standing-reviewer spawn in flight, per project role: concurrent first deliveries share it. */
const inFlight = new Map<string, Promise<Found>>()

/**
 * S5b r3 (Quill Z., S5b r2 F2; the agent): one standing reviewer per project, even when first deliveries come at once.
 * The role holder is read; if none is live, ONE spawn per project runs and every lane asking meanwhile shares its
 * result (each lane still refuses a reviewer that is its own worker). A failed spawn releases the slot, so the next
 * delivery tries again.
 */
export async function standingReviewerFor(lane: LaneRecord, ports: StandingReviewerPorts, crossModel = false, selection: ReviewerSelection = {}): Promise<Found> {
  if (ports.candidates) return selectAvailable(lane, ports, crossModel, selection)
  const primaryKind = crossModel ? ports.kindOf?.(lane.reviewer.paneId) : null
  if (crossModel && !primaryKind) return { ok: false, error: 'primary reviewer model unknown' }
  const authorKind = ports.kindOf?.(lane.owner.paneId)
  const reference = authorKind ?? primaryKind
  const kind = reference ? (reference === 'codex' ? 'claude' : 'codex') : undefined
  if (kind === 'codex' && !ports.codexAvailable()) return { ok: false, error: 'Codex unavailable for cross-model review' }
  const role = reviewerRoleOf(lane.project) + (crossModel ? ` · cross-${kind}` : kind ? ` · ${kind}` : '')
  const held = ports.holderOf(role)
  const live = held ? ports.live(held) : null
  if (live && live.paneId !== lane.owner.paneId && (!crossModel || live.paneId !== lane.reviewer.paneId) && (!kind || ports.kindOf?.(live.paneId) === kind)) return { ok: true, party: live, spawned: false }
  // Adopt pre-562 role holders before spawning: keep their pane and add the model-specific alias.
  if (kind && !live) {
    const baseRole = reviewerRoleOf(lane.project)
    for (const legacyRole of [baseRole, `${baseRole} · cross-${kind}`, `${baseRole} · ${kind}`]) {
      if (legacyRole === role) continue
      const legacyId = ports.holderOf(legacyRole), legacy = legacyId ? ports.live(legacyId) : null
      if (!legacy || legacy.paneId === lane.owner.paneId || (crossModel && legacy.paneId === lane.reviewer.paneId) || ports.kindOf?.(legacy.paneId) !== kind) continue
      ports.claim(role, legacy, lane.project)
      return { ok: true, party: legacy, spawned: false }
    }
  }
  const pending = inFlight.get(role)
  if (pending) {
    const shared = await pending
    if (!shared.ok) return shared
    if (shared.party.paneId !== lane.owner.paneId) return { ok: true, party: shared.party, spawned: false }
  }
  const spawn = spawnStanding(lane, role, ports, kind)
  inFlight.set(role, spawn)
  try {
    return await spawn
  } finally {
    if (inFlight.get(role) === spawn) inFlight.delete(role)
  }
}

async function spawnStanding(lane: LaneRecord, role: string, ports: StandingReviewerPorts, requestedKind?: 'codex' | 'claude'): Promise<Found> {
  const kind = requestedKind ?? (ports.codexAvailable() ? 'codex' : 'claude')
  const spawned = await ports.spawn({ kind, cwd: lane.base, projectId: lane.project, title: `Reviewer · ${kind === 'codex' ? 'Codex' : 'Claude'}`, role: 'Reviewer' })
  if (!spawned) return { ok: false, error: `no ${kind} reviewer pane could be started (the live-agent budget may be full)` }
  ports.claim(role, spawned, lane.project)
  if (!ports.candidates) await ports.brief(spawned.sessionId, reviewerRoleBrief(lane, role))
  return { ok: true, party: { paneId: spawned.paneId, sessionId: spawned.sessionId, name: spawned.name }, spawned: true }
}

/**
 * 648: the order a slot's candidates are tried in. Live idle reviewers first, this lane's own among them (a round 2 goes
 * to the pane that wrote round 1). Then, none being live and idle, this lane's own reviewer while it is on its way
 * (asleep, queued for a slot, starting, working: the brief waits for it, and the lane with it). Then another reviewer
 * that is only asleep: a wake costs the slot a spawn would, keeps the standing reviewer, and waits for a slot when none
 * is free, where a spawn is refused. Another pane that is busy is never taken (626). Blocked ones are only reasons.
 */
function ranked(candidates: ReviewerCandidate[], own: string | undefined, reasons: string[]): ReviewerCandidate[] {
  const ready: ReviewerCandidate[] = [], ownWaiting: ReviewerCandidate[] = [], asleep: ReviewerCandidate[] = []
  for (const c of candidates) {
    if (c.blocked) reasons.push(c.blocked)
    else if (!c.waiting) (c.paneId === own ? ready.unshift(c) : ready.push(c))
    else if (c.paneId === own) ownWaiting.push(c)
    else if (c.waiting === REVIEWER_ASLEEP) asleep.push(c)
    else reasons.push(`reviewer ${c.waiting}`)
  }
  return [...ready, ...ownWaiting, ...asleep]
}

/** 626: reservation is synchronous; another delivery cannot consume the same idle pane. */
async function selectAvailable(lane: LaneRecord, ports: StandingReviewerPorts, crossModel: boolean, selection: ReviewerSelection): Promise<Found> {
  const author = ports.kindOf?.(lane.owner.paneId) ?? ports.kindOf?.(lane.reviewer.paneId)
  const preferred = author === 'codex' ? 'claude' : 'codex'
  const excluded = new Set([lane.owner.paneId, ...(crossModel ? [lane.reviewer.paneId] : []), ...(selection.exclude ?? [])])
  // 648: the reviewer this lane already has in this slot (the lead's pick, or the last round's).
  const own = crossModel ? lane.additionalReviewer?.paneId : lane.reviewer.paneId
  const reasons: string[] = []
  for (const kind of [preferred, ...(crossModel ? [] : [preferred === 'codex' ? 'claude' : 'codex'])] as Array<'codex' | 'claude'>) {
    if (kind !== preferred && ports.fallbackAllowed?.(preferred) === false) return { ok: false, error: `${preferred} capacity unknown; review remains open` }
    const blocker = ports.blockedReason?.(kind)
    if (blocker) reasons.push(blocker)
    const waiver = author && kind !== preferred ? `same-provider review waiver: ${preferred} unavailable (${reasons.join('; ') || 'no eligible reviewer or start capacity'}); using ${kind}` : undefined
    for (const candidate of ranked(ports.candidates!().filter(c => c.kind === kind && !excluded.has(c.paneId)), own, reasons)) {
      if (selection.stillWanted?.() === false) return { ok: false, error: 'review assignment retired' }
      if (ports.reserve && !ports.reserve(candidate.paneId)) { reasons.push('reviewer already reserved'); continue }
      // The lane stores the party: what the pane was doing at the pick is not part of it.
      const { blocked: _blocked, waiting: _waiting, ...party } = candidate
      return { ok: true, party, spawned: false, ...(waiver ? { waiver } : {}) }
    }
    if (ports.canSpawn?.(kind) && selection.stillWanted?.() !== false) {
      const role = reviewerRoleOf(lane.project) + ` · ${kind}`
      const result: Found = await spawnStanding(lane, role, ports, kind).catch(error => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      if (selection.stillWanted?.() === false) return { ok: false, error: 'review assignment retired' }
      if (result.ok && !excluded.has(result.party.paneId) && (!ports.reserve || ports.reserve(result.party.paneId, true))) return { ...result, ...(waiver ? { waiver } : {}) }
      reasons.push(result.ok ? 'reviewer already reserved' : result.error)
    }
  }
  return { ok: false, error: reasons.join('; ') || 'no eligible reviewer or live start capacity' }
}
