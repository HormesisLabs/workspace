import { loginExpiryOf, type AccountProfile } from './accounts'

/**
 * 730 (founder on 354, 1 Dec: "problem remains even after logging in from settings"). Claude keeps one sign-in per config
 * folder (685), and Settings → Accounts' sign-in button signed in the row's first folder with a path, in a FRESH folder
 * (re-sign), never ~/.claude: the folder his stopped agents used stayed expired. Now the button signs in, in place, a
 * folder of the row whose sign-in ran out; and when the agents stopped by a sign-in use another folder than the one it
 * signs in, Settings says so in one line. Pure: both the renderer and its tests use it.
 */

/** Live Claude agents stopped at a sign-in, counted by the folder their process runs in (shown as `~/…`). */
export interface FolderStops { folder: string; count: number }
/** Per profile: its folder (shown as `~/…`; `~/.claude` for the built-in default) and its stopped agents by folder. */
export interface SignInPlanProfile { folder: string; stopped: FolderStops[] }
export type SignInPlans = Record<string, SignInPlanProfile>

/** What the row's button does: `renew` signs that folder in again in place (its own folder, ~/.claude included); `fresh`
 *  is the Part 3 re-sign into a new folder; `own` signs a never-signed-in profile in to its own folder. */
export type SignInTarget = { kind: 'renew' | 'fresh' | 'own'; profileId: string }

/**
 * The row's sign-in target. A folder of the row whose sign-in ran out comes first (the one with the most agents stopped
 * there, then the row's order), the default folder included, because its agents read only its own Keychain item; r2
 * (review r1 item 4): also on a row whose only folder is the built-in default. Otherwise as before 730: a row that reads
 * signed in re-signs its first folder with a path in a fresh folder; one that does not signs that folder in. Null: nothing
 * to sign in from here (a working default alone signs in through Claude itself).
 */
export function signInTarget(folders: Array<{ id: string; path: string | null }>, profile: (id: string) => Pick<AccountProfile, 'configDir' | 'login'> | null | undefined, signedIn: boolean, plans?: SignInPlans | null): SignInTarget | null {
  const stoppedOn = (id: string) => (plans?.[id]?.stopped ?? []).reduce((n, s) => n + s.count, 0)
  const expired = folders.filter((f) => loginExpiryOf(profile(f.id)))
  if (expired.length) return { kind: 'renew', profileId: expired.reduce((best, f) => stoppedOn(f.id) > stoppedOn(best.id) ? f : best).id }
  const own = folders.find((f) => f.path)
  if (!own) return null
  return { kind: signedIn ? 'fresh' : 'own', profileId: own.id }
}

/** The one Settings line: "This signs in <folder>; N agents use <other folder>." Null when every agent stopped at a sign-in on
 *  the row uses the folder it signs in (or none is stopped). `target` null: a re-sign, which signs in a new folder. */
export function signInPlanLine(target: string | null, stopped: FolderStops[]): string | null {
  const others = new Map<string, number>()
  for (const s of stopped) if (s.count > 0 && s.folder !== target) others.set(s.folder, (others.get(s.folder) ?? 0) + s.count)
  const n = [...others.values()].reduce((a, b) => a + b, 0)
  if (!n) return null
  const where = [...others.keys()]
  const list = where.length === 1 ? where[0] : `${where.slice(0, -1).join(', ')} and ${where[where.length - 1]}`
  return `This signs in ${target ?? 'a new folder'}; ${n} agent${n === 1 ? ' uses' : 's use'} ${list}.`
}

/** A folder as Settings shows it: `~/.claude` for the built-in default (null), else the path with the home folder as `~`. */
export function folderShown(dir: string | null, home: string): string {
  if (!dir) return '~/.claude'
  const h = home.replace(/[\\/]+$/, '')
  return h && (dir === h || dir.startsWith(`${h}/`) || dir.startsWith(`${h}\\`)) ? `~${dir.slice(h.length)}` : dir
}
