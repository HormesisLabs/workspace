/**
 * Lanes v1 — the record shape shared by main, the renderer and the MCP server
 * (docs/PLAN-LANES.md §2). Main's `services/lanes/schema.ts` owns the rules;
 * this file holds only what the renderer reads (WORK rows, hourglass, the
 * lead's status board).
 */

export const LANE_STATES = ['assigned', 'working', 'delivered', 'reviewing', 'passed', 'failed', 'staged', 'shipped', 'escalated', 'dropped'] as const
export type LaneState = (typeof LANE_STATES)[number]

export const LANE_ROLES = ['owner', 'reviewer', 'integrator'] as const
/** 435 S5b: an automatic lane's reviewer until its first delivery (the standing reviewer is spawned lazily then). */
export const PENDING_REVIEWER = 'pending:reviewer'
export type LaneRole = (typeof LANE_ROLES)[number]

export interface LaneParty {
  paneId: string
  /** Last known PTY session id; refreshed from the pane on every action. */
  sessionId: string | null
  /** Display name at assignment, for rows and briefs. */
  name?: string
}

/** 435 S4: a lane delivered as a git BRANCH (an isolated worker's), pinned to the commit that was delivered. */
export interface LaneBranch {
  /** e.g. `hw/ava-v-1a2b3c4d`. */
  name: string
  /** The delivered HEAD commit: the review and the merge cover this exact commit; a later commit is a new delivery. */
  head: string
  /** The repository's main checkout. */
  main: string
  /** The branch it merges into (the tree's base branch). */
  baseBranch: string
  /** 449: the ref the merge check reads when it is not `refs/heads/<baseBranch>`: a remote-tracking target
   *  (`refs/remotes/origin/main`), checked only; Workspace never pushes, so it never merges into one. */
  baseRef?: string
}

/** 449: the ref a branch lane's merge check reads. */
export const laneBaseRef = (b: LaneBranch): string => b.baseRef ?? `refs/heads/${b.baseBranch}`

export interface LaneArtifacts {
  patch: string | null
  /** The patch's SHA-256; for a branch delivery, the delivered commit (`branch.head`). */
  sha: string | null
  report: string | null
  review: string | null
  /** 435 S6 r4: the reviewer's own verdict on `review`, with its round, recorded by the review step; a new delivery
   *  clears it. The map's PASS / FAIL mark reads only this. Absent on records from before r4 (no mark). */
  reviewVerdict?: { verdict: 'PASS' | 'FAIL'; round: number; at: number } | null
  /** 435 S4: set when the lane was delivered as a branch (then `patch` is null). */
  branch?: LaneBranch | null
  /** 435 S5: the merge commit `lanes.merge` made of `branch.head` into `branch.baseBranch`. */
  merged?: { commit: string; into: string; at: number; by: string } | null
  /** 435 S5a r2: the base is checked out in this checkout, so Workspace did not merge; the human's Merge does it there. */
  readyToMerge?: { checkout: string; at: number; by: string } | null
  /** 482: the delivery's `docs:` line (paths updated, or `none — why`) and its `skill:` line (481: `created <path>`,
   *  `updated <path>` or `none — why`); the reviewer is shown both. Absent on deliveries from before 482. */
  docs?: string | null
  skill?: string | null
}

/** 482: where a lane's work was found shipped (a founder release commit on the base branch, or a merge into it). */
export interface LaneShippedIn {
  /** The release's name when its commit says one (`release322`), else null (a plain merge into the base branch). */
  release: string | null
  /** The commit on the base branch that carries the work. */
  sha: string
  /** That commit's time (epoch ms). */
  at: number
  /** `commit`: the passed commit itself is in it; `same-content`: a patch with the same files and content was. Both
   *  are records of 482's ship tick, which 694 5a r4 removed: no lane is closed on a proof now. */
  how: 'commit' | 'same-content'
  /** 694 5a: the branch it was found on (`main`, or its remote-tracking `origin/main`). Absent on older records. */
  on?: string
}

/** 694 5a: why a lead dropped a lane (`lanes.drop({ because })`), recorded as said. r4: `shipped` runs no proof. */
export const LANE_DROP_BECAUSE = ['shipped', 'duplicate', 'replaced', 'abandoned'] as const
export type LaneDropBecause = (typeof LANE_DROP_BECAUSE)[number]

/** 694 5a: how a dropped lane ended, when it is known. `lead-says-shipped`: its lead said it shipped; nothing checked
 *  it ("closed by its lead as shipped, not verified"). 5b adds `no-patch`. */
export type LaneClosedAs = 'lead-says-shipped' | 'duplicate' | 'replaced' | 'abandoned' | 'no-patch'

/** 694 5a: the words for a closed lane's end. A shipped lane with no release name is MERGED (records from before 694
 *  read the same, nothing is rewritten); with one, "released in ⟨name⟩". Null for a lane that is still open. */
export function laneEndWords(r: Pick<LaneRecord, 'state' | 'shippedIn' | 'closedAs'>): string | null {
  if (r.state === 'shipped') return r.shippedIn?.release ? `released in ${r.shippedIn.release}` : 'merged'
  if (r.state === 'dropped') return r.closedAs === 'lead-says-shipped' ? 'closed by its lead as shipped, not verified'
    : r.closedAs === 'no-patch' ? 'closed: no patch' : r.closedAs ? `dropped (${r.closedAs})` : 'dropped'
  return null
}

/** 694 5a (697): the only waiver a PASS can stand on is a same-provider one (626: no opposite-model reviewer could
 *  start, so the cross-model slot was waived). A "reviewer unavailable" note in `reviewWaivers` is the lookup's story,
 *  never a waiver: the lane still needed, and got, its reviewer's verdict. */
export const SAME_PROVIDER_WAIVER = 'same-provider review waiver:'
export const laneWaiver = (r: Pick<LaneRecord, 'reviewWaivers'>): string | null => r.reviewWaivers?.find((w) => w.startsWith(SAME_PROVIDER_WAIVER)) ?? null

/** 694 5a (697): what the review was, in words: the review file and who passed it, plus a real waiver when one stood. */
export function laneReviewWords(r: Pick<LaneRecord, 'reviews' | 'reviewer' | 'additionalReviewer' | 'artifacts' | 'tier' | 'reviewWaivers'>): string {
  const nameOf = (paneId: string) => [r.reviewer, r.additionalReviewer].find((p) => p?.paneId === paneId)?.name ?? null
  const passes = (r.reviews ?? []).filter((v) => v.verdict === 'PASS')
  const by = [...new Set(passes.map((v) => nameOf(v.paneId)).filter((x): x is string => !!x))]
  const what = r.artifacts.review ? `${r.artifacts.review}${by.length ? ` (PASS by ${by.join(' and ')})` : ''}` : r.tier === 0 ? 'T0 owner evidence' : 'see lane record'
  return laneWaiver(r) ? `${what}; cross-model review waived (same provider)` : what
}

/** 694 5a: the merge facts Pulse's stream model reads (`shared/pulse-streams.ts` `LaneFact.merged` / `released`), kept
 *  apart: a shipped lane with no release name, or a branch lane `lanes.merge` merged, is MERGED; only a named release is
 *  RELEASED. Neither is deployed (Live needs that proof). `at` is the merge commit's time. */
export function laneMergeFacts(r: Pick<LaneRecord, 'state' | 'shippedIn' | 'artifacts'>): { merged: { at: number; revision: string | null } | null; released: { at: number; release: string; revision: string | null } | null } {
  const s = r.state === 'shipped' ? r.shippedIn ?? null : null
  const m = r.artifacts.merged ?? null
  return {
    merged: s ? { at: s.at, revision: s.sha } : m ? { at: m.at, revision: m.commit } : null,
    released: s?.release ? { at: s.at, release: s.release, revision: s.sha } : null,
  }
}

/** 482: unreleased work a drop kept on purpose (`lanes.drop({ keepWork: true })`). */
export interface LaneKeptWork {
  branch: string | null
  head: string | null
  /** A git bundle of the unreleased commits (and the uncommitted changes, as a commit), restorable with `git fetch`. */
  bundle: string | null
  /** The commit that holds the tree's uncommitted changes, pinned under `refs/hw-kept/`. */
  wip: string | null
  commits: number
  uncommitted: number
  at: number
}

export interface LaneGateResult {
  ok: boolean
  /** First lines of the gate output, capped. */
  summary: string
  at: number
  durationMs: number
  /** Where the gate ran; deleted afterwards unless the gate failed and `keepFailedClone` is on. */
  clone?: string
  /** 435 S4 r2: the delivery this result checked (`deliveryGeneration`). Only the current generation's result counts. */
  generation?: string
  /** 435 S4 r4 (ruling 2): a branch lane's gate output is never in `summary`; it is this delivery's gate log, read by
   *  lane id (`GET /api/lanes/:id/gate-log`). */
  log?: string
}

/** 435 S4 r2 (Quill Z.; the agent): which delivery a gate result or a brief belongs to: the artifact (patch sha or pinned
 *  commit), the round, and the lane's delivery count (a redelivery of the same commit in the same round is a new one). */
export const deliveryGeneration = (r: { artifacts: { sha: string | null }; round: number; deliveries?: number }): string =>
  `${r.artifacts.sha ?? 'none'}@r${r.round}#${r.deliveries ?? 0}`

export interface LaneAsk { heldBy?: { paneId: string; name: string }; closed?: boolean; sentUp?: string }

export type LaneEventKind =
  | 'created' | 'assigned' | 'working' | 'delivered' | 'gate-passed' | 'gate-failed' | 'reviewing'
  | 'passed' | 'failed' | 'staged' | 'shipped' | 'escalated' | 'dropped'
  | 'briefed' | 'stalled' | 'unstalled' | 'note' | 'judge-posted' | 'judge-decided' | 'merged' | 'ready-to-merge' | 'repointed'
  /** 482: one nudge to the lead (passed too long, no brief, working with no delivery). */
  | 'nudged'
  /** 652: the lane's lead pane was gone and the project's lead took the lane over (it is the lead from then on). */
  | 'lead-taken-over'
  /** 656: a lead or the human held the lane until a date (`lanes.hold`), or released that hold. */
  | 'held' | 'hold-released'

/** 509: a lead's ruling on a lane. `reopen`: passed or escalated → working (a follow-up, or another round); `resolve`:
 *  escalated → passed on the current green delivery (e.g. the missing approval arrived). 591: `hold` (reopen only) = the
 *  lane waits on the lead or the founder, not its owner: no stall and no no-delivery nudge until its next state. */
export interface LaneLeadDecision { kind: 'reopen' | 'resolve'; by: string; byName?: string; reason: string; from: LaneState; round: number; at: number; hold?: true }

/** 656: `lanes.hold`: no nudge and no "[my lanes]" line for this lane until `until` (ms); on that date one nudge. Set by
 *  its lead or the human, with a reason; `lanes.hold({ id, until: null })` releases it early. */
export interface LaneHold { until: number; reason: string; by: string; byName?: string; at: number }

/** How a founder's judge-card choice reads for the lane (lead-events s2). */
export type LaneJudgeVerdict = 'approve' | 'reject' | 'other'

export interface LaneJudgeDecision {
  cardId: string
  title: string
  /** The card's choice as the founder picked it (`Approve`, `Reject`, `picked B`, …). */
  choice: string
  verdict: LaneJudgeVerdict
  comment: string | null
  /** Round the decision was made in, and when. An approval stands across later rounds; a reject replaces it. */
  round: number
  at: number
}

export interface LaneEvent {
  at: number
  kind: LaneEventKind
  /** Round the event belongs to. */
  round: number
  /** One short line: who / why / the pointer. ≤ 200 chars. */
  detail?: string
}

export type LaneTier = 0 | 1 | 2 | 3
export const isLaneTier = (value: unknown): value is LaneTier => value === 0 || value === 1 || value === 2 || value === 3
/** Only clearly document-only bases default to T0; code and unclassified bases stay T1. */
export const defaultLaneTier = (base: string): LaneTier => /(?:^|[/\\])(?:docs|plans|analyses|findings)[/\\]*$/i.test(base) ? 0 : 1

export interface LaneRecord {
  id: string
  project: string | null
  release: number | null
  title: string
  owner: LaneParty
  reviewer: LaneParty
  integrator: LaneParty | null
  /** The pane that opened the lane (a lead), when a pane did: its status board lists this lane. */
  lead: LaneParty | null
  /** A judge card a lane agent posted (a founder gate), open until decided (lead-events §3). */
  judgeCardId?: string | null
  /** The round the open card was posted in: its decision applies to that round only. */
  judgeCardRound?: number | null
  /** The lane changes what the human sees: staging needs an approved judge card (GUIDELINES §31, LEAD-GUIDE §5). */
  visible?: boolean
  /** Q2 (358): the level its owner's and reviewers' wakes and spawns wait at for a live slot (`lanes.create` / `repoint`
   *  `priority`), with who set it and why (urgent always says why). Absent: their own levels. */
  priority?: import('./slot-priority').SlotPriority | null
  /** 435 S5b: opened by Workspace when an isolated worker was spawned without a lane. Its reviewer is
   *  `PENDING_REVIEWER` until the first delivery; a lead's own lane for that worker replaces it while nothing is
   *  delivered. */
  auto?: boolean
  /** 482: an automatic lane's TASK brief, the file its lead passed to `openClaudePane({ brief })` (also its `brief`). A
   *  pane queued at the live-agent budget gets it typed when its agent starts. */
  taskBrief?: string | null
  /** The last founder decision on this lane's judge card. */
  judge?: LaneJudgeDecision | null
  /**
   * The patch did not apply on `base` (PLAN-TRAIN-LEAD s1): the owner rebases with
   * no review round spent. `count` = apply failures in a row; cleared when a review closes.
   */
  rebase?: {
    count: number; base: string; round: number
    /** 449: what failed to apply: the base tip (or the base) and the delivered head. */
    key?: string
    /** 449: the key whose notice was DELIVERED to the owner. The same key is never sent again: at most one notice per
     *  (lane, base tip, head). */
    told?: string | null
    /** 449 r2: a notice for `key` is parked in the owner's inbox, made at delivery `generation`. It counts as told only
     *  while the lane is still at that generation: a re-delivery withdraws it (its stillWanted), so it is sent again. */
    parked?: { key: string; generation: string } | null
  } | null
  /** The candidate tree the patch is cut against, and its manifest sha when known. */
  base: string
  baseSha: string | null
  /** 449: the branch a branch delivery merges into, named by the lead (`lanes.create` / `lanes.repoint`): a local branch
   *  (`main`) or a remote-tracking one (`origin/main`, checked only). Absent: the owner's tree's base branch, else the
   *  base folder's own branch, else the repository's default branch. */
  target?: string | null
  /** 449: how many times the lead re-pointed the lane; a brief made before a re-point is withdrawn. */
  repoints?: number
  /** 449: who dropped the lane and why (`lanes.drop`). */
  dropped?: { by: string; byName?: string; reason: string | null; at: number } | null
  /** 482: the lane closed itself because its work was found in a shipped release commit. 694 5a: or merged by proof;
   *  `shippedIn.release` null = merged, not released. */
  shippedIn?: LaneShippedIn | null
  /** 694 5a: how a dropped lane ended (`lanes.drop({ because })`, or 5b's no-patch close). Absent: a plain drop. */
  closedAs?: LaneClosedAs | null
  /** 482 ruling 1: the tree's uncommitted lane evidence, copied into the main checkout before the close: where, and how
   *  many files (`same` were already there with the same bytes). Older records only: 694 5a r4 removed that close. */
  evidenceCopied?: { to: string; copied: number; same: number; at: number } | null
  /** 482: a drop that kept unreleased work (`keepWork: true`): the branch and the bundle that hold it. */
  keptWork?: LaneKeptWork | null
  /** 482: nudges already sent to the lead, one per (rule, state start): `passed@<stateSince>`. */
  nudged?: string[]
  /** 656: held until a date by its lead or the human (`lanes.hold`): see `LaneHold`. */
  hold?: LaneHold | null
  /** 509: the lead's rulings on this lane (`lanes.reopen`, `lanes.resolve`), oldest first: recorded here, not in notes. */
  decisions?: LaneLeadDecision[]
  /** File pointer (path, optionally `#anchor`). */
  brief: string
  state: LaneState
  round: number
  maxRounds: number
  /** Review tier; optional for older records and published boards. */
  tier?: LaneTier
  suggestedTier?: LaneTier
  tierOverride?: boolean
  /** 562: false when the primary covers the author’s opposite model; legacy T2 records fail closed. */
  crossModelRequired?: boolean
  additionalReviewer?: LaneParty | null
  reviews?: Array<{ paneId: string; verdict: 'PASS' | 'FAIL'; path: string }>
  reviewWaivers?: string[]
  /** 562: receipt tracking for this delivery; persisted so a restart cannot repeat its lead notice. */
  reviewStart?: { at: number; reached: string[]; notified?: boolean; reassigned?: Array<'primary' | 'crossModel'>; manual?: string[] } | null
  extraRoundReason?: string
  artifacts: LaneArtifacts
  /** Shell command run on a clone of `base` with the patch applied. Empty = no gate (PASS unlocks on its own). */
  gate: string
  /** Files the gate needs beyond the patch (relative to base), copied into the clone. */
  gateResult: LaneGateResult | null
  /** 435 S4 r2: deliveries made on this lane so far (part of `deliveryGeneration`). */
  deliveries?: number
  /** Set by the stall detector; cleared on the next transition. 591: told once per episode (`stalledKey`). */
  stalled: string | null
  /** 591 r2: the episode `stalled` was told for, `<state>@<stateSince>#r<round>` (lanes/stall.ts `stallEpisode`). */
  stalledKey?: string | null
  /** 591: the owner's output seen in the current state (kept once per state: a restart forgets the pane's own clock). */
  ownerOutputAt?: number | null
  /**
   * 389 r2: who holds an ESCALATED lane's ask when its owner is archived or closed. `heldBy`: the lane's lead has it
   * (the founder's Needs you does not list it); `closed`: that lead closed it; `sentUp`: it came back to the founder
   * (the lead re-raised it, or went away), with the reason. Absent: the founder's, as before.
   */
  ask?: LaneAsk | null
  /** Review's required lines, from the last FAIL. */
  required: string[]
  events: LaneEvent[]
  tokens: { owner: number; reviewer: number }
  createdAt: number
  updatedAt: number
  /** When the current state began. */
  stateSince: number
}


// ── the lead's status board (generated from the lane store) ──────────────

export const LANE_BOARD_KIND = 'lane-board' as const

/** Who the lane is waiting on right now. */
export type LaneWaitingOn = 'owner' | 'reviewer' | 'integrator' | 'human' | 'gate' | null

export interface BoardRow {
  id: string
  title: string
  state: LaneState
  round: number
  maxRounds: number
  /** Review tier; optional for older records and published boards. */
  tier?: LaneTier
  suggestedTier?: LaneTier
  tierOverride?: boolean
  owner: { paneId: string; name: string }
  reviewer: { paneId: string; name: string }
  integrator: { paneId: string; name: string } | null
  waitingOn: LaneWaitingOn
  /** Epoch ms the current state began. */
  since: number
  stalled: string | null
  gate: 'green' | 'red' | 'running' | 'none'
  /** Pointers only. */
  patch: string | null
  report: string | null
  review: string | null
  /** The last `Required:` lines (failed / escalated). */
  required: string[]
  /** v2 (lanes Addendum 2): what the State column shows — a glyph kind the viewer draws, plus a short label ("fail r1"). */
  glyph?: BoardGlyph
  label?: string
  /** Per-row progress: building (1) → delivered (2) → reviewed (3) → staged (4), or merged (4) for a branch lane; 0 = queued. */
  progress?: { step: 0 | 1 | 2 | 3 | 4; of: 4 }
  /** `warn` = stalled (amber, §32); `bad` = failed / escalated; `done` = staged / shipped. */
  tone?: 'ok' | 'warn' | 'bad' | 'done' | 'muted'
  release?: number | null
  /** When the row last changed (the viewer flashes it and shows "live" while fresh). */
  changedAt?: number
  /** Visible lanes: where the founder gate stands (`none` for non-visible lanes). */
  judge?: 'none' | 'needed' | 'open' | 'approved' | 'rejected'
}

export interface BoardDecision {
  laneId: string
  text: string
  /** `escalated` after maxRounds; `stalled` per the detector. */
  kind: 'escalated' | 'stalled' | 'judge'
  since: number
}

/** 435 S6: `reviewed` and `merged` are a branch lane's last two steps (building → delivered → reviewed → merged). */
export type BoardGlyph = 'queued' | 'building' | 'review' | 'judge' | 'fail' | 'passed' | 'staged' | 'shipped' | 'escalated' | 'dropped' | 'reviewed' | 'merged'

/** 435 S6: a project board of branch lanes draws the merge strip (lanes → delivered → reviewed → merged) instead. */
export type BoardTrainStageId = 'lanes' | 'review' | 'staged' | 'gate' | 'dmg' | 'delivered' | 'reviewed' | 'merged'

/** One stage of the release-train strip (lanes → review → staged → gate → DMG). */
export interface BoardTrainStage {
  stage: BoardTrainStageId
  /** Lanes in this stage (lane stages); null for release-level stages. */
  count: number | null
  state: 'idle' | 'active' | 'done' | 'red' | 'unknown'
}

/** The line above the table: `Installable 157 · next build 10:00 · 0 need you` + the strip. */
export interface BoardHeader {
  installable: number | null
  nextBuildAt: number | null
  needYou: number
  /** The release the strip describes. */
  release: number | null
  train: BoardTrainStage[]
}

export interface BoardGroup {
  release: number | null
  rowIds: string[]
  open: number
  /** A release with no open lanes starts collapsed. */
  collapsed: boolean
}

/** Release-level facts only the integrator/lead knows: `workspace.surfaces.update({ key: 'status', train })`. */
export interface BoardTrainInput {
  release?: number | null
  installable?: number | null
  nextBuildAt?: number | null
  gate?: 'idle' | 'running' | 'green' | 'red'
  dmg?: 'idle' | 'building' | 'ready' | 'failed'
}

export interface StatusBoardData {
  kind: typeof LANE_BOARD_KIND
  updatedAt: number
  project: string | null
  release: number | null
  lead: { paneId: string; name: string } | null
  note: string
  counts: Record<LaneState, number>
  rows: BoardRow[]
  decisions: BoardDecision[]
  /** v2: absent on boards published before it; the viewer falls back to the table. */
  header?: BoardHeader
  groups?: BoardGroup[]
  /** s3: specialists in this project idle with nothing in progress — the lead's cue to assign (queued = lanes waiting for them). */
  idle?: Array<{ paneId: string; name: string; idleMin: number; queued: number }>
}


export function isLaneBoard(data: unknown): data is StatusBoardData {
  return !!data && typeof data === 'object' && (data as { kind?: unknown }).kind === LANE_BOARD_KIND && Array.isArray((data as { rows?: unknown }).rows)
}

/** 460: notices are distinct from required owner/reviewer handoffs and the durable board. */
export function laneNoticeAudience(lane: { auto?: boolean; target?: string | null; artifacts?: { branch?: LaneBranch | null } }): 'none' | 'lead' | 'human' {
  const target = lane.target ?? lane.artifacts?.branch?.baseRef ?? lane.artifacts?.branch?.baseBranch ?? ''
  const branch = target.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '').replace(/^origin\//, '')
  if (/^docs(?:\/|$)/.test(branch)) return 'none'
  return lane.auto ? 'lead' : 'human'
}
