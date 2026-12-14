import { laneReviewWords } from '../../../shared/lanes'
import { remoteTarget, type LaneEffect } from './machine'
import { approxTokens, type LaneRecord, type LaneRole } from './schema'

/**
 * Events → briefs (docs/PLAN-LANES.md §3). Pure: a record and an effect in,
 * the text the harness types (through draft-safe queueInput) and who gets it
 * out. Every brief is POINTERS ONLY and budgeted — assigned ≤ 60 tokens,
 * delivered ≤ 400, failed ≤ 300, passed ≤ 100, judge ≤ 100, rebase ≤ 120, dropped ≤ 80 — but a handoff is NEVER
 * dropped for size: the text degrades (short sha, fewer pointers, no trailing
 * instruction) until it fits, and if it still cannot fit it is sent anyway
 * with `overBudget` set so the lane records it and the Orchestrator hears.
 * Nothing ever pastes a diff, a report or a transcript.
 */

export interface LaneBrief {
  to: LaneRole
  kind: 'assigned' | 'delivered' | 'failed' | 'passed' | 'judge' | 'rebase' | 'next' | 'dropped'
  text: string
  budgetTokens: number
  /** Estimated tokens of `text`. */
  tokens: number
  /** Which degradation steps were applied to fit (0 = the full template). */
  degraded: number
  /** Still over budget after every step: sent anyway, flagged on the lane. */
  overBudget: boolean
}

export const BRIEF_BUDGETS: Record<LaneBrief['kind'], number> = { assigned: 60, delivered: 400, failed: 300, passed: 100, judge: 100, rebase: 120, next: 120, dropped: 80 }

const short = (sha: string | null, n = 12) => (sha ? sha.slice(0, n) : '?')
const firstLine = (t: string | undefined) => t?.split('\n').find((l) => l.trim())?.trim() ?? ''

/** A brief template at degradation `level`: 0 = full, higher = fewer words, shorter pointers. */
function template(r: LaneRecord, effect: LaneEffect, level: number): { to: LaneRole; kind: LaneBrief['kind']; text: string } | null {
  const sha = short(r.artifacts.sha, level >= 1 ? 8 : 12)
  const owner = r.owner.name ?? r.owner.paneId
  // 694 5a (697): the review as it was, never a stale "reviewer unavailable" note.
  const reviewEvidence = laneReviewWords(r)
  switch (effect.kind) {
    case 'brief-reviewer-assigned':
      return { to: 'reviewer', kind: 'assigned', text: level === 0
        ? `Lane ${r.id} is assigned to you as reviewer (owner: ${owner}). Brief: ${r.brief}. Nothing to do yet — you will be briefed here when it is delivered.`
        : level === 1 ? `Lane ${r.id}: you are its reviewer (owner ${owner}). Brief: ${r.brief}. Briefed on delivery.`
        : `Lane ${r.id}: you review it. Brief: ${r.brief}.` }
    case 'brief-owner-assigned':
      return { to: 'owner', kind: 'next', text: level === 0
        ? `Lane ${r.id} is yours: ${r.title}. Brief: ${r.brief}. Base: ${r.base} (clone it, never edit in place). Reviewer: ${r.reviewer.name ?? r.reviewer.paneId}. Start with workspace.lanes.start({ id: "${r.id}" }) and deliver with workspace.lanes.deliver.`
        : level === 1 ? `Lane ${r.id} is yours. Brief: ${r.brief}. Base: ${r.base}. workspace.lanes.start({ id: "${r.id}" }), then lanes.deliver.`
        : `Lane ${r.id} is yours. Brief: ${r.brief}. lanes.start, then lanes.deliver.` }
    case 'brief-reviewer-delivered': {
      const g = r.gateResult
      const gateFull = !r.gate ? 'Gate: none configured.'
        : !g ? 'Gate: still running; the verdict is refused until it finishes.'
        : g.ok ? `Gate: GREEN (${Math.round(g.durationMs / 1000)}s).`
        : `Gate: RED (${Math.round(g.durationMs / 1000)}s) — first line: ${firstLine(g.summary) || 'see the lane record'}${g.clone ? `; clone kept at ${g.clone}` : ''}. A PASS on a red gate is recorded as FAIL.`
      const gateShort = !r.gate ? 'Gate: none.' : !g ? 'Gate: running.' : g.ok ? 'Gate: GREEN.' : `Gate: RED — ${firstLine(g.summary).slice(0, 120)}${g.clone ? ` (clone ${g.clone})` : ''}.`
      const rebaseNote = r.rebase ? (level === 0 ? `\nThis is a rebase of round ${r.rebase.round} (the earlier patch did not apply): re-ack the delta, not the whole lane.` : ` Rebase of round ${r.rebase.round}: re-ack the delta.`) : ''
      const close = `Close with workspace.lanes.review({ id: "${r.id}", verdict: "PASS" | "FAIL", reviewPath, required? }) — required fixes only, one line each.`
      // 482: the docs and skill lines the owner gave; the reviewer checks them against the change.
      const docsLine = `Docs: ${r.artifacts.docs ?? 'NOT STATED (check whether the change needed a doc update)'}.${r.artifacts.skill ? ` Skill: ${r.artifacts.skill}.` : ''}`
      const docsShort = `Docs: ${(r.artifacts.docs ?? 'not stated').slice(0, 120)}.`
      // 435 S4: a branch delivery: the reviewer reads the branch against the base branch's CURRENT tip (the merge check
      // ran there), in a tree of its own; it never merges.
      const b = r.artifacts.branch
      if (b) {
        const mg = !g ? 'Merge check: still running; the verdict is refused until it finishes.'
          : g.ok ? `Merge check: GREEN — ${firstLine(g.summary)}${r.gate ? ' (the gate ran on the merged tree)' : ''}.`
          : `Merge check: RED — ${(g.summary.split('\n').find((l) => /^(tests failed|merge check)/.test(l)) ?? firstLine(g.summary)).slice(0, 200)}${g.clone ? ' The merged tree is kept for you until the next check (its folder is on the lane record).' : ''}${g.log ? ` The tests' output is the lane's gate log: GET /api/lanes/${encodeURIComponent(r.id)}/gate-log.` : ''} A PASS on a red check is recorded as FAIL.`
        // r2 (Quill Z.; the agent): no shell command with a path in it (a path with a space or a metacharacter breaks it):
        // what to compare, in words.
        const diff = `compare branch ${b.name} at ${b.head.slice(0, 12)} with ${b.baseBranch}`
        const text = level === 0
          ? `Lane ${r.id} delivered (round ${r.round} of ${r.maxRounds}) by ${owner}.\nBranch: ${b.name} at ${b.head.slice(0, 12)} (merges into ${b.baseBranch}).\nReport: ${r.artifacts.report}. Brief: ${r.brief}.\n${docsLine}\n${mg}${rebaseNote}\nTo read it: ${diff}. Probe it in a detached worktree of your own at ${b.head.slice(0, 12)}; never merge it yourself. ${close}`
          : level === 1 ? `Lane ${r.id} delivered (round ${r.round}/${r.maxRounds}). Branch ${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch}. Report: ${r.artifacts.report}. ${docsShort}\n${mg.slice(0, 200)}${rebaseNote}\nTo read it: ${diff}. ${close}`
          : `Lane ${r.id} delivered. Branch ${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch}. Report: ${r.artifacts.report}. To read it: ${diff}. Close with workspace.lanes.review.`
        return { to: 'reviewer', kind: 'delivered', text }
      }
      const text = level === 0
        ? `Lane ${r.id} delivered (round ${r.round} of ${r.maxRounds}) by ${owner}.\nPatch: ${r.artifacts.patch} (sha256 ${sha}, verified).\nReport: ${r.artifacts.report}. Brief: ${r.brief}. Base: ${r.base}${r.baseSha ? ` (${short(r.baseSha)})` : ''}.\n${docsLine}\n${gateFull}${rebaseNote}\nReview the report and the diff against the brief; do not re-run the gate. ${close}`
        : level === 1 ? `Lane ${r.id} delivered (round ${r.round}/${r.maxRounds}).\nPatch: ${r.artifacts.patch} (sha ${sha}).\nReport: ${r.artifacts.report}. Brief: ${r.brief}. Base: ${r.base}. ${docsShort}\n${gateShort}${rebaseNote}\n${close}`
        : `Lane ${r.id} delivered (round ${r.round}/${r.maxRounds}). Patch: ${r.artifacts.patch} (sha ${sha}). Report: ${r.artifacts.report}. ${gateShort}${rebaseNote} Close with workspace.lanes.review({ id, verdict, reviewPath, required? }).`
      return { to: 'reviewer', kind: 'delivered', text }
    }
    case 'brief-owner-failed': {
      // 449: a lane that failed only because it did not apply / merge was never reviewed: never "review FAIL".
      if (r.rebase && r.required[0]?.startsWith('rebase:')) return template(r, { kind: 'brief-owner-rebase' }, level)
      const escalated = r.state === 'escalated'
      const lines = level >= 2 ? r.required.slice(0, 6) : r.required
      const req = lines.length ? `\nRequired:\n${lines.map((l) => `- ${level >= 1 ? l.slice(0, 120) : l}`).join('\n')}${lines.length < r.required.length ? `\n- … ${r.required.length - lines.length} more in the review` : ''}` : ''
      const next = escalated ? (level === 0 ? 'Max rounds reached: the lane is escalated to the human; do not deliver again until they decide.' : 'Escalated to the human; do not deliver again.')
        : level === 0 ? (r.artifacts.branch ? `Fix the required items only, commit them on ${r.artifacts.branch.name}, then deliver again with workspace.lanes.deliver({ id, branch: "${r.artifacts.branch.name}", report }).` : 'Fix the required items only, then deliver again with workspace.lanes.deliver({ id, patch, sha, report }).') : 'Fix these only; deliver again with workspace.lanes.deliver.'
      const founder = r.judge?.verdict === 'reject' && r.required[0]?.startsWith('founder (')
      const head = founder ? `Lane ${r.id}: the founder rejected its judge card (round ${r.round} of ${r.maxRounds}).` : `Lane ${r.id}: review FAIL (round ${r.round} of ${r.maxRounds}). Review: ${r.artifacts.review ?? '(no path)'}.`
      const repost = founder ? (level === 0 ? ' Post a new judge card with workspace.judge.request({ lane }) once it is fixed.' : ' Re-post the judge card after.') : ''
      return { to: 'owner', kind: 'failed', text: `${head}${req}\n${next}${repost}` }
    }
    case 'brief-integrator-passed':
      if (r.artifacts.branch && remoteTarget(r.artifacts.branch)) {
        // 449: a remote-tracking target is merged by the release flow, never by Workspace (it never pushes).
        const b = r.artifacts.branch
        return { to: 'integrator', kind: 'passed', text: level === 0
          ? `Lane ${r.id} PASSED (round ${r.round}). Branch ${b.name} at ${b.head.slice(0, 12)} → ${b.baseBranch} (a remote branch: Workspace never pushes). Review: ${reviewEvidence}. Merge exactly that commit in your release flow, then workspace.lanes.stage({ id: "${r.id}" }).`
          : `Lane ${r.id} PASSED. Branch ${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch} (remote): merge it in your release flow, then lanes.stage.` }
      }
      if (r.artifacts.branch) {
        const b = r.artifacts.branch
        return { to: 'integrator', kind: 'passed', text: level === 0
          ? `Lane ${r.id} PASSED (round ${r.round}). Branch ${b.name} at ${b.head.slice(0, 12)} → ${b.baseBranch} (${b.main}). Review: ${reviewEvidence}. Merge exactly that commit: workspace.lanes.merge({ id: "${r.id}" }). The author never merges it.`
          : `Lane ${r.id} PASSED. Branch ${b.name} @${b.head.slice(0, 9)} → ${b.baseBranch}. Review: ${reviewEvidence}. workspace.lanes.merge({ id: "${r.id}" }).` }
      }
      return { to: 'integrator', kind: 'passed', text: level === 0
        ? `Lane ${r.id} PASSED (round ${r.round}). Patch: ${r.artifacts.patch} sha256 ${r.artifacts.sha}. Review: ${reviewEvidence}. Stage it with workspace.lanes.stage({ id: "${r.id}" }).`
        : level === 1 ? `Lane ${r.id} PASSED. Patch: ${r.artifacts.patch} (sha ${sha}). Review: ${reviewEvidence}. Stage: workspace.lanes.stage({ id: "${r.id}" }).`
        : `Lane ${r.id} PASSED. Patch: ${r.artifacts.patch} (sha ${sha}). workspace.lanes.stage.` }
    case 'brief-owner-rebase': {
      const b = r.artifacts.branch
      if (b) {
        const why = (r.gateResult?.summary.split('\n')[0] ?? 'branch does not merge').replace(/^branch does not merge on [^:]*: ?/, '').slice(0, level === 0 ? 200 : 100)
        return { to: 'owner', kind: 'rebase', text: level === 0
          ? `Lane ${r.id}: ${b.name} does not merge on ${b.baseBranch}'s current tip (round ${r.round}; no review round spent)${why ? ` — ${why}` : ''}. In your tree, rebase or merge ${b.baseBranch} into your branch, resolve, commit, and deliver again with workspace.lanes.deliver({ id, branch: "${b.name}", report }).${(r.rebase?.count ?? 0) >= 2 ? ' This is the second failure in a row: check with your lead.' : ''}`
          : level === 1 ? `Lane ${r.id}: ${b.name} does not merge on ${b.baseBranch} (no round spent)${why ? ` — ${why}` : ''}. Rebase in your tree, commit, deliver again.`
          : `Lane ${r.id}: ${b.name} does not merge on ${b.baseBranch}. Rebase, commit, deliver (no round spent).` }
      }
      const why = (r.gateResult?.summary.split('\n')[0] ?? 'patch does not apply').replace(/^patch does not apply on [^:]*: ?/, '').slice(0, level === 0 ? 160 : 80)
      return { to: 'owner', kind: 'rebase', text: level === 0
        ? `Lane ${r.id}: your patch does not apply on ${r.base} (round ${r.round}; no review round spent)${why ? ` — ${why}` : ''}. Rebase on that base (a clone of it, never edited in place), re-cut the patch and deliver again with workspace.lanes.deliver({ id, patch, sha, report }).${(r.rebase?.count ?? 0) >= 2 ? ' This is the second apply failure in a row: check the lane\'s base with its lead.' : ''}`
        : level === 1 ? `Lane ${r.id}: patch does not apply on ${r.base} (no round spent). Rebase on it, re-cut, deliver again.`
        : `Lane ${r.id}: patch does not apply on its base. Rebase, re-cut, deliver (no round spent).` }
    }
    case 'brief-owner-dropped':
    case 'brief-reviewer-dropped': {
      const who = r.dropped?.byName ?? r.dropped?.by ?? 'its lead'
      const why = r.dropped?.reason ? `: ${level === 0 ? r.dropped.reason : r.dropped.reason.slice(0, 80)}` : ''
      const owner = effect.kind === 'brief-owner-dropped'
      const stop = owner ? 'Stop work on it: there is nothing to deliver.' : 'Stop reviewing it: no verdict is wanted.'
      return { to: owner ? 'owner' : 'reviewer', kind: 'dropped', text: level <= 1 ? `Lane ${r.id} was dropped by ${who}${why}. ${stop}` : `Lane ${r.id} was dropped. ${stop}` }
    }
    case 'brief-owner-repointed': {
      const target = r.target ? ` A branch delivery merges into ${r.target}.` : ''
      const next = r.state === 'assigned' ? `Start with workspace.lanes.start({ id: "${r.id}" }), deliver with workspace.lanes.deliver.`
        : r.state === 'failed' ? (r.rebase ? 'Rebase on it, then deliver again (no review round spent).' : "The review's required lines still apply: fix them on this base and deliver again.")
        : 'Deliver with workspace.lanes.deliver (no review round spent).'
      return { to: 'owner', kind: 'next', text: level === 0
        ? `Lane ${r.id} was re-pointed by ${effect.by}. Brief: ${r.brief}. Base: ${r.base}.${target} ${next}`
        : level === 1 ? `Lane ${r.id} was re-pointed by ${effect.by}. Brief: ${r.brief}. Base: ${r.base}.${target} ${next}`
        : `Lane ${r.id} was re-pointed. Brief: ${r.brief}.${target} Deliver with workspace.lanes.deliver.` }
    }
    case 'brief-owner-reopened': {
      // 509: the lead's reason is the brief: a follow-up after a PASS, or another round after an escalation.
      const reason = r.decisions?.at(-1)?.kind === 'reopen' ? r.decisions.at(-1)!.reason : ''
      // 591: a hold asks nothing of the owner: it waits for its lead's go, and no stall clock runs meanwhile.
      if (r.decisions?.at(-1)?.hold) return { to: 'owner', kind: 'next', text: level === 0
        ? `Lane ${r.id} is on hold (reopened by ${effect.by}): ${reason.replace(/[.\s]+$/, '')}. Nothing to do until your lead says go; then deliver as usual.`
        : `Lane ${r.id} is on hold: ${reason.slice(0, 120)}. Wait for your lead's go.` }
      const how = r.artifacts.branch ? `commit on ${r.artifacts.branch.name} and deliver it with workspace.lanes.deliver({ id: "${r.id}", branch, report })` : `deliver it with workspace.lanes.deliver({ id: "${r.id}", … })`
      return { to: 'owner', kind: 'next', text: level === 0
        ? `Lane ${r.id} was reopened by ${effect.by}: ${reason.replace(/[.\s]+$/, '')}. Round ${r.round}. Make that change, then ${how}; it is reviewed again.`
        : level === 1 ? `Lane ${r.id} was reopened by ${effect.by}: ${reason.slice(0, 120)}. Deliver again with workspace.lanes.deliver.`
        : `Lane ${r.id} was reopened. Deliver again with workspace.lanes.deliver.` }
    }
    case 'brief-owner-judge':
      return { to: 'owner', kind: 'judge', text: level === 0
        ? `Lane ${r.id} PASSED review (round ${r.round}). It is a visible change: post the before/after renders on the real layout as a judge card with workspace.judge.request({ lane: "${r.id}", … }). The founder's Approve notifies the integrator; Reject returns the lane to you.`
        : level === 1 ? `Lane ${r.id} PASSED. Visible change: post the judge card with workspace.judge.request({ lane: "${r.id}", … }); Approve stages it, Reject returns it.`
        : `Lane ${r.id} PASSED. Post its judge card: workspace.judge.request({ lane }).` }
    default:
      return null
  }
}

const MAX_LEVEL = 2

/**
 * The brief for an effect, degraded until it fits its budget. Never null for
 * a brief effect: an over-budget brief is still returned (flagged) so the
 * handoff happens — a lost handoff costs more than a long one.
 */
export function briefFor(r: LaneRecord, effect: LaneEffect): LaneBrief | null {
  let best: LaneBrief | null = null
  for (let level = 0; level <= MAX_LEVEL; level++) {
    const t = template(r, effect, level)
    if (!t) return null
    const tokens = approxTokens(t.text)
    const budget = BRIEF_BUDGETS[t.kind]
    const brief: LaneBrief = { ...t, budgetTokens: budget, tokens, degraded: level, overBudget: tokens > budget }
    if (!brief.overBudget) return brief
    best = brief
  }
  return best
}

/**
 * What the lane records about a brief the pane bus typed (host `briefPane`). 449 s2 (item 5): a brief typed into a
 * WORKING Codex is queued there, and Codex takes queued input inside its running turn (measured on 20 Oct: six lane
 * briefs recorded "typed, not submitted" all reached the model 5–11 s later). Saying "not submitted" sent people to look
 * for text stuck in a composer.
 */
export function briefOutcome(r: { typed: boolean; submitted: boolean; method: string; queuedForAgent?: boolean; heldForHuman?: boolean; retained?: boolean }): { status: 'delivered' | 'parked' | 'failed'; detail: string } {
  // 524 R2: Workspace quit with it parked; the journal keeps it and the restarted inbox types it. Not a failed brief.
  if (r.retained && !r.typed) return { status: 'parked', detail: 'kept for the restart: Workspace quit before it was typed' }
  if (r.method === 'hook') return { status: 'delivered', detail: 'delivered through hook' }
  if (!r.typed) return { status: 'failed', detail: r.heldForHuman ? 'held for the human' : 'not typed' }
  if (r.submitted) return { status: 'delivered', detail: `typed (${r.method})` }
  return { status: 'delivered', detail: r.queuedForAgent ? 'queued while Codex works: it takes it in its running turn (not confirmed yet)' : 'typed, not submitted' }
}

/** The "pointers only" rule as a check: no diff hunks, no long pasted blocks. */
export function isPointerOnly(text: string): boolean {
  return !/^(diff --git|--- a\/|\+\+\+ b\/|@@ )/m.test(text) && text.split('\n').every((l) => l.length <= 400)
}
