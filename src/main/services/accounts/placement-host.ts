import type { IpcMain } from 'electron'
import { ACCOUNT_PLACEMENT_IPC, DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type AccountPlacement, type AccountPlacementMode, type PlacementStatus, type ProjectAccountPlacement } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { getClaudePlanUsageSync, getProjectAccountPlacementSync, setProjectAccountPlacement } from '../settings'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { accountStore } from './profiles'
import { liveAccountGroups } from './account-groups-host'
import { oneProfilePerAccount, canonicalOf } from './account-groups'
import { allAccountFacts } from './account-facts'
import { capacityForProfile } from './capacity-host'
import { storedDefaultId } from './identity-host'
import { pickSpread, type PlacementAccount } from './placement'
import { setSpreadPlacer, type SpreadPick, type SpreadRequest } from './resolve'
import { SpreadRebalancer } from './rebalance'
import { moveAgentToAccount } from './switch-host'
import { clearLimitStop, limitStops } from './limit-stops'

/**
 * 511 — the spread placer, live. Gathers one candidate per account (identity groups summed), counts the agents busy
 * on each, books a reservation per pick, and is installed into resolveSpawnAccount (`setSpreadPlacer`) so the spawn
 * routes reach it without importing it (api-server.ts must not grow identifiers).
 *
 * Reservations are what make a burst one decision: a worker is `starting`, then idle at its prompt until its brief
 * arrives, and only then `working`; quota readings move over minutes. Each pick counts as busy on its account for
 * RESERVE_MS, by its id on the pane (`accountPlacement.id`) once the pane exists and by the ledger before that, so
 * ten spawns in a second land as `planBurst(10)` would (placement-host.test.ts pins it).
 */
const logger = getLogger('accounts')

export const RESERVE_MS = 90_000
/** In a turn (or about to be): load on its account. */
const BUSY_STATES = new Set(['working', 'starting', 'queued', 'blocked'])
/** A pane on one of these screens says its account cannot take work until the human answers it: the sign-in expired,
 *  or (S3) Claude's "Updates to Consumer Terms and Policies" screen, the `terms` kind 509 item 7 detects (ab863721). Its
 *  default Enter accepts the terms with training on, so only the founder answers it; until then no new agent goes there.
 *  Keyed by string: the kind exists once 509 merges, and nothing here depends on its code. */
const BLOCKING_DIALOGS: Record<string, string> = {
  login: 'a pane on it is at Claude’s sign-in screen',
  terms: 'a pane on it is at Claude’s new-terms screen, waiting for the founder',
}
/** Review r1: Claude stopped a turn on it at its usage limit, and no reading since says it has room again. */
export const LIMIT_STOPPED = 'Claude stopped a turn on it at its usage limit; no reading since'

export type AccountInput = Omit<PlacementAccount, 'busy' | 'blocked'>

export interface PlacementSnapshot {
  /** One per account: the canonical profile, its facts merged across its directories. */
  accounts: AccountInput[]
  /** profile id → its account's canonical id. */
  canonical(id: string): string
  /** Live Claude panes. */
  panes: Array<{ sessionId: string; formerSessionIds?: string[]; domainId: string | null; accountProfileId: string; state: string; dialog: string | null; placement?: AccountPlacement }>
}

export interface PlacementHostDeps {
  settings(): { policyAcceptedAt: number | null; placement?: AccountPlacementMode }
  projectPlacement(projectId: string | null): AccountPlacementMode | undefined
  snapshot(): PlacementSnapshot
  /** Usage polling is on ("Enable usage"): an account with no reading may take one agent (PM Q3). */
  probeUnknown(): boolean
  now(): number
  /** Review r1: limit stops by profile id (`limit-stops.ts`), and the call that retires one a later reading superseded. */
  limitStops?(): ReadonlyMap<string, number>
  clearLimitStop?(profileId: string, at: number): void
}

export class SpreadPlacer {
  private ledger: Array<{ id: string; account: string; at: number }> = []
  private seq = 0

  constructor(private readonly deps: PlacementHostDeps) {}

  /** Spread is on for this project: its own choice, else the global one; never without the accepted notice. */
  active(projectId: string | null): boolean {
    const s = this.deps.settings()
    if (!s.policyAcceptedAt) return false
    return (this.deps.projectPlacement(projectId) ?? s.placement ?? 'default') === 'spread'
  }

  /** The candidates as the placer sees them now: busy and blocked counted from the live panes and the ledger. */
  inputs(snap: PlacementSnapshot = this.deps.snapshot(), now: number = this.deps.now()): PlacementAccount[] {
    this.ledger = this.ledger.filter((r) => now - r.at < RESERVE_MS)
    const busy = new Map<string, number>()
    const blocked = new Map<string, string>()
    const seen = new Set<string>()
    const bump = (account: string) => busy.set(account, (busy.get(account) ?? 0) + 1)
    for (const p of snap.panes) {
      const account = snap.canonical(p.accountProfileId)
      if (p.placement?.id) seen.add(p.placement.id)
      const reserved = p.placement?.at !== undefined && now - p.placement.at < RESERVE_MS
      if (BUSY_STATES.has(p.state) || reserved) bump(account)
      // 685: a sign-in screen blocks only its own folder; it blocks the account when that folder is the one new work
      // goes to (the canonical one), never a working sibling.
      const why = p.dialog && (p.dialog !== 'login' || account === p.accountProfileId) ? BLOCKING_DIALOGS[p.dialog] : undefined
      if (why) blocked.set(account, why)
    }
    for (const r of this.ledger) if (!seen.has(r.id)) bump(snap.canonical(r.account))
    // Review r1: a limit stop on any directory of an account blocks the whole account until a reading taken after it
    // (the account's freshest, across its directories) supersedes it; that reading's own numbers then judge it. A
    // reading from before the stop lags: still "62 % left" is no proof the account can take work. Time passing is not
    // a reading either (review r2): no reading, or only older ones, keeps it blocked however long ago the stop was.
    for (const [profileId, at] of this.deps.limitStops?.() ?? []) {
      const account = snap.canonical(profileId)
      const observedAt = snap.accounts.find((a) => a.id === account)?.observedAt ?? null
      if (observedAt !== null && observedAt > at) this.deps.clearLimitStop?.(profileId, at)
      else blocked.set(account, LIMIT_STOPPED)
    }
    return snap.accounts.map((a) => ({ ...a, busy: busy.get(a.id) ?? 0, blocked: blocked.get(a.id) ?? null }))
  }

  /** Where a worker spawned for `req` goes, booked; null when spread is off for its project or nothing qualifies. */
  place(req: SpreadRequest): SpreadPick | null {
    // Off is the common case (S1 review note): decide it before reading any account facts. Only a request with no
    // project, under an accepted notice, needs the panes to learn the caller's project.
    if (!this.deps.settings().policyAcceptedAt) return null
    if (req.projectId !== null && !this.active(req.projectId)) return null
    const snap = this.deps.snapshot()
    const projectId = req.projectId ?? (req.callerSessionId ? snap.panes.find((p) => p.sessionId === req.callerSessionId || p.formerSessionIds?.includes(req.callerSessionId!))?.domainId ?? null : null)
    if (!this.active(projectId)) return null
    const now = this.deps.now()
    const pick = pickSpread(this.inputs(snap, now), { now, probeUnknown: this.deps.probeUnknown() })
    if (!pick) {
      logger.info(`spread: no account qualifies for a new worker${projectId ? ` in ${projectId}` : ''}; the usual rule decides`)
      return null
    }
    const placementId = `pl_${now.toString(36)}_${(++this.seq).toString(36)}`
    this.ledger.push({ id: placementId, account: pick.id, at: now })
    logger.info(`spread: new worker → ${pick.id} (${pick.why})`)
    return { id: pick.id, why: pick.why, placementId }
  }

  /** Where the next worker would go, without booking it (the accounts panel). */
  preview(): { id: string; why: string } | null {
    const now = this.deps.now()
    return pickSpread(this.inputs(this.deps.snapshot(), now), { now, probeUnknown: this.deps.probeUnknown() })
  }

  /** S4: what Settings, Project settings and the accounts chips show. Reads account facts only while spread is on. */
  status(projectId: string | null = null): PlacementStatus {
    const s = this.deps.settings()
    const on = this.active(projectId)
    return {
      accepted: !!s.policyAcceptedAt,
      mode: s.placement ?? 'default',
      ...(projectId ? { project: this.deps.projectPlacement(projectId) ?? 'inherit' } : {}),
      on,
      next: on ? this.preview() : null,
    }
  }

  /** Test hook. */
  reservations(): ReadonlyArray<{ id: string; account: string; at: number }> { return this.ledger }
}

let placer: SpreadPlacer | null = null

/** The app's placer over the live stores. */
export function spreadPlacer(): SpreadPlacer {
  if (placer) return placer
  placer = new SpreadPlacer({
    settings: () => accountStore().autoSwitch(),
    projectPlacement: (id) => getProjectAccountPlacementSync(id),
    probeUnknown: () => getClaudePlanUsageSync(),
    now: () => Date.now(),
    limitStops: () => limitStops(),
    clearLimitStop: (id, at) => clearLimitStop(id, at),
    snapshot: () => {
      const groups = liveAccountGroups()
      const profiles = accountStore().snapshot().profiles
      const facts = allAccountFacts()
      const defaultAccount = canonicalOf(groups, storedDefaultId())
      const accounts = oneProfilePerAccount(groups, profiles).map((p): AccountInput => {
        // The account's quota is its freshest reading across its directories (routing-host does the same).
        let best = facts.get(p.id) ?? null
        for (const m of groups.members.get(p.id) ?? [p.id]) {
          const f = facts.get(m)
          if (f && f.observedAt !== null && (best?.observedAt ?? -1) < f.observedAt) best = f
        }
        const cap = capacityForProfile(p.id)
        return {
          id: p.id, label: p.label, isDefault: p.id === defaultAccount,
          // 685: a folder whose sign-in ran out is no candidate (canonical is the working folder when one exists).
          signedIn: facts.get(p.id)?.signedIn === true && loginExpiryOf(p) === null,
          weekLeftPercent: best?.weekLeftPercent ?? null, fiveHourLeftPercent: best?.fiveHourLeftPercent ?? null, stale: best?.stale === true,
          fiveHourFillsAt: cap?.fiveHourFillsAt ?? null, wallAt: cap?.wallAt ?? null,
          budget5hTokens: cap?.budget5h?.tokens ?? null, weekTokensLeft: cap?.tokensLeft ?? null,
          observedAt: best?.observedAt ?? null,
        }
      })
      const states = ptyManager.getAgentStates()
      const panes = tabStore.listActiveAgentPanes().filter((p) => p.kind === 'claude').map((p) => ({
        sessionId: p.sessionId, formerSessionIds: p.formerSessionIds, domainId: p.domainId,
        accountProfileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID,
        state: states[p.sessionId] ?? 'gone',
        dialog: ptyManager.agentDialog(p.sessionId)?.kind ?? null,
        placement: p.accountPlacement,
      }))
      return { accounts, panes, canonical: (id) => canonicalOf(groups, id) }
    },
  })
  return placer
}

let rebalancer: SpreadRebalancer | null = null
/** S2: the app's rebalancer: idle spread panes off an account near its 5-hour wall, through switch-host's safe move. */
export function spreadRebalancer(): SpreadRebalancer {
  if (rebalancer) return rebalancer
  const p = spreadPlacer()
  rebalancer = new SpreadRebalancer({
    inputs: () => p.inputs(),
    panes: () => {
      const groups = liveAccountGroups()
      return tabStore.listActiveAgentPanes().filter((x) => x.kind === 'claude').map((x) => {
        const snap = ptyManager.getMoveSnapshot(x.sessionId)
        return {
          paneId: x.paneId, sessionId: x.sessionId, domainId: x.domainId,
          account: canonicalOf(groups, x.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID),
          placement: x.accountPlacement, movedAt: x.accountMovedAt,
          state: snap?.state ?? 'gone', draft: snap?.draft ?? true,
        }
      })
    },
    active: (projectId) => p.active(projectId),
    probeUnknown: () => getClaudePlanUsageSync(),
    stateOf: (sessionId) => ptyManager.getMoveSnapshot(sessionId),
    move: async (m) => {
      const r = await moveAgentToAccount({ paneId: m.paneId, account: m.toId, reason: 'rebalance', placementWhy: m.why })
      if (r.ok) logger.info(`spread: rebalanced pane ${m.paneId} ${m.fromId} → ${m.toId} (${m.why})`)
      else logger.info(`spread: rebalance of pane ${m.paneId} → ${m.toId} refused: ${r.error ?? 'unknown'}`)
      return r.ok ? { ok: true } : { ok: false, error: r.error }
    },
    now: () => Date.now(),
  })
  return rebalancer
}

/** How often the rebalance looks; it does nothing unless an idle spread pane sits on an account near its wall. */
export const REBALANCE_EVERY_MS = 60_000
let rebalanceTimer: ReturnType<typeof setInterval> | null = null

export function startSpreadPlacement(): void {
  setSpreadPlacer((req) => spreadPlacer().place(req))
  if (rebalanceTimer) return
  rebalanceTimer = setInterval(() => {
    if (!accountStore().autoSwitch().policyAcceptedAt) return
    void spreadRebalancer().evaluate().catch((err) => logger.warn(`spread rebalance failed: ${err}`))
  }, REBALANCE_EVERY_MS)
  rebalanceTimer.unref?.()
}

export function stopSpreadPlacement(): void {
  setSpreadPlacer(null)
  if (rebalanceTimer) clearInterval(rebalanceTimer)
  rebalanceTimer = null
}

/** S4: a project's own choice. 'spread' needs the accepted notice, like the global switch (`profiles.ts setAutoSwitch`). */
export async function setProjectPlacement(projectId: string, mode: ProjectAccountPlacement, deps: { accepted(): boolean; save(projectId: string, mode: ProjectAccountPlacement): Promise<unknown> } = {
  accepted: () => !!accountStore().autoSwitch().policyAcceptedAt,
  save: setProjectAccountPlacement,
}): Promise<void> {
  if (mode === 'spread' && !deps.accepted()) throw new Error('accept the usage-terms notice in Settings → Accounts before spreading agents across accounts')
  await deps.save(projectId, mode)
}

export function registerPlacementHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  const projectOf = (input: { projectId?: unknown } | null) => (typeof input?.projectId === 'string' && input.projectId ? input.projectId : null)
  ipc.handle(ACCOUNT_PLACEMENT_IPC.status, (_e, input: { projectId?: unknown } | null) => spreadPlacer().status(projectOf(input)))
  ipc.handle(ACCOUNT_PLACEMENT_IPC.setProject, async (_e, input: { projectId?: unknown; mode?: unknown } | null) => {
    const projectId = projectOf(input)
    try {
      await setProjectPlacement(projectId as string, input?.mode as ProjectAccountPlacement)
      logger.info(`spread: project ${projectId} → ${String(input?.mode)}`)
      return { ok: true, status: spreadPlacer().status(projectId) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), status: spreadPlacer().status(projectId) }
    }
  })
}

/** Test hook. */
export function __resetSpreadPlacer(): void { placer = null; rebalancer = null }
