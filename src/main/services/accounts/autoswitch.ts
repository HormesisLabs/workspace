import { LOW_QUOTA_PERCENT } from './account-headroom'
import { MOVE_FAILED_RETRY_MS } from './move-cooldown'
import type { AccountProfile, AutoSwitchSettings } from '../../../shared/accounts'
import type { AgentPaneState } from '../../../shared/agent-busy'

/**
 * Automatic moves between accounts (accounts-auto slice B). OPT-IN: nothing
 * here acts unless the founder enabled it, accepted the usage-terms notice, and
 * put at least two accounts in the group (or chose "All signed-in accounts", 652).
 *
 * Triggers, per account, from FRESH evidence only:
 *   - a turn failed on a usage/rate limit (Claude `StopFailure`), or
 *   - a fresh plan reading at or over the threshold on the 5-hour or weekly window.
 * Unknown or stale quota never triggers, and never counts as headroom.
 *
 * Action: idle agents (turn ended, no human draft) on the exhausted account move
 * — with the existing context-preserving switch — to the group account with the
 * MOST fresh headroom. A limit-failed turn is re-sent once after its move. New
 * agents are routed the same way. Never a working agent; if no account has
 * known headroom, nothing moves and the founder is told.
 */

export type LimitError = 'rate_limit' | 'usage_limit' | 'overloaded' | string

/** Error classes that mean "this ACCOUNT is out", as opposed to a provider blip. */
export function isAccountLimitError(error: LimitError): boolean {
  return /rate.?limit|usage.?limit|quota|limit_reached|billing/i.test(error) && !/overload/i.test(error)
}

export interface ResendDeps {
  /** The pane's live state and WS-027 draft fact (null: no live agent). */
  snapshot(): { state: AgentPaneState; draft: boolean } | null
  transcriptTail(): Promise<string[] | null>
  type(text: string): Promise<void>
  sleep(ms: number): Promise<void>
}

/**
 * Re-send a limit-failed prompt through the draft-safe rule: wait for the
 * moved agent to be at its prompt (bounded), never type over a human draft
 * (checked again right before typing), and re-read the transcript so only a
 * tail that still ends on the limit error is re-sent.
 */
export async function resendWhenSafe(deps: ResendDeps, opts: { waitMs?: number; stepMs?: number } = {}): Promise<boolean> {
  const step = opts.stepMs ?? 1000
  for (let waited = 0; ; waited += step) {
    const snap = deps.snapshot()
    if (!snap || snap.draft) return false
    if (snap.state === 'idle' || snap.state === 'awaiting') break
    if (snap.state !== 'starting' || waited >= (opts.waitMs ?? 60_000)) return false
    await deps.sleep(step)
  }
  const lines = await deps.transcriptTail()
  const prompt = lines ? lastUnansweredPrompt(lines) : null
  if (!prompt) return false
  const snap = deps.snapshot()
  if (!snap || snap.draft || !(snap.state === 'idle' || snap.state === 'awaiting')) return false
  await deps.type(prompt)
  return true
}

export interface StopFailureDeps {
  /** Claude's conversation id of the pane whose PTY session is `paneId`, or null when unknown. */
  paneClaudeSessionId(paneId: string): string | null
  /** Settle the pane like a Stop hook (the turn is over). */
  settle(paneId: string): void
  trigger(paneId: string, error: string): void
}

/**
 * A StopFailure hook event, accepted only from the pane's OWN conversation: a
 * nested `claude` started inside a pane inherits its HORMESIS_PANE_ID (and may
 * run on another account), so the pane id alone does not say whose turn failed.
 * Unknown conversation id → ignored. Returns whether it was accepted.
 */
export function acceptStopFailure(body: { paneId?: unknown; sessionId?: unknown; error?: unknown }, deps: StopFailureDeps): boolean {
  if (typeof body.paneId !== 'string' || typeof body.sessionId !== 'string' || !body.sessionId || typeof body.error !== 'string') return false
  const own = deps.paneClaudeSessionId(body.paneId)
  if (!own || own !== body.sessionId) return false
  deps.settle(body.paneId)
  deps.trigger(body.paneId, body.error)
  return true
}

/** What an AGENT (API/MCP) may change: only turning automatic moves OFF.
 *  Enabling, the group and the threshold are the founder's, in Settings. */
export function agentAutoSwitchPatchAllowed(body: unknown): boolean {
  return !!body && typeof body === 'object' && Object.keys(body).length === 1 && (body as { enabled?: unknown }).enabled === false
}

export interface QuotaView {
  /** Highest used % across unexpired windows of a FRESH reading. */
  usedMax: number
  observedAt: number
  /** The window holding `usedMax` (for the notice: "weekly limit"). */
  window?: 'five_hour' | 'seven_day'
}

export interface AutoPane {
  paneId: string
  sessionId: string
  title: string
  accountProfileId: string
  state: AgentPaneState
  draft: boolean
  /** 688: when the pane stopped at its usage limit (the transcript's stop, as Health reads it); absent while it has not. */
  limitStopAt?: number
}

export interface AutoMoveResult {
  ok: boolean
  error?: string
  /** 686b r3 (the agent's r2 #2): the switch's failure code and, for `cooldown`, when the pane may move again. */
  code?: string
  retryAfter?: number
}

/** Refusals that clear by themselves (nothing released): they never start or extend a pane's failure wait. */
const AUTO_WAIT_CODES: ReadonlySet<string> = new Set(['turn', 'draft', 'subagent', 'in-progress', 'pane-changed', 'delivering'])

export interface AutoSwitchDeps {
  settings(): AutoSwitchSettings
  profiles(): AccountProfile[]
  /** Signed in and able to take work. */
  usable(profile: AccountProfile): boolean
  /** Fresh quota for an account, or null when unknown/stale. */
  quota(profileId: string): QuotaView | null
  /** Two profile directories signed in as the same Claude account are ONE account: never a
   *  target for each other, never two quotas (account-groups). Absent = every profile is its own. */
  sameAccount?(a: string, b: string): boolean
  /** R5c: when the account's week hits 100 % at the current burn (capacity), null = no wall in sight. */
  wallAt?(profileId: string): number | null
  panes(): AutoPane[]
  move(paneId: string, toProfileId: string, reason: 'auto-limit' | 'auto-threshold' | 'undo'): Promise<AutoMoveResult>
  /** Re-send the prompt of a turn that failed on the limit; true if typed. */
  resend(paneId: string): Promise<boolean>
  /** 511 (review r1): told of EVERY limit stop, automatic moves on or off (the spread placer blocks the account). */
  onLimitStop?(profileId: string, at: number): void
  notify(n: AutoSwitchNotice): void
  now(): number
}

export type AutoSwitchNotice =
  | { kind: 'moved'; batchId: string; fromLabel: string; toLabel: string; count: number; reason: 'auto-limit' | 'auto-threshold'; window?: 'five_hour' | 'seven_day' }
  | { kind: 'no-headroom'; fromLabel: string; reason: 'auto-limit' | 'auto-threshold' }

/** 555 r2: why automatic moves will not take a stopped pane off its account (null from `reliefBlocker`: they will). */
export type ReliefBlocker = 'off' | 'outside-group' | 'not-out' | 'no-room' | 'placed' | 'not-idle' | 'move-failed'

/** R5c: an account whose wall is within this horizon is exhausted for auto-switch. */
export const WALL_HORIZON_MS = 2 * 3600_000
/** A limit failure counts for this long (a new reading or reset clears it sooner). */
export const LIMIT_FRESH_MS = 30 * 60_000
/** 686: a failed automatic move of a pane is retried from the same account no sooner than this. */
/** 686b r2: the same wait as every scheduled move (`move-cooldown.ts`). */
export const FAILED_MOVE_RETRY_MS = MOVE_FAILED_RETRY_MS
/** A pane's limit-failed turn is re-sent only this soon after the failure. */
export const RESEND_FRESH_MS = 10 * 60_000
/** At most one "no headroom" notice per account per this long. */
export const NO_HEADROOM_NOTICE_MS = 30 * 60_000

export interface Batch {
  id: string
  fromId: string
  toId: string
  paneIds: string[]
  at: number
}

export class AutoSwitchController {
  private limitFailures = new Map<string, number>() // profileId → at
  private limitFailedPanes = new Map<string, number>() // paneId → at (turn failed on the limit)
  private resent = new Set<string>() // paneId|failureAt: re-sent once
  private busy = new Set<string>() // profileIds being evaluated
  private noHeadroomAt = new Map<string, number>()
  private batches: Batch[] = []
  /** Panes a HUMAN placed (Undo, or a move from the menu/details): never moved
   *  automatically off that account until the human moves them again, or the
   *  account shows a fresh reading under the threshold after the placement
   *  (it recovered). paneId → { accountId, at }. */
  private undone = new Map<string, { accountId: string; at: number }>()
  /** 555 r2: panes whose last automatic move off an account failed: paneId → that account. */
  private failedMoves = new Map<string, { profileId: string; at: number }>()
  private seq = 0

  constructor(private readonly deps: AutoSwitchDeps) {}

  private active(): AutoSwitchSettings | null {
    const s = this.deps.settings()
    return s.enabled && s.policyAcceptedAt && (s.allAccounts === true || s.profileIds.length >= 2) ? s : null
  }

  /** 652 (card 24be0dbd): with `allAccounts` the group is every account Workspace knows, as source and as target;
   *  `pickTarget` still takes only a signed-in one (`usable`) with fresh room above the 10 % floor. */
  private inGroup(s: AutoSwitchSettings, profileId: string): boolean {
    return s.allAccounts === true ? this.deps.profiles().some((p) => p.id === profileId) : s.profileIds.includes(profileId)
  }

  /** Why an account counts as exhausted right now, or null. Fresh evidence only. */
  exhausted(profileId: string): 'auto-limit' | 'auto-threshold' | null {
    const s = this.active()
    if (!s || !this.inGroup(s, profileId)) return null
    const q = this.deps.quota(profileId)
    const failedAt = this.limitFailures.get(profileId)
    // A fresh reading AFTER the failure that is under the threshold means the
    // limit has cleared (reset); otherwise the failure stands for a while.
    if (failedAt && this.deps.now() - failedAt < LIMIT_FRESH_MS && !(q && q.observedAt > failedAt && q.usedMax < s.thresholdPercent)) return 'auto-limit'
    if (q && q.usedMax >= s.thresholdPercent) return 'auto-threshold'
    // R5c: a wall within the horizon counts as exhausted — idle agents leave before it, not after.
    const wall = this.deps.wallAt?.(profileId)
    if (wall != null && wall - this.deps.now() < WALL_HORIZON_MS) return 'auto-threshold'
    return null
  }

  /** The group account with the most FRESH headroom, excluding `fromId`. Null
   *  when no account has known headroom (unknown/stale never qualifies). */
  pickTarget(fromId: string): AccountProfile | null {
    const s = this.active()
    if (!s) return null
    let best: { p: AccountProfile; headroom: number } | null = null
    for (const p of this.deps.profiles()) {
      if (p.id === fromId || !this.inGroup(s, p.id) || !this.deps.usable(p)) continue
      if (this.deps.sameAccount?.(fromId, p.id)) continue // the same account on another directory: same quota
      if (this.exhausted(p.id)) continue
      const q = this.deps.quota(p.id)
      if (!q) continue
      const headroom = 100 - q.usedMax
      // An account nearly out of its window is no target either (the human's < 10 % gate, account-headroom).
      if (headroom < LOW_QUOTA_PERCENT) continue
      if (!best || headroom > best.headroom) best = { p, headroom }
    }
    return best?.p ?? null
  }

  /**
   * 555 (a), r2 (Codex REVIEW r1, fix 2): will automatic moves take THIS stopped pane off `profileId`? Null = yes: the
   * feature is on, the account is in its group and counts as exhausted, a group account has fresh room, and the pane is
   * one `evaluate` moves (`movable`: at its prompt, no draft, not placed there by a human) whose last automatic move off
   * this account did not fail. Account headroom alone is no relief. Anything else names why not, and the founder is told
   * (err loud, never silent).
   */
  reliefBlocker(profileId: string, paneId: string): ReliefBlocker | null {
    const s = this.active()
    if (!s) return 'off'
    if (!this.inGroup(s, profileId)) return 'outside-group'
    const pane = this.deps.panes().find((p) => p.paneId === paneId)
    // 688: only a pane stopped at its limit moves (what `evaluate` takes), whatever the account's percentage says.
    if (pane && pane.accountProfileId === profileId && !this.stoppedAtLimit(pane, profileId)) return 'not-out'
    if (this.pickTarget(profileId) === null) return 'no-room'
    if (this.undone.get(paneId)?.accountId === profileId) return 'placed'
    if (!pane || pane.accountProfileId !== profileId || !this.movable(pane, profileId)) return 'not-idle'
    if (this.failedMoves.get(paneId)?.profileId === profileId) return 'move-failed'
    return null
  }

  canRelieve(profileId: string, paneId: string): boolean {
    return this.reliefBlocker(profileId, paneId) === null
  }

  /** What `evaluate` moves off `profileId`: a pane at its prompt with no draft, not placed on that account by a human. */
  private movable(p: AutoPane, profileId: string): boolean {
    return (p.state === 'idle' || p.state === 'awaiting') && !p.draft && this.undone.get(p.paneId)?.accountId !== profileId
  }

  /** Account for a NEW agent: the default, unless it is an exhausted group
   *  member and another group account has fresh headroom. */
  routeNewAgent(defaultId: string): string {
    if (!this.exhausted(defaultId)) return defaultId
    return this.pickTarget(defaultId)?.id ?? defaultId
  }

  /** Claude reported a turn that failed with `error` in pane `paneId`. */
  async onStopFailure(paneId: string, error: LimitError): Promise<Batch | null> {
    if (!isAccountLimitError(error)) return null
    const pane = this.deps.panes().find((p) => p.sessionId === paneId || p.paneId === paneId)
    if (!pane) return null
    const at = this.deps.now()
    // 511 (review r1): spread placement blocks this account whether or not automatic moves are on.
    this.deps.onLimitStop?.(pane.accountProfileId, at)
    // Nothing is recorded here while the feature is off: a failure from then must
    // not be acted on (or re-sent) when it is turned on later.
    if (!this.active()) return null
    this.limitFailures.set(pane.accountProfileId, at)
    this.limitFailedPanes.set(pane.paneId, at)
    return this.evaluate(pane.accountProfileId)
  }

  /** New plan readings arrived: evaluate every group account. */
  async onReadings(): Promise<Batch[]> {
    const s = this.active()
    if (!s) return []
    const out: Batch[] = []
    for (const id of s.allAccounts === true ? this.deps.profiles().map((p) => p.id) : s.profileIds) {
      const b = await this.evaluate(id)
      if (b) out.push(b)
    }
    return out
  }

  /** 688 (founder, 23 Nov: "we must make it so we only switch when they're outta tokens"): is this pane stopped at its
   *  usage limit, on evidence still standing? Its own limit failure (StopFailure, fresh) or the transcript's stop, and no
   *  reading of its account taken AFTER the stop under the threshold (the limit reset). */
  private stoppedAtLimit(p: AutoPane, profileId: string): boolean {
    const s = this.active()
    // A StopFailure counts for LIMIT_FRESH_MS; the transcript's stop is the pane's state now (Health re-reads it and clears
    // it when the agent recovers), so it counts until a later reading says the account has room again.
    const failed = this.limitFailedPanes.get(p.paneId)
    const at = Math.max(failed !== undefined && this.deps.now() - failed < LIMIT_FRESH_MS ? failed : 0, p.limitStopAt ?? 0)
    if (!s || !at) return false
    const q = this.deps.quota(profileId)
    return !(q && q.observedAt > at && q.usedMax < s.thresholdPercent)
  }

  /** 688: move the agents on `profileId` that are STOPPED at their usage limit, and only those. Never pre-emptively at a
   *  percentage or a projected wall: a move to another login loses the agent's preserved thinking and makes it re-read
   *  the whole session, so an agent that can still work stays where it is. (Before 688 every idle agent left an account
   *  at the threshold, 95 %.) The threshold still keeps such an account from being a TARGET and routes NEW agents away
   *  from it (`pickTarget`, `routeNewAgent`: placement, not a move). Idempotent and non-reentrant per account. */
  async evaluate(profileId: string): Promise<Batch | null> {
    this.releaseRecovered(profileId)
    if (this.busy.has(profileId) || !this.active() || !this.inGroup(this.active()!, profileId)) return null
    const reason = 'auto-limit' as const
    const profiles = this.deps.profiles()
    const from = profiles.find((p) => p.id === profileId)
    if (!from) return null
    // 686 (release344, the PM restarted every 7–15 s): a pane whose automatic move off this account failed is not tried
    // again for FAILED_MOVE_RETRY_MS. A failed move could release and relaunch it; retrying on every plan reading killed
    // the agent each time it came back idle. A move of it that succeeds clears the mark (555 r2: relief stays blocked).
    const retryable = (paneId: string) => { const f = this.failedMoves.get(paneId); return !f || f.profileId !== profileId || this.deps.now() - f.at >= FAILED_MOVE_RETRY_MS }
    const candidates = this.deps.panes().filter((p) => p.accountProfileId === profileId && this.movable(p, profileId) && retryable(p.paneId) && this.stoppedAtLimit(p, profileId))
    if (!candidates.length) return null
    const target = this.pickTarget(profileId)
    if (!target) {
      const last = this.noHeadroomAt.get(profileId)
      if (last === undefined || this.deps.now() - last >= NO_HEADROOM_NOTICE_MS) {
        this.noHeadroomAt.set(profileId, this.deps.now())
        this.deps.notify({ kind: 'no-headroom', fromLabel: from.label, reason })
      }
      return null
    }
    this.busy.add(profileId)
    try {
      const moved: string[] = []
      for (const pane of candidates) {
        // Re-check at the moment of the move: never a pane that started working.
        const now = this.deps.panes().find((p) => p.paneId === pane.paneId)
        if (!now || now.accountProfileId !== profileId || !this.movable(now, profileId) || !retryable(now.paneId) || !this.stoppedAtLimit(now, profileId)) continue
        // 686 r2 (the agent's r1 #3): a move that throws (its rollback could not relaunch) counts as failed too, for this pane
        // only: the others on the account are still tried, and this one waits out FAILED_MOVE_RETRY_MS.
        const r = await this.deps.move(pane.paneId, target.id, reason).catch((err: unknown): AutoMoveResult => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
        // 555 r2: a failed move leaves the pane stopped; until a move of it succeeds it is the founder's to place.
        if (!r.ok) {
          // 686b r3 (the agent's r2 #2): only a real failure starts the wait. A `cooldown` keeps the deadline the failure set
          // (the next try is the first reading at or after it), and a wait code is no failure at all.
          if (r.code === 'cooldown') this.failedMoves.set(pane.paneId, { profileId, at: (r.retryAfter ?? this.deps.now() + FAILED_MOVE_RETRY_MS) - FAILED_MOVE_RETRY_MS })
          else if (!r.code || !AUTO_WAIT_CODES.has(r.code)) this.failedMoves.set(pane.paneId, { profileId, at: this.deps.now() })
          continue
        }
        this.failedMoves.delete(pane.paneId)
        moved.push(pane.paneId)
        const failedAt = this.limitFailedPanes.get(pane.paneId)
        this.limitFailedPanes.delete(pane.paneId)
        const key = `${pane.paneId}|${failedAt}`
        if (failedAt && this.deps.now() - failedAt < RESEND_FRESH_MS && !this.resent.has(key)) {
          this.resent.add(key)
          await this.deps.resend(pane.paneId).catch(() => false)
        }
      }
      if (!moved.length) return null
      const batch: Batch = { id: `auto-${this.deps.now()}-${++this.seq}`, fromId: profileId, toId: target.id, paneIds: moved, at: this.deps.now() }
      this.batches = [...this.batches, batch].slice(-50)
      const window = this.deps.quota(profileId)?.window
      this.deps.notify({ kind: 'moved', batchId: batch.id, fromLabel: from.label, toLabel: target.label, count: moved.length, reason, ...(window ? { window } : {}) })
      return batch
    } finally {
      this.busy.delete(profileId)
    }
  }

  /** A HUMAN moved this pane to `toId` (menu/details): respect the placement. */
  noteHumanMove(paneId: string, toId: string): void {
    this.undone.set(paneId, { accountId: toId, at: this.deps.now() })
  }

  /** Undone panes on an account that has since shown a fresh reading under the
   *  threshold are eligible again: the account recovered after the undo. */
  private releaseRecovered(profileId: string): void {
    const s = this.active()
    const q = this.deps.quota(profileId)
    if (!s || !q || q.usedMax >= s.thresholdPercent) return
    for (const [paneId, u] of this.undone) {
      if (u.accountId === profileId && q.observedAt > u.at) this.undone.delete(paneId)
    }
  }

  /** Move a batch back (the toast's Undo). Idle agents only, like any move. */
  async undo(batchId: string): Promise<number> {
    const batch = this.batches.find((b) => b.id === batchId)
    if (!batch) return 0
    let n = 0
    for (const paneId of batch.paneIds) {
      const pane = this.deps.panes().find((p) => p.paneId === paneId)
      if (!pane || pane.accountProfileId !== batch.toId) continue
      if ((await this.deps.move(paneId, batch.fromId, 'undo')).ok) {
        n++
        this.undone.set(paneId, { accountId: batch.fromId, at: this.deps.now() })
        this.limitFailedPanes.delete(paneId)
      }
    }
    this.batches = this.batches.filter((b) => b.id !== batchId)
    return n
  }
}

/** Claude's own markers typed into the transcript as user text: never a prompt to re-send. */
const NOT_A_PROMPT = /^\s*(\[Request interrupted|<command-name>|<command-message>|<local-command-|<bash-input>|<bash-stdout>|<task-notification>|<system-reminder>)/

/**
 * The prompt of a turn that FAILED ON THE LIMIT, or null. The transcript tail
 * must be exactly: a human prompt, then only Claude's synthetic API-error
 * record(s) (`isApiErrorMessage`) whose error is an account rate/usage limit,
 * with no user record of any kind after them. Anything else (an answered or
 * interrupted turn, a tool in flight, a different error, a later command)
 * re-sends nothing.
 */
export function lastUnansweredPrompt(lines: string[]): string | null {
  let sawLimitError = false
  for (let i = lines.length - 1; i >= 0; i--) {
    let rec: { type?: string; isMeta?: boolean; isSidechain?: boolean; isApiErrorMessage?: boolean; error?: unknown; message?: { content?: unknown } }
    try { rec = JSON.parse(lines[i]) } catch { continue }
    if (!rec || (rec.type !== 'user' && rec.type !== 'assistant') || rec.isSidechain === true) continue
    const content = rec.message?.content
    const blocks = Array.isArray(content) ? (content as Array<{ type?: string; text?: string }>) : null
    const text = typeof content === 'string' ? content : (blocks ?? []).filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('\n')
    if (rec.type === 'assistant') {
      // Only limit-error records may sit between the prompt and the end.
      if (!rec.isApiErrorMessage || typeof rec.error !== 'string' || !isAccountLimitError(rec.error) || /not your usage limit/i.test(text)) return null
      sawLimitError = true
      continue
    }
    // A user record AFTER the error (a command, a new prompt, a tool result) disqualifies.
    if (!sawLimitError) return null
    if (rec.isMeta) continue
    if (blocks?.some((c) => c?.type === 'tool_result')) return null
    const prompt = text.trim()
    return prompt && !NOT_A_PROMPT.test(prompt) ? prompt : null
  }
  return null
}
