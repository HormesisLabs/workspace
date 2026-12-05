import { loginExpiryOf, type AccountChip, type AccountChipsSnapshot, type AccountIdentityState, type AccountProfile, type AccountQuotaWindow } from '../../../shared/accounts'
import type { ClaudePlanUsageQuota } from '../../../shared/claude-plan-usage'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { ClaudeIdentity } from './identity'
import { accountGroups, canonicalOf, oneProfilePerAccount } from './account-groups'

/** Account readers need numeric quota, not a fabricated agent session or transport source. */
export type AccountQuotaReading = Pick<ClaudePlanUsageQuota, 'observedAt' | 'stale' | 'windows' | 'accountKey'>

/**
 * Per-account status-bar chips (S3b), a pure builder.
 *
 * Quota: Claude Code's statusline reports plan usage PER SESSION, and every
 * session on one account sees that account's windows. So a chip shows the
 * freshest reading reported from its config directory — never a reading
 * from another profile, never a sum, and nothing at all when there is no
 * reading (the renderer shows `—`, not a made-up percentage).
 *
 * Identity gates the pooling: when the directory now signs in as a different
 * account (`changed`), its sessions' readings may describe either account, so
 * the chip shows no quota until the human accepts the new identity.
 */

export interface ChipPane {
  accountProfileId: string
  claudeSessionId: string | null
  state: AgentPaneState
  /** When the pane moved to this account. Readings observed earlier were taken
   *  on the previous account (same session id) and are ignored. */
  accountMovedAt?: number
}

/** What a per-account quota reading needs — no default-account question in
 *  it. Auto-switch routing reads THIS (accountQuotaReadings), never the chips:
 *  the chips ask which account is the default, the default asks routing, and
 *  routing asking the chips closed a cycle (installed founder.147: `GET
 *  /api/accounts` → "Maximum call stack size exceeded"). */
export interface QuotaInputs {
  profiles: AccountProfile[]
  identity: (profile: AccountProfile) => ClaudeIdentity
  /** Persist the first fingerprint; tells whether the current one matches it. */
  observe: (profile: AccountProfile, fp: string) => 'verified' | 'changed'
  panes: ChipPane[]
  quotaFor: (claudeSessionId: string) => ClaudePlanUsageQuota | null
  planUsageEnabled: boolean
  /** Resolve the reading's source independently of the pane. Unknown/legacy is not account evidence. */
  profileForQuota?: (quota: ClaudePlanUsageQuota) => string | null
  quotaForProfile?: (profile: AccountProfile) => AccountQuotaReading | null
  failedAfter?: (profile: AccountProfile) => number | null
}

export interface ChipInputs extends QuotaInputs {
  /** The STORED default (signed in, else the implicit one) — not the routed
   *  one; see `autoSwitchTarget`. */
  defaultId: string
  /** Where auto-switch would send a new agent right now when that differs
   *  from `defaultId`; null/absent otherwise. Computed by the caller AFTER
   *  the readings, so it can never feed back into them. */
  autoSwitchTarget?: string | null
}

/** The freshest provider reading attributed to each reporting profile,
 *  gated by identity exactly as the chips gate it (a `changed` directory shows
 *  no quota). Pure; the same map the chips display. */
export function accountQuotaReadings(input: QuotaInputs): Map<string, { identity: AccountIdentityState; fpShort: string | null; sameAs: string | null; freshest: AccountQuotaReading | null; mine: ChipPane[] }> {
  const identities = new Map<string, ClaudeIdentity>()
  for (const p of input.profiles) identities.set(p.id, input.identity(p))
  const out = new Map<string, { identity: AccountIdentityState; fpShort: string | null; sameAs: string | null; freshest: AccountQuotaReading | null; mine: ChipPane[] }>()
  for (const profile of input.profiles) {
    const id = identities.get(profile.id)!
    let identity: AccountIdentityState = id.state === 'signed-in' ? input.observe(profile, id.fp) : id.state
    let sameAs: string | null = null
    if (id.state === 'signed-in' && identity === 'verified') {
      const twin = input.profiles.find((o) => {
        const other = identities.get(o.id)
        return o.id !== profile.id && other?.state === 'signed-in' && other.fp === id.fp
      })
      if (twin) {
        identity = 'duplicate'
        sameAs = twin.label
      }
    }
    const mine = input.panes.filter((p) => p.accountProfileId === profile.id)
    let freshest: AccountQuotaReading | null = null
    if (input.planUsageEnabled && identity !== 'changed') {
      const direct = input.quotaForProfile?.(profile)
      if (direct) freshest = direct
      for (const pane of input.profileForQuota ? input.panes : mine) {
        const q = pane.claudeSessionId ? input.quotaFor(pane.claudeSessionId) : null
        if (!q || !q.windows.length) continue
        if (input.profileForQuota) {
          if (input.profileForQuota(q) !== profile.id) continue
        } else if (q.observedAt < (pane.accountMovedAt ?? 0)) continue
        if (!freshest || q.observedAt > freshest.observedAt) freshest = q
      }
    }
    out.set(profile.id, { identity, fpShort: id.state === 'signed-in' ? id.fp.slice(0, 4) : null, sameAs, freshest, mine })
  }
  return out
}

function windowsOf(q: AccountQuotaReading): AccountQuotaWindow[] {
  return q.windows.map((w) => ({
    kind: w.kind,
    usedPercent: w.usedPercent,
    // Same rounding as the throughput chip's quotaLeft (140 status bar).
    leftPercent: Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))),
    resetsAt: w.resetsAt,
    expired: w.expired,
  }))
}

export function buildAccountChips(input: ChipInputs): AccountChipsSnapshot {
  const readings = accountQuotaReadings(input)
  const groups = accountGroups(input.profiles, input.identity)
  // ONE chip per account: two directories signed in as the same account share one quota and one row.
  // The canonical profile (first to see the account) names the chip; members ride along as `dirs`.
  const chips: AccountChip[] = oneProfilePerAccount(groups, input.profiles).map((profile) => {
    const memberIds = groups.members.get(profile.id) ?? [profile.id]
    const members = memberIds.map((id) => ({ profile: input.profiles.find((p) => p.id === id)!, r: readings.get(id)! }))
    const own = readings.get(profile.id)!
    let freshest = own.freshest
    const mine = members.flatMap((m) => m.r.mine)
    for (const m of members) if (m.r.freshest && (!freshest || m.r.freshest.observedAt > freshest.observedAt)) freshest = m.r.freshest
    const windows = freshest ? windowsOf(freshest) : []
    const live = windows.filter((w) => !w.expired)
    const binding = live.length ? live.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)) : null
    // A merged account is simply signed in; `changed` on a member still shows (its readings before the change are gated).
    const identity: AccountIdentityState = members.length > 1 ? (members.some((m) => m.r.identity === 'changed') ? 'changed' : 'verified') : own.identity === 'duplicate' ? 'verified' : own.identity

    return {
      id: profile.id,
      label: profile.label,
      isDefault: memberIds.includes(input.defaultId),
      identity,
      fpShort: own.fpShort,
      sameAs: null,
      // 685: a folder whose sign-in ran out says so (its agents stop at /login; the account's other folders still work).
      dirs: members.map((m) => { const e = loginExpiryOf(m.profile); return { id: m.profile.id, label: m.profile.label, ...(e ? { loginExpired: e } : {}) } }),
      quota: freshest ? { observedAt: freshest.observedAt, stale: freshest.stale, windows, binding } : null,
      ...(input.planUsageEnabled && !freshest && members.some((m) => input.failedAfter?.(m.profile) != null) ? { usageError: true } : {}),
      workers: { live: mine.length, working: mine.filter((p) => p.state === 'working').length },
    }
  })
  const routed = input.autoSwitchTarget ? canonicalOf(groups, input.autoSwitchTarget) : null
  const target = routed && routed !== canonicalOf(groups, input.defaultId) ? routed : null
  return { chips, planUsageEnabled: input.planUsageEnabled, ...(target ? { autoSwitchTarget: target } : {}) }
}
