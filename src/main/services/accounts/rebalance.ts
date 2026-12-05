/**
 * 511 S2 — gentle rebalance. An IDLE pane the spread placer put on an account that is now near its 5-hour wall moves,
 * at its stopping point, to the account the placer would pick for it. Never a working turn, a drafting human, a pane
 * someone else placed (any other move rewrites its placement to 'moved'), or a project where spread is off.
 *
 * Moves are not free: the first turn on the new account re-reads the conversation uncached (CLAUDE.md "Quiet moves").
 * So: only off an account near its wall (`nearFiveHourWall`, which the placer also never targets, so nothing
 * ping-pongs), only a pane that has not moved for MOVE_COOLDOWN_MS, at most MAX_MOVES_PER_ACCOUNT per RATE_WINDOW_MS
 * from one account, and the actual move goes through switch-host, which refuses unless the turn has ended.
 */
import type { AccountPlacement } from '../../../shared/accounts'
import { nearFiveHourWall, notACandidate, planBurst, type PlacementAccount, type PlacementOptions } from './placement'

export const MOVE_COOLDOWN_MS = 30 * 60_000
export const RATE_WINDOW_MS = 10 * 60_000
export const MAX_MOVES_PER_ACCOUNT = 2
/** At a stopping point: the turn ended and nothing runs in it. `monitoring` has armed work; it stays. */
const STOPPED = new Set(['idle', 'awaiting'])

const MOVED_BY: Record<string, string> = {
  manual: 'moved here by hand', 'when-idle': 'moved here at its idle moment', 'auto-limit': 'moved here by automatic moves (limit hit)',
  'auto-threshold': 'moved here by automatic moves (near limit)', undo: 'moved back (undo)',
}
/** The placement a pane carries after a move: a rebalance keeps it spread (with its why); anything else placed it.
 *  652: a lead's card-free move of its own agent names the lead (`why`), so the agent shows who moved it. */
export function placementAfterMove(reason: string | undefined, why: string | undefined, at: number): AccountPlacement {
  if (reason === 'rebalance') return { via: 'spread', at, ...(why ? { why } : {}) }
  return { via: 'moved', at, why: why ?? MOVED_BY[reason ?? 'manual'] ?? 'moved here' }
}

export interface RebalancePane {
  paneId: string
  sessionId: string
  /** Canonical account it runs on. */
  account: string
  domainId: string | null
  placement?: AccountPlacement
  /** When it last moved account (any reason). */
  movedAt?: number
  state: string
  draft: boolean
}

export interface RebalanceMove { paneId: string; sessionId: string; fromId: string; toId: string; why: string }

/**
 * The moves to make now, in order. `recent` = rebalance moves already made from each account inside RATE_WINDOW_MS.
 * Each planned move raises its target's load before the next, like a burst (`planBurst`).
 */
export function planRebalance(input: {
  accounts: PlacementAccount[]
  panes: RebalancePane[]
  active(projectId: string | null): boolean
  recent: Map<string, number>
  opts: PlacementOptions
}): RebalanceMove[] {
  const { now } = input.opts
  const sources = new Map(input.accounts.filter((a) => nearFiveHourWall(a, now)).map((a) => [a.id, a]))
  if (!sources.size) return []
  const accounts = input.accounts.map((a) => ({ ...a }))
  const moves: RebalanceMove[] = []
  const budget = new Map([...sources.keys()].map((id) => [id, MAX_MOVES_PER_ACCOUNT - (input.recent.get(id) ?? 0)]))
  for (const p of input.panes) {
    const from = sources.get(p.account)
    if (!from || (budget.get(p.account) ?? 0) <= 0) continue
    if (p.placement?.via !== 'spread' || !STOPPED.has(p.state) || p.draft) continue
    if (p.movedAt !== undefined && now - p.movedAt < MOVE_COOLDOWN_MS) continue
    if (!input.active(p.domainId)) continue
    const pick = planBurst(accounts.filter((a) => a.id !== p.account), 1, input.opts)[0]
    if (!pick) continue
    moves.push({ paneId: p.paneId, sessionId: p.sessionId, fromId: p.account, toId: pick.id, why: `rebalanced off ${from.label}, near its 5-hour limit; ${pick.why}` })
    budget.set(p.account, budget.get(p.account)! - 1)
    accounts.find((a) => a.id === pick.id)!.busy++
  }
  return moves
}

export interface RebalanceDeps {
  inputs(): PlacementAccount[]
  panes(): RebalancePane[]
  active(projectId: string | null): boolean
  probeUnknown(): boolean
  /** The pane's state right now (re-checked before each move); null = gone. */
  stateOf(sessionId: string): { state: string; draft: boolean } | null
  /** The safe move (switch-host): refuses unless the turn ended. On success it records the new placement. */
  move(m: RebalanceMove): Promise<{ ok: boolean; error?: string }>
  now(): number
}

export class SpreadRebalancer {
  private running = false
  private log: Array<{ from: string; at: number }> = []

  constructor(private readonly deps: RebalanceDeps) {}

  /** One pass. Non-reentrant; returns the moves that landed. */
  async evaluate(): Promise<RebalanceMove[]> {
    if (this.running) return []
    this.running = true
    try {
      const now = this.deps.now()
      this.log = this.log.filter((l) => now - l.at < RATE_WINDOW_MS)
      const recent = new Map<string, number>()
      for (const l of this.log) recent.set(l.from, (recent.get(l.from) ?? 0) + 1)
      // Cheap first: no idle spread pane, no account facts read at all (this runs every minute).
      const panes = this.deps.panes()
      if (!panes.some((p) => p.placement?.via === 'spread' && STOPPED.has(p.state))) return []
      const plan = planRebalance({ accounts: this.deps.inputs(), panes, active: (id) => this.deps.active(id), recent, opts: { now, probeUnknown: this.deps.probeUnknown() } })
      const landed: RebalanceMove[] = []
      for (const m of plan) {
        // Re-checked at the moment of the move: a pane that started a turn or got a draft since the plan stays.
        const s = this.deps.stateOf(m.sessionId)
        if (!s || !STOPPED.has(s.state) || s.draft) continue
        // Review r1: so is the target, after every awaited move before it: an account that meanwhile showed the terms
        // screen, hit its limit or signed out gets none of the remaining panes (the next pass plans them again).
        const target = this.deps.inputs().find((a) => a.id === m.toId)
        if (!target || notACandidate(target, this.deps.now())) continue
        const r = await this.deps.move(m)
        if (!r.ok) continue
        this.log.push({ from: m.fromId, at: this.deps.now() })
        landed.push(m)
      }
      return landed
    } finally {
      this.running = false
    }
  }
}
