import { loginExpiryOf, type AccountProfile } from '../../../shared/accounts'
import type { ClaudeIdentity } from './identity'
import { groupProfilesByAccount, type AccountGroup } from './login-events'

/**
 * Accounts, not directories (login-isolation item 3, 158 follow-up): two
 * profile directories signed in as the same Claude account are ONE account
 * everywhere the human or the harness reasons about quota — the chips, the
 * Accounts list, auto-switch, the move menu and the move gate. The grouping is
 * by the CURRENT fingerprint of each directory (`groupProfilesByAccount`),
 * whatever each record first saw, so a `/login` that made two dirs the same
 * account is caught the moment it happens. Pure over profiles + identities.
 */
export interface AccountGroups {
  groups: AccountGroup[]
  /** profile id → its group's canonical profile id (itself when alone). */
  canonical: Map<string, string>
  /** canonical id → member profile ids (canonical first). */
  members: Map<string, string[]>
}

export function accountGroups(profiles: AccountProfile[], identity: (p: AccountProfile) => ClaudeIdentity, expired: (p: AccountProfile) => boolean = (p) => loginExpiryOf(p) !== null): AccountGroups {
  // 685: one sign-in per FOLDER. The account's representative (its canonical profile, where routing, auto-switch and
  // spread place new work) is the first-seen folder whose sign-in still works; an expired one only when all are.
  const byId = new Map(profiles.map((p) => [p.id, p]))
  const groups = groupProfilesByAccount(profiles, identity).map((g) => {
    if (g.profileIds.length < 2 || !expired(byId.get(g.canonicalId)!)) return g
    const healthy = g.profileIds.find((id) => !expired(byId.get(id)!))
    return healthy ? { ...g, canonicalId: healthy, profileIds: [healthy, ...g.profileIds.filter((id) => id !== healthy)] } : g
  })
  const canonical = new Map<string, string>()
  const members = new Map<string, string[]>()
  for (const g of groups) {
    members.set(g.canonicalId, g.profileIds)
    for (const id of g.profileIds) canonical.set(id, g.canonicalId)
  }
  for (const p of profiles) if (!canonical.has(p.id)) { canonical.set(p.id, p.id); members.set(p.id, [p.id]) }
  return { groups, canonical, members }
}

export const canonicalOf = (g: AccountGroups, id: string): string => g.canonical.get(id) ?? id
export const sameAccount = (g: AccountGroups, a: string, b: string): boolean => canonicalOf(g, a) === canonicalOf(g, b)
/** One representative per account — its CANONICAL profile — in the order accounts first appear. */
export function oneProfilePerAccount(g: AccountGroups, profiles: AccountProfile[]): AccountProfile[] {
  const seen = new Set<string>()
  const out: AccountProfile[] = []
  for (const p of profiles) {
    const c = canonicalOf(g, p.id)
    if (seen.has(c)) continue
    seen.add(c)
    out.push(profiles.find((x) => x.id === c) ?? p)
  }
  return out
}

/** 685: two folders of one account are interchangeable only while the first one's sign-in works. A pane on a folder
 *  whose sign-in ran out DOES change something by moving to a working sibling: it can run again. */
export function sameWorkingLogin(g: AccountGroups, profiles: AccountProfile[], from: string, to: string): boolean {
  if (!sameAccount(g, from, to)) return false
  return loginExpiryOf(profiles.find((p) => p.id === from)) === null
}

/** 685: the profile of the same account whose folder's sign-in works (the canonical one), when `id`'s has run out. */
export function workingSiblingOf(g: AccountGroups, profiles: AccountProfile[], id: string): string | null {
  if (loginExpiryOf(profiles.find((p) => p.id === id)) === null) return null
  const c = canonicalOf(g, id)
  if (c === id) return null
  const p = profiles.find((x) => x.id === c)
  return p && loginExpiryOf(p) === null ? c : null
}
