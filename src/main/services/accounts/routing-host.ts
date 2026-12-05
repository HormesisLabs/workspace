import { setSpawnAdmission } from './spawn-admission'
import { DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf } from '../../../shared/accounts'
import { loginStopWords } from '../../../shared/login-stop'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { allAccountFacts, type AccountFacts } from './account-facts'
import { liveAccountGroups } from './account-groups-host'
import { oneProfilePerAccount, canonicalOf, workingSiblingOf } from './account-groups'
import { lowQuotaVerdict } from './account-headroom'
import { setExhaustedPlacer, setHeadroomRouter, signInProblem } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { clearLimitStop, limitStops } from './limit-stops'
import { accountStore } from './profiles'
import { FABLE_SPAWN_POINTS, fableRoom, pickFableAccount, placeOffExhausted, resetWords, routeNewAgentByHeadroom, type ExhaustedPlacement, type RouteCandidate } from './routing'
import { setFablePlacer, type FablePick, type FablePlacer, type FableRequest } from './resolve'
import { FABLE_CAP_PERCENT, fablePercentText } from '../../../shared/fable-share'
import { getProjectAccountPlacementSync } from '../settings'
import { capacityForProfile, capacitySnapshot } from './capacity-host'
import { CAPACITY_STALE_MS } from '../../../shared/capacity-gauge'

/**
 * Installs the quota-aware default (routing.ts) into effectiveDefaultId. It
 * reads the raw per-account facts (never the chips — the chips ask for the
 * default; founder.147's cycle), one candidate per ACCOUNT (two directories of
 * one sign-in are one), and logs a route once per target change.
 */
const logger = getLogger('accounts')
let lastRoute: string | null = null

/** 518 (review r1): a pane on one of these screens says its account cannot take work until the human answers it. The
 *  same table as 511's spread placer (placement-host.ts), keyed by string: `terms` (Claude's "Updates to Consumer
 *  Terms and Policies") is reported once 509 item 7's detector is composed; nothing here depends on its code. */
export const BLOCKING_DIALOGS: Record<string, string> = {
  login: 'has a pane at Claude’s sign-in screen',
  terms: 'has a pane at Claude’s new-terms screen, waiting for the founder',
}
export const LIMIT_STOPPED = 'was stopped at its usage limit, and no reading since says it has room'

/** A reading that proves an account recovered from a limit stop at `stoppedAt`: taken strictly after it, not stale,
 *  and with room (above 0 %) in every window it reports, at least one. */
function showsRecoverySince(r: AccountFacts, stoppedAt: number): boolean {
  if (r.observedAt === null || r.observedAt <= stoppedAt || r.stale) return false
  const windows = [r.weekLeftPercent, r.fiveHourLeftPercent].filter((w): w is number => w !== null)
  return windows.length > 0 && windows.every((w) => w > 0)
}

/** Why an account cannot take a moved node now, or null. Its freshest reading at 0 % of either window, by the move
 *  gate's own rule (account-headroom `lowQuotaVerdict`: a stale reading is not a 0 %); a limit stop no later reading
 *  showed recovery from (`showsRecoverySince`; limit-stops.ts: an older reading lags, time passing is not a reading);
 *  or a pane on it at a screen only the human clears. 525 `humanFirst`: the stop or the screen wins over a 0 % window,
 *  because a reset clears the window but neither of them. */
function blockerOf(fresh: AccountFacts | null, limitStopped: boolean, dialog: 'login' | 'terms' | null, humanFirst = false): RouteCandidate['blocked'] {
  if (humanFirst && limitStopped) return { code: 'limit-stop', words: LIMIT_STOPPED }
  if (humanFirst && dialog) return { code: dialog, words: BLOCKING_DIALOGS[dialog] }
  if (fresh) {
    // Age is not evidence that a used-up provider window reset. Keep the stale label,
    // but retain this blocker until its own reset (or a newer reading replaces it).
    if (fresh.fiveHourLeftPercent === 0 && fresh.fiveHourResetsAt != null && fresh.fiveHourResetsAt > Date.now()) return { code: 'zero-five-hour', words: 'has 0 % of its five-hour window left' }
    const gate = lowQuotaVerdict(fresh, fresh.label)
    if (!gate.ok && gate.percentLeft === 0) return fresh.fiveHourLeftPercent === 0 && !fresh.stale ? { code: 'zero-five-hour', words: 'has 0 % of its five-hour window left' } : { code: 'zero-week', words: 'has 0 % of its week left' }
  }
  if (limitStopped) return { code: 'limit-stop', words: LIMIT_STOPPED }
  return dialog ? { code: dialog, words: BLOCKING_DIALOGS[dialog] } : null
}

/** One candidate per ACCOUNT (its freshest reading across its directories), and the canonical id of `id`. With
 *  `blockers`, each also carries what stops it taking work now (`blockerOf`), across every directory of the account. */
function liveCandidates(id: string, opts: { blockers?: boolean; humanFirst?: boolean; folder?: string } = {}): { canonical: string; candidates: RouteCandidate[]; freshest: Map<string, AccountFacts | null> } {
  const store = accountStore()
  const groups = liveAccountGroups()
  const facts = allAccountFacts()
  const profiles = store.snapshot().profiles
  const stops = new Map<string, Array<[profileId: string, at: number]>>()
  const dialogs = new Map<string, 'login' | 'terms'>()
  const freshest = new Map<string, AccountFacts | null>()
  // 685 r3 (review r2 item 2): the account of the folder new work was asked for, whose screens are judged per folder.
  const folderAccount = opts.folder !== undefined ? canonicalOf(groups, opts.folder) : null
  if (opts.blockers) {
    for (const [profileId, at] of limitStops()) {
      const account = canonicalOf(groups, profileId)
      stops.set(account, [...(stops.get(account) ?? []), [profileId, at]])
    }
    for (const p of tabStore.listActiveAgentPanes()) {
      if (p.kind !== 'claude') continue
      const kind = ptyManager.agentDialog(p.sessionId)?.kind
      const profileId = p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
      const account = canonicalOf(groups, profileId)
      // 685 (review r1): a sign-in screen belongs to its FOLDER (Claude keeps one sign-in per folder). It blocks the
      // account only when it is in the folder new work goes to: the requested folder for that account when there is one
      // (r3, review r2 item 2), else the canonical one. A stopped pane in another folder of the account never disqualifies
      // a working sibling. The terms screen is the account's.
      const workFolder = folderAccount !== null && account === folderAccount ? opts.folder : account
      if (kind === 'terms' || (kind === 'login' && profileId === workFolder)) dialogs.set(account, kind)
    }
  }
  const candidates = oneProfilePerAccount(groups, profiles).map((p) => {
    // The account's headroom is its freshest reading across its directories.
    const members = groups.members.get(p.id) ?? [p.id]
    let left: number | null = null, at = -1
    let fresh: AccountFacts | null = null
    let weekFact: AccountFacts | null = null
    for (const m of members) {
      const f = facts.get(m)
      if (f && f.weekLeftPercent !== null && (f.observedAt ?? 0) > at) { left = f.weekLeftPercent; at = f.observedAt ?? 0; weekFact = f }
      if (f && f.observedAt !== null && (fresh?.observedAt ?? -1) < f.observedAt) fresh = f
    }
    // 551: a weekly reading with no observation stamp is still a reading (an unknown 5-hour value is no reason to call it none).
    if (!fresh) fresh = weekFact
    freshest.set(p.id, fresh)
    const cap = capacityForProfile(p.id)
    const candidate: RouteCandidate = { id: p.id, weekLeftPercent: left, usable: !signInProblem(p) && !loginExpiredProblem(p), tokensLeft: cap?.tokensLeft ?? null, wallAt: cap?.wallAt ?? null }
    if (opts.blockers) {
      // Only recovery retires a stop (recheck, the agent): a fresh reading taken strictly after it that shows room in every
      // window it knows. A newer reading that is stale, or at 0 %, is no such proof, and aging never becomes one.
      let stopped = false
      for (const [pid, at] of stops.get(p.id) ?? []) {
        if (fresh && showsRecoverySince(fresh, at)) clearLimitStop(pid, at)
        else stopped = true
      }
      candidate.blocked = blockerOf(fresh, stopped, dialogs.get(p.id) ?? null, opts.humanFirst)
    }
    return candidate
  })
  return { canonical: canonicalOf(groups, id), candidates, freshest }
}

export function routeByHeadroomLive(defaultId: string): string {
  // 685: whatever the switch, a new agent never starts in a folder whose sign-in ran out (or, r3, whose pane shows
  // Claude's sign-in screen) when the same account has a folder that can take it (it would stop at "Please run /login").
  const sibling = offStoppedFolder(defaultId)?.id
  if (sibling) {
    if (lastRoute !== sibling) logger.info(`new agents go to ${sibling}: ${defaultId}'s folder can't take new work (its sign-in); same account, working folder`)
    lastRoute = sibling
    defaultId = sibling
  }
  if (accountStore().autoSwitch().routeNewAgentsByHeadroom === false) return defaultId
  const { canonical: canonicalDefault, candidates } = liveCandidates(defaultId, { blockers: true, folder: defaultId })
  const r = routeNewAgentByHeadroom(canonicalDefault, candidates, Date.now())
  const chosen = r.id === canonicalDefault ? defaultId : r.id
  if (r.reason && lastRoute !== chosen) logger.info(`new agents go to ${chosen}: ${r.reason}`)
  if (!r.reason) lastRoute = null; else lastRoute = chosen
  return chosen
}

/** 518: where a scheduled graph node pinned to an exhausted account starts instead (routing.placeOffExhausted), judged
 *  on the accounts' live blockers (review r1), never on sign-in and the weekly reading alone. The founder's "route new
 *  agents by headroom" switch governs it too: off, a pin is always kept. */
export function placeOffExhaustedLive(profileId: string): ExhaustedPlacement | null {
  // 685: a node pinned to a folder whose sign-in ran out starts in the same account's working folder, whatever the
  // routing switch (that switch is about moving work between ACCOUNTS; this is one account).
  const expired = offStoppedFolder(profileId)
  if (expired) { logger.info(`scheduled node on ${profileId}: ${expired.id ? `placed on ${expired.id}` : 'kept'}: ${expired.reason}`); return expired }
  if (accountStore().autoSwitch().routeNewAgentsByHeadroom === false) return null
  const { canonical, candidates } = liveCandidates(profileId, { blockers: true, folder: profileId })
  const placed = placeOffExhausted(canonical, candidates)
  if (placed) logger.info(`scheduled node on ${profileId}: ${placed.id ? `placed on ${placed.id}` : 'kept'}: ${placed.reason}`)
  return placed
}

/** 685: when `profileId`'s folder sign-in ran out: the same account's working folder to use instead (id), or a refusal
 *  (id null) when none works. Null when the folder is fine. */
function offExpiredFolder(profileId: string): ExhaustedPlacement | null {
  const profiles = accountStore().snapshot().profiles
  const profile = profiles.find((p) => p.id === profileId)
  const e = loginExpiryOf(profile)
  if (!profile || !e) return null
  const sibling = workingSiblingOf(liveAccountGroups(), profiles, profileId)
  const label = profiles.find((p) => p.id === sibling)?.label ?? sibling
  const reason = `"${profile.label}" can't take new work: ${loginStopWords(e.reason)}`
  return sibling
    ? { id: sibling, reason: `${reason}; the same account's folder "${label}" works`, blocker: { kind: 'login-expired' }, weekLeft: allAccountFacts().get(sibling)?.weekLeftPercent ?? 0 }
    : { id: null, reason: `${reason}, and no other folder of the account works; sign it in again` }
}

/** 685 r3 (review r2 item 2): Claude's sign-in screen is open in a live pane on exactly this folder. */
function loginScreenIn(profileId: string): boolean {
  for (const p of tabStore.listActiveAgentPanes?.() ?? []) {
    if (p.kind !== 'claude' || (p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) !== profileId) continue
    if (ptyManager.agentDialog?.(p.sessionId)?.kind === 'login') return true
  }
  return false
}

/** 685 r3 (review r2 item 2): when `profileId`'s folder can't take fresh work for its sign-in: it ran out (a refusal when
 *  no folder of the account works, `offExpiredFolder`), or Claude's sign-in screen is open in a pane on it and another
 *  folder of the same account works with no such screen (that folder's id). A screen with no such sibling is left to the
 *  account's blockers (`liveCandidates`, which count it for the requested folder), so other accounts can still take it. */
function offStoppedFolder(profileId: string): ExhaustedPlacement | null {
  const expired = offExpiredFolder(profileId)
  if (expired || !loginScreenIn(profileId)) return expired
  const profiles = accountStore().snapshot().profiles
  const profile = profiles.find((p) => p.id === profileId)
  if (!profile) return null
  const groups = liveAccountGroups()
  const sibling = (groups.members.get(canonicalOf(groups, profileId)) ?? []).find((id) => {
    const q = id !== profileId ? profiles.find((p) => p.id === id) : undefined
    return !!q && !signInProblem(q) && !loginExpiredProblem(q) && !loginScreenIn(id)
  })
  if (!sibling) return null
  const label = profiles.find((p) => p.id === sibling)?.label ?? sibling
  return { id: sibling, reason: `"${profile.label}" ${BLOCKING_DIALOGS.login}; the same account's folder "${label}" works`, blocker: { kind: 'login' }, weekLeft: allAccountFacts().get(sibling)?.weekLeftPercent ?? 0 }
}

/** 551: the capacity snapshot's gauge as an AccountFacts-shaped reading, or null when it holds no week value. */
function gaugeFacts(id: string): AccountFacts | null {
  const cap = capacityForProfile(id)
  const g = cap?.gauge
  if (!cap || !g || g.observedAt === null || cap.weekLeftPercent === null) return null
  // A snapshot invalidated (an idle read) or past its refresh is not evidence: its rows also fix which login each profile had when
  // it was computed. Refresh in the background, as chips-host does, so a later call sees a current one.
  if (cap.snapshotStale === true) void capacitySnapshot().catch(() => undefined)
  return { id, label: cap.label, weekLeftPercent: cap.weekLeftPercent, fiveHourLeftPercent: cap.fiveHourLeftPercent, resetsAt: g.weekResetsAt, fiveHourResetsAt: g.fiveHourResetsAt, // Revalidated here, not trusted from the cached flag: the snapshot can be older than its gauge's freshness window or past a reset.
    stale: cap.snapshotStale === true || g.stale || Date.now() - g.observedAt > CAPACITY_STALE_MS || g.weekResetSince !== null || (g.weekResetsAt !== null && g.weekResetsAt <= Date.now()), observedAt: g.observedAt } as AccountFacts
}

/** 525: every account's live blocker for the fleet capacity hold (context-caps/fleet-hold.ts), keyed by each profile id
 *  of the account: 518's (`blockerOf`, a stop or a screen first), or signed out. An account nothing blocks is absent.
 *  r1 R1 (Kip G.): the move gate reads a STALE 0 % as no 0 % (`lowQuotaVerdict`), which is right for a gate but proves
 *  no room, so here the freshest reading across the account's directories must be fresh: `stale` (no room now; the
 *  fleet hold credits only a weekly reset inside its window) or `no-reading` (none). */
export function liveAccountBlockers(): Map<string, { code: string; words: string }> {
  const groups = liveAccountGroups()
  const out = new Map<string, { code: string; words: string }>()
  const { candidates, freshest } = liveCandidates(DEFAULT_CLAUDE_ACCOUNT_ID, { blockers: true, humanFirst: true })
  for (const c of candidates) {
    // 551: an account nobody uses has no session reading, only the idle poll's gauge (capacity snapshot): that is a reading too.
    const sessionFresh = freshest.get(c.id) ?? null
    const fresh = sessionFresh ?? gaugeFacts(c.id)
    const human = c.blocked && c.blocked.code !== 'zero-week' && c.blocked.code !== 'zero-five-hour' ? c.blocked : null
    const b = !c.usable ? { code: 'signed-out', words: 'is not signed in' }
      : human ?? (!fresh ? { code: 'no-reading', words: 'has no quota reading' }
      : fresh.stale ? { code: 'stale', words: 'has only a stale quota reading, which proves no room now' }
      : c.blocked ?? (sessionFresh ? null : blockerOf(fresh, false, null)))
    if (b) for (const m of new Set([c.id, ...(groups.members.get(c.id) ?? [])])) out.set(m, b)
  }
  return out
}

/** 536: safety admission is independent of the optional routing preference. A known wall never
 * receives fresh work, including lineage/explicit/graph spawns; resumes keep their conversation. */
export function spawnAdmissionLive(profileId: string): ExhaustedPlacement | null {
  // 685 (review r1): checked on the REQUESTED folder, not its account: a healthy sibling must not admit fresh work to a
  // folder whose sign-in ran out (explicit, lineage, graph pins alike; resumes never reach here). r3 (review r2 item 2):
  // nor to one showing Claude's sign-in screen, and a screen in another folder never blocks the requested healthy one.
  // A redirect to the working sibling still answers to the account's own blockers below (one account, one quota).
  const off = offStoppedFolder(profileId)
  if (off && !off.id) return off
  const folder = off?.id ?? profileId
  const { canonical, candidates, freshest } = liveCandidates(folder, { blockers: true, folder })
  const current = candidates.find(c => c.id === canonical)
  if (!current || (current.usable && !current.blocked && current.weekLeftPercent !== 0)) return off
  const eligible = candidates.map(c => c.id === canonical ? c : { ...c, usable: c.usable && !!freshest.get(c.id) && !freshest.get(c.id)!.stale })
  const placed = placeOffExhausted(canonical, eligible)
  if (placed?.id && accountStore().autoSwitch().routeNewAgentsByHeadroom === false) return { id: null, reason: `${canonical} cannot take new work; automatic account routing is off` }
  // Nothing to place elsewhere: a redirect off the requested folder still stands.
  return placed ?? off
}

/** 576: Fable agents placed since each account's reading: quota readings move over minutes, so a burst must not all see
 *  one number (511's reservations, in points of the week). */
let fableBookings: Array<{ account: string; at: number }> = []
export function clearFableBookings(): void { fableBookings = [] }
const bookedPoints = (account: string, observedAt: number | null | undefined): number =>
  fableBookings.filter((b) => b.account === account && b.at > (observedAt ?? 0)).length * FABLE_SPAWN_POINTS

/** 576: where a new Fable agent goes (`pickFableAccount`); null keeps the usual rules. It rides the switch that
 *  already governs new-agent routing, so no new setting. Leaving a caller's account is what spread's notice covers, so
 *  that takes the accepted notice, and a project's "Don't spread" holds; a lead keeps its stable identity. */
export function placeFableLive(req: FableRequest): FablePick | null {
  const settings = accountStore().autoSwitch()
  if (settings.routeNewAgentsByHeadroom === false) return null
  if (req.lineage) {
    if (req.lead || !settings.policyAcceptedAt) return null
    const projectId = req.projectId ?? tabStore.listActiveAgentPanes().find((p) => p.sessionId === req.callerSessionId)?.domainId ?? null
    if (getProjectAccountPlacementSync(projectId) === 'default') return null
  }
  const now = Date.now()
  fableBookings = fableBookings.filter((b) => now - b.at <= CAPACITY_STALE_MS)
  const { canonical, candidates, freshest } = liveCandidates(req.current, { blockers: true })
  const pick = pickFableAccount(candidates.map((c) => {
    const fable = capacityForProfile(c.id)?.fable ?? null
    return { ...c, fable, fiveHourLeftPercent: freshest.get(c.id)?.fiveHourLeftPercent ?? null, fableBookedPoints: bookedPoints(c.id, fable?.observedAt) }
  }), settings.thresholdPercent, now)
  if (!pick || pick.id === canonical) return null
  logger.info(`new Fable agent goes to ${pick.id}: ${pick.why}`)
  return pick
}

/** 576: why this account must not take a new automatic Fable agent, in words the caller can act on; null when it may.
 *  Safety, so like 536's admission it holds with routing off. Unknown is no refusal: no reading is not a full share. */
export function fableRefusalLive(profileId: string): string | null {
  const cap = capacityForProfile(profileId)
  const now = Date.now()
  const room = fableRoom(cap?.fable, bookedPoints(canonicalOf(liveAccountGroups(), profileId), cap?.fable?.observedAt), now)
  if (room === null || room >= 0) return null
  const reset = cap?.fable?.resetsAt ? `, resets in ${resetWords(cap.fable.resetsAt - now)}` : ''
  return `${cap?.label ?? profileId} has no room in its Fable share (${fablePercentText(cap?.fable)} of ${FABLE_CAP_PERCENT} %${reset}), and past it Fable costs usage credits. Name an account with room (workspace.accounts.capacity lists them), wait for the reset, or start this agent on another model.`
}

/** The live placer `resolve.ts` asks: the preference, the guarantee, and the count of what has started since the reading. */
export const fablePlacerLive: FablePlacer = {
  place: placeFableLive,
  refusal: fableRefusalLive,
  book: (id) => { fableBookings.push({ account: canonicalOf(liveAccountGroups(), id), at: Date.now() }) },
}

export function startHeadroomRouting(): void {
  setFablePlacer(fablePlacerLive)
  setSpawnAdmission(spawnAdmissionLive)
  setHeadroomRouter(routeByHeadroomLive)
  setExhaustedPlacer(placeOffExhaustedLive)
}

export function stopHeadroomRouting(): void {
  setFablePlacer(null)
  setSpawnAdmission(null)
  setHeadroomRouter(null)
  setExhaustedPlacer(null)
}
