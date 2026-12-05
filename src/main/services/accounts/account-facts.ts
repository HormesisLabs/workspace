import { readFileSync, statSync, type Stats } from 'fs'
import { DEFAULT_CLAUDE_ACCOUNT_ID, type AccountProfile } from '../../../shared/accounts'
import type { JudgeAccountTile } from '../../../shared/judge'
import { getLogger } from '../logger'
import { accountQuotaReadings } from './chips'
import { quotaInputs } from './chips-host'
import { claudeJsonFor, identityReader } from './identity-host'
import { displayIdentityFromClaudeJson, type ClaudeDisplayIdentity } from './identity'
import { headroomOf, type AccountHeadroom, UNKNOWN_HEADROOM } from './account-headroom'
import { accountStore } from './profiles'

/**
 * The facts about an account the human decides with: its name as they know
 * it (email, plan), how much of the week is left, when it resets, and how
 * many agents run on it. One reader for the login card, the move menu, the
 * move gate and auto-switch, so every surface names the same numbers.
 *
 * Quota is the freshest provider reading among the account's own sessions
 * (`accountQuotaReadings`, the chips' source) — unknown stays unknown.
 * Email/plan are read from the identity file for display and dropped.
 */

const logger = getLogger('accounts')

export interface AccountFacts extends AccountHeadroom {
  id: string
  label: string
  email: string | null
  plan: string | null
  /** Short salted fingerprint, for logs only (never shown to the human on a card). */
  fpShort: string | null
  signedIn: boolean
  /** Claude panes pinned to this account right now. */
  agents: number
}

export function headroomFor(profileId: string): AccountHeadroom {
  try {
    const r = accountQuotaReadings(quotaInputs()).get(profileId)
    return r ? headroomOf(r.freshest) : UNKNOWN_HEADROOM
  } catch (err) {
    logger.warn(`headroom for ${profileId} unavailable: ${err}`)
    return UNKNOWN_HEADROOM
  }
}

function fileStamp(st: Pick<Stats, 'mtimeMs' | 'ctimeMs' | 'size' | 'ino' | 'dev'>): string {
  return [st.dev, st.ino, st.ctimeMs, st.mtimeMs, st.size].join(':')
}

// Only the display projection is retained, never the parsed account file. Bound paths from removed profiles too.
const displayIdentities = new Map<string, { stamp: string; display: ClaudeDisplayIdentity | null }>()
export function displayIdentityOf(profile: Pick<AccountProfile, 'configDir'>): ClaudeDisplayIdentity | null {
  const path = claudeJsonFor(profile)
  try {
    const st = statSync(path)
    const stamp = fileStamp(st)
    const hit = displayIdentities.get(path)
    if (hit && hit.stamp === stamp) return hit.display ? { ...hit.display } : null
    const display = displayIdentityFromClaudeJson(JSON.parse(readFileSync(path, 'utf8')))
    if (displayIdentities.size >= 128) displayIdentities.clear()
    displayIdentities.set(path, { stamp, display })
    return display ? { ...display } : null
  } catch {
    // Do not keep an old sign-in after deletion, a failed read, or a partially written JSON file.
    displayIdentities.delete(path)
    return null
  }
}

/** Revalidate the cheap inputs after a yield without reparsing display files or rebuilding unchanged facts.
 * Capture ALL quota inputs through the same reader as allAccountFacts: quota/identity/profile changes, pane moves,
 * opt-out, failed polls, and time-based expiry must not need a separately maintained invalidation event list. */
export function prepareAccountFacts() {
  const inputs = quotaInputs()
  let readings: ReturnType<typeof accountQuotaReadings> | null = null
  try { readings = accountQuotaReadings(inputs) } catch (err) { logger.warn(`account readings unavailable: ${err}`) }
  const identities = new Map(inputs.profiles.map(p => [p.id, identityReader().read(claudeJsonFor(p))]))
  const files = inputs.profiles.map(p => {
    try { return fileStamp(statSync(claudeJsonFor(p))) } catch { return null }
  })
  const key = JSON.stringify([inputs.profiles, inputs.panes, readings && [...readings], [...identities], files])
  return { inputs, readings, identities, key }
}

/** Facts for every profile, in one pass over the readings. A prepared input avoids gathering twice on a cache miss. */
export function allAccountFacts(prepared = prepareAccountFacts()): Map<string, AccountFacts> {
  const out = new Map<string, AccountFacts>()
  const { inputs, readings, identities } = prepared
  for (const p of inputs.profiles) {
    const r = readings?.get(p.id)
    const identity = identities.get(p.id)!
    const display = identity.state === 'signed-in' ? displayIdentityOf(p) : null
    out.set(p.id, {
      id: p.id, label: p.label,
      email: display?.email ?? null, plan: display?.plan ?? null,
      fpShort: identity.state === 'signed-in' ? identity.fp.slice(0, 4) : null,
      signedIn: identity.state === 'signed-in',
      agents: inputs.panes.filter((x) => (x.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID) === p.id).length,
      ...(r ? headroomOf(r.freshest) : UNKNOWN_HEADROOM),
    })
  }
  return out
}

export function accountFacts(profileId: string): AccountFacts | null {
  return allAccountFacts().get(profileId) ?? null
}

/** The card tile for an account (login-isolation card, judge `accounts` artifact). */
export function accountTile(f: AccountFacts, opts: { signedInJustNow?: boolean; signedInNowhere?: boolean } = {}): JudgeAccountTile {
  return {
    id: f.id, label: f.label, email: f.email, plan: f.plan,
    weekLeftPercent: f.weekLeftPercent, resetsAt: f.resetsAt, stale: f.stale, agents: f.agents,
    signedInJustNow: opts.signedInJustNow === true, signedInNowhere: opts.signedInNowhere === true,
  }
}

/** Label for menus and refusals: "Claude MAX2 · 95 % left". */
export function accountMenuLabel(profileId: string): string {
  const f = accountFacts(profileId)
  const store = accountStore()
  const label = f?.label ?? store.get(profileId)?.label ?? profileId
  return f && f.weekLeftPercent !== null ? `${label} · ${f.weekLeftPercent} % left` : `${label} · quota unknown`
}
