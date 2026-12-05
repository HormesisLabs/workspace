import { app } from 'electron'
import { join } from 'path'
import { DEFAULT_CLAUDE_ACCOUNT_ID, type AccountProfile } from '../../../shared/accounts'
import { claudeMcpJsonPath } from '../claude-paths'
import { IdentityReader, type ClaudeIdentity } from './identity'
import { accountStore } from './profiles'
import { getLogger } from '../logger'
import type { ExhaustedPlacement } from './routing'

const logger = getLogger('accounts')

/** One IdentityReader for the app (its cache and install secret are shared by
 *  the chips, Settings and the spawn checks). */
let reader: IdentityReader | null = null
export function identityReader(): IdentityReader {
  return (reader ??= new IdentityReader(() => join(app.getPath('userData'), 'account-identity.key')))
}

/** The `.claude.json` Claude Code keeps a profile's sign-in metadata in. */
export function claudeJsonFor(profile: Pick<AccountProfile, 'configDir'>): string {
  return profile.configDir ? join(profile.configDir, '.claude.json') : claudeMcpJsonPath()
}

export function identityOf(profile: AccountProfile): ClaudeIdentity {
  return identityReader().read(claudeJsonFor(profile))
}

/**
 * Can new work be sent to this profile? The implicit default always can (it is
 * Claude's own directory; if it is signed out Claude itself says so). A profile
 * Workspace created must be signed in first: an agent spawned there sits on
 * Claude's first-run screen and never starts (founder.140, 2026-09-15).
 */
export function signInProblem(profile: AccountProfile, identity: (p: AccountProfile) => ClaudeIdentity = identityOf): string | null {
  if (!profile.configDir) return null
  const id = identity(profile)
  if (id.state === 'signed-in') return null
  return `Sign in to "${profile.label}" first (Settings → Accounts → Sign in).`
}

/** The STORED default that can actually take work: the chosen default when
 *  it is signed in, else the implicit default. Pure — no auto-switch routing,
 *  so anything that only DISPLAYS the default (chips, snapshots) reads this. */
export function storedDefaultId(identity: (p: AccountProfile) => ClaudeIdentity = identityOf): string {
  const store = accountStore()
  const id = store.defaultId()
  const profile = store.get(id)
  return profile && !signInProblem(profile, identity) ? id : DEFAULT_CLAUDE_ACCOUNT_ID
}

/** The default for a NEW agent: the stored default, unless opt-in automatic
 *  moves route it to a group account with headroom. Routing reads its quota
 *  from the raw readings (chips.ts accountQuotaReadings), never from the chips
 *  — the chips ask for the default, and that closed a cycle on founder.147.
 *  Defense in depth: a router that re-enters this (any future path back
 *  through it) gets the stored default and one warning, never a stack overflow. */
export function effectiveDefaultId(identity: (p: AccountProfile) => ClaudeIdentity = identityOf): string {
  const usable = storedDefaultId(identity)
  const router = newAgentRouter ?? headroomRouter
  if (!router) return usable
  if (routing) {
    if (!warnedReentry) {
      warnedReentry = true
      logger.warn(`effectiveDefaultId re-entered from the new-agent router; using the stored default. ${new Error().stack ?? ''}`)
    }
    return usable
  }
  routing = true
  try {
    // Opt-in automatic moves route first (an exhausted group member); otherwise the quota-aware default:
    // the signed-in account with the most of its week left (accounts/routing-host, default on).
    const routed = newAgentRouter ? newAgentRouter(usable) : usable
    return headroomRouter && routed === usable ? headroomRouter(usable) : routed
  } catch (err) {
    logger.warn(`new-agent router failed; using the stored default: ${err instanceof Error ? err.message : String(err)}`)
    return usable
  } finally {
    routing = false
  }
}

let routing = false
let warnedReentry = false
let newAgentRouter: ((defaultId: string) => string) | null = null
let headroomRouter: ((defaultId: string) => string) | null = null
/** Installed by the quota-aware default (accounts/routing-host) at start. */
export function setHeadroomRouter(router: ((defaultId: string) => string) | null): void {
  headroomRouter = router
}
let exhaustedPlacer: ((profileId: string) => ExhaustedPlacement | null) | null = null
/** 518: installed by the quota-aware default (accounts/routing-host) at start: where a scheduled graph node pinned to
 *  an exhausted account starts instead (`id: null`: no account can take it, and why), or null to keep the pin. */
export function setExhaustedPlacer(placer: ((profileId: string) => ExhaustedPlacement | null) | null): void {
  exhaustedPlacer = placer
}
export function placementOffExhausted(profileId: string): ExhaustedPlacement | null {
  try { return exhaustedPlacer?.(profileId) ?? null } catch (err) {
    logger.warn(`exhausted-account placement failed; keeping ${profileId}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
/** Installed by automatic moves (accounts-auto slice B) when it starts. */
export function setNewAgentRouter(router: ((defaultId: string) => string) | null): void {
  newAgentRouter = router
  routing = false
}
/** Test hook. */
export function __resetEffectiveDefaultGuard(): void {
  routing = false
  warnedReentry = false
}
