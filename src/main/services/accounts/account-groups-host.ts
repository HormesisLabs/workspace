import { accountStore } from './profiles'
import { claudeJsonFor, identityReader } from './identity-host'
import { loginExpiryOf } from '../../../shared/accounts'
import { accountGroups, canonicalOf, sameAccount, sameWorkingLogin, workingSiblingOf, type AccountGroups } from './account-groups'

/** The live grouping of profiles by the account signed in on them (identity reads are mtime-cached). */
export function liveAccountGroups(): AccountGroups {
  return accountGroups(accountStore().snapshot().profiles, (p) => identityReader().read(claudeJsonFor(p)))
}

export function sameAccountLive(a: string, b: string): boolean {
  return a === b || sameAccount(liveAccountGroups(), a, b)
}

export function canonicalAccountOf(id: string): string {
  return canonicalOf(liveAccountGroups(), id)
}

/** Every profile id that is the same account as `id` (including itself). */
export function sameAccountIdsOf(id: string): string[] {
  const g = liveAccountGroups()
  return g.members.get(canonicalOf(g, id)) ?? [id]
}

/** 685: is moving `from` → `to` a no-op? Only when they are one account AND `from`'s folder sign-in still works. */
export function sameWorkingLoginLive(from: string, to: string): boolean {
  if (from === to) return true
  return sameWorkingLogin(liveAccountGroups(), accountStore().snapshot().profiles, from, to)
}

/** 685: `id`'s folder sign-in ran out: the same account's working folder, or null. */
export function workingSiblingLive(id: string): string | null {
  const profiles = accountStore().snapshot().profiles
  if (loginExpiryOf(profiles.find((p) => p.id === id)) === null) return null
  return workingSiblingOf(liveAccountGroups(), profiles, id)
}

/** 685: this profile's folder sign-in ran out (and nothing since shows it works). */
export function loginExpiredLive(id: string): boolean {
  return loginExpiryOf(accountStore().get(id)) !== null
}
