/**
 * The acting half of the role watchdog (decisions in `role-watchdog.ts`).
 *
 * Everything here is an injected port, so the succession — the part that
 * spawns panes and writes to the Orchestrator inbox — runs end to end in a
 * test against fakes.
 *
 * The succession itself reuses the verbs that already existed and were wired
 * to exactly one door:
 *   - `LaneService.rebindParty` — "a rotated agent's successor takes its lanes,
 *     same name, new pane". Its only caller was `context-caps/live.ts`, the
 *     PLANNED rotation. A pane that dies unplanned left every lane party
 *     pointing at it, which is how ten finished patches queued behind a role
 *     that no longer existed.
 *   - `RoleRegistry.claim` — for the roles no lane names.
 * The watchdog is the second door, not a second mechanism.
 */

import {
  announcement,
  newWatchdogState,
  pickVacancies,
  recordRespawn,
  successorBrief,
  WATCHDOG_DEFAULTS,
  type Vacancy,
  type WatchdogPolicy,
  type WatchdogState,
  type WatchedRole,
} from './role-watchdog'
import { listRoster } from './lanes/roster'
import type { LaneRecord } from './lanes/schema'
import type { ClaimInput, ClaimResult } from './agent-roles'
import { sameConversation, type RoleClaim, type RoleConversation } from '../../shared/agent-roles'

/** A pane as the conversation-aware roster sees it. */
export interface ConversationPane {
  paneId: string
  sessionId: string
  name: string
  dormant?: boolean
  conversation: RoleConversation | null
}

/** What the roster needs from the role registry. */
export interface ClaimStore {
  list(): RoleClaim[]
  claim(input: ClaimInput, live: (paneId: string) => boolean): ClaimResult
  noteConversation(role: string, paneId: string, conversation: RoleConversation): boolean
}

/**
 * The watchdog's roster, with the connection the claim was missing: a claim
 * names a PANE, but the agent is its CONVERSATION. On 24 Sep the PM claim
 * pointed at a closed pane while the same Codex conversation ran on in another
 * pane; liveness was `claim.paneId ∈ panes`, so the watchdog declared the PM
 * dead and spawned a Claude "the agent" beside the living Codex PM.
 *
 * Each sweep: (1) stamp every claim whose pane exists with that pane's
 * conversation; (2) a claim whose pane is gone FOLLOWS its conversation to the
 * one pane that runs it (a live pane over dormant ones), through the ordinary
 * claim transfer, so the predecessor lands in history; (3) when several panes
 * run it and none is uniquely live, nothing moves, but the role is reported
 * held — a duplicate is a reconciliation for a human, never a vacancy.
 */
export function conversationRoster(
  store: ClaimStore,
  lanes: readonly LaneRecord[],
  panes: readonly ConversationPane[],
  log: { info(msg: string): void; warn(msg: string): void },
  /** The conversation a pane last ran, even after it was closed — for a claim
   *  whose pane died before any sweep stamped it. */
  lastConversationOf: (paneId: string) => RoleConversation | null = () => null,
): WatchedRole[] {
  const byId = new Map(panes.map((p) => [p.paneId, p]))
  const held = new Set<string>()
  const follow = (claim: RoleClaim, conversation: RoleConversation, next: ConversationPane, why: string): void => {
    const convo = `${conversation.provider}:${conversation.root}`
    const r = store.claim(
      { role: claim.label, paneId: next.paneId, sessionId: next.sessionId, holder: next.name, conversation },
      // Only a LIVE predecessor keeps the role; a gone or asleep one yields it.
      (paneId) => { const p = byId.get(paneId); return !!p && !p.dormant },
    )
    if (r.ok) log.info(`[roles] ${claim.role} followed its conversation ${convo} from ${why} pane ${claim.paneId} to ${next.name} (${next.paneId}${next.dormant ? ', dormant' : ''})`)
    else log.warn(`[roles] ${claim.role} could not follow ${convo} to ${next.paneId}: ${r.error}`)
  }
  for (const claim of store.list()) {
    if (!claim.paneId) continue
    const own = byId.get(claim.paneId)
    if (own) {
      if (own.conversation) store.noteConversation(claim.role, own.paneId, own.conversation)
      // An asleep holder whose conversation is running LIVE in another pane
      // (restore started a duplicate, or a resume opened a new pane): the live
      // pane is the agent. Waking the asleep one could only collide with it.
      const convo = own.conversation ?? claim.conversation
      if (!own.dormant || !convo) continue
      const live = panes.filter((p) => !p.dormant && p.paneId !== own.paneId && sameConversation(p.conversation, convo))
      if (live.length === 1) follow(claim, convo, live[0], 'asleep')
      continue
    }
    // Stamped by an earlier sweep, or — when the pane closed before any sweep
    // saw it — what the pane store last recorded for it.
    const conversation = claim.conversation ?? lastConversationOf(claim.paneId)
    if (!conversation) continue
    const runners = panes.filter((p) => sameConversation(p.conversation, conversation))
    const live = runners.filter((p) => !p.dormant)
    const next = live.length === 1 ? live[0] : live.length === 0 && runners.length === 1 ? runners[0] : null
    if (!next) {
      if (runners.length) {
        held.add(claim.role)
        log.warn(`[roles] ${claim.role}: pane ${claim.paneId} is gone and ${runners.length} panes run its conversation ${conversation.provider}:${conversation.root} (${runners.map((p) => p.paneId).join(', ')}); not moved, not vacant — reconcile the duplicates`)
      }
      continue
    }
    follow(claim, conversation, next, 'gone')
  }
  return listRoster({ lanes, claims: store.list(), panes }).map((row) => (held.has(row.role) ? { ...row, conversationHeld: true } : row))
}

export interface SpawnedSuccessor {
  paneId: string
  sessionId: string
  name: string
}

export interface WatchdogPorts {
  /** The roster, freshly gathered (`listRoster` over lanes + claims + panes). */
  roster(): WatchedRole[]
  /** Facts a successor needs to be spawned where its predecessor was. */
  predecessor(paneId: string | null, laneId: string | undefined): {
    cwd: string
    projectId: string | null
    group: string | null
    /** Identity to reuse: a role survives rotation, and so should the name. */
    name: string
    roleLabel: string
  } | null
  /** Spawn a pane and return its identity. Throws or returns null on failure. */
  spawn(facts: { cwd: string; projectId: string | null; group: string | null; name: string; roleLabel: string }): Promise<SpawnedSuccessor | null>
  /** Move a lane's cast off the dead pane (LaneService.rebindParty). */
  rebindLanes(deadPaneId: string, next: SpawnedSuccessor): string[]
  /** Bind a workspace role to the successor (RoleRegistry.claim). */
  claimRole(role: string, next: SpawnedSuccessor): boolean
  /** Type the brief into the successor (draft-safe queueInput). */
  brief(next: SpawnedSuccessor, text: string): Promise<void>
  /** One line to the Orchestrator inbox for this role's project. */
  announce(v: Vacancy, line: string): void
  now(): number
  log: { info(msg: string): void; warn(msg: string): void }
}

export interface SuccessionOutcome {
  /** The role the announcement led with. */
  role: string
  /** Every role that moved in this one succession. */
  roles?: string[]
  ok: boolean
  successor?: string
  lanesMoved?: string[]
  error?: string
}

export class RoleWatchdog {
  private state: WatchdogState = newWatchdogState()

  constructor(
    private readonly p: WatchdogPorts,
    private readonly policy: WatchdogPolicy = WATCHDOG_DEFAULTS,
  ) {}

  /** For the sweep's own diagnostics: which roles are being watched. */
  watching(): Array<{ role: string; vacantSince: number }> {
    return [...this.state.vacantSince.entries()].map(([role, vacantSince]) => ({ role, vacantSince }))
  }

  /**
   * One pass. Gathers the roster, decides purely, then acts on what it decided.
   *
   * A failure to spawn is recorded as a respawn anyway: the cooldown must hold
   * whether or not the successor took, or a role that cannot be filled becomes
   * a pane-spawning loop.
   */
  async tick(): Promise<SuccessionOutcome[]> {
    let roster: WatchedRole[]
    try {
      roster = this.p.roster()
    } catch (err) {
      // An unreadable roster replaces nobody. Never fail open into a spawn.
      this.p.log.warn(`[roles] roster unreadable; no successions this sweep: ${msg(err)}`)
      return []
    }
    const now = this.p.now()
    const { vacancies, state } = pickVacancies(roster, this.state, now, this.policy)
    this.state = state
    const out: SuccessionOutcome[] = []
    for (const v of vacancies) {
      // Every role on the dead pane is on cooldown, not just the one the
      // announcement leads with — they all rode this one succession, and a
      // role left off would be picked again next sweep and spawn a stray.
      for (const r of v.roles) this.state = recordRespawn(this.state, r.role, now)
      out.push(await this.succeed(v))
    }
    return out
  }

  private async succeed(v: Vacancy): Promise<SuccessionOutcome> {
    const facts = this.p.predecessor(v.lastPaneId, v.laneId)
    if (!facts) {
      // Nothing to spawn FROM — no cwd, no project. Say so in the inbox rather
      // than silently leaving the role empty: an unannounced vacancy is the
      // original failure.
      const what = v.roles.length > 1 ? `${v.roles.length} roles (${v.roles.map((r) => r.role).join(', ')}) are` : `${v.role} is`
      const line = `${what} vacant and cannot be filled automatically: nothing left of ${v.lastHolder ?? 'its holder'}'s pane to spawn a successor from. A human or a lead must assign one.`
      this.p.announce(v, `## ${hhmm(new Date(this.p.now()))} role watchdog → Orchestrator: ${line}`)
      this.p.log.warn(`[roles] ${line}`)
      return { role: v.role, ok: false, error: 'no predecessor facts' }
    }
    let next: SpawnedSuccessor | null
    try {
      next = await this.p.spawn(facts)
    } catch (err) {
      this.p.log.warn(`[roles] successor spawn for ${v.role} failed: ${msg(err)}`)
      return { role: v.role, ok: false, error: msg(err) }
    }
    if (!next) return { role: v.role, ok: false, error: 'successor spawn returned nothing' }

    // Bind BEFORE briefing: the successor's first act may be to answer as the
    // role, and a brief that arrives before the binding would tell it it holds
    // something the workspace does not yet agree it holds.
    let lanesMoved: string[] = []
    try {
      lanesMoved = v.lastPaneId ? this.p.rebindLanes(v.lastPaneId, next) : []
    } catch (err) {
      this.p.log.warn(`[roles] rebinding lanes for ${v.role} failed: ${msg(err)}`)
    }
    // `rebindLanes` above moved EVERY lane off the dead pane in one call, so
    // the lane roles need nothing further. The workspace claims do: each is a
    // separate registry entry, and all of them bind to this ONE successor.
    for (const r of v.roles) {
      if (r.scope !== 'workspace') continue
      try {
        this.p.claimRole(r.role, next)
      } catch (err) {
        this.p.log.warn(`[roles] claiming ${r.role} for ${next.name} failed: ${msg(err)}`)
      }
    }

    try {
      await this.p.brief(next, successorBrief(v, next.name))
    } catch (err) {
      // The binding stands: an unbriefed successor that holds the role is
      // recoverable (anyone addressing the role reaches it, and the inbox line
      // below says where its handoff is); an unheld role is not.
      this.p.log.warn(`[roles] briefing ${next.name} for ${v.role} failed: ${msg(err)}`)
    }
    this.p.announce(v, announcement(v, next.name, new Date(this.p.now())))
    this.p.log.info(`[roles] ${v.roles.map((r) => r.role).join(' + ')} → ${next.name} (${next.paneId}); lanes moved: ${lanesMoved.join(', ') || 'none'}`)
    return { role: v.role, roles: v.roles.map((r) => r.role), ok: true, successor: next.name, lanesMoved }
  }
}

const msg = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const hhmm = (at: Date): string => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

/** How often the sweep runs. Well under the grace period, so a vacancy is
 *  observed several times before anyone is replaced. */
export const ROLE_WATCHDOG_TICK_MS = 60_000
