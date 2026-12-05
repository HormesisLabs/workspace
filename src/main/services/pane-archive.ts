/**
 * The archive GC's brain — WHAT to archive and WHAT to keep, decided purely.
 *
 * "The panes that are out of use should be archived and not kept as open
 * terminals" (founder.139): ~246 panes each holding a PTY exhausted
 * kern.tty.ptmx_max and new spawns failed (D27). Archiving releases the PTY and
 * the process and keeps everything else; the pane resumes on reveal or input.
 *
 * Three layers, all pure (the host supplies snapshots and the clock):
 *
 *  1. HARD KEEPS — never archived, not even under PTY pressure. The agent-gc
 *     exclusions (live state, drafts, open work, coordinators, unreadable
 *     ledgers) plus the archive-specific ones: on screen / focused / last used
 *     in its project, human input in the last 2h (516), monitors and loops, keep-
 *     alive, an agent another agent is waiting on, a shell running a process.
 *     `recent-activity` (idle under the floor) is the ONLY soft keep; the
 *     pressure tier lowers that floor.
 *  2. KEEP-SCORE — eligible panes are ordered least valuable first: long idle,
 *     a finished run node, a final DELIVERED report, superseded, a dormant
 *     project score low; recently selected, a lead role, frequent use, reuse
 *     value and an unfinished conversation a human wrote in score high.
 *  3. TIERS — (1) the timer archives eligible panes idle past the setting;
 *     (2) at ≥80% of the PTY cap the idle floor drops to 30m and the pass
 *     archives only what brings usage back under target; (3) still over:
 *     spawns are refused with a list of what holds the terminals.
 *
 * Every decision carries reasons so the preview can say "Will archive",
 * "Keeping" and why. Nothing here touches a PTY, a file or the clock.
 */
import { stableTitleKey } from '../../shared/title-key'
import { keepAliveActive, type ArchivablePaneKind, type ArchivedPaneItem, type ArchivePreviewItem, type ArchiveTier, type KeepAlive, type KeepCode, type KeepReason, type PtyUsageView } from '../../shared/pane-archive'
import { awaitedByOthers, computeWaits, delegatedBy, evaluatePane, handoffInFlight, idleSince, LANE_SLOT_HOLD_MS, lanesReleaseDirt, resumableOrNothingToLose, type ExclusionCode, type GcLane, type GcPane, type GcSnapshot, type WaitTarget } from './agent-gc'
import { ptysToRelease } from './pty-budget'
import { MEMORY_CRITICAL_HUMAN_INPUT_MS, SLOT_WAIT_HUMAN_INPUT_MS } from './agent-suspension'
import { LEAD_GROUPS as TIER_LEAD_GROUPS } from '../../shared/retire-policy'
import { isLeadGroup, isRestoreLeadRole, isSideRole, leadMembership, routingLeadMembership, type LeadIdentityLike } from '../../shared/lead-membership'

// ── Constants ──────────────────────────────────────────────────────────────

/** Tier 2's idle floor: under PTY pressure a pane idle 30m is fair game. */
export const PRESSURE_IDLE_FLOOR_MS = 30 * 60_000
/** 516: human input this recent is a hard keep, for every pass (founder 27 Oct: a 24 h wall held 49 of 60 panes, 14 by
 *  it alone, some typed in 10 h before on lanes long accepted). A pane you touched in the last two hours is still yours. */
export const HUMAN_INPUT_HARD_MS = 2 * 3_600_000
/** Past the hard window, human input this recent still raises the keep-score, linearly less with age (516). */
export const RECENT_HUMAN_INPUT_MS = 24 * 3_600_000
/** The memory-pressure window (founder 20 Sep) is now the window everywhere. */
export const PRESSURE_HUMAN_INPUT_MS = HUMAN_INPUT_HARD_MS
/** A project with no activity this long lowers its panes' keep-score. */
export const PROJECT_DORMANT_MS = 3 * 86_400_000
/** Selected or inspected this recently raises the keep-score. */
export const RECENTLY_SELECTED_MS = 6 * 3_600_000
/** Per-pass cap: converge over a few passes rather than kill 200 at once. */
export const ARCHIVE_MAX_PER_PASS = 32
/** 645: no automatic pass puts a pane back to sleep this soon after a message or the human woke it. Measured 16–17 Nov:
 *  BirdBite's standing Codex reviewer was woken by a delivery, gave its verdict, and the lanes host archived it 10–30 s
 *  later, seven times in 13 hours; a builder woken by a message slept again 14–31 min later. */
export const WAKE_GRACE_MS = 15 * 60_000
/** 724: the live-agent budget leaves a pane woken or restarted this recently alone (the other passes: WAKE_GRACE_MS). */
export const BUDGET_WAKE_GRACE_MS = 30 * 60_000

const LEAD_GROUPS = new Set(['lead', 'orchestrator'])
const LEAD_ROLE = /\b(lead|pm|product manager|manager|coordinator|orchestrator|chief|supervisor)\b/i

// ── Snapshot ───────────────────────────────────────────────────────────────

/** Evidence for one pane the agent-gc snapshot does not carry. */
export interface ArchiveSignals {
  /** Live child processes or a pending self-wakeup. `active` on unreadable
   *  evidence (fail closed). Absent = not gathered, which is ALSO a keep. */
  monitor?: { active: boolean; evidence: string[] }
  /** Processes in an agent pane's shell that are not the agent's own work: a
   *  dev server beside it, or left running after the agent exited. */
  shellTasks?: Array<{ pid: number; command: string }>
  keepAlive?: KeepAlive
  /** Bound to a `.hormesis/agents/<id>.json` definition (P1). An always-on or
   *  scheduled perma agent is a hard keep; an on-demand one archives like any
   *  idle pane (archived IS its dormant state) but is never closed. */
  perma?: { id: string; lifecycle: 'always-on' | 'on-demand' | 'scheduled'; displayName: string }
  /** Its tab is the one on screen. */
  focusedTab?: boolean
  /** Its tab is its project's last-active tab. */
  lastUsedInProject?: boolean
  lastVisibleAt?: number
  /** The tab's last human interaction (typed, opened, activated or focused): selection recency, never "you typed". */
  lastInteractionAt?: number
  /** 516 A: the human's last keystroke in this tab (persisted). With the PTY's human-acted clock, "you typed here". */
  lastTypedAt?: number
  interactionCount?: number
  role?: string | null
  fleetRole?: 'chief' | 'worker' | null
  /** 674: a helper the regroup moved out of Lead still coordinates the workers it spawned (724: still a lead here). */
  leftLeadAt?: number
  /** The last message is a final DELIVERED:/NOT DELIVERED: report. */
  finalReport?: boolean
  /** 516 B: …and it is DELIVERED (no NOT DELIVERED line): the turn ended with the work handed in. */
  delivered?: boolean
  /** 516: every lane it worked on is done (`agent-gc.lanesDoneFor`). Lifts "you typed here" when nobody waits on it. */
  lanesDone?: boolean
  /** 516: the pane that spawned it (`LeafNode.spawnedByPaneId`), for `leadArchives`. */
  spawnedByPaneId?: string
  /** 674: the same creator for ANY pane, asleep ones included (`spawnedByPaneId` above is set for live panes only), for
   *  the one lead rule (`isTierLead`). null: the human made it. Absent: not gathered, read as the human's (as before 674). */
  creator?: string | null
  /** 516: why `monitor` was not gathered (on screen, or active under the gather floor). Still a keep, honestly named. */
  monitorUnchecked?: string
  /** 0..1 reuse value (fits a reusable-agent query); 0 when unavailable. */
  reuseValue?: number
  /** 327: messages not yet delivered to its agent — waiting in its inbox, released to a wake, or handed to a hook with
   *  no receipt yet. Suspending the pane would destroy them (its terminal's inbox dies with it). */
  pendingMessages?: number
  /** 335 (Archived tier): titles of the panes it spawned that are still live (not archived). */
  liveWorkers?: string[]
  /** 724b r3: waiting for a live slot (the budget's queue, or a restore that starts awake): no agent runs yet, but one
   *  will by itself. Read only by the coordinating-lead rule (`liveOrQueued`). */
  queued?: true
  /** 335 (Archived tier): worker questions and lead-stage approvals waiting on it. */
  needsYou?: number
  /** 335 r2: when it last really worked (`shared/work-activity`): the persisted `lastWorkAt`, or for a live pane the
   *  runtime's genuine output / input. Never the archive stamp or the restore repaint. */
  workedAt?: number
  /** 335: the pane's identity (name, role, the role before a promotion), for `isSideRole`. */
  identity?: LeadIdentityLike | null
  /** 645: when it was last woken (unarchived, or an asleep restore started), by a message or the human. In memory only:
   *  a restart never archives (437), so nothing is lost when it is. */
  wokeAt?: number
  /** 645 (tier only): a pending judge card it posted or a Needs-you item of its own waits on the founder (the words). */
  decisionPending?: string
  /** 645 r2 (tier only): the human pinned it on Home ("Keep visible", or the Inspector's pin/lock on its card). */
  mapPinned?: boolean
}

export interface ArchiveShellPane {
  paneId: string
  sessionId: string
  tabId: string
  kind: 'shell' | 'ssh'
  title: string
  projectId: string | null
  group: string | null
  visible: boolean
  lastOutputAt: number
  lastHumanInputAt: number
  /** Live descendants of the shell; 'unreadable' when the process tree could
   *  not be read (fail closed). */
  children: Array<{ pid: number; command: string }> | 'unreadable'
}

export interface ArchiveSnapshot {
  /** 645 r2: why the tier cannot tell what keeps a pane visible right now (Home's pins not reported yet this run, the
   *  judge / Needs-you store unreadable). Set: the tier hides nothing new this pass; it still releases. */
  visibilityUnverified?: string
  /** 653: the judge / Needs-you store could not be read this snapshot, so no pane can be shown to have no pending card:
   *  the `memory` rules widen nothing (every pane is judged under `suspend`). */
  cardsUnverified?: string
  gc: GcSnapshot
  /** Keyed by paneId; agent and shell panes alike. */
  signals: Map<string, ArchiveSignals>
  shells: ArchiveShellPane[]
  archived: ArchivedPaneItem[]
}

// ── Evaluation ─────────────────────────────────────────────────────────────

export type ArchiveRules = 'policy' | 'human' | 'agent' | 'demand' | 'suspend' | 'slot' | 'lead' | 'memory' | 'stalled' | 'failed-start'

/** 711: the rules for a pane `stalled-reclaim.stalledProof` proved stuck while an agent waits for its slot. Its state word
 *  is the thing proven wrong or abandoned, so agent-gc judges it as idle and asks every other question about it. */
const stalledRules = (rules: ArchiveRules | undefined): boolean => rules === 'stalled' || rules === 'failed-start'

/** Keeps a rule set may override. `policy` (the GC) overrides nothing. A human
 *  archiving a pane from its menu is itself the evidence those keeps stand in
 *  for; an agent asking by id only overrides idleness. Every other keep — a
 *  draft, live work, a monitor, open work — holds for everyone.
 *
 *  `demand` is the live-agent budget making room for a pane the HUMAN just
 *  asked for (191). It is tried only after the policy pass found nothing, and
 *  it overrides only what a suspension cannot break: debts (they resume with
 *  the pane, on reveal or on the input that answers them), unreadable ledgers,
 *  and the "you used it lately" keeps. Never what the human is looking at,
 *  what is mid-turn, a draft, a monitor or loop, a keep-alive or perma agent,
 *  a busy shell, or a pane that cannot resume. `unstaged-work` is not in the
 *  set: demand yields it only for a SHARED tree, where the dirt is not
 *  attributable to this pane — see `evaluateAgentForArchive`. Dirt a pane owns
 *  alone holds against everyone (191 verification). */
const OVERRIDABLE: Record<ArchiveRules, ReadonlySet<KeepCode>> = {
  policy: new Set(),
  //  327: `pending-messages` yields only to the human's own archive from the menu (its senders are told it was not
  //  delivered); every automatic pass — the GC, the budget's suspension, a human's demand for a slot — keeps the pane.
  human: new Set(['recent-activity', 'visible', 'focused-tab', 'last-used-in-project', 'recent-human-input', 'caller', 'pending-messages']),
  agent: new Set(['recent-activity']),
  // 516: an agent archiving a pane it spawned or delegated to, whose lanes are all done and that nobody else waits on
  // (`leadArchives`; `agent` becomes `lead` only then). Its own hand-off, the "you used it lately" keeps and leftover dirt
  // yield; working, asking, a draft, a monitor or live child, undelivered messages, keep-alive, perma, the screen, an
  // unresumable conversation and every debt still hold.
  lead: new Set(['recent-activity', 'recent-human-input', 'last-used-in-project', 'unstaged-work', 'unanswered-handoff', 'waited-on', 'waiting-on-others', 'needs-attention']),
  // 257: the live-agent budget's own pass. Suspension is resumable (the pane wakes on a click or on the input it
  // waits for), so a coordinator waiting on other agents yields ("you typed here" is 2 h for every pass since 516,
  // `HUMAN_INPUT_HARD_MS`). Every hard keep — the screen, a draft, a live turn, a monitor
  // or loop, a keep-alive or perma agent, owed work, an unreadable ledger — holds exactly as under `policy`.
  // 724: waiting on other agents no longer yields; the budget never sleeps an agent working with others.
  suspend: new Set(),
  // 548: the budget's pass while something waits for a slot. `suspend`, plus a project's last-used tab (the tab stays, a
  // reveal resumes it: 3 of the 9 refusals in the 30 Oct log), and "you typed here" for only 10 min (`evaluateAgentForArchive`).
  slot: new Set(['last-used-in-project']),
  // 653: the budget's memory pass at CRITICAL memory (critical pressure or 642's recovery window), and agents.prune
  // suspend then. `suspend`, plus the screen: an idle pane on screen may sleep (it stays in place, asleep, keeps its
  // messages, and wakes on a click, a key or a message), and "you typed here" holds only 2 min
  // (`MEMORY_CRITICAL_HUMAN_INPUT_MS`, `evaluateAgentForArchive`). r2: a lead or a pane with a pending card is never put
  // to sleep, on screen or off (`criticalHold`, a `lead` / `needs-you` keep). Working, a draft, a monitor or loop,
  // keep-alive, perma, undelivered messages, owed work and an unresumable conversation hold as everywhere.
  memory: new Set(['waiting-on-others', 'visible', 'focused-tab', 'last-used-in-project']),
  // 711: nothing. The one keep the proof answers is the state word (`live-state`), and agent-gc is asked with the pane as
  // idle, so every other keep is evaluated as it stands.
  stalled: new Set(),
  // 711: only what says "it never started": no conversation, and the brief it never got (its waiting messages, that open
  // hand-off, and its sender's wait on it). The brief is saved and delivered on wake. Everything else holds.
  'failed-start': new Set(['not-resumable', 'pending-messages', 'unanswered-handoff', 'waited-on']),
  demand: new Set([
    'last-used-in-project', 'recent-human-input',
    'unanswered-handoff', 'open-obligation', 'open-lane', 'graph-node-open', 'coordinator',
    'waiting-on-others', 'needs-attention', 'waited-on',
    'obligations-unavailable', 'interactions-unavailable', 'lanes-unavailable',
  ]),
}

export interface ArchiveOptions {
  olderThanMs: number
  callerSessionId?: string | null
  rules?: ArchiveRules
  /** Founder 20 Sep: the host is starved (governor amber/red on RAM). It shrank "you typed here" from 24 h to two hours;
   *  since 516 two hours is the window for every pass, so this no longer changes an evaluation. */
  memoryPressure?: boolean
  /** 645: memory is red (the 642 sleep pass): the wake grace yields, so a woken pane can be slept to save the machine. */
  wakeYields?: boolean
  /** 724: a budget pass is sleeping panes to make room (also a human ask's `policy` and `demand` passes): never a lead. */
  makingRoom?: boolean
  /** 724: only the lead hold (the governor's memory pass): none of the worker holds. */
  keepLeads?: boolean
}

export interface ArchiveEvaluation extends ArchivePreviewItem {
  sessionId: string
  /** `finished-run` when every run the pane served is over. */
  category: 'finished-run' | 'no-run' | null
  /** 645: keeps the pane had that these rules set aside (for the archive log: what it was archived over). */
  yielded?: KeepCode[]
  /** 653: asked under the `memory` rules but judged under `suspend`, because the cards could not be read: the words. */
  criticalExempt?: string
}

/** 645: the wake grace binds the automatic passes only: the sleep timer and the GC (`policy`), the budget (`suspend`,
 *  `slot`) and the harness archiving by id with no caller (the lanes' finished reviewer, a finished graph run). A human,
 *  an agent naming the pane, a lead closing its worker and a human's ask for a slot (`demand`) are not held. */
function wakeGraceHolds(opts: ArchiveOptions): boolean {
  if (opts.wakeYields) return false
  const rules = opts.rules ?? 'policy'
  // 653: the `memory` rules are memory pressure itself (645: the grace yields to the machine).
  return rules === 'policy' || rules === 'suspend' || rules === 'slot' || stalledRules(rules) || (rules === 'agent' && !opts.callerSessionId)
}

const GC_TO_KEEP: Partial<Record<ExclusionCode, KeepCode>> = {
  caller: 'caller', pinned: 'pinned', visible: 'visible', 'live-state': 'live-state', 'human-input': 'human-input',
  'recent-activity': 'recent-activity', 'not-resumable': 'not-resumable', 'open-obligation': 'open-obligation',
  'obligations-unavailable': 'obligations-unavailable', 'graph-node-open': 'graph-node-open',
  'unanswered-handoff': 'unanswered-handoff', 'interactions-unavailable': 'interactions-unavailable',
  // Fleet continuity s1: the archive inherits these the moment agent-gc learns
  // them, which is the point of the two paths sharing one evaluatePane.
  'open-lane': 'open-lane', 'lanes-unavailable': 'lanes-unavailable', 'unstaged-work': 'unstaged-work',
  coordinator: 'coordinator', 'waiting-on-others': 'waiting-on-others', 'needs-attention': 'needs-attention',
  // `already-suspended` never reaches here: archived panes are listed apart.
}

const fmtAge = (ms: number): string => {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m >= 48 * 60) return `${Math.floor(m / 1440)}d`
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`
}

/** Who waits on whom: paneId → the waits that name it as the awaited pane. */
function waitedOnIndex(waits: Map<string, WaitTarget[]>, snap: GcSnapshot): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [waiter, targets] of waits) {
    const name = snap.panes.find((p) => p.paneId === waiter)?.title ?? 'an agent'
    for (const t of targets) {
      if (!t.paneId || t.status !== 'working' || t.paneId === waiter) continue
      const list = out.get(t.paneId) ?? []
      if (!list.includes(name)) list.push(name)
      out.set(t.paneId, list)
    }
  }
  return out
}

/** When the human last engaged with the pane: the PTY keystroke stamp (lost on
 *  restart) or the tab's persisted interaction stamp (typing or activation,
 *  which errs toward keeping). */
function humanInputAt(ptyStamp: number, sig: ArchiveSignals | undefined): number {
  // 516 A: keystrokes only. The tab's `lastInteractionAt` is also stamped by opening, activating or focusing it (the
  // human looking, or before 480 an agent's openClaudePane), so it is never "you typed here".
  return Math.max(ptyStamp, sig?.lastTypedAt ?? 0)
}

/** Soft/hard keeps shared by agents and shells. */
function commonKeeps(sig: ArchiveSignals | undefined, now: number, lastHumanInputAt: number): KeepReason[] {
  const keeps: KeepReason[] = []
  if (sig?.focusedTab) keeps.push({ code: 'focused-tab', detail: 'its tab is on screen' })
  if (sig?.lastUsedInProject) keeps.push({ code: 'last-used-in-project', detail: "its project's last-used tab" })
  if (keepAliveActive(sig?.keepAlive, now)) {
    const k = sig!.keepAlive!
    keeps.push({ code: 'keep-alive', detail: `${k.by === 'agent' ? 'agent' : 'you'}: ${k.reason}${k.until ? ` (until ${new Date(k.until).toLocaleTimeString()})` : ''}` })
  }
  if (sig?.perma && sig.perma.lifecycle !== 'on-demand') {
    keeps.push({ code: 'perma-agent', detail: `${sig.perma.displayName} is a permanent ${sig.perma.lifecycle} agent (.hormesis/agents/${sig.perma.id}.json)` })
  }
  if (lastHumanInputAt > 0 && now - lastHumanInputAt < HUMAN_INPUT_HARD_MS) {
    keeps.push({ code: 'recent-human-input', detail: `you typed here ${fmtAge(now - lastHumanInputAt)} ago` })
  }
  return keeps
}

interface ScoreContext {
  now: number
  /** paneId → the newer pane that took its task/role. */
  supersededBy: Map<string, string>
  /** projectId → last activity anywhere in the project. */
  projectActivity: Map<string, number>
}

function scorePane(
  ctx: ScoreContext,
  p: { paneId: string; projectId: string | null; group: string | null; idleMs: number; lastHumanInputAt: number },
  sig: ArchiveSignals | undefined,
  category: ArchiveEvaluation['category'],
): { score: number; reasons: string[] } {
  const reasons: string[] = []
  let score = 50
  const idleH = p.idleMs / 3_600_000
  score -= Math.min(idleH, 72) * 0.5
  reasons.push(`idle ${fmtAge(p.idleMs)}`)
  if (category === 'finished-run') { score -= 10; reasons.push('its graph run is finished') }
  // 516 B: only DELIVERED; a NOT DELIVERED turn still waits on something.
  if (sig?.delivered) { score -= 15; reasons.push('last message was a final DELIVERED report, no follow-up') }
  const newer = ctx.supersededBy.get(p.paneId)
  if (newer) { score -= 10; reasons.push(`superseded by ${newer}`) }
  const projectAt = p.projectId ? ctx.projectActivity.get(p.projectId) : undefined
  if (projectAt !== undefined && ctx.now - projectAt >= PROJECT_DORMANT_MS) {
    score -= 8
    reasons.push(`project idle ${fmtAge(ctx.now - projectAt)}`)
  }
  const selectedAt = Math.max(sig?.lastVisibleAt ?? 0, sig?.lastInteractionAt ?? 0)
  if (selectedAt > 0 && ctx.now - selectedAt < RECENTLY_SELECTED_MS) {
    score += 20
    reasons.push(`+ selected ${fmtAge(ctx.now - selectedAt)} ago`)
  }
  const lead = (p.group && LEAD_GROUPS.has(p.group.toLowerCase())) || (sig?.role && LEAD_ROLE.test(sig.role)) || sig?.fleetRole === 'chief'
  if (lead) { score += 25; reasons.push('+ lead role') }
  const uses = Math.min(sig?.interactionCount ?? 0, 20)
  if (uses >= 3) { score += uses; reasons.push(`+ used ${sig!.interactionCount} times`) }
  const reuse = Math.max(0, Math.min(1, sig?.reuseValue ?? 0))
  if (reuse > 0) { score += Math.round(reuse * 15); reasons.push('+ reusable context') }
  const typedAt = humanInputAt(p.lastHumanInputAt, sig)
  if (typedAt > 0 && !sig?.finalReport) { score += 15; reasons.push('+ unfinished conversation you wrote in') }
  // 516: past the hard window, recent input is evidence that fades: +20 just after it, nothing at 24 h.
  const typedAgo = ctx.now - typedAt
  if (typedAt > 0 && typedAgo < RECENT_HUMAN_INPUT_MS) {
    score += 20 * (1 - typedAgo / RECENT_HUMAN_INPUT_MS)
    reasons.push(`+ you typed here ${fmtAge(typedAgo)} ago`)
  }
  return { score: Math.round(score * 10) / 10, reasons }
}

/** Newer panes that took an older pane's task: same project, same group and
 *  the same role or title, not archived, active later. */
export function supersession(snap: ArchiveSnapshot): Map<string, string> {
  const out = new Map<string, string>()
  const live = snap.gc.panes.filter((p) => !p.archived)
  const key = (p: GcPane) => {
    if (!p.group) return null
    const role = snap.signals.get(p.paneId)?.role
    return `${p.projectId ?? ''} ${p.group.toLowerCase()} ${role ? `r:${role.toLowerCase()}` : `t:${stableTitleKey(p.title)}`}`
  }
  const byKey = new Map<string, GcPane[]>()
  for (const p of live) {
    const k = key(p)
    if (!k) continue
    byKey.set(k, [...(byKey.get(k) ?? []), p])
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue
    const newest = group.reduce((a, b) => (idleSince(b) > idleSince(a) ? b : a))
    for (const p of group) if (p !== newest) out.set(p.paneId, newest.title)
  }
  return out
}

function projectActivity(snap: ArchiveSnapshot): Map<string, number> {
  const out = new Map<string, number>()
  const note = (projectId: string | null, at: number) => {
    if (!projectId) return
    out.set(projectId, Math.max(out.get(projectId) ?? 0, at))
  }
  for (const p of snap.gc.panes) note(p.projectId, p.archived ? 0 : idleSince(p))
  for (const s of snap.shells) note(s.projectId, Math.max(s.lastOutputAt, s.lastHumanInputAt))
  return out
}

/** 724: what `demand` no longer sets aside when it makes room: a pane working with others. */
const WITH_OTHERS: ReadonlySet<KeepCode> = new Set<KeepCode>(['open-lane', 'waiting-on-others', 'waited-on', 'unanswered-handoff', 'coordinator'])

function applyRules(keeps: KeepReason[], rules: ArchiveRules, makingRoom = false): KeepReason[] {
  const over = makingRoom && rules === 'demand' ? new Set([...OVERRIDABLE[rules]].filter((code) => !WITH_OTHERS.has(code))) : OVERRIDABLE[rules]
  return over.size ? keeps.filter((k) => !over.has(k.code)) : keeps
}

export interface EvaluationContext {
  waits: ReturnType<typeof computeWaits>
  waitedOn: Map<string, string[]>
  score: ScoreContext
}

export function evaluationContext(snap: ArchiveSnapshot): EvaluationContext {
  const waits = computeWaits(snap.gc)
  return {
    waits,
    waitedOn: waitedOnIndex(waits, snap.gc),
    score: { now: snap.gc.now, supersededBy: supersession(snap), projectActivity: projectActivity(snap) },
  }
}

/** 516 B: a keep that says work is still owed by the pane or to it. */
const OPEN_WORK: ReadonlySet<KeepCode> = new Set<KeepCode>(['unanswered-handoff', 'waited-on', 'open-obligation', 'open-lane', 'graph-node-open', 'pending-messages'])

/**
 * 571: what yields when a pane never had a conversation (`noConversation`) and someone with the right asks for it by name:
 * nothing is there to lose. Its open hand-off is a brief it never got, and its sender hears so. A draft in its composer,
 * a live turn, the caller itself, the screen, perma, keep-alive and an active graph node still hold.
 */
const BLANK_YIELDS: ReadonlySet<KeepCode> = new Set<KeepCode>(['recent-activity', 'recent-human-input', 'last-used-in-project', 'unstaged-work', 'unanswered-handoff', 'open-obligation', 'open-lane', 'waited-on', 'waiting-on-others', 'needs-attention', 'pending-messages', 'monitor-or-loop', 'not-resumable'])

/** 571: the human, or the agent that spawned this pane or delegated to it. Roboshop's lead could not close a Codex pane
 *  stuck 56 h on its picker: an old open task held it, and `leadArchives` needs lanes done or a DELIVERED turn it never had. */
function blankArchive(snap: ArchiveSnapshot, pane: GcPane, opts: ArchiveOptions): boolean {
  if ((opts.rules !== 'agent' && opts.rules !== 'human') || !snap.gc.noConversation?.(pane)) return false
  if (opts.rules === 'human') return true
  const caller = opts.callerSessionId ? snap.gc.panes.find((p) => p.sessionId === opts.callerSessionId) : undefined
  if (!caller || caller.paneId === pane.paneId) return false
  return snap.signals.get(pane.paneId)?.spawnedByPaneId === caller.paneId || delegatedBy(snap.gc, pane, caller)
}

/** 516: an agent's archive of `pane` is a lead's: the caller spawned it or delegated to it, every lane it worked on is
 *  done or (516 B) its last turn ended DELIVERED, and nobody else waits on it. Never the caller's own pane. Whatever it
 *  still owes (an open lane, obligation or graph node, undelivered messages) is a hard keep the lead rules never yield. */
export function leadArchives(snap: ArchiveSnapshot, pane: GcPane, callerSessionId: string | null | undefined, waits: Map<string, WaitTarget[]>): boolean {
  const sig = snap.signals.get(pane.paneId)
  const caller = callerSessionId ? snap.gc.panes.find((p) => p.sessionId === callerSessionId) : undefined
  if (!caller || caller.paneId === pane.paneId || !(sig?.lanesDone || sig?.delivered)) return false
  if (sig.spawnedByPaneId !== caller.paneId && !delegatedBy(snap.gc, pane, caller)) return false
  return !awaitedByOthers(snap.gc, pane, caller, waits)
}

/** 653 r2 (review: "leads … are never put to sleep", off screen too): what critical memory never puts to sleep, on screen
 *  or off: a lead, and a pane with a pending card (a judge card or Needs-you item of its own, or a worker's question or
 *  approval waiting on it). A hard keep under the `memory` rules; null when none applies. */
export function criticalHold(pane: Pick<GcPane, 'group'>, sig: ArchiveSignals | undefined): KeepReason | null {
  if (isBudgetLead(pane, sig)) return { code: 'lead', detail: 'a lead: never put to sleep at critical memory' }
  if (sig?.decisionPending) return { code: 'needs-you', detail: `${sig.decisionPending}: never put to sleep at critical memory` }
  if (sig?.needsYou) return { code: 'needs-you', detail: `${sig.needsYou} question${sig.needsYou === 1 ? '' : 's'} or approval${sig.needsYou === 1 ? '' : 's'} wait${sig.needsYou === 1 ? 's' : ''} on it: never put to sleep at critical memory` }
  return null
}

/** 669c C2 r2 (the agent's review; the agent's ruling): what a slot reclaim (a spawn or a queued wake waiting) never puts to
 *  sleep, at any idle age: a pane with a pending judge card or Needs-you item of its own, or a worker's open question or
 *  approval waiting on it. A hard keep under the `slot` rules; null when none applies. */
export function decisionHold(sig: ArchiveSignals | undefined): KeepReason | null {
  if (sig?.decisionPending) return { code: 'needs-you', detail: `${sig.decisionPending}: never put to sleep for a slot` }
  if (sig?.needsYou) return { code: 'needs-you', detail: `${sig.needsYou} question${sig.needsYou === 1 ? '' : 's'} or approval${sig.needsYou === 1 ? '' : 's'} wait${sig.needsYou === 1 ? 's' : ''} on it: never put to sleep for a slot` }
  return null
}

/** 711: what no stuck-pane rule takes: any lead, a pane with a card or a question waiting on it, and a pane whose cards
 *  could not be read. */
export function stalledHold(pane: Pick<GcPane, 'group'>, snap: ArchiveSnapshot & { gc: GcSnapshot }, sig?: ArchiveSignals): KeepReason | null {
  const s = sig ?? snap.signals.get((pane as GcPane).paneId)
  if (isBudgetLead(pane, s)) return { code: 'lead', detail: 'a lead: never put to sleep as stuck' }
  if (snap.cardsUnverified) return { code: 'needs-you', detail: `its cards and questions could not be read (${snap.cardsUnverified})` }
  return decisionHold(s)
}

/** 724: who the budget treats as a lead: the 211 Lead group (anyone filed there, helpers and the Secretary too), an
 *  explicit lead or coordinator role, and every lead by the restore rule (`TabStore.isRestoreLead`). */
export function isBudgetLead(pane: Pick<GcPane, 'group'>, sig: ArchiveSignals | undefined): boolean {
  const identity = sig?.identity ?? null
  // Restore's rule whole (`isRestoreLead`: a chief, routing membership, the user's role word): `isTierLead` drops side
  // roles, including one the pane held before a promotion.
  return sig?.fleetRole === 'chief' || isRestoreLeadRole(identity) || isLeadGroup(pane.group) || isTierLead(pane, sig)
    || routingLeadMembership({ group: pane.group, agentIdentity: identity, leftLeadAt: sig?.leftLeadAt }) !== null
    || (identity?.source === 'user' && !isSideRole(identity) && LEAD_ROLE.test(identity.role))
}

/** 724: lane states in which its owner and reviewer are still on it; its lead and integrator also after a pass. */
const OPEN_LANE: ReadonlySet<string> = new Set(['assigned', 'working', 'delivered', 'reviewing', 'failed', 'escalated'])

/** 724: an open lane naming the pane as owner, reviewer, integrator or lead, touched within `LANE_SLOT_HOLD_MS` (640: an
 *  older one is a lane nobody closes, and would hold its integrator for good). */
function openLaneOf(lanes: readonly GcLane[], paneId: string, now: number): GcLane | undefined {
  return lanes.find((l) => {
    if (l.emptyAuto && l.state === 'assigned') return false
    if (l.updatedAt !== undefined && now - l.updatedAt >= LANE_SLOT_HOLD_MS) return false
    const runs = l.leadPaneId === paneId || l.integratorPaneId === paneId
    if (OPEN_LANE.has(l.state)) return runs || l.ownerPaneId === paneId || l.reviewerPaneId === paneId
    return runs && (l.state === 'passed' || l.state === 'staged')
  })
}

/** 724b r3: the pane that spawned it, live or asleep (`spawnedByPaneId` for live panes, `creator` for any). */
const spawnerOf = (sig: ArchiveSignals | undefined): string | null => sig?.spawnedByPaneId ?? sig?.creator ?? null

/** 724b r3: its agent is up (any state but `gone`, awake) or waits for a slot (`queued`). */
function liveOrQueued(p: GcPane, sig: ArchiveSignals | undefined): boolean {
  if (p.archived || p.asleep) return false
  return sig?.queued === true || (!p.suspended && p.state !== 'gone')
}

/** 724b (founder, 30 Nov: "leads should stay awake as long as they're coordinating"): what a lead has in flight, in
 *  words; null when nothing. Its own monitor, loop or wakeup and a wait on a working agent are keeps of their own. */
function coordinating(pane: GcPane, snap: ArchiveSnapshot, sig: ArchiveSignals | undefined): string | null {
  // r3 (Codex review, required fix 2): a worker counts by its agent's state, never by being listed: a pane whose agent
  // exited to its shell stays listed while its PTY lives (`gone`), and an asleep one is not live.
  const workers = snap.gc.panes.filter((p) => p.paneId !== pane.paneId && spawnerOf(snap.signals.get(p.paneId)) === pane.paneId && liveOrQueued(p, snap.signals.get(p.paneId)))
  if (workers.length) return `${workers.length} of its workers live or queued`
  // r3 (required fix 1): a worker it delegated to, live, queued or asleep, while the hand-off is open (`handoffInFlight`).
  const handoff = handoffInFlight(snap.gc, pane, (t) => snap.signals.get(t.paneId)?.queued === true)
  if (handoff) return handoff.status === 'live' ? `${handoff.name} is live on an open hand-off it sent` : `${handoff.name} owes it an answer to a hand-off`
  const lane = openLaneOf(snap.gc.lanes ?? [], pane.paneId, snap.gc.now)
  if (lane) return `lane ${lane.id} is ${lane.state}`
  if (decisionHold(sig)) return 'a card or question of its own is open'
  return snap.cardsUnverified ? 'its cards and questions could not be read' : null
}

/** 724 (founder, 28 Nov: "we're also putting leads to sleep that shouldn't sleep and are active"): what the live-agent
 *  budget's own passes (`suspend`, `slot`) never take, whatever the queue: with nobody else eligible the queued agent
 *  waits. Waiting on others, being waited on, drafts and live work are keeps of their own. */
function budgetHolds(pane: GcPane, snap: ArchiveSnapshot, sig: ArchiveSignals | undefined, wakeYields: boolean): KeepReason[] {
  const keeps: KeepReason[] = []
  const now = snap.gc.now
  const lane = openLaneOf(snap.gc.lanes ?? [], pane.paneId, now)
  if (lane) keeps.push({ code: 'open-lane', detail: `on open lane ${lane.id} (${lane.state})` })
  const decision = decisionHold(sig)
  if (decision) keeps.push(decision)
  else if (snap.cardsUnverified) keeps.push({ code: 'needs-you', detail: `its cards and questions could not be read (${snap.cardsUnverified}): never put to sleep for a slot` })
  const wokeAgo = sig?.wokeAt ? now - sig.wokeAt : Number.POSITIVE_INFINITY
  // 645: at memory red the grace still yields to the machine.
  if (!pane.archived && !wakeYields && wokeAgo >= 0 && wokeAgo < BUDGET_WAKE_GRACE_MS) {
    keeps.push({ code: 'recent-wake', detail: `woken or restarted ${fmtAge(wokeAgo)} ago; the budget leaves it ${BUDGET_WAKE_GRACE_MS / 60_000} min` })
  }
  return keeps
}

/** One agent pane: every keep, or its keep-score and reasons. */
export function evaluateAgentForArchive(snap: ArchiveSnapshot, pane: GcPane, opts: ArchiveOptions, ctx = evaluationContext(snap)): ArchiveEvaluation {
  if (opts.rules === 'agent' && leadArchives(snap, pane, opts.callerSessionId, ctx.waits)) opts = { ...opts, rules: 'lead' }
  // 653 r2: at critical memory a lead or a carded pane is never put to sleep (`criticalHold`, a hard keep below). While the
  // cards cannot be read no pane can be shown card-free: nothing widens, every other pane is judged as under `suspend`.
  // 669c C2 r3 (the agent's review): under the budget's rules, cards that could not be read are no proof the pane holds none.
  const hold = opts.rules === 'memory' ? criticalHold(pane, snap.signals.get(pane.paneId))
    : stalledRules(opts.rules) ? stalledHold(pane, snap)
    : null
  const exempt = opts.rules === 'memory' && !hold && snap.cardsUnverified ? snap.cardsUnverified : null
  if (exempt) opts = { ...opts, rules: 'suspend', wakeYields: true }
  const now = snap.gc.now
  const sig = snap.signals.get(pane.paneId)
  // 653: under `memory` the screen yields, so agent-gc judges the pane as if off screen: it then asks what it asks only
  // when nothing cheaper excluded a pane (its own uncommitted edits, resumability), and those hold as everywhere.
  const screenAside = opts.rules === 'memory' && pane.visible
  const gcEval = evaluatePane(snap.gc, { ...pane, suspended: false, ...(screenAside ? { visible: false } : {}), ...(stalledRules(opts.rules) ? { state: 'idle' as const } : {}) }, { action: 'suspend', olderThanMs: opts.olderThanMs, callerSessionId: opts.callerSessionId }, ctx.waits)
  const keeps: KeepReason[] = []
  if (hold) keeps.push(hold)
  if (screenAside) keeps.push({ code: 'visible', detail: 'on screen right now' })
  for (const e of gcEval.exclusions) {
    const code = GC_TO_KEEP[e.code]
    if (code) keeps.push({ code, detail: e.detail })
  }
  keeps.push(...commonKeeps(sig, now, humanInputAt(pane.lastHumanInputAt, sig)))
  if (!sig?.monitor) {
    keeps.push({ code: 'monitor-or-loop', detail: sig?.monitorUnchecked ? `monitor/loop not checked: ${sig.monitorUnchecked}` : 'monitor/loop evidence not gathered; cannot prove none' })
  } else if (sig.monitor.active) {
    keeps.push({ code: 'monitor-or-loop', detail: sig.monitor.evidence.join('; ') || 'monitor or loop evidence' })
  }
  if (sig?.shellTasks?.length) {
    keeps.push({ code: 'shell-busy', detail: `shell running ${sig.shellTasks.slice(0, 2).map((t) => t.command).join(', ')}` })
  }
  if (sig?.pendingMessages) {
    keeps.push({ code: 'pending-messages', detail: `${sig.pendingMessages} message${sig.pendingMessages === 1 ? '' : 's'} not yet delivered to it; suspending would lose ${sig.pendingMessages === 1 ? 'it' : 'them'}` })
  }
  const waiters = ctx.waitedOn.get(pane.paneId)
  if (waiters?.length) keeps.push({ code: 'waited-on', detail: `${waiters.slice(0, 3).join(', ')}${waiters.length > 3 ? ` +${waiters.length - 3}` : ''} waiting on it` })
  // 645: a pane a message or the human just woke is not put back to sleep by an automatic pass for WAKE_GRACE_MS.
  const wokeAgo = sig?.wokeAt ? now - sig.wokeAt : Number.POSITIVE_INFINITY
  if (!pane.archived && wokeAgo >= 0 && wokeAgo < WAKE_GRACE_MS && wakeGraceHolds(opts)) {
    keeps.push({ code: 'recent-wake', detail: `woken ${fmtAge(wokeAgo)} ago; no automatic sleep within ${WAKE_GRACE_MS / 60_000} min of a wake` })
  }
  const had = keeps.slice()
  // 516: the work it was typed into is over (every lane it worked on is done, or 516 B its last turn ended DELIVERED)
  // and nothing is owed by it or to it: "you typed here" no longer holds it. A draft (`human-input`) still does.
  // 711: finished work never lifts it for a stuck pane: nobody asked for this pane, so 2 h of typing holds.
  if (!stalledRules(opts.rules) && (sig?.lanesDone || sig?.delivered) && !keeps.some((k) => OPEN_WORK.has(k.code))) {
    const i = keeps.findIndex((k) => k.code === 'recent-human-input')
    if (i >= 0) keeps.splice(i, 1)
  }

  // 724: a lead is never slept to make room; the budget's other holds. Not for 653's unreadable-cards exemption.
  const budget = !exempt && (opts.rules === 'slot' || opts.rules === 'suspend')
  // (`memory` keeps its leads through `criticalHold` above.)
  if (opts.rules !== 'memory' && (budget || opts.makingRoom || opts.keepLeads) && isBudgetLead(pane, sig)) keeps.push({ code: 'lead', detail: 'a lead: never put to sleep to make room' })
  // 724b: the idle timer and every other automatic pass judge under `policy`: a coordinating lead stays awake there.
  const busyLead = (opts.rules ?? 'policy') === 'policy' && !pane.archived && isBudgetLead(pane, sig) ? coordinating(pane, snap, sig) : null
  if (busyLead) keeps.push({ code: 'lead', detail: `a lead that is coordinating (${busyLead})` })
  // The worker holds too, on the budget's rules and on both passes of a human's ask.
  if (!exempt && opts.rules !== 'memory' && (budget || opts.makingRoom)) keeps.push(...budgetHolds(pane, snap, sig, !!opts.wakeYields))
  if (opts.rules === 'slot' && now - humanInputAt(pane.lastHumanInputAt, sig) >= SLOT_WAIT_HUMAN_INPUT_MS) {
    const i = keeps.findIndex((k) => k.code === 'recent-human-input')
    if (i >= 0) keeps.splice(i, 1)
  }
  // 653: at critical memory the human's keys hold a pane 2 min (a pane typed in since stays: `recent-human-input`).
  if (opts.rules === 'memory' && now - humanInputAt(pane.lastHumanInputAt, sig) >= MEMORY_CRITICAL_HUMAN_INPUT_MS) {
    const i = keeps.findIndex((k) => k.code === 'recent-human-input')
    if (i >= 0) keeps.splice(i, 1)
  }

  let effective = dedupe(applyRules(keeps, opts.rules ?? 'policy', opts.makingRoom))
  if (opts.rules === 'demand') effective = demandDirt(snap, pane, keeps, effective, gcEval.exclusions.length > 0)
  if (stalledRules(opts.rules)) effective = stalledDirt(snap, pane, effective, gcEval.exclusions)
  const blank = blankArchive(snap, pane, opts)
  if (blank) effective = effective.filter((k) => !BLANK_YIELDS.has(k.code))
  const idleMs = Math.max(0, now - idleSince(pane))
  // agent-gc asks the disk about resumability only when nothing cheaper
  // excluded the pane. When overrides removed every keep it never asked.
  if (!blank && opts.rules !== 'failed-start' && !effective.length && gcEval.exclusions.length && !resumableOrNothingToLose(snap.gc, pane)) {
    effective.push({ code: 'not-resumable', detail: 'no resumable conversation; archiving would lose it' })
  }
  const base = {
    paneId: pane.paneId, sessionId: pane.sessionId, tabId: pane.tabId, title: pane.title, projectId: pane.projectId, group: pane.group,
    kind: pane.kind as ArchivablePaneKind, state: pane.state, idleMs,
  }
  if (effective.length) return { ...base, keeps: effective, reasons: [], category: null, ...(exempt ? { criticalExempt: exempt } : {}) }
  const { score, reasons } = scorePane(ctx.score, { ...pane, idleMs }, sig, gcEval.category ?? gcCategory(snap.gc, pane))
  const yielded = [...new Set(had.map((k) => k.code))]
  return { ...base, keeps: [], reasons, keepScore: score, category: gcEval.category, ...(yielded.length ? { yielded } : {}), ...(exempt ? { criticalExempt: exempt } : {}) }
}

/** 711: agent-gc asks about uncommitted work only when nothing cheaper excluded the pane, so a keep these rules set aside
 *  (a delegation's wait) silently skipped the question. Ask it here whenever it was skipped. */
function stalledDirt(snap: ArchiveSnapshot, pane: GcPane, effective: KeepReason[], excluded: ReadonlyArray<{ code: ExclusionCode }>): KeepReason[] {
  if (!excluded.length || excluded.some((e) => e.code === 'unstaged-work') || lanesReleaseDirt(snap.gc, pane.paneId) || !snap.gc.hasUnstagedWork?.(pane)) return effective
  return [...effective, { code: 'unstaged-work', detail: snap.gc.unstagedWorkDetail?.(pane) ?? 'uncommitted changes in its working tree' }]
}

/**
 * Uncommitted work under a human's demand: yielded when the tree is SHARED (the
 * dirt is not evidence against this pane), held when the pane is alone on it.
 * agent-gc asks about dirt only when nothing cheaper excluded the pane, so when
 * demand overrode those cheaper keeps (a debt, recent input) the question was
 * never put — it is put here, exactly like `not-resumable` below.
 */
function demandDirt(snap: ArchiveSnapshot, pane: GcPane, keeps: KeepReason[], effective: KeepReason[], gcExcluded: boolean): KeepReason[] {
  const shared = (snap.gc.unstagedWorkSharers?.(pane) ?? 1) > 1
  if (shared) return effective.filter((k) => k.code !== 'unstaged-work')
  if (effective.some((k) => k.code === 'unstaged-work')) return effective
  const owned = keeps.find((k) => k.code === 'unstaged-work')
  if (owned) return [...effective, owned]
  if (!effective.length && gcExcluded && !lanesReleaseDirt(snap.gc, pane.paneId) && snap.gc.hasUnstagedWork?.(pane)) {
    return [{ code: 'unstaged-work', detail: snap.gc.unstagedWorkDetail?.(pane) ?? 'uncommitted changes in its working tree' }]
  }
  return effective
}

function gcCategory(snap: GcSnapshot, pane: GcPane): ArchiveEvaluation['category'] {
  return evaluatePane(snap, { ...pane, suspended: false, visible: false, pinned: false, state: 'idle', lastHumanInputAt: 0 }, { action: 'suspend', olderThanMs: 0 }).category
}

/** One shell pane. Only idle shells are eligible; ssh is always kept. */
export function evaluateShellForArchive(snap: ArchiveSnapshot, shell: ArchiveShellPane, opts: ArchiveOptions, ctx = evaluationContext(snap)): ArchiveEvaluation {
  const now = snap.gc.now
  const sig = snap.signals.get(shell.paneId)
  const keeps: KeepReason[] = []
  const idleMs = Math.max(0, now - Math.max(shell.lastOutputAt, shell.lastHumanInputAt))
  if (shell.kind === 'ssh') keeps.push({ code: 'ssh-session', detail: 'remote session state would be lost' })
  if (opts.callerSessionId && shell.sessionId === opts.callerSessionId) keeps.push({ code: 'caller', detail: 'the pane asking' })
  if (shell.visible) keeps.push({ code: 'visible', detail: 'on screen right now' })
  keeps.push(...commonKeeps(sig, now, humanInputAt(shell.lastHumanInputAt, sig)))
  if (shell.children === 'unreadable') keeps.push({ code: 'shell-busy', detail: 'process tree unreadable; cannot prove the shell is idle' })
  else if (shell.children.length) keeps.push({ code: 'shell-busy', detail: `running ${shell.children.map((c) => c.command).slice(0, 2).join(', ')}` })
  if (idleMs < opts.olderThanMs) keeps.push({ code: 'recent-activity', detail: `idle ${fmtAge(idleMs)}, under ${fmtAge(opts.olderThanMs)}` })
  const effective = dedupe(applyRules(keeps, opts.rules ?? 'policy'))
  const base = {
    paneId: shell.paneId, sessionId: shell.sessionId, tabId: shell.tabId, title: shell.title, projectId: shell.projectId, group: shell.group,
    kind: 'shell' as const, state: 'shell' as const, idleMs,
  }
  if (effective.length) return { ...base, keeps: effective, reasons: [], category: null }
  const { score, reasons } = scorePane(ctx.score, { ...shell, idleMs }, sig, 'no-run')
  return { ...base, keeps: [], reasons: ['idle shell, no running process', ...reasons], keepScore: score, category: 'no-run' }
}

function dedupe(keeps: KeepReason[]): KeepReason[] {
  const seen = new Set<string>()
  return keeps.filter((k) => {
    const id = `${k.code} ${k.detail}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

// ── Plans ──────────────────────────────────────────────────────────────────

export interface ArchivePlanInput {
  tier: 1 | 2
  olderThanMs: number
  /** Max panes to archive; the pass cap applies on top unless `uncapped`. */
  limit?: number
  /** A human-reviewed preview: no per-pass cap. */
  uncapped?: boolean
  callerSessionId?: string | null
  projectId?: string
  /** The host governor says RAM is amber/red: see ArchiveOptions.memoryPressure. */
  memoryPressure?: boolean
  /** 724: see ArchiveOptions.keepLeads. */
  keepLeads?: boolean
}

export interface ArchivePlan {
  tier: 1 | 2
  olderThanMs: number
  /** Ordered: lowest keep-score first, longest idle breaking ties. */
  candidates: ArchiveEvaluation[]
  /** Candidates beyond the limit: eligible, but this pass stops short. */
  deferred: ArchiveEvaluation[]
  keeping: ArchiveEvaluation[]
  archivedRecently: ArchivedPaneItem[]
  summary: string
}

export function planArchive(snap: ArchiveSnapshot, input: ArchivePlanInput): ArchivePlan {
  const ctx = evaluationContext(snap)
  const opts: ArchiveOptions = { olderThanMs: input.olderThanMs, callerSessionId: input.callerSessionId, rules: 'policy', memoryPressure: input.memoryPressure, keepLeads: input.keepLeads }
  const inScope = (projectId: string | null) => !input.projectId || projectId === input.projectId
  const eligible: ArchiveEvaluation[] = []
  const keeping: ArchiveEvaluation[] = []
  const leadIds = new Set(snap.gc.panes.filter((p) => isBudgetLead(p, snap.signals.get(p.paneId))).map((p) => p.paneId))
  for (const pane of snap.gc.panes) {
    // 437 r2: an asleep pane holds no terminal; archiving it frees nothing (only the human archives it).
    if (pane.archived || pane.asleep || !inScope(pane.projectId)) continue
    const e = evaluateAgentForArchive(snap, pane, opts, ctx)
    ;(e.keeps.length ? keeping : eligible).push(e)
  }
  for (const shell of snap.shells) {
    if (!inScope(shell.projectId)) continue
    const e = evaluateShellForArchive(snap, shell, opts, ctx)
    ;(e.keeps.length ? keeping : eligible).push(e)
  }
  // 724b: every eligible non-lead before any lead, BEFORE the limit cuts: idle age lowers the score by up to 36 and a
  // lead adds only 25, so a lead idle for days went first. A lead goes only when nothing else is left.
  eligible.sort((a, b) => (Number(leadIds.has(a.paneId)) - Number(leadIds.has(b.paneId))) || (a.keepScore! - b.keepScore!) || (b.idleMs - a.idleMs))
  const limit = input.uncapped ? input.limit ?? Number.POSITIVE_INFINITY : Math.min(input.limit ?? ARCHIVE_MAX_PER_PASS, ARCHIVE_MAX_PER_PASS)
  const candidates = limit === Number.POSITIVE_INFINITY ? eligible : eligible.slice(0, Math.max(0, limit))
  const deferred = eligible.slice(candidates.length)
  const archivedRecently = snap.archived
    .filter((a) => inScope(a.projectId))
    .sort((a, b) => b.archivedAt - a.archivedAt)
    .slice(0, 50)
  const summary = candidates.length
    ? `Will archive ${candidates.length} pane${candidates.length === 1 ? '' : 's'} idle over ${fmtAge(input.olderThanMs)}${deferred.length ? ` (${deferred.length} more next pass)` : ''}; keeping ${keeping.length}`
    : `Nothing to archive (idle floor ${fmtAge(input.olderThanMs)}); keeping ${keeping.length}`
  return { tier: input.tier, olderThanMs: input.olderThanMs, candidates, deferred, keeping, archivedRecently, summary }
}

/** Which tier a pass runs at, its idle floor and how many to archive. */
export function chooseTier(pty: PtyUsageView, idleSettingMs: number): { tier: 1 | 2; olderThanMs: number; limit: number } {
  if (pty.level === 'ok') return { tier: 1, olderThanMs: idleSettingMs, limit: ARCHIVE_MAX_PER_PASS }
  return {
    tier: 2,
    olderThanMs: Math.min(idleSettingMs, PRESSURE_IDLE_FLOOR_MS),
    limit: Math.max(1, Math.min(ARCHIVE_MAX_PER_PASS, ptysToRelease(pty.used, pty.max))),
  }
}

/** After a pass: tier 3 when usage is still at the cap. */
export function tierAfter(pty: PtyUsageView): ArchiveTier | null {
  return pty.level === 'full' ? 3 : null
}

/** "What is holding terminals", grouped by the first keep of each kept pane —
 *  the explanation tier 3 attaches to a refused spawn. */
export function holdingSummary(plan: Pick<ArchivePlan, 'keeping' | 'deferred'>, max = 6): string {
  const counts = new Map<string, number>()
  for (const k of plan.keeping) {
    const label = HOLD_LABEL[k.keeps[0]?.code ?? 'recent-activity']
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  if (plan.deferred.length) counts.set('eligible, next pass', plan.deferred.length)
  const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([l, n]) => `${n} ${l}`)
  return parts.length ? `Holding terminals: ${parts.join(', ')}` : ''
}

const HOLD_LABEL: Record<KeepCode, string> = {
  visible: 'on screen', 'focused-tab': 'on screen', 'last-used-in-project': 'last used in their project', caller: 'on screen',
  pinned: 'pinned or keep-alive', 'keep-alive': 'pinned or keep-alive', 'perma-agent': 'permanent agents', 'human-input': 'with your input', 'recent-human-input': 'with your input',
  'live-state': 'working or asking', 'monitor-or-loop': 'monitors or loops', coordinator: 'coordinating or awaited',
  'waiting-on-others': 'coordinating or awaited', 'needs-attention': 'needing attention', 'waited-on': 'coordinating or awaited',
  'unanswered-handoff': 'with open work', 'pending-messages': 'with messages waiting', 'graph-node-open': 'with open work', 'open-obligation': 'with open work',
  'open-lane': 'with open work', 'unstaged-work': 'with uncommitted work',
  'obligations-unavailable': 'unverifiable (ledger unreadable)', 'interactions-unavailable': 'unverifiable (ledger unreadable)',
  'lanes-unavailable': 'unverifiable (ledger unreadable)',
  'not-resumable': 'not resumable', 'shell-busy': 'shells running processes', 'ssh-session': 'ssh sessions', 'recent-activity': 'recently active',
  lead: 'leads', 'live-workers': 'with live workers', 'needs-you': 'with open work',
  'lane-party': 'with open work', 'recent-wake': 'just woken', 'visibility-unverified': 'unverifiable (pins or cards unreadable)',
}

// ── 319 · The Archived tier ────────────────────────────────────────────────

export interface ArchiveTierPlan {
  /** Asleep past the window with no keep: these move to the Archived tier. */
  promote: ArchiveEvaluation[]
  /** Asleep past the window but kept, with every reason. */
  keeping: ArchiveEvaluation[]
  /** 335 r2: ALREADY in the tier, but positive evidence now keeps it (it became the main lead, its workers went live, work
   *  waits on it): the stamp is cleared. The pane stays asleep; nothing wakes. */
  release: ArchiveEvaluation[]
}

/** 335 r2 (verifier F2): the keeps that take a pane back OUT of the tier: positive evidence of a role or of open work.
 *  Unverifiable evidence (an unreadable ledger, ungathered monitor evidence, not resumable) leaves a stamp alone, so a
 *  ledger hiccup never flips a pane in and out. */
export const TIER_RELEASE: ReadonlySet<KeepCode> = new Set<KeepCode>([
  'lead', 'live-workers', 'needs-you', 'unanswered-handoff', 'waiting-on-others', 'needs-attention', 'waited-on', 'coordinator',
  'graph-node-open', 'open-obligation', 'open-lane', 'pending-messages', 'keep-alive', 'perma-agent', 'recent-human-input',
  // 645: a lane's reviewer or integrator comes back out while its lane is open; r2: so does a pane pinned on Home.
  'lane-party', 'pinned',
])

/** 645: what keeps a pane OUT of the Archived tier because of what it IS or what waits on it, not what it is doing:
 *  every lead (not only the main one), a permanent agent of any lifecycle, the reviewer or integrator of an open lane,
 *  and a pane whose judge card or Needs-you item waits on the founder. Such a pane may sleep (no process, messages
 *  kept) but is never hidden. A lead or permanent agent the human archived by hand (`byHand`) may still be tiered:
 *  his own act outranks its role. Pure; the archive log lists what a tiered pane passed (`tierChecksPassed`). */
export function tierProtection(snap: ArchiveSnapshot, pane: GcPane, sig: ArchiveSignals | undefined, byHand: ReadonlySet<string> = new Set()): KeepReason[] {
  const out: KeepReason[] = []
  const hand = byHand.has(pane.paneId)
  if (!hand && isTierLead(pane, sig)) out.push({ code: 'lead', detail: 'a lead: leads sleep but are never hidden' })
  if (!hand && sig?.perma) out.push({ code: 'perma-agent', detail: `${sig.perma.displayName} is a permanent agent (.hormesis/agents/${sig.perma.id}.json): never hidden` })
  const parties = (snap.gc.lanes ?? []).flatMap((l) => [
    ...(l.reviewerPaneId === pane.paneId || l.additionalReviewerPaneId === pane.paneId ? [`reviewer of lane ${l.id} (${l.state})`] : []),
    ...(l.integratorPaneId === pane.paneId ? [`integrator of lane ${l.id} (${l.state})`] : []),
  ])
  // An unreadable lane store is not here: the policy's own `lanes-unavailable` keep holds every candidate, and it is not
  // in TIER_RELEASE, so a ledger hiccup never flips a tiered pane out and back in (335 r2 F2).
  if (parties.length) out.push({ code: 'lane-party', detail: `${parties.slice(0, 2).join(', ')}${parties.length > 2 ? ` +${parties.length - 2}` : ''}: never hidden while the lane is open` })
  if (sig?.decisionPending) out.push({ code: 'needs-you', detail: sig.decisionPending })
  // r2 (review): the human's own pin outranks his older archive by hand; unpinning is one click.
  if (sig?.mapPinned) out.push({ code: 'pinned', detail: 'pinned on Home ("Keep visible"): never hidden' })
  return out
}

/** 645: the protections a pane the tier takes was checked against, in words, for the archive log. */
export function tierChecksPassed(): string[] {
  return ['not a lead (or archived by hand)', 'not a permanent agent (or archived by hand)', 'on no open lane as reviewer or integrator', 'no judge card or Needs-you item waiting', 'not pinned on Home', 'no live workers, nothing waiting on it']
}

/** 335: a lead for the Archived tier, and never a side role (a Codex pair, Codex reviewer or inspector sits beside its
 *  lead, `isSideRole`).
 *  674 (PM ruling 1): the one lead rule (`shared/lead-membership.ts`), a fleet chief, or a pane the human filed under any
 *  never-retire lead group (Lead, Leads, Orchestrator, @leadership). A lead group or a lead-like automatic label alone no
 *  longer protects: BirdBite's 20 consultants, planners, second opinions and posters filed under Lead by its lead were
 *  never hidden, so its Home drew 31 lead cards. They sleep and tier like any agent; real leads are still never hidden. */
export function isTierLead(pane: Pick<GcPane, 'group'>, sig: ArchiveSignals | undefined): boolean {
  const identity = sig?.identity ?? (sig?.role ? { role: sig.role } : null)
  if (isSideRole(identity)) return false
  if (sig?.fleetRole === 'chief') return true
  if (leadMembership({ group: pane.group, agentIdentity: identity, spawnedBy: sig?.creator })) return true
  return !!pane.group && TIER_LEAD_GROUPS.has(pane.group.trim().toLowerCase()) && !sig?.creator
}

/** 335 r2 (verifier F1): when a lead was last really used: its genuine work clock (`workedAt`) or the human's tab
 *  interaction. Never a GcPane clock: an archived pane's `lastAgentOutputAt` IS its archive stamp (agent-gc-host), and a
 *  restored pane's output is the restore repaint (319), so sleeping more recently never makes a lead "more active". */
const leadActiveAt = (sig: ArchiveSignals | undefined): number => Math.max(sig?.workedAt ?? 0, sig?.lastInteractionAt ?? 0)

/** 335: each project's MAIN lead: of its leads (live or asleep), the most recently active. Ties go to the earlier pane in
 *  the snapshot, so the pick is stable. A pane with no project has no main lead. */
export function mainLeads(snap: ArchiveSnapshot, byHand: ReadonlySet<string> = new Set()): Map<string, string> {
  const best = new Map<string, { paneId: string; at: number }>()
  for (const p of snap.gc.panes) {
    // 335 r6 (R5-F4): a lead the human archived by hand is never the main lead (it stays archived); the next most active is.
    if (!p.projectId || byHand.has(p.paneId)) continue
    const sig = snap.signals.get(p.paneId)
    if (!isTierLead(p, sig)) continue
    const at = leadActiveAt(sig), cur = best.get(p.projectId)
    if (!cur || at > cur.at) best.set(p.projectId, { paneId: p.paneId, at })
  }
  return new Map([...best].map(([projectId, b]) => [projectId, b.paneId]))
}

/**
 * 319 (founder pick 4 Oct, option B): which ASLEEP agents move to the Archived tier — off the map's drawer list and out
 * of the sidebar's main list, into their project's Archived section. Not a second policy: each candidate goes through
 * `evaluateAgentForArchive` under the `policy` rules (nothing overridden) with the tier window as its idle floor, so every
 * hard keep the sleep pass honours holds here too — open work, a ledger it cannot read, a pending wake-up, a keep-alive or
 * perma agent, "you typed here in the last 2 h", on screen, last used in its project, not resumable. Retired panes are not
 * candidates (the host leaves them to their group's Retired row). Pure: the host passes the snapshot, the clock and the
 * panes to consider.
 *
 * 335 (founder, 5 Oct: "unused leads archived"): a lead is tiered like any agent. Two keeps hold here only, for every
 * candidate: agents it spawned that are still live (`live-workers`), and a worker's question or approval waiting on it
 * (`needs-you`). Open delegations, lanes and obligations are already the policy's keeps. The one lead that always stays
 * is its project's MAIN lead, the most recently active (`mainLeads`): 319's blanket lead keep is gone.
 *
 * 335 r2: panes ALREADY tiered (`input.tiered`) are judged too, every pass: one that a release keep now holds
 * (`TIER_RELEASE`: it became the main lead, its workers are live, work waits on it) is listed in `release`.
 */
export function planArchiveTier(snap: ArchiveSnapshot, input: { olderThanMs: number; paneIds: ReadonlySet<string>; tiered?: ReadonlySet<string>; byHand?: ReadonlySet<string> }): ArchiveTierPlan {
  const ctx = evaluationContext(snap)
  const main = new Set(mainLeads(snap, input.byHand).values())
  const promote: ArchiveEvaluation[] = [], keeping: ArchiveEvaluation[] = [], release: ArchiveEvaluation[] = []
  for (const pane of snap.gc.panes) {
    const tiered = !!input.tiered?.has(pane.paneId)
    if (!pane.archived || !(tiered || input.paneIds.has(pane.paneId))) continue
    // As the sleep pass judges a live pane: the archive stamp stands in for its last activity (`idleSince`).
    const e = evaluateAgentForArchive(snap, { ...pane, archived: false, suspended: false }, { olderThanMs: input.olderThanMs, rules: 'policy' }, ctx)
    const sig = snap.signals.get(pane.paneId)
    const extra: KeepReason[] = []
    if (sig?.liveWorkers?.length) extra.push({ code: 'live-workers', detail: `${sig.liveWorkers.slice(0, 3).join(', ')}${sig.liveWorkers.length > 3 ? ` +${sig.liveWorkers.length - 3}` : ''} still live` })
    if (sig?.needsYou) extra.push({ code: 'needs-you', detail: `${sig.needsYou} question${sig.needsYou === 1 ? '' : 's'} or approval${sig.needsYou === 1 ? '' : 's'} waiting on it` })
    if (main.has(pane.paneId)) extra.push({ code: 'lead', detail: "Kept: this project's most recently active lead" })
    // 645: every lead, permanent agent, open lane's reviewer or integrator and pane with a card waiting stays out too.
    for (const k of tierProtection(snap, pane, sig, input.byHand)) if (!extra.some((x) => x.code === k.code) && !e.keeps.some((x) => x.code === k.code)) extra.push(k)
    // r2 (review): unreadable evidence of what keeps it visible hides nothing new; it never releases (not in TIER_RELEASE).
    if (!tiered && snap.visibilityUnverified) extra.push({ code: 'visibility-unverified', detail: snap.visibilityUnverified })
    const keeps: KeepReason[] = [...e.keeps, ...extra]
    if (tiered) { const held = keeps.filter(k => TIER_RELEASE.has(k.code)); if (held.length) release.push({ ...e, keeps: held }); continue }
    ;(keeps.length ? keeping : promote).push(keeps.length ? { ...e, keeps } : e)
  }
  return { promote, keeping, release }
}
