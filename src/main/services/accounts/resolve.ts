import { checkSpawnAdmission } from './spawn-admission'
import { claudeModelFamily, commandModel } from '../../../shared/agent-model'
import { extractResumeSessionId } from '../../../shared/splitTree'
import type { AccountPlacement, AccountProfile } from '../../../shared/accounts'

/**
 * Which account a NEW claude pane runs on (§5 "Selection order"). The first
 * rule that yields a profile wins:
 *
 *   1. an explicit `account` (id or label) — unknown refuses, never guesses;
 *   2. a `claude --resume <id>` command resumes where that transcript lives,
 *      because `--resume` only finds a conversation under its own config dir;
 *   3. Fable (576) — an agent launched on a Fable model goes where the Fable placer puts it: the account whose week resets
 *      soonest with room in its Fable share (accounts/routing.ts `pickFableAccount`). No pick, the next rule decides, and
 *      whichever account the rules end on is refused with a reason if a reading shows it has no room (`FablePlacer.refusal`);
 *   4. spread (511) — a worker an AGENT spawns (not a lead) goes where the
 *      placer puts it, when spread is on for its project: least loaded for its
 *      room (accounts/placement.ts). Spread sits behind the founder's
 *      usage-terms acceptance (the provider-policy gate, S0/S6); off, or no
 *      account qualifies, the next rule decides;
 *   5. lineage — the calling agent's PINNED account, so a lead's workers stay
 *      on the lead's subscription. A caller with no pinned account predates
 *      accounts and carries no lineage;
 *   6. the human's current default for new agents.
 */
export interface ResolveDeps {
  resolve(ref: string): AccountProfile | null
  profileForClaudeSession(sessionId: string): AccountProfile | null
  /** The default for new agents that can take work (signed in). */
  defaultId(): string
  /** Why new work must not go to this profile (not signed in), or null.
   *  Required: a caller that forgets it would spawn on a signed-out account. */
  unusable(profile: AccountProfile): string | null
  /** 511: the spread placer for a worker an agent spawns; null = spread is off for that project or nothing
   *  qualifies. Absent = the one the app installed (`setSpreadPlacer`, accounts/placement-host). */
  spread?(req: SpreadRequest): SpreadPick | null
  now?(): number
}

/** Who is spawning (511): a lead keeps today's rules (stable identity); only an agent's non-lead spawn spreads. */
export interface SpawnContext {
  /** An agent pane made this request (its header resolved to a pane). */
  byAgent?: boolean
  /** The spawn is a lead (`lead: true` or a lead role label). */
  lead?: boolean
  projectId?: string | null
  /** The calling agent's PTY session: its project when the request names none. */
  callerSessionId?: string | null
}
export interface SpreadRequest { projectId: string | null; callerSessionId: string | null }
export interface SpreadPick { id: string; why: string; placementId: string }

/** 576: `current` is where the usual rules would put the agent; `lineage` says that is its caller's account. */
export interface FableRequest { current: string; lineage: boolean; lead: boolean; projectId: string | null; callerSessionId: string | null }
export interface FablePick { id: string; why: string }
/** 576, installed by accounts/routing-host. `place` is the preference; `refusal` is the guarantee, asked of the account the
 *  rules finally chose, whichever rule or reroute that was; `book` counts the agent once it is placed. */
export interface FablePlacer {
  place(req: FableRequest): FablePick | null
  refusal(id: string): string | null
  book(id: string): void
}

export type SpawnAccount = { ok: true; id: string; via: AccountPlacement['via']; placement: AccountPlacement } | { ok: false; error: string }

let installedSpread: ((req: SpreadRequest) => SpreadPick | null) | null = null
/** Installed by accounts/placement-host at start; the spawn routes reach it without importing it. */
export function setSpreadPlacer(fn: ((req: SpreadRequest) => SpreadPick | null) | null): void {
  installedSpread = fn
}

let installedWorkingSibling: ((id: string) => string | null) | null = null
/** 685: installed at start (login-stop-host): for a profile whose folder sign-in ran out, the same account's working
 *  folder, else null. Lineage and the default follow it; an explicit account and a resume never do (the caller's
 *  choice, and where the conversation lives). */
export function setWorkingSiblingFinder(fn: ((id: string) => string | null) | null): void {
  installedWorkingSibling = fn
}
const workingFolder = (id: string): string => { try { return installedWorkingSibling?.(id) ?? id } catch { return id } }

let installedFable: FablePlacer | null = null
/** Installed by accounts/routing-host at start, as `setSpreadPlacer` is. */
export function setFablePlacer(placer: FablePlacer | null): void {
  installedFable = placer
}

/** The installed placer, for spawn paths that do not go through resolveSpawnAccount (a graph node, 511 Q4). */
export function placeSpread(req: SpreadRequest): SpreadPick | null {
  return installedSpread?.(req) ?? null
}

export function resolveSpawnAccount(
  input: { account?: unknown; autoCommand?: string; callerAccountId?: string | null; spawn?: SpawnContext },
  deps: ResolveDeps,
): SpawnAccount {
  const at = deps.now?.() ?? Date.now()
  const resumeId = extractResumeSessionId(input.autoCommand)
  const fable = !resumeId && claudeModelFamily(commandModel(input.autoCommand)) === 'fable' ? installedFable : null
  const ok = (id: string, via: AccountPlacement['via'], extra: Partial<AccountPlacement> = {}): SpawnAccount => {
    const check = via === 'resume' || extractResumeSessionId(input.autoCommand) ? null : checkSpawnAdmission(id)
    if (check) {
      if (!check.id || (via !== 'lineage' && via !== 'default')) return { ok: false, error: check.reason }
      const from = id
      id = check.id; via = 'rerouted'; extra = { from, reason: check.reason }
    }
    if (fable) {
      // 576: never past the Fable share on an automatic pick. An account the caller named is their own choice.
      const refused = via === 'explicit' ? null : fable.refusal(id)
      if (refused) return { ok: false, error: refused }
      fable.book(id)
    }
    return { ok: true, id, via, placement: { via, at, ...extra } }
  }
  if (input.account !== undefined && input.account !== null && input.account !== '') {
    if (typeof input.account !== 'string') return { ok: false, error: '`account` must be an account id or label' }
    const profile = deps.resolve(input.account)
    if (!profile) return { ok: false, error: `unknown account "${input.account}" (see workspace.accounts.list)` }
    const problem = deps.unusable(profile)
    return problem ? { ok: false, error: problem } : ok(profile.id, 'explicit')
  }
  if (resumeId) {
    const holder = deps.profileForClaudeSession(resumeId)
    if (holder) {
      // The conversation lives on that account; resuming it anywhere else
      // cannot work, and resuming it on a signed-out account sits on first-run.
      const problem = deps.unusable(holder)
      return problem ? { ok: false, error: problem } : ok(holder.id, 'resume')
    }
  }
  const caller = input.callerAccountId ? deps.resolve(input.callerAccountId) : null
  const lineage = !!caller && !deps.unusable(caller)
  if (fable) {
    const pick = fable.place({ current: lineage ? caller!.id : deps.defaultId(), lineage, lead: !!input.spawn?.lead, projectId: input.spawn?.projectId ?? null, callerSessionId: input.spawn?.callerSessionId ?? null })
    const profile = pick ? deps.resolve(pick.id) : null
    if (pick && profile && !deps.unusable(profile)) {
      // Final admission can still refuse the pick; the usual rules may place it, and their account answers to `refusal` too.
      const placed = ok(profile.id, 'fable', { why: pick.why })
      if (placed.ok) return placed
    }
  }
  const spread = deps.spread ?? installedSpread
  if (spread && input.spawn?.byAgent && !input.spawn.lead) {
    const pick = spread({ projectId: input.spawn.projectId ?? null, callerSessionId: input.spawn.callerSessionId ?? null })
    const profile = pick ? deps.resolve(pick.id) : null
    // The placer already checked sign-in; checked again here so no path can spawn on a signed-out account.
    if (pick && profile && !deps.unusable(profile)) {
      const placed = ok(profile.id, 'spread', { why: pick.why, id: pick.placementId })
      // Spread knows nothing of the Fable share: its pick having no room leaves lineage or the default to try.
      if (placed.ok || !fable) return placed
    }
  }
  if (lineage) return ok(workingFolder(caller!.id), 'lineage')
  return ok(workingFolder(deps.defaultId()), 'default')
}
