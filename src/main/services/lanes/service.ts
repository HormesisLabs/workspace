import { reviewerStartBudget, suggestedReviewTier, withinStartBudget } from './review-policy'
import { buildStatusBoard, founderBrief, parseTrainInput, type BoardTrainInput, type StatusBoardData } from './board'
import { briefFor, type LaneBrief } from './events'
import type { LeadBus, LeadEventKind } from './lead-events'
import { deliveryStateError, isOpenLane, newLane, transition, type LaneCommand, type LaneEffect, type LaneTransition } from './machine'
import { LANE_DEFAULT_MAX_ROUNDS, LANE_ID, pointerProblem, textProblem, type LaneBranch, type LaneParty, type LaneRecord, type LaneRole } from './schema'
import { deliveryGeneration, isLaneTier, LANE_DROP_BECAUSE, laneWaiver, SAME_PROVIDER_WAIVER, type LaneClosedAs } from '../../../shared/lanes'
import { clearStaleStall, detectStall, stallTold, STALL_DEFAULTS, type StallThresholds } from './stall'
import type { LaneStore } from './store'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import { finishedLines } from '../../../shared/finished-turn'
import type { Asleep } from '../../../shared/awake-age'
import { PENDING_REVIEWER, type LaneKeptWork } from '../../../shared/lanes'
import { nudgesDue, openWork, ownerBriefed, wakeDigestKeyed, type BranchFact, type OpenWorkRow, type QueuedPaneFact } from './open-work'
import { workLossText, type LaneWorkFacts, type MergedProof, type InstalledWork } from './ship-proof'
import { splitRefName } from '../worker-trees/git-ref'
import { parseSlotPriority, type SlotPriority } from '../../../shared/slot-priority'

/** Q2 (358): who a lane's slot level names as its setter on the waiting pane ("the agent, lane 358/privacy"). */
const laneSetter = (laneId: string, name: string | null | undefined): string => `${name ?? 'unknown'}, lane ${laneId}`
/** Q2 r2 (review 1): a lane's slot level is set only by a pane the call proves it comes from (its pane token). */
const UNPROVEN_LANE_PRIORITY = "a lane's priority is set only by its lead or integrator from a pane Workspace can prove (the pane token the workspace MCP server sends). Nothing was changed."
export interface PrioritySetter { paneId: string; name: string }

/**
 * The lane service: validation, the state machine, and the effects the plan
 * fires on each transition (docs/PLAN-LANES.md §3) — through injected ports,
 * so the whole flow runs in a test with a fake pane bus and a fake gate.
 *
 * Every effect is a POINTER brief typed through the draft-safe queueInput
 * (never a paste), a gate run on a clone (CPU, no LLM), an escalation, or an
 * inbox line. The service never types on behalf of the human and never
 * touches the base tree: the gate runs on `cp -c` clones that are removed
 * afterwards.
 */

export interface LanePaneInfo {
  paneId: string
  sessionId: string | null
  name: string
  projectId: string | null
  /** When the pane's agent last produced output (stall detection). */
  lastOutputAt: number | null
}

export interface LaneGateRun {
  ok: boolean
  summary: string
  durationMs: number
  /** Kept only when the gate failed (for the reviewer); the host removes green clones. */
  clone?: string
  /** 435 S4 r4 (ruling 2): the id of the gate log the host stored for this run (a branch lane's gate output). */
  log?: string
  /** 449: the base tip a branch lane's merge check read (a rebase is told once per tip and head). */
  baseTip?: string
}

export interface LaneServicePorts {
  store: LaneStore
  /** Pane by id (identity), with its CURRENT session id. Null when the pane is gone. */
  pane(paneId: string): LanePaneInfo | null
  /** 652: the pane is a lead by Workspace's record (Lead group, a Lead role, its fleet's chief: `lead-ownership.ts`).
   *  Optional: without it no orphaned lane is taken over. */
  isProjectLead?(paneId: string): boolean
  /** Draft-safe queueInput to a pane, from the lane bus. Resolves with delivered / parked / failed. */
  brief(target: LanePaneInfo, text: string, kind: LaneBrief['kind'], laneId: string, stillWanted?: () => boolean): Promise<{ status: 'delivered' | 'parked' | 'failed'; detail: string }>
  /** Clone `base`, apply the patch, run the gate command. Throws on a setup failure (clone/apply). */
  runGate(r: LaneRecord): Promise<LaneGateRun>
  /** 435 S4 r4: a stored gate log by its id (`LaneGateResult.log`); null when there is none. */
  readGateLog?(log: string): string | null
  sha256(path: string): Promise<string | null>
  fileExists(path: string): boolean
  /** 527: whether `name` is a branch (local or remote-tracking) in the repository of the lane's base; null when that
   *  cannot be read. Optional: without it a target is checked by its name only. */
  branchExists?(lane: LaneRecord, name: string): Promise<boolean | null>
  /** 435 S4: the branch an owner delivers, resolved in the lane base's repository: its HEAD commit, the main checkout
   *  and the branch it merges into (the owner's tree's base branch, else the main checkout's branch). Optional: without
   *  it, branch delivery is refused. */
  resolveBranch?(lane: LaneRecord, ownerPaneId: string, branch: string): Promise<{ ok: true; branch: LaneBranch; note?: string } | { ok: false; error: string }>
  /** 435 S5: merge a PASSed branch lane's exact commit into its base (lanes/branch.ts `mergeLaneBranch`). Optional:
   *  without it, `merge` is refused. */
  mergeBranch?(lane: LaneRecord): Promise<{ ok: true; commit: string; note?: string } | { ok: false; kind: string; error: string; checkout?: string }>
  /** 435 S5b: the project's standing reviewer for an automatic lane, reused or spawned (lazily, at the first delivery):
   *  "the other model" (Codex when installed, else Claude), never the owner. Optional: without it an automatic lane's
   *  first delivery is refused, said in words. */
  standingReviewer?(lane: LaneRecord, selection?: import('./standing-reviewer').ReviewerSelection): Promise<import('./standing-reviewer').Found>
  selectReviewerAtDelivery?: boolean
  reviewerReady?(lane: LaneRecord, paneId: string): Promise<boolean>
  /** 648: the reviewer will take its waiting brief by itself, later: asleep and being woken, queued for a live slot,
   *  starting, finishing a turn (`reviewer-capacity-host.ts` `reviewerWaitOf`); null when it is ready, blocked or gone.
   *  Optional: without it a brief not taken within the start budget is a failed start (562/626). */
  reviewerWaiting?(paneId: string): string | null
  reviewerKind?(paneId: string): 'codex' | 'claude' | null
  crossModelReviewer?(lane: LaneRecord, selection?: import('./standing-reviewer').ReviewerSelection): Promise<import('./standing-reviewer').Found>
  archiveReviewer?(paneId: string): Promise<void>
  diffPaths?(lane: LaneRecord, artifact: { branch?: LaneBranch; patch?: string }): Promise<string[]>
  /** 435 S5a r2: the human's Merge in the checkout holding the base (lanes/branch.ts `mergeInCheckout`). Optional. */
  mergeInCheckout?(lane: LaneRecord): Promise<{ ok: true; commit: string } | { ok: false; kind: string; error: string; checkout?: string }>
  /** 482: the lane's unreleased commits and uncommitted changes (`ship-proof.ts` `laneWorkFacts`). Optional: without it
   *  closes and drops are not checked. 694 5a r6: `readOnly` (the merged report) leaves no shared state behind: the
   *  live adapter's proof cache is a throwaway one, so a later drop never reads the report's answer. */
  laneWork?(r: LaneRecord, opts?: { readOnly?: boolean }): Promise<LaneWorkFacts>
  /** 482: keep that work before a drop (`keepLaneWork`: refs under refs/hw-kept/ and a bundle). */
  keepWork?(r: LaneRecord, facts: LaneWorkFacts): Promise<{ ok: true; kept: LaneKeptWork } | { ok: false; error: string }>
  /** 694 5a r4: is the lane's delivered commit in its target (`ship-proof.ts` `laneMergedCheck`)? Read by the merged
   *  report only; nothing closes a lane on it. Optional. */
  mergedCheck?(r: LaneRecord): Promise<MergedProof>
  /** 717: the installed build's commit and whether it holds the lane's delivery and tip (`installedCheck`). Optional:
   *  without it (or in a build that records no commit) nothing shows as shippable. */
  installed?: { commit: string; check(lane: LaneRecord): Promise<InstalledWork | null> }
  /** 482: the Open-work facts the store does not hold: panes queued at the budget, branches with unreleased commits. */
  openWorkFacts?(project: string | null): { queuedPanes: QueuedPaneFact[]; branches: BranchFact[] }
  /** 482: the project's STATUS.md (path, age; null age = missing) and docs/INDEX.md (path, or null when missing). */
  docsFacts?(project: string | null): { status: { path: string; ageMs: number | null } | null; index: string | null }
  /** 482 ruling 2 (the agent): a delivery without its `docs:` line is refused (the live app sets it; from the first founder
   *  build that ships it). Off: accepted with a note. */
  requireDocs?: boolean
  /** 482: the pane is queued at the live-agent budget (its agent has not started). */
  paneQueued?(paneId: string): boolean
  escalate(r: LaneRecord, title: string, detail: string): void
  /** 480: the lane left `escalated` (dropped, re-pointed for another round, …): its escalation card is answered. On 23 Oct
   *  lane 463 r2 was dropped two minutes after it escalated, and its card stood in Needs you on its owner's pane for
   *  22 h, until the founder marked it "not a question". Optional. */
  escalationSettled?(r: LaneRecord): void
  /** 656 item 3: a lane whose next move only the human can make (passed with no integrator): one Needs-you item instead of
   *  a nudge to the lead. `humanNudgeSettled` retires it when the lane leaves that state. Optional. */
  humanNudge?(r: LaneRecord, line: string): void
  humanNudgeSettled?(r: LaneRecord): void
  /** One line to the Orchestrator inbox (stalls only). */
  inbox(line: string): void
  /** Disk-pressure level (scratch-gc s2): `pause` refuses new lanes. Optional. */
  pressure?(): 'ok' | 'gc' | 'pause'
  /** PLAN-CAPACITY-ALERTS `tight`: why no new lane may start for this owner (its account's WIP hold), or null. Optional.
   *  525: a null may RESERVE a share of another account's room for this lane, so it is asked only once the lane is valid,
   *  right before it is stored (nothing awaits in between), and `capacityRelease` undoes it if storing throws. */
  capacityHold?(ownerPaneId: string): string | null
  capacityRelease?(ownerPaneId: string): void
  /** Publish / update the lead's `status` surface from the generated board. Optional in tests. */
  board?(lead: LanePaneInfo, data: StatusBoardData): Promise<void>
  /** Lead events (lead-events brief): coalesced lines to the lane's lead + the digest. Optional. */
  leadBus?: LeadBus
  /** 429: the interactions ledger's receipts (`finishedTurns` reads the receipts it is asked about from here, never from
   *  its caller). Optional: without it nothing is sent. */
  receipts?(): Promise<readonly AgentInteraction[]> | readonly AgentInteraction[]
  /** A lane record changed (the renderer's WORK rows / hourglass refresh). Optional. */
  changed?(record: LaneRecord): void
  /** s3: agent panes idle right now (idleForMs since their last output/turn), for the idle pull and the board. Optional. */
  idlePanes?(): Array<{ paneId: string; name: string; projectId: string | null; idleForMs: number }>
  /** s3: the hourly founder brief goes here (a surface on the lead pane + a file + a routed notice). Optional. */
  founderBrief?(lead: LanePaneInfo, brief: { title: string; markdown: string; needYou: number }): Promise<void>
  now(): number
  stall?: Partial<StallThresholds>
  /** 431: ms of [from, to] the Mac was asleep; a stall counts time awake. Absent: nothing is subtracted. */
  asleep?: Asleep
  log: { info(msg: string): void; warn(msg: string): void }
}

export type LaneResult<T = LaneRecord> = { ok: true; lane: T; note?: string } | { ok: false; error: string; code?: string }

export interface CreateLaneInput {
  id: string
  title: string
  project?: string | null
  release?: number | null
  owner: string
  /** 449 s2: empty (or PENDING_REVIEWER) = the project's standing reviewer, assigned at the first delivery. */
  reviewer: string
  integrator?: string | null
  base: string
  baseSha?: string | null
  brief: string
  gate?: string
  maxRounds?: number
  tier?: unknown
  /** The lane changes what the human sees: a judge card must be approved before an agent stages it. */
  visible?: boolean
  /** 449: the branch a branch delivery merges into (`main`, or a remote-tracking `origin/main`, checked only). */
  target?: string | null
  /** Q2 (358): urgent | normal | background for the owner's and reviewers' wakes and spawns; urgent needs priorityReason. */
  priority?: unknown
  priorityReason?: unknown
  /** Q2 r2: the proven caller (routes.ts); required with a priority. `undefined` = no priority was asked. */
  prioritySetter?: PrioritySetter | null
}

/** What an owner delivers: a patch or (435 S4) a branch, the report, and (482) its docs and skill lines. */
export interface DeliverInput { patch?: string; sha?: string; report: string; branch?: string; docs?: string; skill?: string }

/** 482: the reviewer sees whether the delivery said what docs it updated. */
export const DOCS_MISSING_NOTE = "docs: not stated. Next time pass docs: '<paths you updated>' or 'none — why' (the reviewer checks it)."

/** 482 ruling 2: the refusal names the field and both forms. */
export const DOCS_REQUIRED = "docs: required. Pass docs: '<the doc paths you updated>' (module CLAUDE.md, STATUS.md, plans) or docs: 'none — why'; nothing was delivered."

const NONE_WHY = /^none\s*(?:—|–|-|:)\s*\S.{2,}/i

/** 482: the `docs:` and `skill:` lines of a delivery, checked. `docs`: the paths updated, or `none — why`. `skill` (481):
 *  `created <path>`, `updated <path>` or `none — why`. Both optional for now (a delivery without docs is noted); a
 *  line that is given must say something. */
export function deliveryLines(input: { docs?: unknown; skill?: unknown }): { ok: true; docs: string | null; skill: string | null } | { ok: false; error: string } {
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/^\s*(docs|skill)\s*:\s*/i, '').trim() : v)
  const docs = clean(input.docs), skill = clean(input.skill)
  if (docs !== undefined && docs !== null && docs !== '') {
    if (typeof docs !== 'string' || docs.length > 600) return { ok: false, error: 'docs: one line, up to 600 chars: the doc paths you updated, or "none — why"' }
    if (/^none\b/i.test(docs) ? !NONE_WHY.test(docs) : !/[/\\]|\.mdx?\b/.test(docs)) return { ok: false, error: 'docs: name the doc paths you updated (e.g. "src/main/services/lanes/CLAUDE.md, STATUS.md"), or "none — why" with the reason' }
  }
  if (skill !== undefined && skill !== null && skill !== '') {
    if (typeof skill !== 'string' || skill.length > 400) return { ok: false, error: 'skill: one line, up to 400 chars' }
    if (!/^(created|updated)\s+\S/i.test(skill) && !NONE_WHY.test(skill)) return { ok: false, error: 'skill: "created <path>", "updated <path>" or "none — why"' }
  }
  return { ok: true, docs: typeof docs === 'string' && docs ? docs : null, skill: typeof skill === 'string' && skill ? skill : null }
}

/** 449: what `lanes.repoint` may change. */
export interface RepointLaneInput {
  tier?: unknown
  extraRoundReason?: string
  base?: string
  baseSha?: string | null
  brief?: string
  /** A branch name; '' or null clears it (back to the owner's tree / the base's own branch). */
  target?: string | null
  /** Q2 (358): a new slot level for the lane's parties (urgent needs priorityReason); may be the only change. */
  priority?: unknown
  priorityReason?: unknown
  /** Q2 r2: the proven caller (routes.ts); required with a priority. */
  prioritySetter?: PrioritySetter | null
}

/** 435 S5b / 449 s2: the reviewer of a lane whose reviewer comes at its first delivery. */
/** 562: the result a reviewer brief gets when its start budget runs out first (648: unless the reviewer is on its way). */
const START_BUDGET_EXPIRED = 'reviewer start budget expired'

/** 694 5a r4: one row of the read-only merged report (`LaneService.mergedReport`, `lanes.status({ mergedReport: true })`). */
export interface MergedReportRow {
  id: string
  state: LaneRecord['state']
  project: string | null
  owner: string
  lead: string | null
  branch: string
  /** The delivered commit. */
  sha: string
  /** The commit that brought it into the target, where, and a release that holds it (else null: merged, not released). */
  mergedIn: { sha: string; on: string | null; release: string | null; at: number }
  /** How long the lane has been in its state. */
  ageMs: number
  /** The checkout read: the one that has the branch, else the owner's recorded tree. */
  tree: string | null
  /** Commits on the branch that nothing released reaches (work after the delivery). */
  unreleased: number
  /** `git status --porcelain` lines (`??` = untracked), at most 20. */
  uncommitted: string[]
  untracked: number
  modified: number
  /** No unreleased commit, no uncommitted or untracked file, and the check could be read. */
  clean: boolean
  error: string | null
  /** The hand close, for the lead to run after looking. */
  drop: string
}
/** 717: an open lane whose work the installed build holds. Nothing closes it: `close` is the call a person makes. */
export interface InstalledReportRow { id: string; state: LaneRecord['state']; project: string | null; owner: string; branch: string; sha: string; tip: string; uncommitted: number; error: string | null; close: string }
export interface MergedReport { rows: MergedReportRow[]; checked: number; notMerged: number; patchLanes: number; unreadable: Array<{ id: string; why: string }>; installed?: { commit: string; shippable: InstalledReportRow[] } }

const PENDING_PARTY: LaneParty = { paneId: PENDING_REVIEWER, sessionId: null, name: 'a reviewer (at the first delivery)' }

/** A branch name a lane may name (a delivered branch, or a lane's target): what `git check-ref-format --branch` takes
 *  (527: the old letters-digits-._/- pattern refused `release/v4+hotfix` and let `a//b` through), up to 200 characters. */
const BRANCH_NAME = (v: string) => v.length > 0 && v.length <= 200 && v !== '@' && !v.startsWith('-') && !v.startsWith('/') && !v.endsWith('/') && !v.endsWith('.')
  && !v.includes('..') && !v.includes('//') && !v.includes('@{') && !/[\x00-\x20\x7f~^:?*[\\]/.test(v)
  && splitRefName(v).every((part) => !part.startsWith('.') && !part.endsWith('.lock'))

export class LaneService {
  /** 435 S4 r2: per lane, the gate run in flight (or queued after it). A new delivery's gate runs after the one in
   *  flight, never beside it, and the older one's result is dropped (`stale-gate`). */
  private gateChains = new Map<string, Promise<void>>()
  /** Lead notes for the board, by lead paneId (kept for the session; the board is regenerated). */
  private notes = new Map<string, string>()
  /** Release-level facts for the board header (installable, next build, gate, DMG), by lead paneId. */
  private trains = new Map<string, BoardTrainInput>()
  /** 429: receipts whose finished turn was already put on the lead bus (`finishedTurns`). */
  private toldFinished = new Set<string>()

  constructor(private readonly p: LaneServicePorts) {}

  /** Counts measured over a complete lane window; no workflow transition or activity timestamp change. */
  recordUsage(id: string, tokens: { owner: number; reviewer: number }): void {
    const r = this.p.store.get(id)
    if (!r || !Object.values(tokens).every(n => Number.isFinite(n) && n >= 0)) return
    if (r.tokens.owner === tokens.owner && r.tokens.reviewer === tokens.reviewer) return
    this.p.store.put({ ...r, tokens: { ...tokens } })
  }

  // ── reads ────────────────────────────────────────────────────────────────

  list(filter: { project?: string | null; release?: number | null; state?: string; open?: boolean } = {}): LaneRecord[] {
    return this.p.store.list()
      .filter((r) => (filter.project == null || r.project === filter.project) && (filter.release == null || r.release === filter.release) && (!filter.state || r.state === filter.state) && (!filter.open || isOpenLane(r)))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((r) => this.refreshParties(r))
  }

  /** Q2 (358): every open lane with a slot level and the panes it covers (owner, reviewers), from the store as it is: no
   *  pane refresh (pane ids are identity), so the live-slot queue can read it on every ordering. */
  slotLevels(): Array<{ paneIds: string[]; priority: import('../../../shared/slot-priority').SlotPriority }> {
    const out: Array<{ paneIds: string[]; priority: import('../../../shared/slot-priority').SlotPriority }> = []
    for (const r of this.p.store.list()) {
      if (!r.priority || !isOpenLane(r)) continue
      out.push({ paneIds: [r.owner.paneId, r.reviewer.paneId, r.additionalReviewer?.paneId].filter((id): id is string => !!id && id !== PENDING_REVIEWER), priority: r.priority })
    }
    return out
  }

  /** Context policy revalidation after a yield: store records only, without refreshing every party's pane.
   * Include ordering and pointer fields as well as state/membership; put() is the store's sole mutation path. */
  openFactsKey(): string {
    return JSON.stringify(this.p.store.list().filter(isOpenLane).map(r =>
      [r.id, r.state, r.updatedAt, r.owner.paneId, r.reviewer.paneId, r.integrator?.paneId, r.artifacts.report, r.brief]))
  }

  get(id: string): LaneRecord | undefined {
    const r = this.p.store.get(id)
    return r ? this.refreshParties(r) : undefined
  }

  /** Cached session ids follow the panes (restart, archive → wake). */
  private refreshParties(r: LaneRecord): LaneRecord {
    const fresh = (party: LaneParty | null): LaneParty | null => {
      if (!party) return null
      const pane = this.p.pane(party.paneId)
      return pane && pane.sessionId !== party.sessionId ? { ...party, sessionId: pane.sessionId } : party
    }
    const owner = fresh(r.owner)!, reviewer = fresh(r.reviewer)!, integrator = fresh(r.integrator)
    if (owner === r.owner && reviewer === r.reviewer && integrator === r.integrator) return r
    const next = { ...r, owner, reviewer, integrator }
    this.p.store.put(next)
    return next
  }

  /** Context caps: a rotated agent's successor takes its lanes (owner / reviewer / integrator), same name, new pane. */
  rebindParty(oldPaneId: string, next: { paneId: string; sessionId: string | null; name: string }): string[] {
    const moved: string[] = []
    for (const r of this.p.store.list()) {
      if (!isOpenLane(r)) continue
      const swap = (party: LaneParty | null): LaneParty | null => party && party.paneId === oldPaneId ? { ...party, paneId: next.paneId, sessionId: next.sessionId, name: next.name } : party
      const owner = swap(r.owner)!, reviewer = swap(r.reviewer)!, integrator = swap(r.integrator)
      if (owner === r.owner && reviewer === r.reviewer && integrator === r.integrator) continue
      this.p.store.put({ ...r, owner, reviewer, integrator, updatedAt: Date.now() })
      moved.push(r.id)
    }
    return moved
  }

  // ── commands ─────────────────────────────────────────────────────────────

  /**
   * 435 S5b (PLAN §2; the agent's rulings): the lane Workspace opens for an isolated worker spawned by a lead without
   * one, so isolated work always has a route to main. Owner = the worker; integrator and lead = the spawning pane;
   * reviewer = PENDING until the first delivery (the standing reviewer is spawned lazily then). SILENT: no "assigned"
   * brief is typed into the worker before its lead's own brief, and none to a reviewer that does not exist yet; the
   * worker learns the lane id from its first brief's isolation line.
   */
  async createAuto(input: { id: string; title: string; owner: string; lead: string; base: string; brief: string; project?: string | null; taskBrief?: string | null; target?: string | null }): Promise<LaneResult> {
    if (!LANE_ID.test(input.id)) return { ok: false, error: `id: ${input.id} is not a lane id`, code: 'bad-input' }
    if (this.p.store.get(input.id)) return { ok: false, error: `lane ${input.id} already exists`, code: 'exists' }
    const owner = this.p.pane(input.owner), lead = this.p.pane(input.lead)
    if (!owner || !lead) return { ok: false, error: `no open pane ${!owner ? input.owner : input.lead}`, code: 'bad-input' }
    const party = (p: NonNullable<ReturnType<LaneServicePorts['pane']>>): LaneParty => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.name })
    const record = newLane({
      id: input.id, title: input.title.trim().slice(0, 120) || 'Isolated work', project: input.project ?? owner.projectId ?? null, release: null,
      owner: party(owner), reviewer: PENDING_PARTY,
      integrator: party(lead), lead: party(lead), base: input.base, baseSha: null, brief: input.taskBrief || input.brief, gate: '', auto: true,
    }, this.p.now())
    if (input.taskBrief) record.taskBrief = input.taskBrief
    // 527: the branch its tree started from (the default branch) is the lane's target, on the record for all to see.
    if (input.target && BRANCH_NAME(input.target)) record.target = input.target
    this.p.store.put(record)
    this.p.changed?.(record)
    this.p.log.info(`[lanes] ${record.id} opened automatically for ${owner.name} (lead ${lead.name}); its reviewer comes at the first delivery`)
    await this.publishBoard(record)
    return { ok: true, lane: this.p.store.get(record.id)! }
  }

  async create(input: CreateLaneInput, callerPaneId: string | null): Promise<LaneResult> {
    if (typeof input.id !== 'string' || !LANE_ID.test(input.id)) return { ok: false, error: 'id: required, e.g. "153/lanes-v1" (letters, digits, . _ / -; up to 80 chars)', code: 'bad-input' }
    if (this.p.store.get(input.id)) return { ok: false, error: `lane ${input.id} already exists`, code: 'exists' }
    // 435 S5b (the agent, Q3): a lead's own lane for a worker REPLACES its automatic lane while nothing is delivered on it
    // ("replaced by <id>"). Once a delivery is pinned there, refuse and point to it: a pinned delivery and its review are
    // never orphaned.
    const found = typeof input.owner === 'string' ? this.p.store.list().find((x) => x.auto && isOpenLane(x) && x.owner.paneId === input.owner) : undefined
    // 449 s3 (items 10+11): an automatic lane whose delivery PASSED (or is merged / staged) is done with its slice: a new
    // lane takes the worker's next one, and the automatic lane keeps its PASS for the merge (it is not replaced).
    const auto = found && found.state !== 'passed' && found.state !== 'staged' ? found : undefined
    if (auto) {
      const delivered = !!(auto.artifacts.branch || auto.artifacts.patch) || (auto.state !== 'assigned' && auto.state !== 'working')
      if (delivered) return { ok: false, error: `${auto.owner.name ?? input.owner} already delivered on its automatic lane ${auto.id}: use that lane (workspace.lanes.status({ id: '${auto.id}' }))`, code: 'auto-lane-delivered' }
    }
    if (this.p.pressure?.() === 'pause') return { ok: false, error: 'disk pressure: under 10 GB free, no new lane opens until scratch GC frees space (Health → Disk)', code: 'disk-pressure' }
    for (const [label, v, opts] of [['title', input.title, { required: true, max: 120 }], ['base', input.base, { required: true, max: 400 }], ['gate', input.gate, { max: 2_000 }]] as const) {
      const problem = textProblem(label, v, opts)
      if (problem) return { ok: false, error: problem, code: 'bad-input' }
    }
    if (input.tier !== undefined && !isLaneTier(input.tier)) return { ok: false, error: 'tier: expected 0, 1, 2 or 3', code: 'bad-input' }
    const briefProblem = pointerProblem('brief', input.brief, { required: true })
    if (briefProblem) return { ok: false, error: briefProblem, code: 'bad-input' }
    if (!this.p.fileExists(input.brief.split('#')[0])) return { ok: false, error: `brief: ${input.brief.split('#')[0]} does not exist — the brief is a file pointer`, code: 'bad-input' }
    if (!this.p.fileExists(input.base)) return { ok: false, error: `base: ${input.base} does not exist`, code: 'bad-input' }
    if (input.target != null && input.target !== '' && (typeof input.target !== 'string' || !BRANCH_NAME(input.target))) return { ok: false, error: 'target: a branch name (e.g. main, or origin/main)', code: 'bad-input' }
    const asksPriority = input.priority !== undefined || input.priorityReason !== undefined
    if (asksPriority && !input.prioritySetter) return { ok: false, error: UNPROVEN_LANE_PRIORITY, code: 'priority-unproven' }
    const slot = parseSlotPriority(input.priority, input.priorityReason, laneSetter(input.id, input.prioritySetter?.name), this.p.now())
    if (!slot.ok) return { ok: false, error: slot.error, code: 'bad-input' }
    const party = (role: LaneRole, paneId: string | null | undefined): LaneParty | null | string => {
      if (!paneId) return null
      const pane = this.p.pane(paneId)
      return pane ? { paneId, sessionId: pane.sessionId, name: pane.name } : `${role}: no open pane ${paneId} (use paneIds from workspace.agents.list)`
    }
    // 449 s2 (item 3): no reviewer named = the project's standing reviewer, found or spawned at the first delivery
    // (`assignReviewer`, as an automatic lane's), never the owner.
    const pendingReviewer = !input.reviewer || input.reviewer === PENDING_REVIEWER
    const owner = party('owner', input.owner), reviewer = pendingReviewer ? PENDING_PARTY : party('reviewer', input.reviewer), integrator = party('integrator', input.integrator)
    for (const x of [owner, reviewer, integrator]) if (typeof x === 'string') return { ok: false, error: x, code: 'bad-input' }
    if (!owner) return { ok: false, error: 'owner: required', code: 'bad-input' }
    if (!reviewer) return { ok: false, error: 'reviewer: required', code: 'bad-input' }
    if ((owner as LaneParty).paneId === (reviewer as LaneParty).paneId) return { ok: false, error: 'reviewer must be a different pane from the owner', code: 'bad-input' }
    const maxRounds = typeof input.maxRounds === 'number' && Number.isFinite(input.maxRounds) ? Math.min(2, Math.max(1, Math.round(input.maxRounds))) : LANE_DEFAULT_MAX_ROUNDS
    const leadPane = callerPaneId ? this.p.pane(callerPaneId) : null
    const record = newLane({
      id: input.id, title: input.title.trim(), project: input.project ?? (owner as LaneParty && this.p.pane((owner as LaneParty).paneId)?.projectId) ?? null,
      release: typeof input.release === 'number' ? input.release : null,
      owner: owner as LaneParty, reviewer: reviewer as LaneParty, integrator: integrator as LaneParty | null,
      lead: leadPane ? { paneId: leadPane.paneId, sessionId: leadPane.sessionId, name: leadPane.name } : null,
      base: input.base, baseSha: input.baseSha ?? null, brief: input.brief, gate: (input.gate ?? '').trim(), maxRounds, tier: input.tier, visible: input.visible === true,
    }, this.p.now())
    if (input.target) record.target = input.target
    if (slot.priority) record.priority = slot.priority
    // 525 r1 recheck R3b (Kip G.): the capacity check last, once nothing but the store can fail, so a refused or invalid
    // request never spends a share of another account's room; a store that throws gives the share back.
    const ownerId = (owner as LaneParty).paneId
    const hold = this.p.capacityHold?.(ownerId) ?? null
    if (hold) return { ok: false, error: `capacity: ${hold}`, code: 'capacity-hold' }
    try { this.p.store.put(record) } catch (err) { this.p.capacityRelease?.(ownerId); throw err }
    this.p.changed?.(record)
    if (auto) await this.apply(auto.id, { type: 'drop', by: callerPaneId ?? 'human', reason: `replaced by ${record.id}`, notify: false })
    this.p.log.info(`[lanes] ${record.id} created by ${callerPaneId ?? 'human'}: owner ${record.owner.name}, reviewer ${record.reviewer.name}`)
    // s3: the owner is briefed at creation (the "idle until briefed" stall); the reviewer gets its notice as before
    // (449 s2: a reviewer still to come gets it with the delivery instead).
    await this.fire(record, pendingReviewer || record.tier === 0 ? [{ kind: 'brief-owner-assigned' }] : [{ kind: 'brief-owner-assigned' }, { kind: 'brief-reviewer-assigned' }])
    await this.publishBoard(record)
    return { ok: true, lane: this.p.store.get(record.id)! }
  }

  /**
   * lead-events s3: the caller's next lane — the oldest `assigned` (or `failed`, a fix round) lane it owns
   * that is not being worked. `workspace.lanes.next` for an idle specialist with an empty queue; the idle
   * pull (`idleTick`) sends the same lane unasked. Never invents work: no lane → `null`.
   */
  next(callerPaneId: string): { lane: LaneRecord; brief: string } | null {
    const lane = this.queued(callerPaneId)[0]
    return lane ? { lane, brief: this.nextBrief(lane).text } : null
  }

  /** The caller's queue in `next` order: none while one is in progress. */
  private queued(callerPaneId: string): LaneRecord[] {
    const mine = this.p.store.list().filter((r) => r.owner.paneId === callerPaneId)
    if (mine.some((r) => ['working', 'delivered', 'reviewing'].includes(r.state))) return []
    // The fix round first (a reviewer is waiting on it), whatever its age; then the oldest assignment (review s3 r1).
    const rank = (r: LaneRecord) => (r.state === 'failed' ? 0 : 1)
    return mine.filter((r) => r.state === 'assigned' || r.state === 'failed').sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt)
  }

  /** 449: a lane that failed only on a rebase gets the rebase brief, never "review FAIL" (it was never reviewed). */
  private nextBrief(lane: LaneRecord): { text: string; kind: LaneBrief['kind'] } {
    const effect: LaneEffect = lane.state !== 'failed' ? { kind: 'brief-owner-assigned' } : lane.rebase ? { kind: 'brief-owner-rebase' } : { kind: 'brief-owner-failed' }
    const brief = briefFor(this.refreshParties(lane), effect)
    return { text: brief?.text ?? `Lane ${lane.id} is yours. Brief: ${lane.brief}.`, kind: brief?.kind ?? 'next' }
  }

  /** 449: the owner already holds this rebase's notice (same base tip and head): delivered, or (r2) parked for the
   *  delivery the lane is still at, so still able to land. Nothing to repeat. */
  private static toldRebase(r: LaneRecord): boolean {
    if (r.state !== 'failed' || !r.rebase) return false
    const p = r.rebase.parked
    return r.rebase.told === r.rebase.key || (!!p && p.key === r.rebase.key && p.generation === deliveryGeneration(r))
  }

  /**
   * The idle pull: a pane idle for `idleMs` that owns no lane in progress gets its next queued lane typed
   * (draft-safe), at most once per lane per `repeatMs`. Returns what was sent. Called by the host every 2 min.
   */
  async idleTick(panes: Array<{ paneId: string; idleForMs: number }>, opts: { idleMs?: number; repeatMs?: number } = {}): Promise<Array<{ paneId: string; laneId: string; status: string }>> {
    const idleMs = opts.idleMs ?? 3 * 60_000, repeatMs = opts.repeatMs ?? 30 * 60_000
    const now = this.p.now()
    const out: Array<{ paneId: string; laneId: string; status: string }> = []
    for (const p of panes) {
      if (p.idleForMs < idleMs) continue
      // 449: a rebase the owner already holds is not pulled again (it was re-sent as "review FAIL" every 30 min).
      // 571: nor is an automatic lane nobody took up: it is a route to main, not a task (569-561b-review: 7 re-briefs in 3.5 h,
      // each waking a read-only pane). Its worker heard of it in its first brief.
      const lane = this.queued(p.paneId).find((r) => !LaneService.toldRebase(r) && !(r.auto && r.state === 'assigned'))
      if (!lane) continue
      const last = lane.events.filter((e) => e.kind === 'briefed' && /^(next|failed|rebase) brief → owner/.test(e.detail ?? '')).at(-1)
      if (last && now - last.at < repeatMs) continue
      const pane = this.p.pane(p.paneId)
      if (!pane) continue
      const brief = this.nextBrief(lane)
      try {
        const res = await this.p.brief(pane, brief.text, brief.kind, lane.id, this.stillWanted(lane, brief.kind))
        this.note(lane.id, `${brief.kind} brief → owner ${pane.name}: ${res.status} (idle pull)`, 'briefed')
        if (brief.kind === 'rebase') this.markToldRebase(lane.id, lane.rebase?.key, res.status, deliveryGeneration(lane))
        out.push({ paneId: p.paneId, laneId: lane.id, status: res.status })
      } catch (err) { this.note(lane.id, `idle pull to ${pane.name} failed: ${msg(err)}`) }
    }
    return out
  }

  async start(id: string, callerPaneId: string | null): Promise<LaneResult> {
    return this.apply(id, { type: 'start', by: callerPaneId ?? 'human' })
  }

  /** S5b r3: one reviewer assignment at a time per lane (the tail of each lane's chain). */
  private readonly assigning = new Map<string, Promise<unknown>>()

  /**
   * 435 S5b r3 (Quill Z., S5b r2 F1; the agent): an automatic lane's reviewer, assigned once. Assignments on one lane run
   * one after another; each re-reads the lane first (another one may have assigned it already: then nothing is looked
   * up or written) and again after its lookup, and writes only if the lane is still in the state it read and its
   * reviewer is still pending. A duplicate never changes the reviewer or the delivery.
   */
  private resolvePrimaryReviewer(id: string): Promise<{ ok: true } | { ok: false; error: string; code: 'no-reviewer' | 'not-found' }> {
    const run = async (): Promise<{ ok: true } | { ok: false; error: string; code: 'no-reviewer' | 'not-found' }> => {
      const before = this.p.store.get(id)
      if (!before) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
      if ((!this.p.selectReviewerAtDelivery && before.reviewer.paneId !== PENDING_REVIEWER) || before.tier === 0) return { ok: true }
      let active = true
      const rv = this.p.standingReviewer ? await withinStartBudget(this.p.standingReviewer(before, { stillWanted: () => active && this.p.store.get(id)?.state === before.state }).catch((err: unknown) => ({ ok: false as const, error: msg(err) })), reviewerStartBudget(before.tier ?? 1), { ok: false as const, error: 'reviewer start budget expired' }) : { ok: false as const, error: 'no standing reviewer is available here' }
      active = false
      if (!rv.ok) return { ok: false, error: `this lane's reviewer could not be found or started (${rv.error})`, code: 'no-reviewer' }
      if (rv.party.paneId === before.owner.paneId) return { ok: false, error: 'the standing reviewer is this worker itself', code: 'no-reviewer' }
      const cur = this.p.store.get(id)
      if (!cur) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
      if (cur.reviewer.paneId !== before.reviewer.paneId) return { ok: true }
      if (cur.state !== before.state) return { ok: false, error: `lane ${id} changed while its reviewer was found (now ${cur.state}); nothing was delivered: look at it again`, code: 'no-reviewer' }
      this.p.store.put({ ...cur, reviewer: rv.party, ...(rv.waiver ? { reviewWaivers: [rv.waiver] } : {}), updatedAt: this.p.now() })
      this.note(id, `reviewer: ${rv.party.name ?? rv.party.paneId}${rv.spawned ? ' (project standing reviewer created)' : ' (the project\'s standing reviewer)'}`)
      return { ok: true }
    }
    const prev = this.assigning.get(id)
    const next = prev ? prev.then(run, run) : run()
    this.assigning.set(id, next)
    void next.finally(() => { if (this.assigning.get(id) === next) this.assigning.delete(id) })
    return next
  }

  private needsCrossModel(r: LaneRecord): boolean {
    // 694 5a (705): a same-provider waiver stands only while no cross-model reviewer is assigned; an assigned one is
    // owed its verdict, and a waiver never drops it.
    const waived = !!laneWaiver(r) && !(r.additionalReviewer && r.additionalReviewer.paneId !== PENDING_REVIEWER)
    if ((r.tier ?? 1) < 2 || waived) return false
    const author = this.p.reviewerKind?.(r.owner.paneId), primary = this.p.reviewerKind?.(r.reviewer.paneId)
    return !author || !primary || author === primary
  }

  /** 694 5a (697, 705): what is left of `reviewWaivers` once a reviewer is assigned: a "reviewer unavailable" note is
   *  over (that slot has its reviewer now), and a same-provider waiver stays only while it still stands (T2+, the
   *  primary shares the author's provider, no cross-model reviewer assigned). */
  private waiversAfterAssign(next: LaneRecord): string[] {
    const author = this.p.reviewerKind?.(next.owner.paneId), primary = this.p.reviewerKind?.(next.reviewer.paneId)
    const covered = (next.tier ?? 1) < 2 || (!!author && !!primary && author !== primary)
    return (next.reviewWaivers ?? []).filter((w) => w.startsWith(SAME_PROVIDER_WAIVER) && !covered && !(next.additionalReviewer && next.additionalReviewer.paneId !== PENDING_REVIEWER))
  }

  private validCrossModel(r: LaneRecord, party: LaneParty): boolean {
    const reference = this.p.reviewerKind?.(r.owner.paneId) ?? this.p.reviewerKind?.(r.reviewer.paneId)
    const kind = this.p.reviewerKind?.(party.paneId)
    return party.paneId !== r.owner.paneId && party.paneId !== r.reviewer.paneId &&
      (!this.p.reviewerKind || (!!reference && !!kind && reference !== kind))
  }

  private notifyReviewUnavailable(r: LaneRecord, slot: 'primary' | 'crossModel'): void {
    if (r.reviewStart?.notified) return
    const reason = `reviewer unavailable: workspace.lanes.assignReviewer({ id, paneId, slot: "${slot}" })`
    const next: LaneRecord = clearStaleStall(r, { ...r, state: 'reviewing', stateSince: r.state === 'reviewing' ? r.stateSince : this.p.now(),
      reviewStart: { ...(r.reviewStart ?? { at: this.p.now(), reached: [] }), notified: true } })
    this.p.store.put(next)
    this.note(r.id, reason)
    this.p.leadBus?.emit(next, 'review-unavailable', { reason })
    this.p.inbox(`lane ${r.id}: ${reason}`)
    this.p.changed?.(next)
    void this.publishBoard(next)
  }

  private readonly reviewing = new Map<string, Promise<LaneResult>>()
  private reviewSerial(id: string, run: () => Promise<LaneResult>): Promise<LaneResult> {
    const previous = this.reviewing.get(id)
    const next = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.reviewing.get(id) === next) this.reviewing.delete(id)
    })
    this.reviewing.set(id, next)
    return next
  }

  assignReviewer(id: string, input: { paneId: unknown; slot: unknown }, caller: string | null): Promise<LaneResult> {
    return this.reviewSerial(id, () => this.assignReviewerNow(id, input, caller))
  }

  private async assignReviewerNow(id: string, input: { paneId: unknown; slot: unknown }, caller: string | null, automatic = false): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, code: 'not-found', error: `no lane ${id}` }
    if (!automatic && (!caller || caller !== r.lead?.paneId)) return { ok: false, code: 'not-lead', error: 'only the lane lead assigns a reviewer' }
    if (r.state !== 'reviewing') return { ok: false, code: 'illegal-transition', error: 'reviewer assignment requires an open review' }
    if ((input.slot !== 'primary' && input.slot !== 'crossModel') || typeof input.paneId !== 'string') return { ok: false, code: 'bad-input', error: 'paneId and slot (primary or crossModel) are required' }
    const pane = this.p.pane(input.paneId), primary = input.slot === 'primary'
    if (!pane || pane.projectId !== r.project || pane.paneId === r.owner.paneId || pane.paneId === (primary ? r.additionalReviewer : r.reviewer)?.paneId) return { ok: false, code: 'bad-input', error: 'choose an independent reviewer pane in the lane project' }
    const party: LaneParty = { paneId: pane.paneId, sessionId: pane.sessionId, name: pane.name }
    // 694 5a (705): the lead's cross-model reviewer is judged as assigned: a same-provider waiver never refuses it.
    if (!primary && (!this.needsCrossModel({ ...r, additionalReviewer: party }) || !this.validCrossModel(r, pane))) return { ok: false, code: 'bad-input', error: 'crossModel requires the opposite of the author model, or the primary model when the author is unknown' }
    const old = primary ? r.reviewer : r.additionalReviewer
    if (old?.paneId === pane.paneId && (r.reviewStart?.reached.includes(pane.paneId) || r.reviews?.some(v => v.paneId === pane.paneId))) return { ok: true, lane: r }
    let next: LaneRecord = { ...r, ...(primary ? { reviewer: party } : { additionalReviewer: party }), updatedAt: this.p.now() }
    next.crossModelRequired = this.needsCrossModel(next)
    if (!next.crossModelRequired) next.additionalReviewer = null
    next.reviewWaivers = this.waiversAfterAssign(next)
    const kept = [next.reviewer.paneId, next.additionalReviewer?.paneId].filter(p => p !== old?.paneId)
    next = { ...next, reviews: next.reviews?.filter(v => kept.includes(v.paneId)),
      reviewStart: { ...r.reviewStart, at: this.p.now(), reached: (r.reviewStart?.reached ?? []).filter(p => kept.includes(p)), notified: automatic ? r.reviewStart?.notified : false,
        manual: [...(r.reviewStart?.manual ?? []).filter(id => kept.includes(id)), ...(!automatic ? [pane.paneId] : [])] } }
    this.p.store.put(next)
    this.note(id, `${automatic ? 'bus' : 'lead'} assigned ${input.slot} reviewer: ${pane.paneId}`)
    this.p.changed?.(next)
    await this.fire({ ...next, reviewer: party, additionalReviewer: null }, [{ kind: 'brief-reviewer-delivered' }])
    void this.publishBoard(this.p.store.get(id)!)
    return { ok: true, lane: this.p.store.get(id)! }
  }

  private readonly retrying = new Set<string>()
  private async retryReviewer(id: string, failedPane: string): Promise<void> {
    const r = this.p.store.get(id)
    if (!r || !['delivered', 'reviewing'].includes(r.state) || r.reviews?.some(v => v.paneId === failedPane)) return
    const slot = r.reviewer.paneId === failedPane ? 'primary' : 'crossModel'
    if (slot === 'crossModel' && r.additionalReviewer?.paneId !== failedPane && failedPane !== PENDING_REVIEWER) return
    if (r.reviewStart?.manual?.includes(failedPane)) { this.notifyReviewUnavailable(r, slot); return }
    const key = `${id}:${deliveryGeneration(r)}:${slot}`
    if (this.retrying.has(key)) {
      if (failedPane !== PENDING_REVIEWER && r.reviewStart?.reassigned?.includes(slot)) this.notifyReviewUnavailable(r, slot)
      return
    }
    const select = slot === 'primary' ? this.p.standingReviewer : this.p.crossModelReviewer
    if (!select) return
    if (r.reviewStart?.reassigned?.includes(slot)) { this.notifyReviewUnavailable(r, slot); return }
    this.retrying.add(key)
    // Retire before the await: old parked briefs and verdicts immediately lose authority.
    const retired: LaneRecord = { ...r, state: 'reviewing',
      ...(slot === 'primary' ? { reviewer: { paneId: PENDING_REVIEWER, sessionId: null, name: 'pending' } } : { additionalReviewer: null }),
      reviewStart: { ...r.reviewStart, at: this.p.now(), reached: (r.reviewStart?.reached ?? []).filter(p => p !== failedPane),
        reassigned: [...(r.reviewStart?.reassigned ?? []), slot] } }
    this.p.store.put(retired)
    const wanted = () => {
      const cur = this.p.store.get(id)
      return !!cur && deliveryGeneration(cur) === deliveryGeneration(r) && (cur.repoints ?? 0) === (r.repoints ?? 0) && cur.state === 'reviewing' &&
        (slot === 'primary' ? cur.reviewer.paneId === PENDING_REVIEWER : !cur.additionalReviewer)
    }
    let active = true
    try {
      const result = await withinStartBudget(select(retired, { exclude: [failedPane], stillWanted: () => active && wanted() }).catch(e => ({ ok: false as const, error: msg(e) })),
        reviewerStartBudget(r.tier ?? 1), { ok: false as const, error: 'reviewer retry start budget expired' })
      active = false
      if (!wanted()) return
      if (result.ok && result.party.paneId !== failedPane && result.party.paneId !== r.owner.paneId) {
        if (result.waiver) this.p.store.put({ ...this.p.store.get(id)!, reviewWaivers: [result.waiver] })
        const assigned = await this.assignReviewerNow(id, { paneId: result.party.paneId, slot }, null, true)
        if (assigned.ok) return
      }
      this.notifyReviewUnavailable(this.p.store.get(id)!, slot)
    } finally { active = false; this.retrying.delete(key) }
  }

  private async prepareReview(id: string, artifact: { branch?: LaneBranch; patch?: string }): Promise<LaneResult | undefined> {
    let r = this.p.store.get(id)!
    if (!['assigned', 'working', 'failed'].includes(r.state)) return undefined
    const paths = await this.p.diffPaths?.(r, artifact).catch(() => [])
    const suggestedTier = suggestedReviewTier(paths ?? [])
    r = { ...this.p.store.get(id)!, suggestedTier, ...(r.tierOverride === false && paths?.length ? { tier: suggestedTier } : {}), reviewWaivers: [] }
    this.p.store.put(r)
    if (r.tier === 0) return undefined
    const assigned = await this.resolvePrimaryReviewer(id)
    r = this.p.store.get(id)!
    if (!assigned.ok) {
      if (!['assigned', 'working', 'failed'].includes(r.state)) return assigned
      const reason = `T${r.tier ?? 1} reviewer unavailable: ${assigned.error}; review remains open`
      this.p.store.put({ ...r, ...(this.p.selectReviewerAtDelivery ? { reviewer: { paneId: PENDING_REVIEWER, sessionId: null, name: 'pending' } } : {}), additionalReviewer: null, crossModelRequired: this.needsCrossModel(r), reviewWaivers: [reason] })
      this.note(id, reason)
      return undefined
    }
    r = { ...r, crossModelRequired: this.needsCrossModel(r) }
    this.p.store.put(r)
    if (!r.crossModelRequired) { this.p.store.put({ ...r, additionalReviewer: null }); return undefined }
    if (r.additionalReviewer && this.validCrossModel(r, r.additionalReviewer)) return undefined
    const cross = this.p.crossModelReviewer
      ? await withinStartBudget(this.p.crossModelReviewer(r).catch((err: unknown) => ({ ok: false as const, error: msg(err) })), reviewerStartBudget(r.tier ?? 2), { ok: false as const, error: 'cross-model start budget expired' })
      : { ok: false as const, error: 'cross-model provider unavailable' }
    const current = this.p.store.get(id)!
    if (current.state !== r.state || deliveryGeneration(current) !== deliveryGeneration(r) || current.reviewer.paneId !== r.reviewer.paneId) return { ok: false, code: 'illegal-transition', error: 'lane changed while resolving its cross-model reviewer' }
    if (cross.ok && this.validCrossModel(current, cross.party)) {
      this.p.store.put({ ...current, additionalReviewer: cross.party })
    } else {
      const reason = `cross-model reviewer unavailable: ${cross.ok ? 'not independent' : cross.error}; review remains open`
      this.p.store.put({ ...current, additionalReviewer: null, reviewWaivers: [reason] })
      this.note(id, reason)
    }
    return undefined
  }

  /** Preparation and acceptance share one per-lane transaction: a duplicate cannot mutate an accepted review. */
  private readonly delivering = new Map<string, Promise<LaneResult>>()

  deliver(id: string, input: DeliverInput, callerPaneId: string | null): Promise<LaneResult> {
    const run = () => this.deliverSerial(id, input, callerPaneId)
    const previous = this.delivering.get(id)
    const next = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.delivering.get(id) === next) this.delivering.delete(id)
    })
    this.delivering.set(id, next)
    return next
  }

  private async deliverSerial(id: string, input: DeliverInput, callerPaneId: string | null): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const lines = deliveryLines(input)
    if (!lines.ok) return { ok: false, error: lines.error, code: 'bad-input' }
    if (this.p.requireDocs && !lines.docs) return { ok: false, error: DOCS_REQUIRED, code: 'docs-required' }
    const { docs, skill } = lines
    if (callerPaneId && callerPaneId !== r.owner.paneId) return { ok: false, error: `only the lane's owner (${r.owner.name ?? r.owner.paneId}) delivers it`, code: 'not-owner' }
    if (!['assigned', 'working', 'failed'].includes(r.state)) return { ok: false, code: 'illegal-transition', error: deliveryStateError(r.state) }
    // 435 S4: a branch delivery (an isolated worker's own branch), pinned to its HEAD commit; the merge check against the
    // base branch's CURRENT tip runs as the gate. Exactly one of branch or patch.
    if (input.branch !== undefined && input.branch !== '') {
      if (input.patch || input.sha) return { ok: false, error: 'deliver either { branch, report } or { patch, sha, report }, not both', code: 'bad-input' }
      if (typeof input.branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(input.branch) || input.branch.includes('..')) return { ok: false, error: 'branch: a branch name (e.g. hw/ava-v-1a2b3c4d)', code: 'bad-input' }
      const problem = pointerProblem('report', input.report, { required: true })
      if (problem) return { ok: false, error: problem, code: 'bad-input' }
      if (!this.p.fileExists(input.report.split('#')[0])) return { ok: false, error: `report: ${input.report.split('#')[0]} does not exist`, code: 'bad-input' }
      if (!this.p.resolveBranch) return { ok: false, error: 'branch delivery is not available here; deliver a patch', code: 'bad-input' }
      const resolved = await this.p.resolveBranch(r, callerPaneId ?? r.owner.paneId, input.branch)
      if (!resolved.ok) return { ok: false, error: resolved.error, code: 'bad-input' }
      const prepared = await this.prepareReview(id, { branch: resolved.branch })
      if (prepared) return prepared
      const res = await this.apply(id, { type: 'deliver', by: callerPaneId ?? 'human', branch: resolved.branch, report: input.report, docs, skill })
      const note = [resolved.note, docs ? null : DOCS_MISSING_NOTE].filter(Boolean).join(' ')
      return res.ok && note ? { ...res, note } : res
    }
    const patch = input.patch ?? '', sha = input.sha ?? ''
    for (const [label, v] of [['patch', patch], ['report', input.report]] as const) {
      const problem = pointerProblem(label, v, { required: true })
      if (problem) return { ok: false, error: problem, code: 'bad-input' }
    }
    if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/i.test(sha)) return { ok: false, error: 'sha: the patch file\'s SHA-256 (64 hex chars)', code: 'bad-input' }
    if (!this.p.fileExists(patch)) return { ok: false, error: `patch: ${patch} does not exist`, code: 'bad-input' }
    if (!this.p.fileExists(input.report.split('#')[0])) return { ok: false, error: `report: ${input.report.split('#')[0]} does not exist`, code: 'bad-input' }
    const actual = await this.p.sha256(patch)
    if (!actual) return { ok: false, error: `patch: could not hash ${patch}`, code: 'bad-input' }
    if (actual.toLowerCase() !== sha.toLowerCase()) return { ok: false, error: `sha: ${patch} hashes to ${actual.slice(0, 12)}…, not ${sha.slice(0, 12)}… — re-cut the patch or fix the sha`, code: 'sha-mismatch' }
    const prepared = await this.prepareReview(id, { patch })
    if (prepared) return prepared
    const res = await this.apply(id, { type: 'deliver', by: callerPaneId ?? 'human', patch: patch, sha: actual.toLowerCase(), report: input.report, docs, skill })
    return res.ok && !docs ? { ...res, note: DOCS_MISSING_NOTE } : res
  }

  review(id: string, input: { verdict: string; reviewPath: string; required?: string[] }, callerPaneId: string | null): Promise<LaneResult> {
    return this.reviewSerial(id, () => this.reviewVerdict(id, input, callerPaneId))
  }

  private async reviewVerdict(id: string, input: { verdict: string; reviewPath: string; required?: string[] }, callerPaneId: string | null): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const verdict = typeof input.verdict === 'string' ? input.verdict.trim().toUpperCase() : ''
    if (verdict !== 'PASS' && verdict !== 'FAIL') return { ok: false, error: 'verdict: PASS or FAIL', code: 'bad-input' }
    const problem = pointerProblem('reviewPath', input.reviewPath, { required: true })
    if (problem) return { ok: false, error: problem, code: 'bad-input' }
    if (!this.p.fileExists(input.reviewPath.split('#')[0])) return { ok: false, error: `reviewPath: ${input.reviewPath.split('#')[0]} does not exist`, code: 'bad-input' }
    const required = Array.isArray(input.required) ? input.required.filter((s): s is string => typeof s === 'string' && !!s.trim()) : undefined
    if (verdict === 'FAIL' && (!required || !required.length)) return { ok: false, error: 'a FAIL needs `required`: the fix lines the owner must do (one each)', code: 'bad-input' }
    // Persist coverage for older deliveries too; model identities come from the host, never the caller.
    if (this.p.reviewerKind && ['delivered', 'reviewing'].includes(r.state) && [r.reviewer, r.additionalReviewer].some(p => p?.paneId === callerPaneId)) {
      const crossModelRequired = this.needsCrossModel(r)
      this.p.store.put({ ...r, crossModelRequired, additionalReviewer: crossModelRequired ? r.additionalReviewer : null })
    }
    // A human (no calling pane) may not close a review either: the reviewer pane owns the verdict.
    let result = await this.apply(id, { type: 'review', by: callerPaneId ?? '', verdict, reviewPath: input.reviewPath, required })
    if (result.ok && verdict === 'PASS' && callerPaneId === r.reviewer.paneId && result.lane.state === 'reviewing' && this.needsCrossModel(result.lane) && !result.lane.additionalReviewer) {
      const before = result.lane
      const cross = this.p.crossModelReviewer
        ? await withinStartBudget(this.p.crossModelReviewer(before).catch((err: unknown) => ({ ok: false as const, error: msg(err) })), reviewerStartBudget(before.tier ?? 2), { ok: false as const, error: 'cross-model start budget expired' })
        : { ok: false as const, error: 'cross-model provider unavailable' }
      const current = this.p.store.get(id)!
      if (current.state === 'reviewing' && deliveryGeneration(current) === deliveryGeneration(before) && current.reviewer.paneId === before.reviewer.paneId && !current.additionalReviewer) {
        if (cross.ok && this.validCrossModel(current, cross.party)) {
          const next = { ...current, additionalReviewer: cross.party }
          this.p.store.put(next)
          this.p.changed?.(next)
          await this.fire({ ...next, reviewer: cross.party, additionalReviewer: null }, [{ kind: 'brief-reviewer-delivered' }])
        } else this.notifyReviewUnavailable(current, 'crossModel')
      }
      result = { ok: true, lane: this.p.store.get(id)! }
    }
    if (result.ok && callerPaneId) {
      const retired = ['failed', 'escalated'].includes(result.lane.state) ? [r.reviewer.paneId, r.additionalReviewer?.paneId].filter((id): id is string => !!id && id !== PENDING_REVIEWER) : [callerPaneId]
      for (const reviewerId of retired) {
        const busy = this.p.store.list().some(l => ['delivered', 'reviewing'].includes(l.state) && [l.reviewer, l.additionalReviewer].some(p => p?.paneId === reviewerId) && !l.reviews?.some(v => v.paneId === reviewerId))
        if (!busy) await this.p.archiveReviewer?.(reviewerId).catch(err => this.note(id, `reviewer archive deferred: ${msg(err)}`))
      }
    }
    return result
  }

  async stage(id: string, callerPaneId: string | null): Promise<LaneResult> { return this.apply(id, { type: 'stage', by: callerPaneId ?? 'human', human: !callerPaneId }) }
  /**
   * 435 S5: merge a PASSed branch lane. The machine decides WHO may (never the author or its reviewer; the integrator,
   * the lead or a human; a visible lane only after Approve) on a dry run BEFORE git is touched; then the host merges the
   * exact PASSed commit; only a merge that happened is recorded. The base having moved into a conflict sends the lane
   * back as a rebase; a branch that moved, unsaved edits in main, or git refusing change nothing and say why.
   */
  async merge(id: string, callerPaneId: string | null): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const by = callerPaneId ?? 'human'
    const dry = transition(this.refreshParties(r), { type: 'merge', by, human: !callerPaneId, commit: '0'.repeat(40) }, this.p.now())
    if (!dry.ok) return { ok: false, error: dry.error, code: dry.code }
    if (!this.p.mergeBranch) return { ok: false, error: 'merging is not available here', code: 'bad-input' }
    let out: Awaited<ReturnType<NonNullable<LaneServicePorts['mergeBranch']>>>
    try { out = await this.p.mergeBranch(r) } catch (err) { out = this.mergeError(id, err) }
    if (!out.ok) {
      // r2 (the agent): the base is checked out somewhere, so Workspace does not merge; the lane is marked ready for the
      // human's Merge in that checkout (`mergeInCheckout`, from the app window only).
      if (out.kind === 'ready' && out.checkout) {
        const res = await this.apply(id, { type: 'merge', by, human: !callerPaneId, commit: '0'.repeat(40), readyIn: out.checkout })
        return res.ok ? { ...res, note: out.error } : res
      }
      return this.mergeFailed(id, out)
    }
    const res = await this.apply(id, { type: 'merge', by, human: !callerPaneId, commit: out.commit })
    // r4: a base taken mid-merge keeps the merge; the note says so (and goes in the lane's events).
    if (res.ok && out.note) { this.note(id, out.note); return { ...res, note: out.note } }
    return res
  }

  /** r2: the HUMAN's Merge in the checkout that holds the base. Wired only to the app window (IPC), never to an
   *  agent's route: Workspace never merges into a checkout on an agent's say. */
  async mergeInCheckout(id: string): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const dry = transition(this.refreshParties(r), { type: 'merge', by: 'human', human: true, commit: '0'.repeat(40) }, this.p.now())
    if (!dry.ok) return { ok: false, error: dry.error, code: dry.code }
    if (!this.p.mergeInCheckout) return { ok: false, error: 'merging is not available here', code: 'bad-input' }
    let out: Awaited<ReturnType<NonNullable<LaneServicePorts['mergeInCheckout']>>>
    try { out = await this.p.mergeInCheckout(r) } catch (err) { out = this.mergeError(id, err) }
    if (!out.ok) return this.mergeFailed(id, out)
    return this.apply(id, { type: 'merge', by: 'human', human: true, commit: out.commit })
  }

  /** 435 S5a r8 (ruling 2's audit): a thrown merge is a code and a plain sentence; its words go to the log only. */
  private mergeError(id: string, err: unknown): { ok: false; kind: 'git'; error: string } {
    this.p.log.warn(`[lanes] ${id}: merge stopped: ${msg(err)}`)
    return { ok: false, kind: 'git', error: "the merge stopped with an error; the detail is in Workspace's log (merge-error)" }
  }

  private async mergeFailed(id: string, out: { kind: string; error: string }): Promise<LaneResult> {
    this.note(id, `merge refused (${out.kind}): ${out.error}`)
    if (out.kind === 'conflict') {
      const res = await this.apply(id, { type: 'merge-conflict', summary: out.error })
      return res.ok ? { ...res, note: out.error } : res
    }
    return { ok: false, error: out.error, code: out.kind === 'moved' ? 'branch-moved' : out.kind === 'refused' ? 'merge-refused' : 'git' }
  }

  async ship(id: string, callerPaneId: string | null): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    // 482: a lane is never closed with work nothing released holds (by anyone, the human included).
    if (r.state === 'staged') {
      const loss = await this.workLoss(r)
      if (loss) return { ok: false, error: `lane ${id} is not closed: ${loss}. Ship or merge that work first, or commit it`, code: 'unreleased-work' }
    }
    return this.apply(id, { type: 'ship', by: callerPaneId ?? 'human', human: !callerPaneId })
  }

  /** 482: what closing or dropping this lane would lose, in words; null when nothing (or nothing to check). */
  private async workLoss(r: LaneRecord): Promise<string | null> {
    if (!this.p.laneWork) return null
    let facts: LaneWorkFacts
    try { facts = await this.p.laneWork(r) } catch (err) { return `its work could not be checked (${msg(err)}); nothing is closed on a guess` }
    return workLossText(facts)
  }
  /**
   * 449: drop a lane: its lead, its integrator or the human (never its owner or reviewer); an agent says why. The idle
   * pull and the stall clock stop at once, briefs still parked for it are withdrawn, and the owner (and a reviewer with
   * a review open) is told once to stop. An automatic lane is dropped the same way.
   */
  async drop(id: string, callerPaneId: string | null, reason?: string, opts: { keepWork?: boolean; because?: unknown } = {}): Promise<LaneResult> {
    // 694 5a: `because` is optional (absent: the drop as before) and one of four words.
    const because = opts.because === undefined || opts.because === null || opts.because === '' ? null : opts.because
    if (because !== null && !(LANE_DROP_BECAUSE as readonly unknown[]).includes(because)) return { ok: false, error: `because: one of ${LANE_DROP_BECAUSE.join(' | ')} (or leave it out)`, code: 'bad-input' }
    const r = this.adoptOrphan(this.p.store.get(id), callerPaneId)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const refused = this.stewardRefusal(r, callerPaneId, 'drops')
    if (refused) return refused
    if (callerPaneId && !(typeof reason === 'string' && reason.trim())) return { ok: false, error: 'reason: required (one line: why the lane is dropped; its owner is told)', code: 'bad-input' }
    const problem = textProblem('reason', reason, { max: 300 })
    if (problem) return { ok: false, error: problem, code: 'bad-input' }
    if (!isOpenLane(r)) return this.apply(id, { type: 'drop', by: callerPaneId ?? 'human', reason })
    // 694 5a: `because` is the lead's word, recorded as said; nothing is checked for it ("shipped" reads "closed by its
    // lead as shipped, not verified"). r5: the rest is base 482's drop, unchanged.
    // 482: nothing done is lost. Unreleased commits or uncommitted changes refuse the drop, unless it keeps them
    // (`keepWork: true`: the branch tip and the changes pinned under refs/hw-kept/, and a bundle on disk).
    let keptWork: LaneKeptWork | null = null
    if (this.p.laneWork) {
      let facts: LaneWorkFacts
      try { facts = await this.p.laneWork(r) } catch (err) { return { ok: false, error: `lane ${id} is not dropped: its work could not be checked (${msg(err)})`, code: 'unreleased-work' } }
      const loss = workLossText(facts)
      if (loss && !opts.keepWork) return { ok: false, error: `lane ${id} is not dropped: ${loss}. Ship it, or drop with keepWork: true to keep the branch and a bundle of that work`, code: 'unreleased-work' }
      if (loss && facts.error) return { ok: false, error: `lane ${id} is not dropped: ${loss}`, code: 'unreleased-work' }
      if (loss) {
        if (!this.p.keepWork) return { ok: false, error: `lane ${id} is not dropped: ${loss}, and keeping work is not available here`, code: 'unreleased-work' }
        const kept = await this.p.keepWork(r, facts).catch((err: unknown) => ({ ok: false as const, error: msg(err) }))
        if (!kept.ok) return { ok: false, error: `lane ${id} is not dropped: its work could not be kept (${kept.error})`, code: 'unreleased-work' }
        keptWork = kept.kept
      }
    }
    const res = await this.apply(id, { type: 'drop', by: callerPaneId ?? 'human', byName: callerPaneId ? this.p.pane(callerPaneId)?.name : 'the human', reason, keptWork, closedAs: because === 'shipped' ? 'lead-says-shipped' : (because as LaneClosedAs | null) })
    return res.ok && keptWork ? { ...res, note: `work kept: ${keptWork.commits} commit(s) and ${keptWork.uncommitted} uncommitted change(s) of ${keptWork.branch ?? 'the branch'}${keptWork.bundle ? ` in ${keptWork.bundle}` : ''} (refs/hw-kept/)` } : res
  }

  /**
   * 449: point a lane at a new base, brief or target branch (its lead, its integrator or the human) while nothing is
   * under review. The owner gets the new pointers once; briefs parked with the old ones are withdrawn. A rebase about
   * the old base or target is cleared, with no round spent.
   */
  async repoint(id: string, input: RepointLaneInput, callerPaneId: string | null): Promise<LaneResult> {
    const r = this.adoptOrphan(this.p.store.get(id), callerPaneId)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const refused = this.stewardRefusal(r, callerPaneId, 're-points')
    if (refused) return refused
    const base = input.base === '' ? undefined : input.base, brief = input.brief === '' ? undefined : input.brief
    // Q2 (358): a slot level for the lane's parties changes no pointer, round or brief; alone, it is recorded at once in
    // any open state (review included). r2 (review 1, 5): only the lane's proven lead or integrator sets it, and with
    // other fields nothing is written until every one of them is checked and the repoint applied.
    const nothingElse = base === undefined && brief === undefined && input.target === undefined && input.baseSha === undefined && input.tier === undefined && input.extraRoundReason === undefined
    let slot: { priority: SlotPriority | null; by: PrioritySetter } | null = null
    if (input.priority !== undefined || input.priorityReason !== undefined) {
      const setter = input.prioritySetter
      if (!setter) return { ok: false, error: UNPROVEN_LANE_PRIORITY, code: 'priority-unproven' }
      const refusedSetter = this.stewardRefusal(r, setter.paneId, 'sets the priority of')
      if (refusedSetter) return refusedSetter
      const parsed = parseSlotPriority(input.priority, input.priorityReason, laneSetter(id, setter.name), this.p.now())
      if (!parsed.ok) return { ok: false, error: parsed.error, code: 'bad-input' }
      if (!isOpenLane(r)) return { ok: false, error: `lane ${id} is ${r.state}: its parties wait for nothing`, code: 'bad-state' }
      slot = { priority: parsed.priority, by: setter }
      if (nothingElse) return this.writeLanePriority(id, slot.priority, slot.by)
    }
    if (input.tier !== undefined && !isLaneTier(input.tier)) return { ok: false, error: 'tier: expected 0, 1, 2 or 3', code: 'bad-input' }
    if (input.extraRoundReason !== undefined && (!input.extraRoundReason.trim() || input.extraRoundReason.length > 2000 || r.round !== 2)) return { ok: false, error: 'third round needs a written reason after round two', code: 'bad-input' }
    if (base === undefined && brief === undefined && input.target === undefined && input.baseSha === undefined && input.tier === undefined && input.extraRoundReason === undefined) return { ok: false, error: 'nothing to re-point: give a new base, brief or target', code: 'bad-input' }
    if (base !== undefined) {
      const problem = textProblem('base', base, { required: true, max: 400 })
      if (problem) return { ok: false, error: problem, code: 'bad-input' }
      if (!this.p.fileExists(base)) return { ok: false, error: `base: ${base} does not exist`, code: 'bad-input' }
    }
    if (brief !== undefined) {
      const problem = pointerProblem('brief', brief, { required: true })
      if (problem) return { ok: false, error: problem, code: 'bad-input' }
      if (!this.p.fileExists(brief.split('#')[0])) return { ok: false, error: `brief: ${brief.split('#')[0]} does not exist — the brief is a file pointer`, code: 'bad-input' }
    }
    if (input.target != null && input.target !== '' && (typeof input.target !== 'string' || !BRANCH_NAME(input.target))) return { ok: false, error: 'target: a branch name (e.g. main, or origin/main); empty clears it', code: 'bad-input' }
    // 527: any branch git takes, but one that exists: a typo is refused now, not at the next delivery. 527 r1 (Reviewer R1):
    // in the repository the lane WILL have: this repoint's own base when it gives one, else the lane's.
    let checkedAgainst = false
    if (typeof input.target === 'string' && input.target && this.p.branchExists) {
      checkedAgainst = true
      if ((await this.p.branchExists({ ...r, base: base ?? r.base }, input.target)) === false) {
        return { ok: false, error: `target: ${input.target} is not a branch in lane ${id}'s repository (local or remote-tracking): nothing was changed`, code: 'bad-input' }
      }
    }
    // 527 r2 (the agent): the effective target always exists in the effective base, so a new base that keeps the lane's
    // target checks it there too.
    if (base !== undefined && input.target === undefined && r.target && this.p.branchExists) {
      checkedAgainst = true
      if ((await this.p.branchExists({ ...r, base }, r.target)) === false) {
        return { ok: false, error: `target ${r.target} doesn't exist in ${base}: pass a target or clear it`, code: 'bad-input' }
      }
    }
    // RC 327 F2 (Kip G. (2)): the checks above await git, and another repoint may change this lane meanwhile. What was
    // checked (the lane's base, when this repoint gives none; its kept target, when it gives none) must be what is
    // applied. `apply` reads and stores the lane before its first await, so nothing can change it after this line.
    if (checkedAgainst) {
      const now = this.p.store.get(id)
      if (!now || (base === undefined && now.base !== r.base) || (input.target === undefined && (now.target ?? null) !== (r.target ?? null))) {
        return { ok: false, error: `lane ${id} changed while its target was checked (another repoint): nothing was changed; read it again and retry`, code: 'conflict' }
      }
    }
    if (input.baseSha != null && (typeof input.baseSha !== 'string' || input.baseSha.length > 128)) return { ok: false, error: 'baseSha: a sha', code: 'bad-input' }
    const applied = await this.apply(id, { type: 'repoint', by: callerPaneId ?? 'human', byName: callerPaneId ? this.p.pane(callerPaneId)?.name : 'the human', base, brief, baseSha: input.baseSha, target: input.target, tier: isLaneTier(input.tier) ? input.tier : undefined, extraRoundReason: input.extraRoundReason?.trim() })
    // r2 (review 5): the level is written only after the repoint itself applied, against the lane as it is now.
    if (!applied.ok || !slot) return applied
    return this.writeLanePriority(id, slot.priority, slot.by)
  }

  /** Q2 (358): record a lane's slot level and its note event on the CURRENT record (re-read after any await). */
  private writeLanePriority(id: string, priority: SlotPriority | null, by: PrioritySetter): LaneResult {
    const current = this.p.store.get(id)
    if (!current) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    if (!isOpenLane(current)) return { ok: false, error: `lane ${id} is ${current.state}: its parties wait for nothing`, code: 'bad-state' }
    const now = this.p.now()
    const detail = `slot priority ${priority?.level ?? 'cleared'}${priority?.why ? `: ${priority.why}` : ''} (by ${by.name})`
    const next: LaneRecord = { ...current, priority, updatedAt: now, events: [...current.events, { at: now, kind: 'note' as const, round: current.round, detail: detail.slice(0, 200) }].slice(-200) }
    this.p.store.put(next)
    this.p.changed?.(next)
    this.p.log.info(`[lanes] ${id} ${detail}`)
    return { ok: true, lane: this.get(id)! }
  }

  /**
   * 509 item 5: the lead's rulings, recorded ON the lane (`decisions` and an event), never only in notes. `reopen`: a
   * passed lane takes a follow-up delivery (deliver from passed stays refused), or an escalated one another round; the
   * owner is told why. `resolve`: an escalated lane's current, green delivery passes (the missing approval arrived);
   * the integrator is briefed as on any PASS and the escalation's Needs-you item is retired. Its lead or the human only.
   */
  /** 591: `hold` = the lane waits on the lead or the founder, not its owner (no stall, no no-delivery nudge) until its
   *  next state. */
  async reopen(id: string, callerPaneId: string | null, reason: string, opts: { hold?: boolean } = {}): Promise<LaneResult> { return this.rule(id, 'reopen', callerPaneId, reason, opts.hold === true) }
  async resolve(id: string, callerPaneId: string | null, reason: string): Promise<LaneResult> { return this.rule(id, 'resolve', callerPaneId, reason) }

  private async rule(id: string, type: 'reopen' | 'resolve', callerPaneId: string | null, reason: string, hold = false): Promise<LaneResult> {
    const r = this.adoptOrphan(this.p.store.get(id), callerPaneId)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    if (callerPaneId && callerPaneId !== r.lead?.paneId) {
      return { ok: false, error: `only ${r.lead ? `its lead (${r.lead.name ?? r.lead.paneId}) or ` : ''}the human ${type === 'reopen' ? 'reopens' : 'resolves'} lane ${r.id}${callerPaneId === r.owner.paneId || callerPaneId === r.reviewer.paneId ? ': ask your lead' : ''}${this.orphanHint(r)}`, code: 'not-lead' }
    }
    if (!(typeof reason === 'string' && reason.trim())) return { ok: false, error: `reason: required (one line: the lead's decision, recorded on the lane${type === 'reopen' ? ' and told to its owner' : ''})`, code: 'bad-input' }
    const problem = textProblem('reason', reason, { max: 300 })
    if (problem) return { ok: false, error: problem, code: 'bad-input' }
    const by = { by: callerPaneId ?? 'human', byName: callerPaneId ? this.p.pane(callerPaneId)?.name : 'the human', reason: reason.trim() }
    return this.apply(id, type === 'reopen' ? { type, ...by, ...(hold ? { hold: true } : {}) } : { type, ...by })
  }

  /** 449: a lane is dropped or re-pointed by its lead, its integrator or the human (no calling pane); never by its owner
   *  or reviewer (they ask their lead). */
  private stewardRefusal(r: LaneRecord, callerPaneId: string | null, verb: string): { ok: false; error: string; code: string } | null {
    if (!callerPaneId || callerPaneId === r.lead?.paneId || callerPaneId === r.integrator?.paneId) return null
    const who = [r.lead && `its lead (${r.lead.name ?? r.lead.paneId})`, r.integrator && r.integrator.paneId !== r.lead?.paneId && `its integrator (${r.integrator.name ?? r.integrator.paneId})`].filter(Boolean)
    return { ok: false, error: `only ${[...who, 'the human'].join(', ')} ${verb} lane ${r.id}${callerPaneId === r.owner.paneId || callerPaneId === r.reviewer.paneId ? ': ask your lead' : ''}${this.orphanHint(r)}`, code: 'not-lead' }
  }

  /**
   * 652 item 3 (BirdBite, 18 Nov: reopen and repoint refused after the lead pane was closed): an ORPHANED lane, whose lead
   * pane is gone (`pane()` finds nothing: closed, not merely asleep), is taken over by a lead of the lane's project
   * (`isProjectLead`) who acts on it (reopen, resolve, repoint, drop). Never its owner or reviewer. The caller becomes
   * the lane's lead (and its integrator, when that was the same gone pane), recorded as a `lead-taken-over` event, so its
   * lead lines and board follow. Anything else returns the record unchanged and the usual refusal applies.
   */
  private adoptOrphan(r: LaneRecord | null | undefined, callerPaneId: string | null): LaneRecord | null | undefined {
    if (!r || !callerPaneId || !r.lead || callerPaneId === r.lead.paneId || !isOpenLane(r)) return r
    if (callerPaneId === r.owner.paneId || callerPaneId === r.reviewer.paneId || callerPaneId === r.additionalReviewer?.paneId) return r
    if (this.p.pane(r.lead.paneId)) return r
    const caller = this.p.pane(callerPaneId)
    if (!caller || !this.p.isProjectLead?.(callerPaneId) || (caller.projectId ?? null) !== (r.project ?? null)) return r
    const now = this.p.now()
    const gone = r.lead
    const party = { paneId: caller.paneId, sessionId: caller.sessionId, name: caller.name }
    const detail = `${caller.name} (a lead of this project) took the lane over: its lead pane ${gone.name ?? gone.paneId} is gone`
    const next: LaneRecord = {
      ...r, lead: party,
      ...(r.integrator?.paneId === gone.paneId ? { integrator: party } : {}),
      updatedAt: now,
      events: [...r.events, { at: now, kind: 'lead-taken-over' as const, round: r.round, detail: detail.slice(0, 200) }].slice(-200),
    }
    this.p.store.put(next)
    this.p.changed?.(next)
    this.p.log.info(`[lanes] ${r.id}: ${detail}`)
    return next
  }

  /** 652: a refusal on an orphaned lane says who may take it over. */
  private orphanHint(r: LaneRecord): string {
    return r.lead && isOpenLane(r) && !this.p.pane(r.lead.paneId) ? ` (its lead pane is gone: a lead of this project may take the lane over by acting on it)` : ''
  }

  /** 389 r2: who holds an escalated lane's ask (its lead, or the founder again). Tracking only: no transition, no
   *  brief. False when the lane is not escalated. */
  setAsk(id: string, ask: LaneRecord['ask']): boolean {
    const r = this.p.store.get(id)
    if (!r || r.state !== 'escalated') return false
    const next: LaneRecord = { ...r, ask: ask ?? null, updatedAt: this.p.now() }
    this.p.store.put(next)
    this.p.changed?.(next)
    void Promise.resolve(this.publishBoard(next)).catch(() => {})
    return true
  }

  /** 435 S4 r4: the lane's current gate log (its stored gate output), by lane id. */
  gateLog(id: string): { ok: true; log: string; text: string } | { ok: false; error: string } {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}` }
    const log = r.gateResult?.log
    const text = log ? this.p.readGateLog?.(log) ?? null : null
    if (!log || text === null) return { ok: false, error: `lane ${id} has no gate log for its current result` }
    return { ok: true, log, text }
  }

  /** Gate result from the host (or a test). `generation`: the delivery it checked (omitted = the current one). */
  async gateDone(id: string, run: LaneGateRun, generation?: string): Promise<LaneResult> {
    const res = await this.apply(id, { type: 'gate', ok: run.ok, summary: run.summary, durationMs: run.durationMs, clone: run.clone, ...(run.log ? { log: run.log } : {}), ...(run.baseTip ? { baseTip: run.baseTip } : {}), ...(generation !== undefined ? { generation } : {}) })
    if (!res.ok && res.code === 'stale-gate') this.p.log.warn(`[lanes] ${id}: ${res.error}`)
    return res
  }

  private async apply(id: string, cmd: LaneCommand): Promise<LaneResult> {
    const r = this.p.store.get(id)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    const t: LaneTransition = transition(this.refreshParties(r), cmd, this.p.now())
    if (!t.ok) return { ok: false, error: t.error, code: t.code }
    this.p.store.put(t.record)
    this.p.changed?.(t.record)
    if (t.from !== t.to) this.p.log.info(`[lanes] ${id}: ${t.from} → ${t.to} (${cmd.type})`)
    this.settleEscalation(t.record, t.from)
    this.settleHumanNudge(t.record, t.from)
    await this.fire(t.record, t.effects)
    if (t.from !== t.to && LEAD_KINDS.has(t.to)) {
      this.p.leadBus?.emit(t.record, t.to as LeadEventKind)
      // A red-gate PASS also lands in `failed`; an escalation carries the failed round with it.
    }
    if (t.from !== t.to || cmd.type === 'review' || cmd.type === 'stall' || cmd.type === 'unstall') await this.publishBoard(t.record)
    return { ok: true, lane: this.p.store.get(id)! }
  }

  /** 480: a lane that leaves `escalated` takes its escalation card with it. Never throws: the card is display only. */
  private settleEscalation(r: LaneRecord, from: string): void {
    if (from !== 'escalated' || r.state === 'escalated') return
    try { this.p.escalationSettled?.(r) } catch (err) { this.p.log.warn(`[lanes] ${r.id}: escalation card not cleared: ${msg(err)}`) }
  }

  /** 656: a lane that leaves the state its human-owed Needs-you item was raised in takes the item with it. */
  private settleHumanNudge(r: LaneRecord, from: string): void {
    if (from === r.state && isOpenLane(r)) return
    if (!(r.nudged ?? []).some((k) => k.startsWith('human@'))) return
    try { this.p.humanNudgeSettled?.(r) } catch (err) { this.p.log.warn(`[lanes] ${r.id}: human-owed item not cleared: ${msg(err)}`) }
  }

  /** Effects run after the record is saved; a failed brief never rolls the state back — it is logged on the lane. */
  private async fire(r: LaneRecord, effects: LaneEffect[]): Promise<void> {
    for (const e of effects) {
      if (e.kind === 'brief-reviewer-delivered') {
        const current = this.p.store.get(r.id)!
        if (deliveryGeneration(current) !== deliveryGeneration(r) || !['delivered', 'reviewing'].includes(current.state)) continue
        if (!current.reviewStart) {
          const next: LaneRecord = { ...current, reviewStart: { at: this.p.now(), reached: [] } }
          this.p.store.put(next)
          this.p.changed?.(next)
        }
      }
      if (e.kind === 'brief-reviewer-delivered' && r.additionalReviewer) {
        await this.fire({ ...r, reviewer: r.additionalReviewer, additionalReviewer: null }, [e])
      }
      if (e.kind === 'run-gate') { this.scheduleGate(r.id, deliveryGeneration(r)); continue }
      if (e.kind === 'escalate') {
        this.p.escalate(r, `Lane ${r.id} failed ${r.maxRounds} rounds`, `Review: ${r.artifacts.review ?? '?'}. Required: ${r.required.join(' · ') || '?'}. Decide: another round (lanes.reopen), pass it (lanes.resolve), a different owner, or drop.`)
        continue
      }
      const brief: LaneBrief | null = briefFor(r, e)
      if (!brief) continue
      if (brief.overBudget) this.p.inbox(`lane ${r.id}: ${brief.kind} brief is over budget (${brief.tokens} > ${brief.budgetTokens} tokens) and was sent anyway — shorten the lane id / paths`)
      const party = brief.to === 'owner' ? r.owner : brief.to === 'reviewer' ? r.reviewer : r.integrator
      if (!party) { this.note(r.id, `no ${brief.to} to brief`); continue }
      if (brief.kind === 'delivered' && party.paneId === PENDING_REVIEWER) {
        const latest = this.p.store.get(r.id)!
        await this.apply(r.id, { type: 'review-unavailable', paneId: party.paneId, reason: 'reviewer assignment pending; review remains open', generation: deliveryGeneration(latest) })
        await this.retryReviewer(r.id, party.paneId)
        continue
      }
      const pane = this.p.pane(party.paneId)
      if (!pane) {
        this.note(r.id, `${brief.to} pane ${party.paneId} is gone; brief not delivered`)
        if (brief.kind === 'delivered') await this.apply(r.id, { type: 'review-unavailable', paneId: party.paneId, reason: 'reviewer pane is gone; review remains open', generation: deliveryGeneration(r) })
        else this.p.inbox(`lane ${r.id}: ${brief.to} pane is gone — ${brief.kind} brief undelivered`)
        if (brief.kind === 'delivered') await this.retryReviewer(r.id, party.paneId)
        continue
      }
      // 435 S4 r2: a brief belongs to the delivery it was made for. One whose lane was delivered again before it went
      // out (or while it waits parked) is not sent: the new delivery has its own. 449: nor one whose lane was dropped
      // or re-pointed since.
      const wanted = this.stillWanted(r, brief.kind)
      const current = () => wanted() && (brief.kind !== 'delivered' || (() => { const l = this.p.store.get(r.id)!; return ['delivered', 'reviewing'].includes(l.state) && [l.reviewer, l.additionalReviewer].some(p => p?.paneId === party.paneId) && !l.reviews?.some(v => v.paneId === party.paneId) })())
      if (!current()) { this.note(r.id, `${brief.kind} brief → ${brief.to} not sent: the lane was delivered again, re-pointed or dropped`); continue }
      try {
        if (brief.kind === 'delivered' && !this.p.store.get(r.id)?.reviewStart?.manual?.includes(party.paneId) && this.p.reviewerReady && !await this.p.reviewerReady(this.p.store.get(r.id)!, party.paneId)) {
          if (current()) await this.retryReviewer(r.id, party.paneId)
          continue
        }
        if (!current()) continue
        const pending = this.p.brief(pane, brief.text, brief.kind, r.id, current).then(res => {
          // Keep observing a parked/hanging delivery after the start budget expires.
          if (brief.kind === 'delivered' && res.status === 'delivered' && current()) {
            const latest = this.p.store.get(r.id)!
            if (latest.reviewStart && !latest.reviewStart.reached.includes(party.paneId)) {
              this.p.store.put({ ...latest, reviewStart: { ...latest.reviewStart, reached: [...latest.reviewStart.reached, party.paneId] } })
            }
          }
          return res
        })
        const res = brief.kind === 'delivered' ? await withinStartBudget(pending, reviewerStartBudget(r.tier ?? 1), { status: 'failed' as const, detail: START_BUDGET_EXPIRED }) : await pending
        // 648: a brief still waiting for a reviewer on its way (woken from sleep, queued at a full budget, starting,
        // finishing a turn) is not a failed start: the lane waits for it, and the late receipt above counts.
        const onItsWay = brief.kind === 'delivered' && (res.detail === START_BUDGET_EXPIRED || res.status === 'parked') && current() ? this.p.reviewerWaiting?.(party.paneId) ?? null : null
        if (onItsWay) {
          this.waitedFor.add(`${r.id}:${deliveryGeneration(r)}:${party.paneId}`)
          this.note(r.id, `delivered brief → reviewer ${pane.name}: waiting (${onItsWay}); the review waits for it`, 'briefed')
          // The brief may still fail after the wait (the woken pane's terminal replaced before it was typed): then the
          // reviewer did not start after all, and the failed-start path runs as it would have at the budget.
          void pending.then(async late => {
            if (late.status !== 'failed' || !current()) return
            this.note(r.id, `delivered brief → reviewer ${pane.name}: failed after waiting (${late.detail})`, 'briefed')
            await this.apply(r.id, { type: 'review-unavailable', paneId: party.paneId, reason: `${late.detail}; review remains open`, generation: deliveryGeneration(r) })
            await this.retryReviewer(r.id, party.paneId)
          }).catch((err: unknown) => this.p.log.warn(`[lanes] ${r.id}: late reviewer brief: ${msg(err)}`))
          continue
        }
        if (brief.kind === 'delivered' && res.status !== 'delivered' && current()) {
          await this.apply(r.id, { type: 'review-unavailable', paneId: party.paneId, reason: `${res.detail}; review remains open`, generation: deliveryGeneration(r) })
          if (res.status === 'failed') await this.retryReviewer(r.id, party.paneId)
        }
        this.note(r.id, `${brief.kind} brief → ${brief.to} ${pane.name}: ${res.status}${res.detail ? ` (${res.detail})` : ''}${brief.degraded ? ` · shortened ×${brief.degraded}` : ''}${brief.overBudget ? ` · OVER BUDGET ${brief.tokens}/${brief.budgetTokens}` : ''}`, 'briefed')
        if (brief.kind === 'rebase') this.markToldRebase(r.id, r.rebase?.key, res.status, deliveryGeneration(r))
        if (res.status === 'failed') this.p.inbox(`lane ${r.id}: ${brief.kind} brief to ${pane.name} failed — ${res.detail}`)
      } catch (err) {
        if (brief.kind === 'delivered' && current()) await this.apply(r.id, { type: 'review-unavailable', paneId: party.paneId, reason: `${msg(err)}; review remains open`, generation: deliveryGeneration(r) })
        if (brief.kind === 'delivered' && current()) await this.retryReviewer(r.id, party.paneId)
        this.note(r.id, `${brief.kind} brief → ${brief.to} failed: ${msg(err)}`)
        this.p.inbox(`lane ${r.id}: ${brief.kind} brief to ${pane.name} failed — ${msg(err)}`)
      }
    }
  }

  /** A brief made from `r` is still wanted while the lane is at the same delivery and re-point, and not dropped (a drop
   *  notice: only while it IS dropped). Passed to the host as `stillWanted`, so a parked brief is withdrawn. */
  private stillWanted(r: LaneRecord, kind: LaneBrief['kind']): () => boolean {
    const generation = deliveryGeneration(r), repoints = r.repoints ?? 0
    return () => {
      const now = this.p.store.get(r.id)
      // 694 5a: a stop notice is wanted once the lane is closed (dropped, or closed as merged by its lead), nothing else is.
      return !!now && deliveryGeneration(now) === generation && (now.repoints ?? 0) === repoints && (kind === 'dropped') === (now.state === 'dropped' || now.state === 'shipped')
    }
  }

  /** 449: what became of the rebase notice for `key`, made at delivery `generation`. Delivered: told for good (the gate
   *  and the idle pull read it). r2 (the agent's FAIL): parked is only provisional, bound to its generation, because a
   *  re-delivery withdraws a parked brief; failed: nothing (the idle pull sends it once the owner is idle). */
  private markToldRebase(id: string, key: string | undefined, status: 'delivered' | 'parked' | 'failed', generation: string): void {
    const cur = this.p.store.get(id)
    if (!cur?.rebase || key === undefined || cur.rebase.key !== key || status === 'failed' || cur.rebase.told === key) return
    if (status === 'delivered') this.p.store.put({ ...cur, rebase: { ...cur.rebase, told: key, parked: null } })
    else if (deliveryGeneration(cur) === generation) this.p.store.put({ ...cur, rebase: { ...cur.rebase, parked: { key, generation } } })
  }

  /** 435 S4 r2 (Quill Z.; the agent): every delivery gets its own gate, bound to its generation. A delivery while an
   *  older gate runs supersedes it: that run's result is dropped and logged when it arrives, and this one runs next. */
  private scheduleGate(id: string, generation: string): void {
    const prev = this.gateChains.get(id)
    const run = () => this.runGateThenBrief(id, generation)
    const next: Promise<void> = (prev ? prev.then(run, run) : run()).finally(() => { if (this.gateChains.get(id) === next) this.gateChains.delete(id) })
    this.gateChains.set(id, next)
  }

  private async runGateThenBrief(id: string, generation: string): Promise<void> {
    const r = this.p.store.get(id)
    if (!r || r.state !== 'delivered') return
    if (deliveryGeneration(r) !== generation) { this.p.log.info(`[lanes] ${id}: gate for ${generation} not run: superseded by ${deliveryGeneration(r)}`); return }
    let run: LaneGateRun
    try {
      run = await this.p.runGate(r)
    } catch (err) {
      // 435 S4 r4 (ruling 2): a branch lane's result is a code and a sentence; the exception's words go to the log.
      if (r.artifacts.branch) this.p.log.warn(`[lanes] ${id}: gate could not run: ${msg(err)}`)
      run = r.artifacts.branch
        ? { ok: false, summary: 'merge check could not run (gate-error): the check stopped with an error; the detail is in Workspace\'s log.', durationMs: 0 }
        : { ok: false, summary: `gate could not run: ${msg(err)}`, durationMs: 0 }
    }
    await this.gateDone(id, run, generation)
  }

  private note(id: string, detail: string, kind: 'note' | 'briefed' = 'note'): void {
    const r = this.p.store.get(id)
    if (!r) return
    this.p.store.put({ ...r, events: [...r.events, { at: this.p.now(), kind, round: r.round, detail: detail.slice(0, 200) }].slice(-200) })
    this.p.log.info(`[lanes] ${id}: ${detail}`)
  }

  /** 648: reviewers a lane waited for (`lane:generation:pane`), and when one was first seen no longer on its way. */
  private readonly waitedFor = new Set<string>()
  private readonly leftTheWay = new Map<string, number>()

  /**
   * 648: wait for this reviewer at this tick? Yes while `reviewerWaiting` says it is on its way. A reviewer the lane
   * already waited for is declared only once it has been off its way for a whole start budget: measured in the real
   * Codex rig, a woken Codex showed a dialog for 2 s (Codex's "Open restricted", answered at once) and a single tick in
   * that window retired the reviewer and withdrew its brief. One the lane never waited for is declared at once (562).
   */
  private stillOnItsWay(r: LaneRecord, paneId: string, now: number): boolean {
    const key = `${r.id}:${deliveryGeneration(r)}:${paneId}`
    if (this.p.reviewerWaiting?.(paneId)) { this.waitedFor.add(key); this.leftTheWay.delete(key); return true }
    if (!this.waitedFor.has(key)) return false
    const left = this.leftTheWay.get(key) ?? now
    this.leftTheWay.set(key, left)
    if (now - left < reviewerStartBudget(r.tier ?? 1)) return true
    this.waitedFor.delete(key); this.leftTheWay.delete(key)
    return false
  }

  // ── stall detector ───────────────────────────────────────────────────────

  /** One tick: flag or clear stalls; one inbox line per new stall. */
  tick(): Array<{ id: string; stalled: string | null }> {
    const t = { ...STALL_DEFAULTS, ...(this.p.stall ?? {}) }
    const now = this.p.now()
    const changes: Array<{ id: string; stalled: string | null }> = []
    for (const r of this.p.store.list()) {
      if (!isOpenLane(r)) continue
      const start = r.reviewStart
      const reached = (paneId: string | undefined) => !!paneId && (!!start?.reached.includes(paneId) || !!r.reviews?.some(v => v.paneId === paneId))
      const missing = !reached(r.reviewer.paneId) ? 'primary' : ((r.tier ?? 1) >= 2 && r.crossModelRequired !== false && !reached(r.additionalReviewer?.paneId) ? 'crossModel' : null)
      const missingPane = missing === 'primary' ? r.reviewer.paneId : r.additionalReviewer?.paneId ?? PENDING_REVIEWER
      // 648: a reviewer still on its way is waited for at every tick; the reviewing stall (45 min) is what tells the lead.
      if (['delivered', 'reviewing'].includes(r.state) && start && !start.notified && missing && now - start.at - (this.p.asleep?.(start.at, now) ?? 0) >= reviewerStartBudget(r.tier ?? 1) &&
          !this.stillOnItsWay(r, missingPane, now)) {
        if (this.p.standingReviewer) void this.retryReviewer(r.id, missingPane)
        else this.notifyReviewUnavailable(r, missing)
        continue
      }
      const owner = this.p.pane(r.owner.paneId)
      const out = owner?.lastOutputAt ?? null
      // 591: the owner's output in this state is kept on the lane once (the pane's clock is in memory: after a restart
      // a lane whose owner had answered read as "no owner output" again). One write per state, not per tick.
      let cur = r
      if (r.state === 'working' && out !== null && out >= r.stateSince && !((r.ownerOutputAt ?? -Infinity) >= r.stateSince)) {
        cur = { ...r, ownerOutputAt: out }
        this.p.store.put(cur)
      }
      const reason = detectStall(cur, now, out, t, this.p.asleep)
      // 591: once per episode (the reason's text grows with the age; comparing it re-flagged every minute).
      if (reason && !stallTold(cur)) {
        const t2 = transition(cur, { type: 'stall', reason }, now)
        if (t2.ok) { this.p.store.put(t2.record); this.p.changed?.(t2.record); changes.push({ id: r.id, stalled: reason }); this.p.inbox(`lane ${r.id} stalled: ${reason}`); this.p.leadBus?.emit(t2.record, 'stalled', { reason }); void this.publishBoard(t2.record) }
      } else if (!reason && cur.stalled) {
        const t2 = transition(cur, { type: 'unstall' }, now)
        if (t2.ok) { this.p.store.put(t2.record); this.p.changed?.(t2.record); changes.push({ id: r.id, stalled: null }); void this.publishBoard(t2.record) }
      }
    }
    try { this.nudgeTick() } catch (err) { this.p.log.warn(`[lanes] nudge tick failed: ${msg(err)}`) }
    return changes
  }

  // ── 482: nudges, the queued pane's brief, open work; 694 5a r4: the merged report ──────

  /**
   * 694 5a r4 (the agent's ruling, after three review rounds of close races): NOTHING closes a lane on its own; there is
   * no ship tick. This is the READ-ONLY merged report instead, `lanes.status({ mergedReport: true })`: every open lane
   * whose delivered commit is an ancestor of its target's tip (`mergedCheck`), with its branch, sha, the commit that
   * merged it, its age in its state, and its checkout (`laneWork`: unreleased commits, uncommitted and untracked files,
   * or why they could not be read). It writes nothing: no lane, event or nudge. The lead closes a listed lane by hand
   * with `drop`, which runs its own work check then.
   */
  async mergedReport(filter: { project?: string | null } = {}): Promise<MergedReport> {
    const now = this.p.now()
    const open = this.p.store.list().filter((r) => isOpenLane(r) && (filter.project == null || r.project === filter.project)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const out: MergedReport = { rows: [], checked: 0, notMerged: 0, patchLanes: 0, unreadable: [] }
    if (!this.p.mergedCheck) return out
    for (const r of open) {
      const b = r.artifacts.branch
      if (!b) { if (r.artifacts.patch) out.patchLanes++; continue }
      await this.addInstalled(out, r)
      out.checked++
      let check: MergedProof
      try { check = await this.p.mergedCheck(r) } catch (err) { out.unreadable.push({ id: r.id, why: msg(err) }); continue }
      if (!check.proof) { out.notMerged++; continue }
      let facts: LaneWorkFacts | null = null
      let error: string | null = null
      if (!this.p.laneWork) error = 'its work is not checked here'
      else { try { facts = await this.p.laneWork(r, { readOnly: true }) } catch (err) { error = `its work could not be checked (${msg(err)})` } }
      error ??= facts?.error ?? null
      const uncommitted = facts?.uncommitted ?? []
      const untracked = uncommitted.filter((l) => l.startsWith('??')).length
      const unreleased = facts?.unreleased.length ?? 0
      out.rows.push({
        id: r.id, state: r.state, project: r.project, owner: r.owner.name ?? r.owner.paneId, lead: r.lead ? r.lead.name ?? r.lead.paneId : null,
        branch: b.name, sha: b.head, mergedIn: { sha: check.proof.sha, on: check.proof.on ?? null, release: check.proof.release, at: check.proof.at },
        ageMs: now - r.stateSince, tree: facts?.tree ?? null, unreleased, uncommitted: uncommitted.slice(0, 20), untracked, modified: uncommitted.length - untracked,
        clean: !error && !unreleased && !uncommitted.length, error,
        drop: `workspace.lanes.drop({ id: '${r.id}', reason: '<why>', because: 'shipped' })`,
      })
    }
    return out
  }

  /** 717: shippable = the installed build holds the work, whether or not the base branch does. Read only. */
  private async addInstalled(out: MergedReport, r: LaneRecord): Promise<void> {
    const installed = this.p.installed
    if (!installed) return
    out.installed ??= { commit: installed.commit, shippable: [] }
    let work: InstalledWork | null = null
    try { work = await installed.check(r) } catch (err) { out.unreadable.push({ id: r.id, why: msg(err) }) }
    if (!work) return
    let facts: LaneWorkFacts | null = null
    let error: string | null = this.p.laneWork ? null : 'its work is not checked here'
    if (this.p.laneWork) { try { facts = await this.p.laneWork(r, { readOnly: true }) } catch (err) { error = `its work could not be checked (${msg(err)})` } }
    out.installed.shippable.push({
      id: r.id, state: r.state, project: r.project, owner: r.owner.name ?? r.owner.paneId, branch: r.artifacts.branch!.name, ...work,
      uncommitted: facts?.uncommitted.length ?? 0, error: error ?? facts?.error ?? null,
      // keepWork: the base branch may not hold the commits; the kept bundle is also the tree's reclaim proof.
      close: `workspace.lanes.drop({ id: '${r.id}', reason: '<why>', because: 'shipped', keepWork: true })`,
    })
  }

  /**
   * 482: one nudge per (rule, state): passed > 12 h, assigned > 6 h with no brief, 24 h with no delivery. 656: a held lane
   * none until its date, then one; a nudge that is not due goes to the lead's inbox (no wake); a lane only the human can
   * move goes to Needs you, once, never to the lead.
   */
  nudgeTick(): Array<{ id: string; key: string; to: 'wake' | 'inbox' | 'human' | 'integrator' }> {
    const now = this.p.now(), out: Array<{ id: string; key: string; to: 'wake' | 'inbox' | 'human' | 'integrator' }> = []
    for (const r of this.p.store.list()) {
      const due = nudgesDue(r, now)
      // 694 5a r3 (the agent's ruling 2): a nudge never folds a lane out of Pulse; only a close does.
      if (!due.length) continue
      const cur = this.p.store.get(r.id)!
      const where = (to: string) => to === 'human' ? 'to Needs you' : to === 'inbox' ? 'to the inbox' : to === 'integrator' ? `to the integrator ${cur.integrator?.name ?? ''}`.trim() : 'wake'
      const events = [...cur.events, ...due.map((d) => ({ at: now, kind: 'nudged' as const, round: cur.round, detail: `${where(d.to)}: ${d.line}`.slice(0, 200) }))].slice(-200)
      const keys = due.flatMap((d) => [d.key, ...(d.covers ?? [])])
      const next: LaneRecord = { ...cur, nudged: [...(cur.nudged ?? []).filter((k) => !keys.includes(k)), ...keys].slice(-20), events }
      this.p.store.put(next)
      for (const d of due) {
        if (d.to === 'human') { try { this.p.humanNudge?.(next, d.line) } catch (err) { this.p.log.warn(`[lanes] ${r.id}: Needs-you item not raised: ${msg(err)}`) } }
        else if (d.to === 'integrator') void this.nudgeIntegrator(next, d.line)
        else this.p.leadBus?.emit(next, 'nudge', { reason: d.line, ...(d.to === 'inbox' ? { quiet: true } : {}) })
        out.push({ id: r.id, key: d.key, to: d.to })
      }
    }
    return out
  }

  /** 694 5a: the 48 h nudge to an integrator that is not the lead: one draft-safe line to its pane. Marked sent before
   *  it goes (the key is on the lane), so a failed send is said in the events and never repeated. */
  private async nudgeIntegrator(r: LaneRecord, line: string): Promise<void> {
    const pane = r.integrator ? this.p.pane(r.integrator.paneId) : null
    if (!pane) { this.note(r.id, `48 h nudge not sent: its integrator ${r.integrator?.name ?? ''} is gone`.trim()); return }
    try {
      const res = await this.p.brief(pane, `[lanes] ${line}`, 'next', r.id, this.stillWanted(r, 'next'))
      this.note(r.id, `48 h nudge → integrator ${pane.name}: ${res.status}`, 'briefed')
    } catch (err) { this.note(r.id, `48 h nudge to ${pane.name} failed: ${msg(err)}`) }
  }

  /**
   * 656: `lanes.hold({ id, until, reason })`: no nudge and no "[my lanes]" line for this lane until `until`, then one nudge.
   * Its lead or the human (an orphaned lane's project lead takes it over first, as for a ruling). `until: null` releases
   * it. The date is a day (YYYY-MM-DD, held to the end of that UTC day) or an ISO time, in the future, at most 90 days on.
   */
  async hold(id: string, callerPaneId: string | null, input: { until?: unknown; reason?: unknown }): Promise<LaneResult> {
    const r = this.adoptOrphan(this.p.store.get(id), callerPaneId)
    if (!r) return { ok: false, error: `no lane ${id}`, code: 'not-found' }
    if (callerPaneId && callerPaneId !== r.lead?.paneId) {
      return { ok: false, error: `only ${r.lead ? `its lead (${r.lead.name ?? r.lead.paneId}) or ` : ''}the human holds lane ${r.id}${callerPaneId === r.owner.paneId || callerPaneId === r.reviewer.paneId ? ': ask your lead' : ''}${this.orphanHint(r)}`, code: 'not-lead' }
    }
    if (!isOpenLane(r)) return { ok: false, error: `lane ${r.id} is ${r.state}: nothing to hold`, code: 'illegal-transition' }
    const now = this.p.now()
    const byName = callerPaneId ? this.p.pane(callerPaneId)?.name : 'the human'
    if (input.until === null || input.until === '') {
      if (!r.hold) return { ok: true, lane: r, note: 'not held' }
      const detail = `hold released by ${byName ?? callerPaneId ?? 'the human'} (was until ${new Date(r.hold.until).toISOString().slice(0, 10)})`
      const next: LaneRecord = { ...r, hold: null, updatedAt: now, events: [...r.events, { at: now, kind: 'hold-released' as const, round: r.round, detail }].slice(-200) }
      this.p.store.put(next); this.p.changed?.(next); void this.publishBoard(next)
      return { ok: true, lane: next }
    }
    const until = parseHoldUntil(input.until)
    if (until === null) return { ok: false, error: 'until: a date (YYYY-MM-DD) or an ISO time; null releases the hold', code: 'bad-input' }
    if (until <= now) return { ok: false, error: `until: ${new Date(until).toISOString()} has passed`, code: 'bad-input' }
    if (until - now > HOLD_MAX_MS) return { ok: false, error: 'until: at most 90 days on (hold it again then)', code: 'bad-input' }
    if (!(typeof input.reason === 'string' && input.reason.trim())) return { ok: false, error: 'reason: required (one line, shown as "held until … (reason)")', code: 'bad-input' }
    const problem = textProblem('reason', input.reason, { max: 120 })
    if (problem) return { ok: false, error: problem, code: 'bad-input' }
    const hold = { until, reason: input.reason.trim(), by: callerPaneId ?? 'human', ...(byName ? { byName } : {}), at: now }
    const detail = `held until ${new Date(until).toISOString().slice(0, 10)} by ${byName ?? hold.by}: ${hold.reason}`.slice(0, 200)
    const next: LaneRecord = { ...r, hold, updatedAt: now, events: [...r.events, { at: now, kind: 'held' as const, round: r.round, detail }].slice(-200) }
    this.p.store.put(next); this.p.changed?.(next); void this.publishBoard(next)
    this.p.log.info(`[lanes] ${r.id}: ${detail}`)
    return { ok: true, lane: next }
  }

  /**
   * 482: a pane that was queued at the live-agent budget starts without its brief (the lead's queueInput was refused
   * 503 `agent-queued`). Once its agent runs, an `assigned` lane whose brief never reached it gets it typed, once: its
   * lane brief (the lead's own file, or an automatic lane's task brief from `openClaudePane({ brief })`).
   */
  async startTick(): Promise<Array<{ id: string; status: string }>> {
    const out: Array<{ id: string; status: string }> = []
    for (const r of this.p.store.list()) {
      if (r.state !== 'assigned' || ownerBriefed(r)) continue
      // An automatic lane without a task brief has only Workspace's delivery note: nothing to brief (the nudge asks the lead).
      if (r.auto && !r.taskBrief) continue
      if (r.events.some((e) => e.kind === 'briefed' && /brief → owner .*: (delivered|parked)/.test(e.detail ?? ''))) continue
      const pane = this.p.pane(r.owner.paneId)
      if (!pane?.sessionId || this.p.paneQueued?.(r.owner.paneId)) continue
      const brief = this.nextBrief(r)
      try {
        const res = await this.p.brief(pane, brief.text, brief.kind, r.id, this.stillWanted(r, brief.kind))
        this.note(r.id, `${brief.kind} brief → owner ${pane.name}: ${res.status} (at start)`, 'briefed')
        out.push({ id: r.id, status: res.status })
      } catch (err) { this.note(r.id, `brief at start to ${pane.name} failed: ${msg(err)}`) }
    }
    return out
  }

  /** 571: a queued pane's task brief went through its inbox at spawn, so `startTick` has nothing left to type. */
  noteSpawnBrief(id: string, status: 'parked' | 'delivered'): void {
    const r = this.p.store.get(id)
    if (r) this.note(id, `task brief → owner ${r.owner.name ?? r.owner.paneId}: ${status} (at spawn)`, 'briefed')
  }

  /** 482: the project's Open-work rows (every lane not shipped, queued panes, branches with unreleased commits). */
  openWorkFor(project: string | null | undefined): OpenWorkRow[] {
    let facts: { queuedPanes: QueuedPaneFact[]; branches: BranchFact[] } = { queuedPanes: [], branches: [] }
    try { facts = this.p.openWorkFacts?.(project ?? null) ?? facts } catch (err) { this.p.log.warn(`[lanes] open-work facts unreadable: ${msg(err)}`) }
    return openWork({ lanes: this.p.store.list(), queuedPanes: facts.queuedPanes, branches: facts.branches, ...(project !== undefined ? { project } : {}), now: this.p.now() })
  }

  /** 482: "My lanes" for a lead at its wake: its project's open work, STATUS.md's age and the docs index (≤ 15 lines). */
  wakeDigestFor(leadPaneId: string): { text: string; key: string } | null {
    const mine = this.p.store.list().filter((r) => r.lead?.paneId === leadPaneId)
    if (!mine.length) return null
    const project = mine.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).project
    const rows = this.openWorkFor(project)
    const docs = this.p.docsFacts?.(project) ?? { status: null, index: null }
    return wakeDigestKeyed({ rows, status: docs.status, index: docs.index, now: this.p.now() })
  }

  // ── judge cards linked to lanes (lead-events §3–4) ───────────────────────

  /** The open lane a judge card belongs to: the `lane` the poster named, else the single open lane where the poster is owner or reviewer. */
  laneForJudge(card: { paneId: string | null; lane?: string | null }): LaneRecord | null {
    if (card.lane) { const r = this.p.store.get(card.lane); return r && isOpenLane(r) ? r : null }
    if (!card.paneId) return null
    const mine = this.p.store.list().filter((r) => isOpenLane(r) && (r.owner.paneId === card.paneId || r.reviewer.paneId === card.paneId))
    return mine.length === 1 ? mine[0] : null
  }

  /** A lane agent posted a judge card (a founder gate): link it. The card goes to the founder; the lead is not told yet. */
  async judgePosted(card: { id: string; title: string; paneId: string | null; lane?: string | null }): Promise<LaneRecord | null> {
    const r = this.laneForJudge(card)
    if (!r) return null
    const now = this.p.now()
    const next: LaneRecord = { ...r, judgeCardId: card.id, judgeCardRound: r.round, updatedAt: now, events: [...r.events, { at: now, kind: 'judge-posted' as const, round: r.round, detail: `${card.title.slice(0, 120)} (${card.id})` }].slice(-200) }
    this.p.store.put(next)
    this.p.changed?.(next)
    await this.publishBoard(next)
    return next
  }

  /**
   * The founder decided: the decision ADVANCES the lane (s2) — Approve on a passed
   * visible lane notifies the integrator, Reject returns a delivered/reviewing/passed
   * lane to the owner as a failed round — and the lead gets the outcome line (plus
   * the transition's own line). The poster already receives the decision (judge reply).
   */
  async judgeDecided(card: { id: string; title: string; choice: string; comment?: string | null }): Promise<LaneRecord | null> {
    const r = this.p.store.list().find((x) => x.judgeCardId === card.id)
    if (!r) return null
    const t = transition(this.refreshParties(r), { type: 'judge', cardId: card.id, title: card.title, choice: card.choice, comment: card.comment ?? null }, this.p.now())
    if (!t.ok) { this.p.log.warn(`[lanes] ${r.id}: judge decision not applied: ${t.error}`); return null }
    this.p.store.put(t.record)
    this.p.changed?.(t.record)
    if (t.from !== t.to) this.p.log.info(`[lanes] ${r.id}: ${t.from} → ${t.to} (founder: ${card.choice})`)
    this.settleEscalation(t.record, t.from)
    this.p.leadBus?.emit(t.record, 'judge-decided', { cardTitle: card.title, choice: card.choice })
    await this.fire(t.record, t.effects)
    if (t.from !== t.to && LEAD_KINDS.has(t.to)) this.p.leadBus?.emit(t.record, t.to as LeadEventKind)
    await this.publishBoard(t.record)
    return this.p.store.get(r.id) ?? t.record
  }

  /** 429: hand-offs the ledger just closed on their worker's own words: each sender gets one line on the lead bus.
   *  r2 (the agent): the caller names RECEIPTS, never a pane or a text. Each receipt is read from the ledger (`receipts`
   *  port) and counts only if the ledger holds it closed by its assignee ('delivered'); the recipient is that receipt's
   *  sender and the words are built here (`finishedLines`: fail-closed text, an open lane of that lead with this worker
   *  says it itself). A receipt is told once per run of the app. Returns the number of lines queued.
   *  r3 (the agent): "already told" is decided and claimed in ONE synchronous step after the ledger answers. Checked only
   *  before the await, two overlapping calls for one receipt both passed and its sender was told twice. Nothing is
   *  claimed for a receipt the ledger does not hold closed that way, so there is nothing to release. */
  async finishedTurns(receiptIds: readonly string[], nameOf?: (worker: AgentInteraction['target']) => string | undefined): Promise<number> {
    const bus = this.p.leadBus, ask = receiptIds.filter((id) => typeof id === 'string' && !this.toldFinished.has(id))
    if (!bus || !this.p.receipts || !ask.length) return 0
    const wanted = new Set(ask), ledger = await this.p.receipts()
    // No await between this filter and the claim below: a call that overlapped this one sees the claim.
    const held = ledger.filter((r) => wanted.has(r.id) && r.closed?.by === 'delivered' && !this.toldFinished.has(r.id))
    for (const r of held) this.toldFinished.add(r.id)
    if (!held.length) return 0
    if (this.toldFinished.size > 2000) this.toldFinished = new Set([...this.toldFinished].slice(-1000))
    const lines = finishedLines({ closed: held.map((r) => ({ receipt: r, closed: r.closed! })), nameOf, lanes: this.list({ open: true }).map((r) => ({ leadPaneId: r.lead?.paneId ?? null, ownerPaneId: r.owner.paneId, reviewerPaneId: r.reviewer.paneId })) })
    // 667c r2: a failed hand-off is its sender's whatever its line shows (the bus never offers it to a Secretary).
    for (const line of lines) bus.note(line.leadPaneId, line.text, { lead: line.failed === true })
    return lines.length
  }

  watch(filter: { project?: string | null; release?: number | null; leadPaneId?: string | null; cursor?: number }) {
    return this.p.leadBus ? this.p.leadBus.watch(filter) : { events: [], cursor: filter.cursor ?? 0 }
  }

  // ── the lead's status board ──────────────────────────────────────────────

  /** The board for a lead pane: every lane it opened (same project / release), plus its note. */
  boardFor(leadPaneId: string): StatusBoardData | null {
    const mine = this.p.store.list().filter((r) => r.lead?.paneId === leadPaneId)
    if (!mine.length) return null
    const lead = this.p.pane(leadPaneId)
    const latest = mine.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a))
    return buildStatusBoard({ lanes: mine, lead: lead ? { paneId: lead.paneId, name: lead.name } : { paneId: leadPaneId, name: latest.lead?.name ?? leadPaneId }, project: latest.project, release: latest.release, note: this.notes.get(leadPaneId) ?? '', train: this.trains.get(leadPaneId), idle: this.idleFor(latest.project), now: this.p.now() })
  }

  /** s3: idle specialists in a project with nothing in progress, and how many lanes wait for each. */
  idleFor(projectId: string | null, idleMs = 3 * 60_000): StatusBoardData['idle'] {
    const panes = this.p.idlePanes?.() ?? []
    const all = this.p.store.list()
    return panes
      .filter((p) => p.idleForMs >= idleMs && (projectId == null || p.projectId === projectId))
      .filter((p) => !all.some((r) => r.owner.paneId === p.paneId && ['working', 'delivered', 'reviewing'].includes(r.state)))
      .map((p) => ({ paneId: p.paneId, name: p.name, idleMin: Math.round(p.idleForMs / 60_000), queued: all.filter((r) => r.owner.paneId === p.paneId && (r.state === 'assigned' || r.state === 'failed')).length }))
      .sort((a, b) => b.idleMin - a.idleMin)
  }

  /** s3: the hourly founder brief per lead with open lanes, from the store. Returns the briefs it produced. */
  async founderBriefs(): Promise<Array<{ leadPaneId: string; title: string; needYou: number }>> {
    const out: Array<{ leadPaneId: string; title: string; needYou: number }> = []
    const leads = new Map<string, LaneRecord[]>()
    for (const r of this.p.store.list()) if (r.lead) leads.set(r.lead.paneId, [...(leads.get(r.lead.paneId) ?? []), r])
    for (const [leadPaneId, mine] of leads) {
      if (!mine.some(isOpenLane)) continue
      const lead = this.p.pane(leadPaneId)
      if (!lead) continue
      const latest = mine.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a))
      const brief = founderBrief({ lanes: mine, train: this.trains.get(leadPaneId), idle: this.idleFor(latest.project), project: latest.project, now: this.p.now() })
      try { await this.p.founderBrief?.(lead, brief) } catch (err) { this.p.log.warn(`[lanes] founder brief for ${lead.name} not published: ${msg(err)}`) }
      out.push({ leadPaneId, title: brief.title, needYou: brief.needYou })
    }
    return out
  }

  /** A lead's free-text note on its board (`workspace.surfaces.update({ key: 'status', note })`). */
  async setNote(leadPaneId: string, note: string): Promise<{ ok: boolean; error?: string }> {
    const mine = this.p.store.list().filter((r) => r.lead?.paneId === leadPaneId)
    if (!mine.length) return { ok: false, error: 'this pane has opened no lanes; the status board is generated from lanes' }
    this.notes.set(leadPaneId, note.slice(0, 2_000))
    await this.publishBoard(mine[0])
    return { ok: true }
  }

  /** The integrator/lead's release facts for the header strip (`workspace.surfaces.update({ key: 'status', train })`); merged over the last ones. */
  async setTrain(leadPaneId: string, raw: unknown): Promise<{ ok: boolean; error?: string }> {
    const mine = this.p.store.list().filter((r) => r.lead?.paneId === leadPaneId)
    if (!mine.length) return { ok: false, error: 'this pane has opened no lanes; the status board is generated from lanes' }
    const input = parseTrainInput(raw)
    if (!input) return { ok: false, error: 'train: expected { release?, installable?, nextBuildAt? (epoch ms or ISO), gate?: idle|running|green|red, dmg?: idle|building|ready|failed }' }
    this.trains.set(leadPaneId, { ...(this.trains.get(leadPaneId) ?? {}), ...input })
    await this.publishBoard(mine[0])
    return { ok: true }
  }

  private async publishBoard(r: LaneRecord): Promise<void> {
    if (!this.p.board || !r.lead) return
    const lead = this.p.pane(r.lead.paneId)
    if (!lead) return
    const data = this.boardFor(r.lead.paneId)
    if (!data) return
    try { await this.p.board(lead, data) } catch (err) { this.p.log.warn(`[lanes] board for ${lead.name} not published: ${msg(err)}`) }
  }
}

const LEAD_KINDS: ReadonlySet<string> = new Set(['delivered', 'passed', 'failed', 'escalated', 'staged', 'shipped'])

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** 656: a hold is at most this far ahead (hold it again then). */
export const HOLD_MAX_MS = 90 * 86_400_000

/** 656: `until` as ms: YYYY-MM-DD = the end of that UTC day; an ISO time as given; a number = ms. Null when unreadable. */
export function parseHoldUntil(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) { const d = Date.parse(`${t}T23:59:59.999Z`); return Number.isFinite(d) && new Date(d).toISOString().slice(0, 10) === t ? d : null }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(t)) return null
  const d = Date.parse(t)
  return Number.isFinite(d) ? d : null
}
