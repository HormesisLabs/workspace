import { LANE_DEFAULT_MAX_ROUNDS, type LaneBranch, type LaneEvent, type LaneRecord, type LaneState } from './schema'
import { defaultLaneTier, PENDING_REVIEWER, deliveryGeneration, laneBaseRef, type LaneClosedAs, type LaneKeptWork } from '../../../shared/lanes'
import { clearStaleStall, stallEpisode, stallTold } from './stall'
import { needsJudge } from '../../../shared/lane-waiting-on'

/**
 * The lane state machine (docs/PLAN-LANES.md §2). Pure: a record and a
 * command in, a new record (or a refusal) out. Nothing here talks to panes.
 *
 *   assigned → working → delivered → reviewing → passed | failed
 *   failed → working (round + 1)      passed → staged → shipped
 *   failed with round > maxRounds → escalated (the harness escalates)
 *   any open state → dropped
 *
 * Terminal states are set by the record, never by an agent saying "done":
 *  - only the REVIEWER pane can close a review (`passed` / `failed`);
 *  - `passed` needs a green gate: a PASS verdict on a red (or unrun) gate is
 *    recorded as `failed` with the reason `gate`;
 *  - only the INTEGRATOR pane (or a human) can `stage` / `ship`.
 *
 * VISIBLE lanes (lead-events s2, GUIDELINES §31) add the founder gate: a PASS
 * without an approved judge card asks the owner to post one instead of
 * notifying the integrator, and an agent cannot stage until it is approved.
 * The founder's decision advances the lane itself (`judge`): Approve on a
 * passed lane notifies the integrator; Reject sends the lane back to the
 * owner as a failed round with the founder's words as the required line.
 *
 * A gate that fails because the PATCH DOES NOT APPLY on the base is not a
 * review (PLAN-TRAIN-LEAD s1, LEAD-GUIDE §2): the lane goes back to the owner
 * as a rebase with no review round spent, and the reviewer is not briefed
 * until a delivery applies; that brief says it is a rebase of the round.
 * 449: the owner hears about one (base tip, head) once: the same delivery failing
 * on the same tip again is recorded, not re-sent.
 *
 * 449: the lane's lead (or its integrator, or the human) can DROP it (the owner,
 * and a reviewer with a review open, are told once) or RE-POINT it (base, brief,
 * the branch a branch delivery merges into) while nothing is under review.
 */

export type LaneCommand =
  | { type: 'start'; by: string }
  | { type: 'deliver'; by: string; patch: string; sha: string; report: string; /** 482 */ docs?: string | null; skill?: string | null }
  /** 435 S4: a branch delivery. The merge check always runs (a branch lane has a gate even with no command). */
  | { type: 'deliver'; by: string; branch: LaneBranch; report: string; /** 482 */ docs?: string | null; skill?: string | null }
  /** 435 S4 r2: `generation` is the delivery the gate checked (`deliveryGeneration`); a result for another one is
   *  refused (`stale-gate`). Omitted = the current delivery (a test or the host's own direct call). */
  | { type: 'gate'; ok: boolean; summary: string; durationMs: number; clone?: string; generation?: string; /** 435 S4 r4: the stored gate log's id. */ log?: string; /** 449: the base tip a branch's merge check read. */ baseTip?: string }
  | { type: 'review'; by: string; verdict: 'PASS' | 'FAIL'; reviewPath: string; required?: string[] }
  | { type: 'review-unavailable'; paneId: string; reason: string; generation: string }
  | { type: 'stage'; by: string; human?: boolean }
  /** 435 S5: a branch lane's PASSed head was merged into its base branch (by `lanes.merge`); it counts as staged. */
  | { type: 'merge'; by: string; human?: boolean; commit: string; /** r2: not merged; ready in this checkout. */ readyIn?: string }
  /** 435 S5: at merge time the base had moved and the branch no longer merges: back to the owner as a rebase. */
  | { type: 'merge-conflict'; summary: string }
  | { type: 'ship'; by: string; human?: boolean }
  /** 449: `notify: false` drops silently (an automatic lane replaced by its lead's own: the owner gets that lane's brief). */
  | { type: 'drop'; by: string; reason?: string; byName?: string; notify?: boolean; /** 482: unreleased work kept on purpose. */ keptWork?: LaneKeptWork | null; /** 694 5a: how it ended (`lanes.drop({ because })`). */ closedAs?: LaneClosedAs | null }
  /** 449: the lead points the lane at a new base, brief or target branch. Undefined fields are kept; `target: null` clears. */
  | { type: 'repoint'; by: string; byName?: string; base?: string; baseSha?: string | null; brief?: string; target?: string | null; tier?: LaneRecord['tier']; extraRoundReason?: string }
  | { type: 'stall'; reason: string }
  | { type: 'unstall' }
  | { type: 'judge'; cardId: string; title: string; choice: string; comment?: string | null }
  /** 509: the lead's rulings, recorded on the lane (`decisions`). The service checks who (lead or human) and the reason. */
  | { type: 'reopen'; by: string; byName?: string; reason: string; hold?: boolean }
  | { type: 'resolve'; by: string; byName?: string; reason: string }

export type LaneTransition =
  | { ok: true; record: LaneRecord; from: LaneState; to: LaneState; /** what the harness must now do */ effects: LaneEffect[] }
  | { ok: false; error: string; code: 'illegal-transition' | 'not-reviewer' | 'not-integrator' | 'gate-pending' | 'judge-pending' | 'bad-input' | 'stale-gate' | 'author-cannot-merge' | 'reviewer-cannot-merge' | 'not-a-branch-lane' | 'remote-target' }

export type LaneEffect =
  | { kind: 'run-gate' }
  | { kind: 'brief-reviewer-assigned' }
  /** lead-events s3: the owner is briefed at creation (and again by the idle pull), never left idle-until-briefed. */
  | { kind: 'brief-owner-assigned' }
  | { kind: 'brief-reviewer-delivered' }
  | { kind: 'brief-owner-failed' }
  | { kind: 'brief-integrator-passed' }
  | { kind: 'brief-owner-judge' }
  | { kind: 'brief-owner-rebase' }
  /** 449: the lane was dropped: its owner stops; a reviewer with a review open stops too. */
  | { kind: 'brief-owner-dropped' }
  | { kind: 'brief-reviewer-dropped' }
  /** 449: the lead re-pointed the lane: the owner gets the new pointers once. */
  | { kind: 'brief-owner-repointed'; by: string }
  /** 509: the lead reopened the lane: the owner is told why, and to deliver. */
  | { kind: 'brief-owner-reopened'; by: string }
  | { kind: 'escalate' }
  /** 509: the lane left `escalated` by the lead's ruling: its Needs-you item is retired. */

const OPEN: ReadonlySet<LaneState> = new Set(['assigned', 'working', 'delivered', 'reviewing', 'failed', 'passed', 'staged', 'escalated'])
/** 449: states in which the owner may still be working on the lane (a drop tells it to stop). */
const OWNER_BUSY: ReadonlySet<LaneState> = new Set(['assigned', 'working', 'delivered', 'reviewing', 'failed', 'escalated'])

/** 449: what a rebase is about: the base tip the check read (else the lane's base) and the delivered head. */
export const rebaseKey = (r: LaneRecord, baseTip?: string): string => `${baseTip ?? r.baseSha ?? r.base}@${r.artifacts.sha ?? 'none'}`

/** 449: a branch lane whose target is a remote-tracking branch: checked, never merged into (Workspace never pushes). */
export const remoteTarget = (b: LaneBranch | null | undefined): boolean => !!b && laneBaseRef(b) !== `refs/heads/${b.baseBranch}`

function push(r: LaneRecord, kind: LaneEvent['kind'], now: number, detail?: string): LaneEvent[] {
  const ev: LaneEvent = { at: now, kind, round: r.round, ...(detail ? { detail: detail.slice(0, 200) } : {}) }
  return [...r.events, ev].slice(-200)
}

function move(r: LaneRecord, to: LaneState, now: number, kind: LaneEvent['kind'], detail?: string): LaneRecord {
  return { ...r, state: to, stateSince: now, updatedAt: now, stalled: null, stalledKey: null, events: push(r, kind, now, detail) }
}

/** A founder choice as the lane reads it: Approve / Reject (and "request changes") move the lane; anything else is recorded. */
export function judgeVerdict(choice: string): 'approve' | 'reject' | 'other' {
  const c = choice.trim().toLowerCase()
  if (/^approve/.test(c)) return 'approve'
  if (/^(reject|request changes|changes requested|revise)/.test(c)) return 'reject'
  return 'other'
}

/**
 * A visible lane still needs the founder's approval before it can be staged by an agent.
 * An approval counts only for the ROUND its card showed (review r1): a FAIL and a
 * re-delivery change the patch, so the founder must see the new round's visuals.
 */
// E1 r2 (357): the rule lives in shared code so Home reads the board's answer; unchanged.
export { needsJudge } from '../../../shared/lane-waiting-on'

/** The host's gate summary for a patch that does not apply (lanes/host.ts runGateOnClone), or (435 S4) a branch that
 *  does not merge on its base branch's current tip (runBranchGate): either is a rebase, no review round spent. */
export const APPLY_FAILURE = /^(patch does not apply on |branch does not merge on )/

const refuse = (code: Exclude<LaneTransition, { ok: true }>['code'], error: string): LaneTransition => ({ ok: false, code, error })

/** Shared by the early service check and the machine: refusals name the recovery path. */
export const deliveryStateError = (from: LaneState): string => `cannot deliver from ${from}${from === 'delivered' || from === 'reviewing' ? ' (a review is open; wait for its verdict)' : ''}${from === 'passed' ? ": this lane's delivery passed its review and waits for its merge; a follow-up slice goes on a new lane (your lead opens it with workspace.lanes.create)" : ''}`

export function transition(r: LaneRecord, cmd: LaneCommand, now: number): LaneTransition {
  const from = r.state
  // 591 r2: one place for every transition: a new state or state start never keeps the previous episode's stall marker
  // (review-unavailable and the PENDING-reviewer PASS change them without move()).
  const done = (record: LaneRecord, effects: LaneEffect[] = []): LaneTransition => { const next = clearStaleStall(r, record); return { ok: true, record: next, from, to: next.state, effects } }

  const pass = (record: LaneRecord, reason: string): LaneTransition => done(move(record, 'passed', now, 'passed', reason), needsJudge(record) ? (record.judgeCardId ? [] : [{ kind: 'brief-owner-judge' }]) : [{ kind: 'brief-integrator-passed' }])
  const reviewers = [r.reviewer, r.additionalReviewer].filter(p => p && p.paneId !== PENDING_REVIEWER)
  const roundLimit = r.extraRoundReason ? 3 : Math.min(2, r.maxRounds)
  switch (cmd.type) {
    case 'start': {
      if (from !== 'assigned' && from !== 'failed') return refuse('illegal-transition', `cannot start from ${from}`)
      if (from === 'failed' && !r.rebase && r.round >= roundLimit) return refuse('illegal-transition', 'two rounds used: the lead must record extraRoundReason with lanes.repoint for a third')
      // A rebase is the same round: only a review FAIL spends one.
      const next = from === 'failed' && !r.rebase ? { ...r, round: r.round + 1 } : r
      return done(move(next, 'working', now, 'working', cmd.by))
    }

    case 'deliver': {
      if (!['assigned', 'working', 'failed'].includes(from)) return refuse('illegal-transition', deliveryStateError(from))
      if (from === 'failed' && !r.rebase && r.round >= roundLimit) return refuse('illegal-transition', 'two rounds used: the lead must record extraRoundReason with lanes.repoint for a third')
      const round = from === 'failed' && !r.rebase ? r.round + 1 : r.round
      if ('branch' in cmd) {
        const b = cmd.branch
        const next: LaneRecord = { ...r, reviews: [], reviewStart: null, round, deliveries: (r.deliveries ?? 0) + 1, artifacts: { ...r.artifacts, patch: null, sha: b.head, report: cmd.report, review: null, reviewVerdict: null, branch: b, docs: cmd.docs ?? null, skill: cmd.skill ?? null }, gateResult: null, required: [] }
        if (r.tier === 0) return pass(next, 'T0: owner evidence, no reviewer or bus gate')
        return done(move(next, 'delivered', now, 'delivered', `${cmd.by} · branch ${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch}`), [{ kind: 'run-gate' }])
      }
      const next: LaneRecord = { ...r, reviews: [], reviewStart: null, round, deliveries: (r.deliveries ?? 0) + 1, artifacts: { ...r.artifacts, patch: cmd.patch, sha: cmd.sha, report: cmd.report, review: null, reviewVerdict: null, branch: null, docs: cmd.docs ?? null, skill: cmd.skill ?? null }, gateResult: null, required: [] }
      if (r.tier === 0) return pass(next, 'T0: owner evidence')
      const moved = move(next, 'delivered', now, 'delivered', `${cmd.by} · ${cmd.patch} ${cmd.sha.slice(0, 8)}`)
      return done(moved, r.gate ? [{ kind: 'run-gate' }] : [{ kind: 'brief-reviewer-delivered' }])
    }

    case 'gate': {
      if (from !== 'delivered' && from !== 'reviewing') return refuse('illegal-transition', `gate result arrived in ${from}; ignored`)
      // 435 S4 r2 (Quill Z.; the agent): a result belongs to the delivery it checked. One for an earlier delivery (a gate
      // still running when the lane was delivered again) never certifies the current one.
      const generation = deliveryGeneration(r)
      if (cmd.generation !== undefined && cmd.generation !== generation) return refuse('stale-gate', `gate result for delivery ${cmd.generation} arrived; the lane is at ${generation}: dropped`)
      const gateResult = { ok: cmd.ok, summary: cmd.summary.slice(0, 2_000), at: now, durationMs: cmd.durationMs, ...(cmd.clone ? { clone: cmd.clone } : {}), ...(cmd.log ? { log: cmd.log } : {}), generation }
      const next: LaneRecord = { ...r, gateResult, updatedAt: now, events: push(r, cmd.ok ? 'gate-passed' : 'gate-failed', now, `${Math.round(cmd.durationMs / 1000)}s`) }
      if (!cmd.ok && from === 'delivered' && APPLY_FAILURE.test(cmd.summary)) {
        const count = (r.rebase?.count ?? 0) + 1
        const first = cmd.summary.split('\n')[0].slice(0, 200)
        const required = [`rebase: ${first}${count >= 2 ? ` (${count} in a row: lead, check the lane's base)` : ''}`]
        // 449: one notice per (lane, base tip, head). The same delivery failing on the same tip again is not news once
        // its notice was DELIVERED. r2: a notice only parked for the previous delivery was withdrawn by this one, so it
        // does not count (`parked` is dropped here).
        const key = rebaseKey(r, cmd.baseTip), told = r.rebase?.told ?? null
        const rebased: LaneRecord = { ...next, rebase: { count, base: r.base, round: r.round, key, told, parked: null }, required }
        const failed = move(rebased, 'failed', now, 'failed', `patch does not apply (round ${r.round}, no review round spent)`)
        if (told === key) return done({ ...failed, events: push(failed, 'note', now, 'rebase brief not sent again: the owner was already told about this base tip and head') })
        return done(failed, [{ kind: 'brief-owner-rebase' }])
      }
      if (reviewers.length === 0 && !cmd.ok) return done(move({ ...next, required: [`gate: ${cmd.summary}`] }, 'failed', now, 'failed', 'gate failed'), [{ kind: 'brief-owner-failed' }])
      if (r.tier === 0) {
        if (cmd.ok) return pass(next, 'T0: green gate')
        return done(move({ ...next, required: [`gate: ${cmd.summary}`] }, 'failed', now, 'failed', 'gate failed'), [{ kind: 'brief-owner-failed' }])
      }
      // The reviewer is briefed once the gate result exists; the review clock starts.
      return done(from === 'delivered' ? move(next, 'reviewing', now, 'reviewing', 'gate done, reviewer briefed') : next, [{ kind: 'brief-reviewer-delivered' }])
    }

    case 'review-unavailable': {
      if (!['delivered', 'reviewing'].includes(from) || cmd.generation !== deliveryGeneration(r)) return refuse('stale-gate', 'review start exception belongs to an old delivery')
      if (r.reviews?.some(v => v.paneId === cmd.paneId)) return refuse('illegal-transition', 'reviewer already gave a verdict')
      if (![r.reviewer, r.additionalReviewer].some(p => p?.paneId === cmd.paneId)) return refuse('not-reviewer', 'pane is not assigned to this review')
      // A transport outcome cannot waive an assigned reviewer or authorize a merge.
      return done({ ...r, state: 'reviewing', ...(from === 'delivered' ? { stateSince: now } : {}), events: push(r, 'note', now, cmd.reason) })
    }

    case 'review': {
      if (from !== 'reviewing' && from !== 'delivered') return refuse('illegal-transition', `no review open (state ${from})`)
      if (!reviewers.some(p => p?.paneId === cmd.by)) return refuse('not-reviewer', `only the lane's reviewer (${r.reviewer.name ?? r.reviewer.paneId}) can close its review`)
      // 435 S4: a branch lane always has a gate (the merge check against the current base), command or not.
      const gated = !!r.gate || !!r.artifacts.branch
      if (gated && (!r.gateResult || (r.gateResult.generation !== undefined && r.gateResult.generation !== deliveryGeneration(r)))) return refuse('gate-pending', r.artifacts.branch && !r.gate ? 'the merge check is still running; its result unlocks the verdict' : 'the gate is still running; its result unlocks the verdict')
      if (r.reviews?.some(v => v.paneId === cmd.by)) return refuse('illegal-transition', 'this reviewer already gave its verdict for this delivery')
      const reviews = [...(r.reviews ?? []), { paneId: cmd.by, verdict: cmd.verdict, path: cmd.reviewPath }]
      const withReview: LaneRecord = { ...r, reviews, artifacts: { ...r.artifacts, review: cmd.reviewPath, reviewVerdict: { verdict: cmd.verdict, round: r.round, at: now } }, rebase: null }
      if (cmd.verdict === 'PASS' && (!gated || r.gateResult?.ok)) {
        if (r.reviewer.paneId === PENDING_REVIEWER || ((r.tier ?? 1) >= 2 && r.crossModelRequired !== false && !r.additionalReviewer)) return done({ ...r, state: 'reviewing', reviews })
        if (reviewers.some(p => !reviews.some(v => v.paneId === p?.paneId && v.verdict === 'PASS'))) return done({ ...r, reviews })
        // Visible lane without an approval: the integrator waits for the founder; the owner posts the card (unless one is open).
        if (needsJudge(r)) return done(move(withReview, 'passed', now, 'passed', `${cmd.reviewPath} · waiting on the founder's judge card`), r.judgeCardId ? [] : [{ kind: 'brief-owner-judge' }])
        return done(move(withReview, 'passed', now, 'passed', cmd.reviewPath), [{ kind: 'brief-integrator-passed' }])
      }
      const gateRed = cmd.verdict === 'PASS'
      const required = gateRed ? [`gate: ${r.gateResult?.summary.split('\n')[0] ?? 'red'}`] : (cmd.required ?? []).map((s) => s.slice(0, 300)).slice(0, 20)
      const failed = move({ ...withReview, required }, 'failed', now, 'failed', gateRed ? 'PASS verdict on a red gate → failed (gate)' : `round ${r.round}: ${cmd.reviewPath}`)
      if (r.round >= roundLimit) {
        return done(move(failed, 'escalated', now, 'escalated', `round ${r.round} of ${r.maxRounds} failed`), [{ kind: 'brief-owner-failed' }, { kind: 'escalate' }])
      }
      return done(failed, [{ kind: 'brief-owner-failed' }])
    }

    case 'stage': {
      if (from !== 'passed') return refuse('illegal-transition', `cannot stage from ${from}`)
      // 435 S5: a branch lane is "staged" by being merged: staging it without the merge would record work main lacks.
      // 449: except into a remote-tracking target, which Workspace never merges into: the release flow merges it there.
      if (r.artifacts.branch && !remoteTarget(r.artifacts.branch)) return refuse('illegal-transition', 'a branch lane is merged, not staged: workspace.lanes.merge({ id }) merges its PASSed commit')
      if (!cmd.human && r.integrator && cmd.by !== r.integrator.paneId) return refuse('not-integrator', `only the lane's integrator (${r.integrator.name ?? r.integrator.paneId}) or a human can stage it`)
      // The human staging it IS the founder's call; an agent waits for the judge card (§31).
      if (!cmd.human && needsJudge(r)) return refuse('judge-pending', r.judge?.verdict === 'reject' && r.judge.round === r.round ? 'the founder rejected this lane\'s judge card; it goes back to the owner' : r.judge?.verdict === 'approve' ? `the founder approved round ${r.judge.round}; round ${r.round} changed the patch and needs its own judge card` : 'a visible lane is staged only after the founder approves its judge card')
      return done(move(r, 'staged', now, 'staged', cmd.by))
    }

    case 'merge': {
      // 435 S5: never the author, never its reviewer, whatever else they are; else the stage rules (integrator or a
      // human; a visible lane only after the founder's Approve).
      if (!r.artifacts.branch) return refuse('not-a-branch-lane', 'this lane was delivered as a patch: stage it (lanes.stage); merge is for branch lanes')
      if (remoteTarget(r.artifacts.branch)) return refuse('remote-target', `${r.artifacts.branch.baseBranch} is a remote branch: Workspace never pushes, so it never merges into one. Merge the reviewed commit ${r.artifacts.branch.head.slice(0, 12)} in your release flow, then mark the lane staged (workspace.lanes.stage)`)
      if (from !== 'passed') return refuse('illegal-transition', `cannot merge from ${from}${from === 'staged' ? ' (already merged or staged)' : ' (a lane is merged only after its review PASSes)'}`)
      if (!cmd.human && cmd.by === r.owner.paneId) return refuse('author-cannot-merge', `${r.owner.name ?? 'the owner'} wrote this branch: the author never merges it (the lead, the integrator or the human does)`)
      if (!cmd.human && (cmd.by === r.reviewer.paneId || cmd.by === r.additionalReviewer?.paneId)) return refuse('reviewer-cannot-merge', `${r.reviewer.name ?? 'the reviewer'} reviewed this branch: the reviewer never merges it`)
      // r2 (Quill Z., P2): the integrator, else the lead, else only the human. No integrator never means anyone.
      if (!cmd.human && cmd.by !== r.integrator?.paneId && cmd.by !== r.lead?.paneId) return refuse('not-integrator', r.integrator || r.lead ? `only the lane's ${[r.integrator && `integrator (${r.integrator.name ?? r.integrator.paneId})`, r.lead && `lead (${r.lead.name ?? r.lead.paneId})`].filter(Boolean).join(', ')} or a human merges it` : 'this lane has no integrator or lead: only a human merges it')
      if (!cmd.human && needsJudge(r)) return refuse('judge-pending', 'a visible lane is merged only after the founder approves its judge card')
      const b = r.artifacts.branch
      if (cmd.readyIn) {
        // r2 (the agent): the base is checked out in a human's checkout: Workspace never merges there. Recorded as ready
        // for the human's Merge; the lane stays `passed`.
        const next: LaneRecord = { ...r, artifacts: { ...r.artifacts, readyToMerge: { checkout: cmd.readyIn, at: now, by: cmd.by } }, updatedAt: now }
        return done({ ...next, events: push(r, 'ready-to-merge', now, `${b.name} @${b.head.slice(0, 9)} is ready to merge into ${b.baseBranch} in ${cmd.readyIn} (asked by ${cmd.by}): the human merges it there`) })
      }
      const merged = { commit: cmd.commit, into: b.baseBranch, at: now, by: cmd.by }
      const next: LaneRecord = { ...r, artifacts: { ...r.artifacts, merged, readyToMerge: null } }
      return done(move(next, 'staged', now, 'merged', `${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch} as ${cmd.commit.slice(0, 9)} by ${cmd.by}`))
    }

    case 'merge-conflict': {
      if (from !== 'passed') return refuse('illegal-transition', `merge conflict reported in ${from}; ignored`)
      const count = (r.rebase?.count ?? 0) + 1
      const required = [`rebase: ${cmd.summary.split('\n')[0].slice(0, 200)}${count >= 2 ? ` (${count} in a row: lead, check the lane's base)` : ''}`]
      return done(move({ ...r, rebase: { count, base: r.base, round: r.round }, required }, 'failed', now, 'failed', `the base moved after the PASS and the branch no longer merges (round ${r.round}, no review round spent)`), [{ kind: 'brief-owner-rebase' }])
    }

    case 'ship': {
      if (from !== 'staged') return refuse('illegal-transition', `cannot ship from ${from}`)
      if (!cmd.human && r.integrator && cmd.by !== r.integrator.paneId) return refuse('not-integrator', `only the lane's integrator or a human can ship it`)
      return done(move(r, 'shipped', now, 'shipped', cmd.by))
    }

    case 'drop': {
      if (!OPEN.has(from)) return refuse('illegal-transition', `cannot drop from ${from}`)
      const reason = cmd.reason?.trim() ? cmd.reason.trim().slice(0, 300) : null
      const dropped = { by: cmd.by, ...(cmd.byName ? { byName: cmd.byName } : {}), reason, at: now }
      const effects: LaneEffect[] = cmd.notify === false ? [] : [
        ...(OWNER_BUSY.has(from) ? [{ kind: 'brief-owner-dropped' as const }] : []),
        ...(from === 'delivered' || from === 'reviewing' ? [{ kind: 'brief-reviewer-dropped' as const }] : []),
      ]
      const kept = cmd.keptWork ?? null
      const keptLine = kept ? ` · work kept: ${kept.commits} commit(s), ${kept.uncommitted} uncommitted on ${kept.branch ?? '?'}` : ''
      const asLine = cmd.closedAs === 'lead-says-shipped' ? ' · closed by its lead as shipped, not verified' : cmd.closedAs ? ` · ${cmd.closedAs}` : ''
      return done(move({ ...r, dropped, ...(kept ? { keptWork: kept } : {}), ...(cmd.closedAs ? { closedAs: cmd.closedAs } : {}) }, 'dropped', now, 'dropped', `${reason ? `${cmd.by}: ${reason}` : cmd.by}${asLine}${keptLine}`), effects)
    }

    case 'repoint': {
      // Nothing under review: a verdict is about the delivery as it was cut. Drop the lane instead, or wait for it.
      if (from === 'delivered' || from === 'reviewing') return refuse('illegal-transition', `cannot re-point while a review is open (${from}): wait for its verdict, or drop the lane`)
      if (from !== 'assigned' && from !== 'working' && from !== 'failed' && !(from === 'escalated' && cmd.extraRoundReason)) return refuse('illegal-transition', `cannot re-point from ${from}`)
      const base = cmd.base ?? r.base, brief = cmd.brief ?? r.brief
      const target = cmd.target === undefined ? r.target ?? null : cmd.target || null
      const baseSha = cmd.baseSha !== undefined ? cmd.baseSha : cmd.base !== undefined && cmd.base !== r.base ? null : r.baseSha
      const changes = [cmd.tier !== undefined && `tier → T${cmd.tier}`, cmd.extraRoundReason && `third round: ${cmd.extraRoundReason}`, base !== r.base && `base → ${base}`, brief !== r.brief && `brief → ${brief}`, target !== (r.target ?? null) && `target → ${target ?? '(none)'}`, baseSha !== r.baseSha && `baseSha → ${baseSha ?? '(none)'}`].filter(Boolean)
      if (!changes.length) return refuse('bad-input', 'nothing to re-point: give a new base, brief or target')
      const detail = `${cmd.by}: ${changes.join(', ')}`
      const next: LaneRecord = { ...r, ...(cmd.tier !== undefined ? { tier: cmd.tier, tierOverride: true } : {}), ...(cmd.extraRoundReason ? { extraRoundReason: cmd.extraRoundReason, maxRounds: 3, state: from === 'escalated' ? 'failed' : r.state } : {}), base, brief, baseSha, target, repoints: (r.repoints ?? 0) + 1, updatedAt: now }
      const effects: LaneEffect[] = [{ kind: 'brief-owner-repointed', by: cmd.byName ?? cmd.by }]
      // A rebase asked about the old base or target: it goes with them, and the round stays (none was spent).
      if (from === 'failed' && r.rebase && (base !== r.base || target !== (r.target ?? null))) return done(move({ ...next, rebase: null, required: [] }, 'working', now, 'repointed', detail), effects)
      return done({ ...next, events: push(r, 'repointed', now, detail) }, effects)
    }

    case 'stall': {
      // 591: once per episode (state, start, round). The reason grows with the age ("… 121 min", "… 122 min");
      // comparing it re-flagged every minute.
      if (stallTold(r)) return done(r)
      return done({ ...r, stalled: cmd.reason, stalledKey: stallEpisode(r), updatedAt: now, events: push(r, 'stalled', now, cmd.reason) })
    }

    case 'unstall': {
      if (!r.stalled) return done(r)
      return done({ ...r, stalled: null, stalledKey: null, updatedAt: now, events: push(r, 'unstalled', now) })
    }

    case 'reopen': {
      // 509: a follow-up after a PASS (deliver from passed is refused: a PASS is never silently replaced), or another
      // round after an escalation. The approval of the old content no longer counts: the follow-up is judged again.
      if (from !== 'passed' && from !== 'escalated') return refuse('illegal-transition', `cannot reopen from ${from}${from === 'staged' || from === 'shipped' ? ' (it is merged or staged: open a new lane)' : ''}`)
      if (r.artifacts.merged) return refuse('illegal-transition', 'its branch is already merged: open a new lane for the follow-up')
      const round = from === 'escalated' ? r.round + 1 : r.round
      const decision = { kind: 'reopen' as const, by: cmd.by, ...(cmd.byName ? { byName: cmd.byName } : {}), reason: cmd.reason, from, round: r.round, at: now, ...(cmd.hold ? { hold: true as const } : {}) }
      const required = from === 'passed' ? [`lead (reopen): ${cmd.reason}`.slice(0, 300)] : r.required
      const next: LaneRecord = { ...r, round, required, rebase: null, judge: null, judgeCardId: null, judgeCardRound: null, artifacts: { ...r.artifacts, readyToMerge: null }, ask: null, decisions: [...(r.decisions ?? []), decision].slice(-50) }
      return done(move(next, 'working', now, 'working', `reopened by ${cmd.byName ?? cmd.by}${cmd.hold ? ' as a hold' : ''}: ${cmd.reason}`), [{ kind: 'brief-owner-reopened', by: cmd.byName ?? cmd.by }])
    }

    case 'resolve': {
      // 509: the lead rules that an escalated lane's CURRENT delivery passes (the missing approval arrived; a FAIL that
      // was only about it). Never its author; never on a red or missing gate result for this delivery.
      if (from !== 'escalated') return refuse('illegal-transition', `only an escalated lane is resolved (state ${from})`)
      if (cmd.by === r.owner.paneId) return refuse('author-cannot-merge', `${r.owner.name ?? 'the owner'} wrote this lane: the author never passes it`)
      if (!r.artifacts.sha) return refuse('illegal-transition', 'nothing was delivered on this lane')
      const gated = !!r.gate || !!r.artifacts.branch
      if (gated && (!r.gateResult || !r.gateResult.ok || (r.gateResult.generation !== undefined && r.gateResult.generation !== deliveryGeneration(r)))) return refuse('gate-pending', 'its current delivery has no green gate result: a lead cannot pass it')
      const decision = { kind: 'resolve' as const, by: cmd.by, ...(cmd.byName ? { byName: cmd.byName } : {}), reason: cmd.reason, from, round: r.round, at: now }
      return pass({ ...r, required: [], ask: null, decisions: [...(r.decisions ?? []), decision].slice(-50) }, `resolved by ${cmd.byName ?? cmd.by}: ${cmd.reason}`)
    }

    case 'judge': {
      const verdict = judgeVerdict(cmd.choice)
      const comment = cmd.comment?.trim() ? cmd.comment.trim().slice(0, 300) : null
      // The round the card SHOWED (posted), not the round it was decided in: a card from r1 decided during r2 approves r1 only.
      const round = r.judgeCardId === cmd.cardId && typeof r.judgeCardRound === 'number' ? r.judgeCardRound : r.round
      const judge = { cardId: cmd.cardId, title: cmd.title.slice(0, 120), choice: cmd.choice.slice(0, 80), verdict, comment, round, at: now }
      // The newest decision is the lane's gate: a later reject replaces an earlier approval.
      const recorded: LaneRecord = { ...r, judgeCardId: r.judgeCardId === cmd.cardId ? null : r.judgeCardId ?? null, judgeCardRound: r.judgeCardId === cmd.cardId ? null : r.judgeCardRound ?? null, judge, updatedAt: now, events: push(r, 'judge-decided', now, `${cmd.title.slice(0, 120)} → ${cmd.choice}`) }
      if (verdict === 'approve' && from === 'passed' && (r.visible || r.tier === 3) && round === r.round) return done(recorded, [{ kind: 'brief-integrator-passed' }])
      if (verdict === 'reject' && round === r.round && ['delivered', 'reviewing', 'passed'].includes(from)) {
        // The founder is the human: a reject is a fix round, never an escalation.
        const required = [`founder (judge card "${judge.title}"): ${cmd.choice}${comment ? ` — ${comment}` : ''}`.slice(0, 300)]
        return done(move({ ...recorded, required }, 'failed', now, 'failed', `founder rejected the judge card in round ${r.round}`), [{ kind: 'brief-owner-failed' }])
      }
      return done(recorded)
    }
  }
}

export function newLane(input: {
  id: string; title: string; project: string | null; release: number | null
  owner: LaneRecord['owner']; reviewer: LaneRecord['reviewer']; integrator: LaneRecord['integrator']; lead?: LaneRecord['lead']
  base: string; baseSha: string | null; brief: string; gate: string; maxRounds?: number; tier?: LaneRecord['tier']; visible?: boolean; auto?: boolean
}, now: number): LaneRecord {
  return {
    ...(input.auto ? { auto: true } : {}),
    id: input.id, project: input.project, release: input.release, title: input.title,
    owner: input.owner, reviewer: input.reviewer, integrator: input.integrator, lead: input.lead ?? null,
    base: input.base, baseSha: input.baseSha, brief: input.brief,
    tier: input.tier ?? defaultLaneTier(input.base), tierOverride: input.tier !== undefined,
    state: 'assigned', round: 1, maxRounds: input.maxRounds ?? LANE_DEFAULT_MAX_ROUNDS,
    artifacts: { patch: null, sha: null, report: null, review: null, branch: null },
    gate: input.gate, gateResult: null, stalled: null, required: [],
    visible: !!input.visible, judge: null, judgeCardRound: null, rebase: null,
    events: [{ at: now, kind: 'created', round: 1 }, { at: now, kind: 'assigned', round: 1, detail: `owner ${input.owner.name ?? input.owner.paneId} · reviewer ${input.reviewer.name ?? input.reviewer.paneId}` }],
    tokens: { owner: 0, reviewer: 0 },
    createdAt: now, updatedAt: now, stateSince: now,
  }
}

export const isOpenLane = (r: LaneRecord): boolean => OPEN.has(r.state)
