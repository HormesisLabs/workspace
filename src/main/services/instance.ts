/**
 * Which Workspace instance this process is. The founder's app is the PRIMARY:
 * API on 7020, owner of the global Claude/Codex hooks, MCP entry and skill. A
 * SECONDARY instance (the customer-demo profile) runs beside it with its own
 * userData and its own API port, and must never write the primary's global
 * config — its panes reach it through the pane route (pane-route.ts).
 *
 *   HORMESIS_SECONDARY_INSTANCE=1  this process is a secondary instance
 *   HORMESIS_API_PORT=<port>       the API port (default 7020)
 *   HORMESIS_USERDATA_OVERRIDE     required for a secondary instance
 */

import { AsyncLocalStorage } from 'async_hooks'
import { resolve } from 'path'
import type { ConsentProvider } from '../../shared/global-config-consent'

export const PRIMARY_API_PORT = 7020

type Env = Record<string, string | undefined>

function validPort(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null
}

export function isSecondaryInstance(env: Env = process.env): boolean {
  return env.HORMESIS_SECONDARY_INSTANCE === '1'
}

/**
 * The port this instance serves its API on. A PRIMARY ignores
 * HORMESIS_API_PORT: panes of a primary carry it in their env, and a primary
 * started from such a pane must still take 7020 — only an instance that
 * declares itself secondary moves off it.
 */
export function apiPort(env: Env = process.env): number {
  return isSecondaryInstance(env) ? validPort(env.HORMESIS_API_PORT) ?? PRIMARY_API_PORT : PRIMARY_API_PORT
}

/** Why a secondary instance must not start, or null when it may. Checked before the single-instance lock. */
export function secondaryInstanceProblem(env: Env = process.env, primaryUserData?: string): string | null {
  if (!isSecondaryInstance(env)) return null
  if (!env.HORMESIS_USERDATA_OVERRIDE) return 'a secondary instance needs HORMESIS_USERDATA_OVERRIDE (its own data dir)'
  if (primaryUserData && resolve(env.HORMESIS_USERDATA_OVERRIDE) === resolve(primaryUserData)) {
    return "a secondary instance must not use the primary's data dir"
  }
  const port = validPort(env.HORMESIS_API_PORT)
  if (port === null) return 'a secondary instance needs HORMESIS_API_PORT set to a port in 1024–65535'
  if (port === PRIMARY_API_PORT) return `a secondary instance must not use the primary's port ${PRIMARY_API_PORT}`
  return null
}

/** Global installs (hooks, MCP entry, statusLine, skill, account provisioning) belong to the primary only. */
export function mayInstallGlobalConfig(env: Env = process.env): boolean {
  return env.HORMESIS_E2E !== '1' && !isSecondaryInstance(env)
}

/** The one line a secondary instance's UI shows where an install/config action would be. */
export const SECONDARY_CONFIG_REASON =
  'This is a separate Workspace instance (e.g. a demo). Claude/Codex setup, hooks, skills and accounts belong to your main Workspace.'

export class GlobalConfigRefusedError extends Error {
  constructor(what: string) {
    super(`${what}: refused in a secondary instance. ${SECONDARY_CONFIG_REASON}`)
    this.name = 'GlobalConfigRefusedError'
  }
}

/**
 * THE chokepoint for shared global config (F4-r2). Every function that writes
 * the founder's shared Claude/Codex config — ~/.claude.json, ~/.claude/**,
 * CLAUDE_CONFIG_DIR / ~/.claude-accounts/**, ~/.codex/**, ~/.agents/** —
 * calls this FIRST, whatever called it: boot, an IPC button, an API route, a
 * timer. A secondary instance (the customer demo) throws here, so no path
 * through the UI can point the founder's agents at the demo. Boot additionally
 * skips these calls (mayInstallGlobalConfig) so a secondary never even tries.
 * windows-paths-style guard: global-config-writers.guard.test.ts.
 */
export function assertPrimaryForGlobalWrite(what: string, env: Env = process.env, provider: ConsentProvider = 'claude'): void {
  if (isSecondaryInstance(env)) throw new GlobalConfigRefusedError(what)
  if (consentProvider && !cleanupScope.getStore() && !consentProvider(provider)) throw new GlobalConfigConsentRequiredError(what)
}

/** R2 round 2 (Codex 5): taking Workspace's OWN entries back needs no Allow. The answer on record is already "no" when
 *  Remove runs, and a tree's trust keys must go after a revocation too. */
const cleanupScope = new AsyncLocalStorage<true>()

/** Run an undo (Remove, the trust of a removed tree) past the consent check, never past the secondary one. Only what `fn`
 *  starts carries the scope (its awaits and the timers it sets); any other writer running meanwhile still needs consent. */
export function runAsGlobalCleanup<T>(fn: () => T): T {
  return cleanupScope.run(true, fn)
}

/**
 * The same chokepoint also carries the user's CONSENT (first run F1): on a
 * stranger's Mac nothing may be written to ~/.claude* / ~/.codex / ~/.agents
 * until they have agreed on the "What Workspace changes" screen
 * (global-config-consent.ts). Main sets the provider at boot, before any
 * installer runs; with no provider (unit tests of the writers) the gate is
 * the secondary check alone.
 */
let consentProvider: ((provider: ConsentProvider) => boolean) | null = null

/** A8 (357 G2b): whose files a write changes. A Codex writer passes 'codex': an Allow given over a list without Codex's
 *  files (Codex was not installed then) does not cover them, so installing Codex later asks first. */
export type { ConsentProvider }

export function setGlobalConfigConsentProvider(fn: ((provider: ConsentProvider) => boolean) | null): void {
  consentProvider = fn
}

export const CONSENT_REQUIRED_REASON =
  "Workspace hasn't been allowed to change your Claude/Codex settings yet. Settings → Claude & Codex shows what it would change."

export class GlobalConfigConsentRequiredError extends Error {
  constructor(what: string) {
    super(`${what}: not allowed yet. ${CONSENT_REQUIRED_REASON}`)
    this.name = 'GlobalConfigConsentRequiredError'
  }
}
