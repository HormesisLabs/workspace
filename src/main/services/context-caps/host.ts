/**
 * Context caps host (tmp/next165/context-caps, reworked in 191): live context
 * per agent against a share of the window its harness REPORTS; over it, the
 * agent is compacted in place at its next boundary (idle, no open work) and
 * rotated only when compaction could not help AND the human allows rotation
 * (Settings → Rotate live, or their OK on the per-account card). Never
 * mid-work (founder, 07:50); never while waiting on a peer (191).
 *
 * Everything that touches Electron, the PTY manager, the tab store, lanes,
 * the ledger and the judge goes through `ContextCapsDeps`; `liveDeps()` wires
 * the real ones, tests pass fakes. The pure rules live in ./model.
 */
import { type AgentContextMetrics, type AgentRole, type CapArm, type ContextCaps, type ContextCapsSnapshot, type ContextWindowSource, type RotationProposal } from '../../../shared/context-caps'
import { capHandoffNote, compactCommand, evaluateCaps, fmt, handoffCompactCommand, handoffRequest, nextArm, proposeRotation, roleOf, successorBrief, type AgentSituation } from './model'
import { atLeast, capacityLevel, WALL_CARD_DEFAULT_MS, WALL_CARD_NOW_MS, type CapacityLevel, type CapacityLevelVerdict } from '../../../shared/capacity-levels'
import { moveFixWords, moveTargetFor, planFleetHolds, type AccountBlocker, type FleetHold, type FleetPlan, type MoveTarget } from './fleet-hold'

export interface PaneFacts {
  paneId: string
  sessionId: string | null
  tabId: string
  /** Display name ("Norah Z. — Accounts"). */
  name: string
  /** Identity role label ("Accounts", "Reviewer", "Lead"); null before identities. */
  roleLabel: string | null
  group: string | null
  lead: boolean
  projectId: string | null
  projectPath: string | null
  cwd: string
  conversationId: string | null
  account: string | null
  /** Live pane state (working / idle / …); 'gone' without a PTY. */
  state: string
  lastAgentOutputAt: number
  /** Founder's own pane (no spawning agent) or a perma-agent binding. */
  protectedPane: boolean
}

export interface LaneFacts { id: string; state: string; role: 'owner' | 'reviewer' | 'integrator'; pointer: string | null }

export interface ConversationFacts { lastAt: number; lastInput: number; lastFresh: number; hourInput: number; hourFresh: number; hourOut: number; hourMessages: number }

export interface AccountFacts {
  id: string
  label: string
  tokensLeft: number | null
  /** Burn at the 60-minute rate (capacity model), weighted tokens per hour. */
  tokensPerHour: number | null
  hoursToReset: number | null
  /** When the account hits 100 % at the current burn (capacity model); null = not before the reset. */
  wallAt: number | null
  weekLeftPercent: number | null
  /** Burn as % of the week per hour (levels fall back to percent when the token budget is unknown). */
  pctPerHour?: number | null
  /** 450: when the week resets (ms), from the reading; a wall belongs to this reset window. */
  resetsAt?: number | null
  /** 525 r1: weighted tokens of a full week (capacity model budget), to size one account's points against another's. */
  budgetTokens?: number | null
  /** 525 r1: the plan as the account file names it; two known, different plans are not compared in percent. */
  plan?: string | null
  /** 594: when the provider observed `weekLeftPercent`; null when it is not a fresh reading (none, stale, or a reset
   *  inferred since). The fleet hold counts a gauge without a measured burn only on a fresh one. */
  readingAt?: number | null
  /** 594: intervals the budget model has (it needs BUDGET_THRESHOLDS.minIntervals), for the refusal's words. */
  budgetIntervals?: number | null
}

/** 525 r1 R3: a lane admitted on an account the fleet covers holds its share of the cover's room this long: until its own
 *  burn shows in the 60-minute rate the next tick measures. */
export const LANE_RESERVE_MS = 60 * 60_000

/** 450: one reset window of an account's wall: who the human was already asked about, the one quiet line, a used-up week. */
export interface WallWindow {
  key: string
  /** The reset that ends it (ms, to the hour); null = unknown, and the window is the UTC day. */
  resetAt: number | null
  /** What a card already put to the human in this window: `pane:<id>` / `lane:<id>` still on the account. */
  seen: string[]
  /** 536: one question for the whole account/reset window, including after withdrawal. */
  asked?: boolean
  /** The one quiet line for a wall with nothing on it to decide. */
  quietAt: number | null
  /** A reading said 0 % left: a failed read after it is not a recovery (the wall holds until `resetAt`). */
  usedUp: boolean
  /** How many of those keys were on the account at the last wall tick; 0 = nothing to decide. */
  choices: number
}

/** 450: the one quiet line (class `capacity`, not red: the digest) for a wall with nothing on it to decide. */
export function quietWallLine(a: AccountFacts, v: CapacityLevelVerdict): string {
  return `${a.label} at its wall: ${v.why}${a.hoursToReset !== null ? `, resets in ${a.hoursToReset.toFixed(1)} h` : ''} · nothing runs on it, nothing to decide`
}

/** 450: the reset window a reading is in: the weekly reset to the hour (two readings of one reset differ by milliseconds), else the UTC day. */
export function wallWindowOf(a: AccountFacts, now: number): { key: string; resetAt: number | null } {
  const at = a.resetsAt ?? (a.hoursToReset !== null ? now + a.hoursToReset * 3600_000 : null)
  if (at === null) return { key: `day:${Math.floor(now / 86_400_000)}`, resetAt: null }
  const resetAt = Math.round(at / 3600_000) * 3600_000
  return { key: `reset:${resetAt}`, resetAt }
}

export type WallPick = 'finish' | 'pause'
export interface WallCardInput {
  account: AccountFacts
  level: CapacityLevelVerdict
  /** Agents on the account with an open lane (they keep running under "let finish"). */
  running: Array<{ paneId: string; name: string; lanes: string[] }>
  /** Agents on the account with no open lane (their new turns are already paused at `wall`). */
  idle: Array<{ paneId: string; name: string }>
  /** `now` under 30 min to the wall; otherwise the next sitting. */
  attention: 'now' | 'next-sitting'
}

export interface LevelNotice {
  account: AccountFacts
  level: CapacityLevelVerdict
  previous: CapacityLevel
  /** What the harness did / does at this level, for the ticker line. */
  actions: string[]
}

export interface RotationRequest {
  pane: PaneFacts
  proposal: RotationProposal
  /** What stops with the old pane (its process-bound jobs, pane-bound bindings), for the record. */
  dies: string[]
  handoff: string | null
  handoffPath: string | null
  transcriptPath: string | null
  brief: (recordPath: string) => string
  /** 236: the A/B arm of the cap episode that ended in this rotation (null: it never compacted). For the record. */
  arm: CapArm | null
}

/** The per-account card at watch+ when Rotate live is off: rotation is proposed to the human, never done for them (191). */
export interface RotationCardInput {
  account: AccountFacts
  level: CapacityLevel
  agents: Array<{ paneId: string; name: string; contextPerTurn: number | null; why: string; compactions: number; dies: string[] }>
}
export type RotationPick = 'rotate' | 'leave'

/** Read-only facts scoped to one evaluation, never shared with another tick or an IPC read. */
export type ContextCapsFacts = Pick<ContextCapsDeps, 'account' | 'accounts' | 'lanes'> & { invalidate?(): void }

/** Invalidate on success AND rejection. Revalidation is lazy, at the next read in the resumed segment. */
async function withFreshFacts<T>(facts: ContextCapsFacts, work: Promise<T>): Promise<T> {
  try { return await work } finally { facts.invalidate?.() }
}

export interface ContextCapsDeps {
  /** Live wiring batches expensive account and lane reads for this evaluation only. */
  readFacts?(): ContextCapsFacts
  now(): number
  caps(): ContextCaps
  setCaps(next: ContextCaps): void
  /** Per-conversation usage from the resource ledger (last 24 h). */
  usage(): Promise<Map<string, ConversationFacts>>
  panes(): PaneFacts[]
  /** The context window the pane's harness REPORTED for its session; null = not reported (no context threshold). */
  contextWindow(pane: PaneFacts): { size: number; source: ContextWindowSource } | null
  /** Open work per pane from the agent-gc wait graph; null = the evidence could not be read (fail closed). */
  openWork(paneIds: string[]): Promise<Map<string, Array<{ code: string; detail: string }>> | null>
  /** Type the compaction command into the pane. Never delivered through a hook as text: a parked command is withdrawn. */
  compact(pane: PaneFacts, command: string): Promise<'typed' | 'withdrawn' | 'failed'>
  /** 236: type the hand-off request the same draft-safe way as `compact` (only at the prompt; withdrawn wherever it would park). */
  ask(pane: PaneFacts, text: string): Promise<'typed' | 'withdrawn' | 'failed'>
  /** The pane's hand-off note path (tmp/handoff/<person>.md): the same path the rotation reads and its brief names. */
  handoffPath(pane: PaneFacts): string
  /** The note on disk, or null: its mtime says whether the agent wrote it after being asked. */
  noteStat(pane: PaneFacts): { path: string; mtimeMs: number; size: number } | null
  /** [0, 1): the A/B's first arm per pane. Default Math.random. */
  random?(): number
  /** What would stop with the pane: jobs bound to its process (background shells, Monitors, crons, wake-ups, background subagents) and pane-bound bindings. */
  paneBound(pane: PaneFacts): Promise<string[]>
  /** The one rotation card per account at watch+ while Rotate live is off. */
  rotationCard(input: RotationCardInput): Promise<{ id: string; decided: Promise<RotationPick | 'expired' | 'answered'> } | null>
  lanes(paneId: string): LaneFacts[]
  /** The account a profile belongs to (two directories of one sign-in are one), with its capacity facts. */
  account(profileId: string | null): AccountFacts | null
  /** Every account with capacity facts. */
  accounts(): AccountFacts[]
  /** Draft-safe inbox line to the agent. */
  notify(pane: PaneFacts, text: string): Promise<'delivered' | 'parked' | 'failed'>
  /** One harness line shown in the pane's terminal (never typed to the agent). */
  printInPane(pane: PaneFacts, line: string): void
  /** The hand-off note the agent wrote (tmp/handoff/<name>.md), or null. */
  readHandoff(pane: PaneFacts): { path: string; text: string } | null
  transcriptPath(pane: PaneFacts): Promise<string | null>
  /** Write the retirement record + archive the old pane + spawn the successor + re-bind lanes. */
  rotate(req: RotationRequest): Promise<{ ok: true; recordPath: string; successor: { paneId: string; sessionId: string | null; name: string }; lanesMoved: string[] } | { ok: false; error: string }>
  /** A ticker line (class `capacity` → digest by default): a level change, a rotation. */
  ticker(notice: LevelNotice | { account: AccountFacts | null; text: string; red?: boolean }): void
  /** The ONE card per account at `wall` (PLAN-CAPACITY-ALERTS §1): let the running lanes finish (default in 30 min) / pause now. */
  wallCard(input: WallCardInput): Promise<{ id: string; decided: Promise<WallPick | 'expired' | 'answered'> } | null>
  /** 450: what a wall card records (its pick, or that it is still pending); null = no such card. Reads back a pick whose
   *  `decided` died with a restart. */
  wallCardOutcome?(cardId: string): WallPick | 'expired' | 'answered' | 'pending' | null
  /** Withdraw an open wall card (the level dropped). */
  withdrawCard(cardId: string, reason: string): void
  /** Harness actions the host switches per account: new-turn pause (except the panes listed) and the WIP hold (no new lanes). */
  setPause(accountId: string, paused: boolean, except: string[]): void
  setLaneHold(accountId: string, hold: boolean, why: string | null): void
  /** 525: each account's live blocker (accounts/routing-host `liveAccountBlockers`: 518's, plus signed out), keyed by
   *  account and profile id; read only when an account is tight. Absent = no account is blocked. */
  accountBlockers?(): ReadonlyMap<string, AccountBlocker>
  rolePackPath(pane: PaneFacts): string | null
  telemetry(event: Record<string, unknown>): void
  loadState(): CapsState | null
  saveState(s: CapsState): void
  inbox(line: string): void
  /** Settings → Rotate live. Off = rotation is proposed (Health; the card at watch+), never done. Capacity levels do not override it (191). */
  liveRotation(): boolean
  /** 725: this tick's metrics, for the fresh-start suggestion; and whether one is running in a pane (nothing else is typed then). */
  measured?(agents: ContextCapsSnapshot['agents']): Promise<void>
  freshStartPending?(paneId: string): boolean
}

export interface CapsState {
  /** paneId → when the notice was typed. */
  told: Record<string, number>
  /** paneId → the agent's one deferral. */
  deferred: Record<string, { at: number; reason: string }>
  /** person name → last rotation. */
  lastRotationAt: Record<string, number>
  /** account id → its capacity level episode (PLAN-CAPACITY-ALERTS): the level, since when, the ONE wall card and its decision. */
  accounts: Record<string, { level: CapacityLevel; since: number; cardId: string | null; cardAt: number | null; decision: WallPick | null; rotated: number; window?: WallWindow }>
  rotations: Array<{ at: number; name: string; role: AgentRole; from: string; to: string; recordPath: string; lanes: string[]; contextPerTurn: number | null; dies?: string[]; arm?: CapArm | null }>
  /** paneId → compactions typed for its current breach (reset once a turn shows it under the threshold). 236: the cap event behind the last one. */
  compactions: Record<string, { count: number; lastAt: number; contextBefore: number | null; arm?: CapArm; eventId?: string; posted?: boolean }>
  /** 236: paneId → the A/B arm of its last cap episode (alternation) and how many episodes compacted. */
  arms: Record<string, { last: CapArm; episodes: number }>
  /** 236: paneId → the current cap episode (a breach and its compactions): its arm, and why the hand-off step fell back to plain compaction. */
  episodes: Record<string, { arm: CapArm; startedAt: number; fallback: string | null }>
  /** 236: paneId → the hand-off note was asked for; the compaction waits for it (≤ HANDOFF_COMPACT_WAIT_MS). */
  pendingHandoff: Record<string, { askedAt: number; notePath: string; mtimeBefore: number | null; withdrawn: number }>
  /** paneId → the human approved its rotation on the card. */
  approved: Record<string, number>
  /** paneId → the human declined (or let expire) its rotation on the card: not asked again for this pane. */
  declined: Record<string, number>
  /** account id → the open rotation card. */
  rotationCards: Record<string, { cardId: string; at: number; paneIds: string[] }>
}

const emptyState = (): CapsState => ({ told: {}, deferred: {}, lastRotationAt: {}, accounts: {}, rotations: [], compactions: {}, approved: {}, declined: {}, rotationCards: {}, arms: {}, episodes: {}, pendingHandoff: {} })
export const CONTEXT_CAPS_TICK_MS = 60_000
/** Notices typed per tick (each wakes an idle agent for a turn). */
export const NOTICES_PER_TICK = 3
/** Compactions typed per tick (each is one summarising model call over the whole context). */
export const COMPACTIONS_PER_TICK = 3
/** A rotation card undecided this long expires as "leave them": nothing happens without the human. */
export const ROTATION_CARD_MS = 4 * 3600_000
/** How long a rotation waits for the hand-off note after asking once. */
export const HANDOFF_WAIT_MS = 5 * 60_000
/** 236: how long hand-off-then-compact waits for the note and the agent back at its prompt before plain compaction. */
export const HANDOFF_COMPACT_WAIT_MS = 5 * 60_000

export interface DryRunRow {
  paneId: string
  name: string
  role: AgentRole
  level: 'ok' | 'soft' | 'hard'
  contextPerTurn: number | null
  tokensPerHour: number | null
  state: string
  lanes: string
  /** What the tick would do now. `propose` = rotation is due but Rotate live is off: Health, and the card at watch+. */
  action: 'nothing' | 'tell' | 'wait' | 'compact' | 'rotate' | 'propose' | 'protected' | 'deferred' | 'paused'
  why: string
}

export class ContextCapsHost {
  private state: CapsState
  private timer: NodeJS.Timeout | null = null
  private ticking = false
  private askedHandoffAt = new Map<string, number>()
  private lastSnapshot: ContextCapsSnapshot | null = null
  /** 525: the WIP hold each account got at the last tick (null = none: below tight, or another account had room). */
  private laneHolds = new Map<string, string | null>()
  /** 525: which account lifted a tight account's hold at the last tick, for one telemetry line per change. */
  private fleetCovers = new Map<string, string | null>()
  /** 525 r1 R3: the last tick's fleet decision per tight account, what each charged cover has left, and the lanes
   *  admitted since (each reserves its share of its cover until LANE_RESERVE_MS). In memory: a restart starts afresh. */
  private fleetPlan = new Map<string, FleetHold>()
  private coverLeft = new Map<string, number>()
  private reservations: Array<{ account: string; cover: string; points: number; at: number; until: number }> = []

  constructor(private readonly d: ContextCapsDeps) {
    const loaded = (d.loadState() ?? {}) as Partial<CapsState> & { emergencies?: unknown }
    // 169 kept one emergency per pane (`emergencies`); dropped here, and their cards withdrawn by the live side at start.
    this.state = { ...emptyState(), ...loaded, accounts: loaded.accounts ?? {}, compactions: loaded.compactions ?? {}, approved: loaded.approved ?? {}, declined: loaded.declined ?? {}, rotationCards: loaded.rotationCards ?? {}, arms: loaded.arms ?? {}, episodes: loaded.episodes ?? {}, pendingHandoff: loaded.pendingHandoff ?? {} }
    delete (this.state as { emergencies?: unknown }).emergencies
  }

  // ── reads ────────────────────────────────────────────────────────────────

  async metrics(): Promise<{ metrics: AgentContextMetrics[]; panes: Map<string, PaneFacts> }> {
    const usage = await this.d.usage()
    const now = this.d.now()
    const panes = new Map<string, PaneFacts>()
    const metrics: AgentContextMetrics[] = []
    for (const p of this.d.panes()) {
      panes.set(p.paneId, p)
      const u = p.conversationId ? usage.get(p.conversationId) : undefined
      const role = roleOf({ role: p.roleLabel, group: p.group, title: p.name, lead: p.lead })
      const hourInput = u && now - u.lastAt < 24 * 3600_000 ? u.hourInput : null
      const w = this.d.contextWindow(p)
      metrics.push({
        paneId: p.paneId, sessionId: p.sessionId, conversationId: p.conversationId, name: p.name, role, projectId: p.projectId,
        contextPerTurn: u ? u.lastInput : null,
        contextWindow: w ? w.size : null, contextWindowSource: w ? w.source : null,
        tokensPerHour: hourInput,
        freshPerHour: u && hourInput !== null ? u.hourFresh : null,
        outputPerHour: u && hourInput !== null ? u.hourOut : null,
        turnsPerHour: u && hourInput !== null ? u.hourMessages : null,
        cacheHitShare: u && hourInput ? Math.max(0, Math.min(1, 1 - u.hourFresh / hourInput)) : null,
        lastTurnAt: u ? u.lastAt : null,
      })
    }
    return { metrics, panes }
  }

  situation(p: PaneFacts, now: number, openWork: Array<{ code: string; detail: string }> | null = [], lastTurnAt: number | null = null, facts: ContextCapsFacts = this.d): AgentSituation {
    const idle = p.state === 'idle' || p.state === 'awaiting' || p.state === 'monitoring'
    const person = personOf(p.name)
    const c = this.state.compactions[p.paneId]
    return {
      openWork,
      compactions: c?.count ?? 0,
      compactPending: !!c && (lastTurnAt ?? 0) <= c.lastAt,
      state: p.state,
      lanes: facts.lanes(p.paneId).map((l) => ({ id: l.id, state: l.state, role: l.role })),
      idleSince: idle ? p.lastAgentOutputAt || now : null,
      lastRotationAt: this.state.lastRotationAt[person] ?? null,
      deferred: p.paneId in this.state.deferred,
      protectedPane: p.protectedPane,
      account: (() => { const a = facts.account(p.account); return a ? { tokensLeft: a.tokensLeft, hoursToReset: a.hoursToReset } : null })(),
    }
  }

  async snapshot(facts: ContextCapsFacts = this.d.readFacts?.() ?? this.d): Promise<ContextCapsSnapshot> {
    const caps = this.d.caps(), now = this.d.now()
    const { metrics, panes } = await withFreshFacts(facts, this.metrics())
    const agents = metrics.map((m) => ({ ...m, verdict: evaluateCaps(m, caps, this.atWatch(panes.get(m.paneId)!, facts)) }))
    // Open work is read once per snapshot, and only for the agents over a threshold.
    const over = agents.filter((a) => a.verdict.level !== 'ok').map((a) => a.paneId)
    let work: Map<string, Array<{ code: string; detail: string }>> | null = new Map()
    if (over.length) { try { work = await withFreshFacts(facts, this.d.openWork(over)) } catch { work = null } }
    // Largest context first: the tick rotates at most one agent per minute, so the top-1 goes first.
    const proposals: RotationProposal[] = []
    for (const a of [...agents].sort((x, y) => (y.contextPerTurn ?? 0) - (x.contextPerTurn ?? 0))) {
      const pane = panes.get(a.paneId)!
      const p = proposeRotation(a, a.verdict, this.situation(pane, now, work === null ? null : work.get(a.paneId) ?? [], a.lastTurnAt, facts), now, caps)
      if (p) proposals.push(p)
    }
    const top = agents.filter((a) => a.contextPerTurn !== null).sort((x, y) => (y.contextPerTurn ?? 0) - (x.contextPerTurn ?? 0)).slice(0, 5)
      .map((a) => ({ paneId: a.paneId, name: a.name, role: a.role, contextPerTurn: a.contextPerTurn!, contextWindow: a.contextWindow, tokensPerHour: a.tokensPerHour, level: a.verdict.level }))
    const dayAgo = now - 24 * 3600_000
    this.lastSnapshot = { at: now, caps, agents, proposals, top, rotationsToday: this.state.rotations.filter((r) => r.at >= dayAgo).length }
    return this.lastSnapshot
  }

  /** Who would rotate now and why — the same decision as the tick, nothing acted on. */
  async dryRun(): Promise<DryRunRow[]> {
    const facts = this.d.readFacts?.() ?? this.d
    const snap = await withFreshFacts(facts, this.snapshot(facts))
    const byPane = new Map(snap.proposals.map((p) => [p.paneId, p]))
    const panes = new Map(this.d.panes().map((p) => [p.paneId, p]))
    return snap.agents.map((a) => {
      const p = byPane.get(a.paneId), pane = panes.get(a.paneId)
      const lanes = facts.lanes(a.paneId).map((l) => `${l.id}:${l.state}`).join(', ') || '—'
      const base = { paneId: a.paneId, name: a.name, role: a.role, level: a.verdict.level, contextPerTurn: a.contextPerTurn, tokensPerHour: a.tokensPerHour, state: pane?.state ?? 'gone', lanes }
      if (!p) return { ...base, action: 'nothing' as const, why: a.verdict.reasons[0] ?? 'under every cap' }
      return { ...base, action: this.actionFor(p), why: p.why }
    }).sort((x, y) => (y.contextPerTurn ?? 0) - (x.contextPerTurn ?? 0))
  }

  private actionFor(p: RotationProposal): DryRunRow['action'] {
    if (p.protectedPane) return 'protected'
    if (p.action === 'compact') return p.when === 'now' ? 'compact' : 'wait'
    if (p.deferred) return 'deferred'
    if (!(p.paneId in this.state.told)) return 'tell'
    if (p.when === 'now') return this.rotationAllowed(p.paneId) ? 'rotate' : 'propose'
    return 'wait'
  }

  /** The agent's account is at capacity level watch or above (the lower share applies). */
  private atWatch(pane: PaneFacts, facts: ContextCapsFacts = this.d): boolean {
    const a = facts.account(pane.account)
    const e = a ? this.state.accounts[a.id] : undefined
    return !!e && atLeast(e.level, 'watch')
  }

  // ── commands ─────────────────────────────────────────────────────────────

  /** `workspace.context.defer({ reason })`: one deferral per proposal; a second is refused. */
  defer(paneId: string, reason: string): { ok: boolean; error?: string } {
    const has = paneId in this.state.told
    if (!has) return { ok: false, error: 'nothing proposed for this pane' }
    if (paneId in this.state.deferred) return { ok: false, error: 'already deferred once; the rotation happens at your next boundary' }
    this.state.deferred[paneId] = { at: this.d.now(), reason: reason.slice(0, 300) }
    this.save()
    this.d.telemetry({ event: 'deferred', paneId, reason: reason.slice(0, 300) })
    return { ok: true }
  }

  setCaps(next: Partial<ContextCaps>): ContextCaps {
    const merged: ContextCaps = { ...this.d.caps(), ...next, compactShare: { ...this.d.caps().compactShare, ...(next.compactShare ?? {}) } }
    this.d.setCaps(merged)
    return merged
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick() }, CONTEXT_CAPS_TICK_MS)
    this.timer.unref?.()
  }

  stop(): void { if (this.timer) { clearInterval(this.timer); this.timer = null } }

  async tick(): Promise<{ told: string[]; rotated: string[]; compacted: string[]; cards: string[] }> {
    const out = { told: [] as string[], rotated: [] as string[], compacted: [] as string[], cards: [] as string[] }
    if (this.ticking || !this.d.caps().enabled) return out
    this.ticking = true
    try {
      const facts = this.d.readFacts?.() ?? this.d
      const snap = await withFreshFacts(facts, this.snapshot(facts))
      const panes = new Map(this.d.panes().map((p) => [p.paneId, p]))
      // Forget told/deferred for panes that are gone (rotated or closed).
      for (const id of Object.keys(this.state.told)) if (!panes.has(id)) { delete this.state.told[id]; delete this.state.deferred[id] }
      try { await withFreshFacts(facts, this.d.measured?.(snap.agents) ?? Promise.resolve()) } catch { /* the suggestion never stops the caps */ }
      this.d.telemetry({ event: 'tick', agents: snap.agents.length, over: snap.proposals.length, top: snap.top.slice(0, 3) })
      // Account levels (PLAN-CAPACITY-ALERTS): the harness acts by policy; the human sees the state. One card per account at `wall`.
      out.cards.push(...await withFreshFacts(facts, this.levels(snap, panes, facts)))
      // 236: the context after each compaction, once the agent has taken a turn since (the A/B's post tokens).
      for (const [id, c] of Object.entries(this.state.compactions)) {
        if (!c.eventId || c.posted) continue
        const a = snap.agents.find((x) => x.paneId === id)
        if (!a || a.lastTurnAt === null || a.lastTurnAt <= c.lastAt) continue
        c.posted = true; this.save()
        this.d.telemetry({ event: 'cap-event-post', eventId: c.eventId, paneId: id, arm: c.arm ?? null, contextBefore: c.contextBefore, contextAfter: a.contextPerTurn, turnAt: a.lastTurnAt })
      }
      // A compaction that worked: its breach is gone, so its count resets (and a later breach starts again at compaction).
      const breach = new Set(snap.proposals.map((p) => p.paneId))
      // 236: a cap episode ends with its breach (or its pane); a hand-off still asked for is dropped with it.
      for (const id of Object.keys(this.state.episodes)) {
        if (breach.has(id) && panes.has(id)) continue
        delete this.state.episodes[id]; delete this.state.pendingHandoff[id]; this.save()
      }
      for (const id of Object.keys(this.state.arms)) if (!panes.has(id)) { delete this.state.arms[id]; this.save() }
      for (const [id, c] of Object.entries(this.state.compactions)) {
        if (!panes.has(id)) { delete this.state.compactions[id]; continue }
        if (breach.has(id)) continue
        const a = snap.agents.find((x) => x.paneId === id)
        this.d.telemetry({ event: 'compaction-worked', paneId: id, count: c.count, contextBefore: c.contextBefore, contextAfter: a?.contextPerTurn ?? null })
        delete this.state.compactions[id]; this.save()
      }
      for (const m of [this.state.approved, this.state.declined]) for (const id of Object.keys(m)) if (!panes.has(id)) delete m[id]
      let rotatedOne = false
      let compacted = 0
      const proposeTo = new Map<string, { account: AccountFacts; items: Array<{ p: RotationProposal; pane: PaneFacts }> }>()
      for (const p of snap.proposals) {
        const pane = panes.get(p.paneId)
        if (!pane || this.d.freshStartPending?.(p.paneId)) continue
        const m = snap.agents.find((a) => a.paneId === p.paneId)!
        // 1. Compaction first: in place, at a boundary, nothing typed but the command (and, in the hand-off arm, the ask for the note).
        if (p.action === 'compact') {
          if (p.protectedPane || compacted >= COMPACTIONS_PER_TICK) continue
          const pending = this.state.pendingHandoff[p.paneId]
          if (pending) {
            // The note was asked for: compact from it once written and the agent is back at its prompt; else wait, up to the timeout.
            const step = await withFreshFacts(facts, this.handoffStep(pane, p, m, pending, facts))
            if (step === 'typed') { compacted++; out.compacted.push(p.paneId) }
            if (step !== 'fallback') continue
            // Timed out: plain compaction, under the usual boundary rule (below).
          }
          if (p.when !== 'now') continue
          const episode = this.episode(p.paneId)
          if (episode.arm === 'handoff-compact' && !episode.fallback) {
            const notePath = this.d.handoffPath(pane)
            const before = this.d.noteStat(pane)
            const res = await withFreshFacts(facts, this.d.ask(pane, handoffRequest(p.name, m.verdict.reasons[0] ?? 'over its context threshold', notePath)))
            this.d.telemetry({ event: res === 'typed' ? 'handoff-compact-asked' : 'handoff-compact-not-asked', result: res, paneId: p.paneId, name: p.name, notePath, contextPerTurn: m.contextPerTurn })
            if (res === 'typed') {
              compacted++
              this.state.pendingHandoff[p.paneId] = { askedAt: this.d.now(), notePath, mtimeBefore: before?.mtimeMs ?? null, withdrawn: 0 }
              this.save()
            }
            continue
          }
          const res = await withFreshFacts(facts, this.d.compact(pane, compactCommand()))
          if (res === 'typed') {
            compacted++; out.compacted.push(p.paneId)
            await withFreshFacts(facts, this.recordCompaction(pane, p, m, episode, { notePath: null, noteBytes: null, askedAt: null, noteAt: null }, facts))
          }
          this.d.telemetry({ event: res === 'typed' ? 'compacted' : 'compact-not-typed', result: res, paneId: p.paneId, name: p.name, arm: episode.arm, contextPerTurn: m.contextPerTurn, contextWindow: m.contextWindow, attempt: (this.state.compactions[p.paneId]?.count ?? 0) })
          continue
        }
        // 2. Rotation, only when compaction could not help. Told first, with what would stop with the pane.
        if (!(p.paneId in this.state.told)) {
          // A protected pane (the founder's own) is a proposal on Health, never a line typed into their terminal.
          if (p.protectedPane) continue
          // A notice wakes an idle agent for a turn: at most a few per tick, largest context first.
          if (out.told.length >= NOTICES_PER_TICK) continue
          const dies = await withFreshFacts(facts, this.d.paneBound(pane).catch(() => [] as string[]))
          this.d.printInPane(pane, `[workspace] ${m.verdict.reasons[0] ?? 'over its cap'}; rotation proposed for your next boundary.`)
          const status = await withFreshFacts(facts, this.d.notify(pane, `${p.notice}${dies.length ? ` Stops with this pane if it rotates: ${dies.join('; ')}.` : ''}`))
          if (status !== 'failed') {
            this.state.told[p.paneId] = this.d.now(); this.save(); out.told.push(p.paneId)
            this.d.telemetry({ event: 'told', paneId: p.paneId, name: p.name, level: p.level, when: p.when, status, contextPerTurn: m.contextPerTurn, tokensPerHour: m.tokensPerHour, dies })
          }
          continue // never tell and rotate in the same tick
        }
        if (p.when !== 'now' || p.protectedPane || p.deferred || rotatedOne) continue
        if (this.rotationAllowed(p.paneId)) {
          const res = await withFreshFacts(facts, this.rotateOne(pane, p, m, facts))
          if (res) { out.rotated.push(p.paneId); rotatedOne = true }
          continue
        }
        // Rotate live is off: at watch+ the human is asked (one card per account), never acted for (191).
        const acct = facts.account(pane.account)
        if (!acct || !this.atWatch(pane, facts) || p.paneId in this.state.declined) continue
        const entry = proposeTo.get(acct.id) ?? { account: acct, items: [] }
        entry.items.push({ p, pane }); proposeTo.set(acct.id, entry)
      }
      for (const [accountId, { account, items }] of proposeTo) {
        if (this.state.rotationCards[accountId]) continue
        const level = this.state.accounts[accountId]?.level ?? 'watch'
        const agents = await withFreshFacts(facts, Promise.all(items.map(async ({ p, pane }) => ({ paneId: p.paneId, name: p.name, contextPerTurn: snap.agents.find((a) => a.paneId === p.paneId)?.contextPerTurn ?? null, why: p.why, compactions: p.compactions, dies: await withFreshFacts(facts, this.d.paneBound(pane).catch(() => [] as string[])) }))))
        const card = await withFreshFacts(facts, this.d.rotationCard({ account, level, agents }))
        if (!card) continue
        this.state.rotationCards[accountId] = { cardId: card.id, at: this.d.now(), paneIds: agents.map((a) => a.paneId) }
        this.save(); out.cards.push(accountId)
        this.d.telemetry({ event: 'rotation-card', account: accountId, cardId: card.id, agents: agents.map((a) => a.paneId) })
        void card.decided.then((pick) => this.onRotationDecision(accountId, card.id, pick))
      }
    } finally { this.ticking = false }
    return out
  }

  /** 236: the pane's current cap episode, started with the next A/B arm (alternating per pane; the first at random). */
  private episode(paneId: string): CapsState['episodes'][string] {
    const cur = this.state.episodes[paneId]
    if (cur) return cur
    const arm = nextArm(this.d.caps().atCap, this.state.arms[paneId]?.last ?? null, () => (this.d.random ?? Math.random)())
    const e = { arm, startedAt: this.d.now(), fallback: null }
    this.state.episodes[paneId] = e
    this.state.arms[paneId] = { last: arm, episodes: this.state.arms[paneId]?.episodes ?? 0 }
    this.save()
    this.d.telemetry({ event: 'cap-episode', paneId, arm, atCap: this.d.caps().atCap })
    return e
  }

  /**
   * 236: the hand-off arm after the ask. The note counts as written when its mtime moved past the one seen at the
   * ask; the agent is back at its prompt when idle with no open work (the idle floor does not apply: it just wrote
   * the note). Past HANDOFF_COMPACT_WAIT_MS the step gives up and says why; the caller compacts plainly.
   */
  private async handoffStep(pane: PaneFacts, p: RotationProposal, m: AgentContextMetrics & { verdict: { reasons: string[] } }, pending: CapsState['pendingHandoff'][string], facts: ContextCapsFacts): Promise<'waiting' | 'typed' | 'withdrawn' | 'fallback'> {
    const now = this.d.now()
    const note = this.d.noteStat(pane)
    const written = !!note && (pending.mtimeBefore === null || note.mtimeMs > pending.mtimeBefore)
    const atPrompt = (pane.state === 'idle' || pane.state === 'awaiting') && (p.when === 'now' || p.when === 'wait-idle')
    if (written && atPrompt) {
      const res = await withFreshFacts(facts, this.d.compact(pane, handoffCompactCommand(note.path)))
      this.d.telemetry({ event: res === 'typed' ? 'compacted' : 'compact-not-typed', result: res, paneId: p.paneId, name: p.name, arm: 'handoff-compact', contextPerTurn: m.contextPerTurn, contextWindow: m.contextWindow })
      if (res === 'typed') {
        delete this.state.pendingHandoff[p.paneId]
        await withFreshFacts(facts, this.recordCompaction(pane, p, m, this.episode(p.paneId), { notePath: note.path, noteBytes: note.size, askedAt: pending.askedAt, noteAt: note.mtimeMs }, facts))
        return 'typed'
      }
      pending.withdrawn++; this.save()
      if (now - pending.askedAt < HANDOFF_COMPACT_WAIT_MS) return 'withdrawn'
    } else if (now - pending.askedAt < HANDOFF_COMPACT_WAIT_MS) return 'waiting'
    const why = !written ? 'the note was not written or refreshed' : !atPrompt ? 'the agent was not back at its prompt' : 'the compaction could not be typed (someone at the pane)'
    delete this.state.pendingHandoff[p.paneId]
    this.episode(p.paneId).fallback = why
    this.save()
    this.d.telemetry({ event: 'handoff-timeout', paneId: p.paneId, name: p.name, why, askedAt: pending.askedAt, waitedMs: now - pending.askedAt, notePath: pending.notePath })
    return 'fallback'
  }

  /** A compaction was typed: count it for the breach and record the cap event (arm, pre tokens, note, timings) for the A/B report. */
  private async recordCompaction(pane: PaneFacts, p: RotationProposal, m: AgentContextMetrics & { verdict: { reasons: string[] } }, episode: CapsState['episodes'][string], note: { notePath: string | null; noteBytes: number | null; askedAt: number | null; noteAt: number | null }, facts: ContextCapsFacts): Promise<void> {
    const typedAt = this.d.now()
    const prev = this.state.compactions[p.paneId]
    const count = (prev?.count ?? 0) + 1
    const eventId = `${p.paneId}-${typedAt}`
    this.state.compactions[p.paneId] = { count, lastAt: typedAt, contextBefore: m.contextPerTurn, arm: episode.arm, eventId, posted: false }
    if (count === 1) this.state.arms[p.paneId] = { last: episode.arm, episodes: (this.state.arms[p.paneId]?.episodes ?? 0) + 1 }
    this.save()
    const transcriptPath = await withFreshFacts(facts, this.d.transcriptPath(pane).catch(() => null))
    this.d.telemetry({
      event: 'cap-event', eventId, paneId: p.paneId, name: p.name, conversationId: pane.conversationId, projectPath: pane.projectPath, cwd: pane.cwd, transcriptPath,
      lanes: facts.lanes(p.paneId).map((l) => l.id), arm: episode.arm, attempt: count, contextBefore: m.contextPerTurn, contextWindow: m.contextWindow,
      notePath: note.notePath, noteBytes: note.noteBytes, askedAt: note.askedAt, noteAt: note.noteAt, typedAt, fallback: episode.fallback,
    })
    this.d.printInPane(pane, `[workspace] ${m.verdict.reasons[0] ?? 'over its context threshold'}; compacting in place${note.notePath ? ` from your hand-off note ${note.notePath}` : ''} (${count} of ${this.d.caps().compactAttempts}) — nothing stops, nothing is lost.`)
  }

  /**
   * Rotation needs the human: Settings → Rotate live, or their OK for this pane
   * on the rotation card. A capacity level never turns it on by itself (191:
   * 98 rotations ran at watch+ while Rotate live was off).
   */
  private rotationAllowed(paneId: string): boolean {
    return this.d.liveRotation() || paneId in this.state.approved
  }

  private onRotationDecision(accountId: string, cardId: string, pick: RotationPick | 'expired' | 'answered'): void {
    const c = this.state.rotationCards[accountId]
    if (!c || c.cardId !== cardId) return
    delete this.state.rotationCards[accountId]
    const at = this.d.now()
    // 343: a text-only answer is a decision but never the approval: like Leave, the panes are declined (not asked again).
    for (const id of c.paneIds) { if (pick === 'rotate') this.state.approved[id] = at; else this.state.declined[id] = at }
    this.save()
    this.d.telemetry({ event: 'rotation-decision', account: accountId, cardId, pick, panes: c.paneIds })
  }

  /** The level of each account, its harness actions and the one wall card. Returns the accounts a card was posted for. */
  private async levels(snap: ContextCapsSnapshot, panes: Map<string, PaneFacts>, facts: ContextCapsFacts): Promise<string[]> {
    const posted: string[] = []
    const now = this.d.now()
    const seen = new Set<string>()
    const fleet = this.planFleet(panes, facts, now)
    for (const id of facts.accounts().map(a => a.id)) {
      // A previous account may have awaited its wall card. Refresh this account before its policy action.
      const a = facts.accounts().find(a => a.id === id)
      if (!a) continue
      seen.add(a.id)
      const v = this.verdictOf(a, now)
      const prev = this.state.accounts[a.id]
      const onAccount = [...panes.values()].filter((p) => facts.account(p.account)?.id === a.id)
      const overCap = snap.proposals.filter((p) => onAccount.some((x) => x.paneId === p.paneId))
      // 450: what a wall card decides for: the agents on the account but its leads (live or asleep; a lead runs under
      // both picks) and their open lanes. None = nothing to decide = no card.
      const choice = v.level !== 'wall' ? [] : onAccount.filter((p) => !p.lead).flatMap((p) => [`pane:${p.paneId}`, ...facts.lanes(p.paneId).map((l) => `lane:${l.id}`)])
      if (!prev || prev.level !== v.level) {
        const actions = this.actionsFor(v.level, overCap.length)
        this.state.accounts[a.id] = { level: v.level, since: prev && atLeast(v.level, prev.level) && prev.level !== 'normal' ? prev.since : now, cardId: prev?.cardId ?? null, cardAt: prev?.cardAt ?? null, decision: prev?.decision ?? null, rotated: prev?.rotated ?? 0, ...(prev?.window ? { window: prev.window } : {}) }
        if (v.level !== 'normal' || prev) {
          // 450: a wall with nothing on it to decide gets its one quiet line below, never the red line.
          if (v.level !== 'wall' || choice.length) this.d.ticker({ account: a, level: v, previous: prev?.level ?? 'normal', actions })
          this.d.telemetry({ event: 'level', account: a.id, level: v.level, previous: prev?.level ?? 'normal', why: v.why, projectedShare: v.projectedShare, hoursToWall: v.hoursToWall, overCap: overCap.length })
        }
        this.save()
      }
      const e = this.state.accounts[a.id]
      const win = this.windowOf(a, e, choice, now)
      if (v.level === 'wall' && a.weekLeftPercent === 0 && !win.usedUp) { win.usedUp = true; this.save() }
      // watch+: agents compact at the lower share of their window; rotation stays the human's (Rotate live, or the card).
      // tight+: the WIP hold, and a deferral no longer holds a rotation the human allowed. 525: a tight account's hold
      // counts the fleet over its window (fleet-hold.ts); a wall keeps it (its own panes are paused).
      let hold: string | null = null
      if (v.level === 'tight') {
        // A level that turned tight after a yield this tick has no plan yet: held until the next tick weighs it.
        const planned = fleet.holds.get(a.id)
        hold = planned ? planned.hold : `${a.label} is ${v.level}: ${v.why}; running lanes finish, no new lane starts on it`
        const by = planned?.cover?.id ?? null
        if ((this.fleetCovers.get(a.id) ?? null) !== by) this.d.telemetry({ event: 'fleet-cover', account: a.id, by, words: planned?.cover?.words ?? null, deficit: planned?.deficit ?? null, counted: planned?.rooms.map((r) => ({ id: r.id, room: r.room, words: r.words, spare: r.spare })) ?? [] })
        this.fleetCovers.set(a.id, by)
      } else {
        this.fleetCovers.delete(a.id)
        if (v.level === 'wall') hold = `${a.label} is ${v.level}: ${v.why}; running lanes finish, no new lane starts on it`
      }
      this.laneHolds.set(a.id, hold)
      this.d.setLaneHold(a.id, hold !== null, hold)
      if (atLeast(v.level, 'tight')) for (const p of overCap) if (p.paneId in this.state.deferred) { delete this.state.deferred[p.paneId]; this.save(); this.d.telemetry({ event: 'deferral-overridden', paneId: p.paneId, account: a.id, level: v.level }) }
      // wall: new turns pause except the lead's — and, under "let finish", the agents with an open lane.
      if (v.level === 'wall') {
        // A pick made while the app restarted: its `decided` died with the process; the card itself recorded it.
        const outcome = e.cardId && e.decision === null ? this.d.wallCardOutcome?.(e.cardId) ?? null : null
        if (e.cardId && outcome !== null && outcome !== 'pending') this.onWallDecision(a.id, e.cardId, outcome, facts)
        const running = onAccount.filter((p) => facts.lanes(p.paneId).length > 0)
        const leads = onAccount.filter((p) => p.lead)
        const except = e.decision === 'pause' ? leads.map((p) => p.paneId) : [...new Set([...leads, ...running].map((p) => p.paneId))]
        this.d.setPause(a.id, true, except)
        win.asked = win.asked || !!e.cardId || e.decision !== null || win.seen.length > 0
        win.seen = win.seen.filter((k) => choice.includes(k)); win.choices = choice.length
        if (!choice.length) {
          // 450: nothing on it to decide: an open card goes, and one quiet line per reset window says so.
          if (e.cardId && e.decision === null) { this.d.withdrawCard(e.cardId, `nothing on ${a.label} to decide: no agent or lane uses it`); this.d.telemetry({ event: 'wall-card-withdrawn', account: a.id, cardId: e.cardId, why: 'nothing-to-decide' }) }
          if (e.cardId) { e.cardId = null; e.cardAt = null }
          if (win.quietAt === null) {
            win.quietAt = now
            this.d.ticker({ account: a, text: quietWallLine(a, v) })
            this.d.telemetry({ event: 'wall-quiet', account: a.id, window: win.key })
          }
        } else if (e.cardId && e.decision === null && (outcome === 'pending' || (outcome === null && e.cardAt !== null && now - e.cardAt <= WALL_CARD_DEFAULT_MS + 60_000))) {
          // The open card decides for everything on the account, newcomers included.
          win.seen = [...new Set([...win.seen, ...choice])]
        } else {
          // A card the store does not know, past its expiry, took the default.
          if (e.cardId && e.decision === null) { e.decision = 'finish'; this.d.telemetry({ event: 'wall-decision', account: a.id, cardId: e.cardId, pick: 'finish', expired: true, answered: false, lost: true }) }
          // 536: the account decision covers all newcomers until reset, including a withdrawn card.
          const card = win.asked ? null : await withFreshFacts(facts, this.d.wallCard({
            account: a, level: v,
            running: running.map((p) => ({ paneId: p.paneId, name: p.name, lanes: facts.lanes(p.paneId).map((l) => l.id) })),
            idle: onAccount.filter((p) => !running.includes(p) && !p.lead).map((p) => ({ paneId: p.paneId, name: p.name })),
            attention: v.hoursToWall !== null && v.hoursToWall * 3600_000 < WALL_CARD_NOW_MS ? 'now' : 'next-sitting',
          }))
          if (card) {
            win.asked = true; e.cardId = card.id; e.cardAt = now; e.decision = null; win.seen = [...choice]; posted.push(a.id)
            this.d.telemetry({ event: 'wall-card', account: a.id, cardId: card.id, running: running.length, idle: onAccount.length - running.length })
            void card.decided.then((pick) => this.onWallDecision(a.id, card.id, pick))
          }
        }
        this.save()
      } else {
        this.d.setPause(a.id, false, [])
        if (e.cardId && e.decision === null) { this.d.withdrawCard(e.cardId, `${a.label} is back to ${v.level}`); this.d.telemetry({ event: 'wall-card-withdrawn', account: a.id, cardId: e.cardId }) }
        // The decision stays with the reset window: back at the wall with the same agents, it applies again unasked.
        if (e.cardId) { e.cardId = null; e.cardAt = null; this.save() }
      }
    }
    for (const id of Object.keys(this.state.accounts)) if (!seen.has(id)) { delete this.state.accounts[id]; this.save() }
    for (const id of [...this.laneHolds.keys()]) if (!seen.has(id)) { this.laneHolds.delete(id); this.fleetCovers.delete(id) }
    return posted
  }

  /** 525 r1 R3: one fleet decision for the tick, made before the per-account loop so a cover is charged once: every
   *  tight account in order, its shortfall against one account's room after the lanes admitted earlier still reserve. */
  private planFleet(panes: Map<string, PaneFacts>, facts: ContextCapsFacts, now: number): FleetPlan {
    this.reservations = this.reservations.filter((r) => r.until > now)
    const accounts = facts.accounts()
    const tight = accounts.flatMap((a) => {
      const verdict = this.verdictOf(a, now)
      return verdict.level === 'tight' ? [{ account: a, verdict, agents: [...panes.values()].filter((p) => facts.account(p.account)?.id === a.id).length }] : []
    })
    const reserved = new Map<string, number>()
    for (const r of this.reservations) reserved.set(r.cover, (reserved.get(r.cover) ?? 0) + r.points)
    const plan = tight.length ? planFleetHolds(tight, accounts, this.d.accountBlockers?.() ?? new Map(), reserved, now) : { holds: new Map(), remaining: new Map() }
    this.fleetPlan = plan.holds
    this.coverLeft = plan.remaining
    return plan
  }

  /** 525 r1 R3: lanes.create's capacity check (lanes/host `setCapacityHoldResolver`, live `capacityLaneHold`) for an owner
   *  on `accountId`. Held → the hold. Covered by another account's room → admitted only while that cover still has one
   *  lane's share left (the held account's projected use over its window ÷ its agents, in the cover's points), which it
   *  then reserves for LANE_RESERVE_MS, so starts between ticks never spend the same room twice. Otherwise null.
   *  594: a refusal ends with the one-step fix when another account's own lanes are not held: move `ownerPaneId` there. */
  admitLane(accountId: string, ownerPaneId: string | null = null): string | null {
    const why = this.admitOrHold(accountId)
    const target = why ? this.moveTargetOf(accountId) : null
    return why && target ? `${why}${/[.!?]$/.test(why) ? '' : '.'} ${moveFixWords(target, ownerPaneId)}` : why
  }

  /** 594: read at a refusal only (lanes.create), never on the tick: the account a refused lane's owner can move to so the
   *  lane starts, judged on current facts and live blockers; its own lanes must not be held now (the last tick set none
   *  and its level is normal or watch). */
  private moveTargetOf(accountId: string): MoveTarget | null {
    const now = this.d.now()
    const accounts = (this.d.readFacts?.() ?? this.d).accounts()
    const levels = new Map(accounts.filter((a) => !this.laneHolds.get(a.id)).map((a) => [a.id, this.verdictOf(a, now).level] as const))
    return moveTargetFor(accountId, accounts, levels, this.d.accountBlockers?.() ?? new Map<string, AccountBlocker>(), now)
  }

  private admitOrHold(accountId: string): string | null {
    const now = this.d.now()
    this.reservations = this.reservations.filter((r) => r.until > now)
    const hold = this.laneHolds.get(accountId)
    if (hold) return hold
    const plan = this.fleetPlan.get(accountId)
    if (!plan?.cover || hold === undefined) return null
    const cover = plan.cover
    const need = plan.laneCost * plan.factor
    const left = this.coverLeft.get(cover.id) ?? 0
    if (Number.isFinite(need) && left >= need) {
      this.coverLeft.set(cover.id, left - need)
      this.reservations.push({ account: accountId, cover: cover.id, points: need, at: now, until: now + LANE_RESERVE_MS })
      this.d.telemetry({ event: 'lane-admitted', account: accountId, cover: cover.id, reserved: need, left: left - need })
      return null
    }
    const mine = this.reservations.filter((r) => r.cover === cover.id)
    const nextEnd = mine.length ? Math.min(...mine.map((r) => r.until)) : null
    const min = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`
    const reset = plan.resetAt !== null ? `, or when ${plan.label} resets in ${((plan.resetAt - now) / 3600_000).toFixed(1)} h` : ''
    const why = `${plan.label} is tight: ${plan.why}; the room ${cover.label} has before ${plan.label}'s reset is taken (its shortfall${mine.length ? ` and ${mine.length} lane${mine.length === 1 ? '' : 's'} started since ${new Date(Math.min(...mine.map((r) => r.at))).toISOString().slice(11, 16)}Z` : ''}; one more lane needs ${need.toFixed(1)} of its points, ${left.toFixed(1)} are free); clears ${nextEnd !== null ? `when a lane's reservation ends in ${min(nextEnd - now)}` : 'at the next check'}${reset}. Running lanes finish.`
    this.laneHolds.set(accountId, why)
    this.d.setLaneHold(accountId, true, why)
    this.d.telemetry({ event: 'lane-refused', account: accountId, cover: cover.id, need, left })
    return why
  }

  /** 525 r1 recheck R3b: the lane `admitLane` admitted for `accountId` was not stored: its reservation goes back. */
  releaseLane(accountId: string): void {
    const i = this.reservations.map((r) => r.account).lastIndexOf(accountId)
    if (i < 0) return
    const [r] = this.reservations.splice(i, 1)
    this.coverLeft.set(r.cover, (this.coverLeft.get(r.cover) ?? 0) + r.points)
    this.d.telemetry({ event: 'lane-released', account: accountId, cover: r.cover, points: r.points })
  }

  /** 450: the account's level, where a missing reading is not a recovery: a week a reading said was used up stays at its
   *  wall until the reset that reading named. (A failed idle usage read nulls the % left; the level fell to normal and the
   *  next good read raised a new wall card, 12 times in two days for an account nobody used.) */
  private verdictOf(a: AccountFacts, now: number): CapacityLevelVerdict {
    const v = capacityLevel(a, now)
    const e = this.state.accounts[a.id], w = e?.window
    const noReading = a.weekLeftPercent === null && v.projectedShare === null && v.hoursToWall === null
    if (v.level !== 'wall' && noReading && e?.level === 'wall' && w?.usedUp && w.resetAt !== null && now < w.resetAt) return { level: 'wall', projectedShare: null, hoursToWall: null, why: 'the week is used up (0 % left at the last reading)' }
    return v
  }

  /** 450: the account's current reset window. An unknown reset (a failed read keeps none) never ends a known window
   *  before its reset; a new reset does, and with it what was asked, the quiet line and the decision. */
  private windowOf(a: AccountFacts, e: CapsState['accounts'][string], choice: string[], now: number): WallWindow {
    const w = wallWindowOf(a, now), cur = e.window
    if (cur && (cur.key === w.key || (w.resetAt === null && cur.resetAt !== null && now < cur.resetAt))) return cur
    // From a state without windows (release307): an open or decided card already asked about what is on the account.
    const fresh: WallWindow = { key: w.key, resetAt: w.resetAt, seen: !cur && e.cardId ? [...choice] : [], quietAt: null, usedUp: false, choices: choice.length }
    if (cur) {
      // A new week: the last one's card and decision end with it.
      if (e.cardId && e.decision === null) { this.d.withdrawCard(e.cardId, `${a.label}: a new week`); this.d.telemetry({ event: 'wall-card-withdrawn', account: a.id, cardId: e.cardId, why: 'new-window' }) }
      e.cardId = null; e.cardAt = null; e.decision = null
    }
    e.window = fresh
    this.save()
    return fresh
  }

  private actionsFor(level: CapacityLevel, overCap: number): string[] {
    const n = `${overCap} over-threshold agent${overCap === 1 ? '' : 's'}`
    const share = `${Math.round(this.d.caps().compactShare.watch * 100)} %`
    const rotation = this.d.liveRotation() ? 'rotation where compaction could not help (Rotate live is on)' : 'rotation only on your OK (card)'
    switch (level) {
      case 'normal': return []
      case 'watch': return [`${n}; agents compact at ${share} of their window at their next boundary`, rotation, 'new agents go to the account with headroom']
      case 'tight': return [`${n}; agents compact at ${share} of their window at their next boundary`, rotation, 'no new lane starts on it unless another account has room before its reset; running lanes finish', 'idle agents move to accounts with headroom (auto-switch)']
      case 'wall': return ['new turns paused except the lead\'s and the running lanes\'', 'one card: let the running lanes finish (default in 30 min) / pause now']
    }
  }

  private onWallDecision(accountId: string, cardId: string, pick: WallPick | 'expired' | 'answered', facts: ContextCapsFacts = this.d.readFacts?.() ?? this.d): void {
    const e = this.state.accounts[accountId]
    if (!e || e.cardId !== cardId || e.decision !== null) return
    // The default (let the running lanes finish) applies when the card expires undecided (30 min), and (343) when the
    // founder answers in text only: a text answer closes the card but never authorizes the pause.
    e.decision = pick === 'expired' || pick === 'answered' ? 'finish' : pick
    this.save()
    this.d.telemetry({ event: 'wall-decision', account: accountId, cardId, pick: e.decision, expired: pick === 'expired', answered: pick === 'answered' })
    if (e.decision === 'pause') {
      const a = facts.accounts().find((x) => x.id === accountId)
      this.d.ticker({ account: a ?? null, text: `${a?.label ?? accountId}: paused now — every agent on it except the lead waits for the reset`, red: true })
      for (const p of this.d.panes()) if (facts.account(p.account)?.id === accountId && !p.lead) void this.d.notify(p, '[context] Capacity wall: the founder paused this account. Finish the current tool call, write tmp/handoff/<your name>.md, and wait; nothing new until the reset.')
    }
  }

  /** Per-account levels with what the harness is doing, for Health and the chips. */
  accountLevels(): Array<{ id: string; label: string; level: CapacityLevel; why: string; since: number; rotated: number; paused: boolean; laneHold: boolean; laneCover: string | null; cardId: string | null; decision: WallPick | null; nothingToDecide: boolean }> {
    const now = this.d.now()
    const facts = this.d.readFacts?.() ?? this.d
    const accounts = facts.accounts()
    return accounts.map((a) => {
      const e = this.state.accounts[a.id], v = this.verdictOf(a, now)
      const level = e?.level ?? v.level
      // 525: the hold the last tick set (a tight account the fleet covers has none); before a tick, the level's.
      const hold = this.laneHolds.get(a.id)
      // The account whose room lifted the hold, by label (the chip hover and Health name it).
      const cover = hold === null ? this.fleetCovers.get(a.id) ?? null : null
      return { id: a.id, label: a.label, level, why: v.why, since: e?.since ?? now, rotated: e?.rotated ?? 0, paused: level === 'wall', laneHold: hold !== undefined ? hold !== null : atLeast(level, 'tight'), laneCover: cover ? accounts.find((x) => x.id === cover)?.label ?? cover : null, cardId: e?.cardId ?? null, decision: e?.decision ?? null, nothingToDecide: level === 'wall' && e?.window?.choices === 0 }
    })
  }

  accountIdOf(profileId: string | null): string | null { return this.d.account(profileId)?.id ?? null }

  /** One rotation, at a boundary only (the caller checked `when === 'now'`). */
  private async rotateOne(pane: PaneFacts, p: RotationProposal, m: AgentContextMetrics, facts: ContextCapsFacts): Promise<boolean> {
    const now = this.d.now()
    let note = this.d.readHandoff(pane)
    if (!note) {
      // Ask once and wait: the note is the agent's, written at its boundary. After the wait the record's transcript pointer stands in.
      const asked = this.askedHandoffAt.get(pane.paneId)
      if (!asked) {
        this.askedHandoffAt.set(pane.paneId, now)
        await withFreshFacts(facts, this.d.notify(pane, `[context] Rotating now (${p.why}). Write your hand-off note to tmp/handoff/${personOf(pane.name)}.md within 5 minutes (≤ 300 tokens: lane, state, next step, files); then stop.`))
        this.d.telemetry({ event: 'handoff-asked', paneId: pane.paneId, name: pane.name })
        return false
      }
      if (now - asked < HANDOFF_WAIT_MS) return false
      note = this.d.readHandoff(pane)
    }
    const handoff = capHandoffNote(note?.text)
    const transcriptPath = await withFreshFacts(facts, this.d.transcriptPath(pane))
    const dies = await withFreshFacts(facts, this.d.paneBound(pane).catch(() => [] as string[]))
    const lanes = facts.lanes(pane.paneId)
    const arm = this.state.episodes[pane.paneId]?.arm ?? this.state.arms[pane.paneId]?.last ?? null
    const res = await withFreshFacts(facts, this.d.rotate({
      pane, proposal: p, dies, handoff, handoffPath: note?.path ?? null, transcriptPath, arm,
      brief: (recordPath) => successorBrief({
        name: personOf(pane.name), roleLabel: pane.roleLabel ?? p.role, rolePackPath: this.d.rolePackPath(pane),
        lanes: lanes.map((l) => ({ id: l.id, role: l.role, state: l.state, pointer: l.pointer })),
        handoffPath: note?.path ?? null, handoff, recordPath, transcriptPath, died: dies,
      }),
    }))
    this.askedHandoffAt.delete(pane.paneId)
    if (!res.ok) {
      this.d.telemetry({ event: 'rotation-failed', paneId: pane.paneId, name: pane.name, error: res.error })
      this.d.inbox(`context caps: rotation of ${pane.name} failed — ${res.error}`)
      return false
    }
    const person = personOf(pane.name)
    this.state.lastRotationAt[person] = now
    delete this.state.told[pane.paneId]; delete this.state.deferred[pane.paneId]; delete this.state.compactions[pane.paneId]; delete this.state.approved[pane.paneId]
    delete this.state.episodes[pane.paneId]; delete this.state.pendingHandoff[pane.paneId]; delete this.state.arms[pane.paneId]
    const acct = facts.account(pane.account); if (acct && this.state.accounts[acct.id]) this.state.accounts[acct.id].rotated++
    this.state.rotations.push({ at: now, name: pane.name, role: p.role, from: pane.paneId, to: res.successor.paneId, recordPath: res.recordPath, lanes: res.lanesMoved, contextPerTurn: m.contextPerTurn, dies, arm })
    if (this.state.rotations.length > 200) this.state.rotations = this.state.rotations.slice(-200)
    this.save()
    this.d.telemetry({ event: 'rotated', paneId: pane.paneId, successor: res.successor.paneId, name: pane.name, role: p.role, level: p.level, contextPerTurn: m.contextPerTurn, tokensPerHour: m.tokensPerHour, lanes: res.lanesMoved, handoff: handoff !== null, recordPath: res.recordPath, dies, compactions: p.compactions, arm })
    const stopped = dies.length ? `stopped with it: ${dies.join('; ')}` : 'nothing pane-bound was running'
    this.d.inbox(`context caps: rotated ${pane.name} (${p.level}: ${p.why}; ${p.compactions} compaction${p.compactions === 1 ? '' : 's'} before) → fresh pane ${res.successor.paneId}${res.lanesMoved.length ? `, lanes ${res.lanesMoved.join(', ')} re-bound` : ''}; ${stopped}; record ${res.recordPath}`)
    // §3: the human sees one ticker line — including what stopped with the pane (191).
    this.d.ticker({ account: acct, text: `${personOf(pane.name)} rotated · context ${m.contextPerTurn !== null ? fmtK(m.contextPerTurn) : '?'} → fresh${res.lanesMoved.length ? ` · lane ${res.lanesMoved.join(', ')} continues` : ''} · ${stopped}` })
    return true
  }

  rotations(): CapsState['rotations'] { return this.state.rotations }

  /** The last computed snapshot, never awaited (Health's base source). */
  last(): ContextCapsSnapshot | null { return this.lastSnapshot }

  /** Deferrals, for the lead (visible on Health). */
  deferrals(): Array<{ paneId: string; at: number; reason: string }> { return Object.entries(this.state.deferred).map(([paneId, d]) => ({ paneId, ...d })) }

  private save(): void { try { this.d.saveState(this.state) } catch { /* best effort */ } }
}

export function personOf(name: string): string { return name.split(' — ')[0].trim() }
const fmtK = fmt
