import { loginExpiryOf, type AccountProfile, type FolderLogin } from '../../../shared/accounts'
import { loginStopWords, type LoginStopReason } from '../../../shared/login-stop'

/**
 * 685 (founder, 23 Nov: "I login into alexmo@mail.test on one agent, yet another still requires me to relogin on the
 * same account!?"). Claude keeps one sign-in per config FOLDER: its Keychain item is `Claude Code-credentials-<sha256
 * of the folder>`, and `/login` writes only its own folder's. The founder's account was in three folders; one ran out
 * at its time limit while the other two worked, and a /login in one of those renewed only that one.
 *
 * So a folder's sign-in is judged by what its panes show, pure over timestamps (never a credential):
 *  - a stop: a pane on the folder whose transcript ends in Claude's "Please run /login" error (shared/login-stop.ts),
 *    or whose agent reports a sign-in block (OSC 7501 `blocked`/`auth`, or the sign-in screen), newer than its move here;
 *  - a proof it works: a real model reply or `/login`'s "Login successful" in a pane on it, newer than its move here.
 * Expired while the newest stop is newer than the newest proof. Both only move forward, so a bounded sweep that sees a
 * few panes a minute can never undo what an earlier round saw.
 */
export interface LoginEvidence {
  profileId: string
  /** The folder the pane runs in when the evidence was read (the profile's `configDir`). */
  dir: string | null
  paneId: string
  stop?: { at: number; reason?: LoginStopReason }
  okAt?: number
}

/**
 * What changes on `profile.login` given this round's evidence, or null when nothing does. Order-independent (685 r1,
 * review item 2): `seenOkAt` is the newest proof the host has seen for this folder in ANY earlier round of this run, so
 * a stop older than a proof already seen never expires the folder, whichever pane the bounded sweep reads first.
 * Saved when:
 *  - the expiry starts or ends, or a newer stop extends it;
 *  - the newest proof moves past the saved one (685 r3, review r2 item 4). A proof kept only in memory is forgotten
 *    at a restart, and a stop older than it, read after, would expire a working folder. At most one small write per
 *    folder per Health pass, and only when a pane on it showed a newer proof.
 */
export function nextFolderLogin(profile: Pick<AccountProfile, 'configDir' | 'login'>, evidence: LoginEvidence[], seenOkAt?: number): FolderLogin | null {
  const dir = profile.configDir
  const mine = evidence.filter((e) => e.dir === dir)
  if (!mine.length) return null
  const prior: FolderLogin = profile.login && profile.login.dir === dir ? profile.login : { dir }
  let stop: { at: number; reason?: LoginStopReason } | undefined
  let ok = typeof seenOkAt === 'number' && Number.isFinite(seenOkAt) ? seenOkAt : undefined
  for (const e of mine) {
    if (e.stop && Number.isFinite(e.stop.at) && (!stop || e.stop.at > stop.at)) stop = e.stop
    if (typeof e.okAt === 'number' && Number.isFinite(e.okAt) && (ok === undefined || e.okAt > ok)) ok = e.okAt
  }
  const stopAt = Math.max(prior.stopAt ?? -Infinity, stop?.at ?? -Infinity)
  const okAt = Math.max(prior.okAt ?? -Infinity, ok ?? -Infinity)
  const wasExpired = prior.stopAt !== undefined && prior.stopAt > (prior.okAt ?? -Infinity)
  const isExpired = Number.isFinite(stopAt) && stopAt > okAt
  const extended = isExpired && stopAt > (prior.stopAt ?? -Infinity)
  const advanced = Number.isFinite(okAt) && okAt > (prior.okAt ?? -Infinity)
  if (wasExpired === isExpired && !extended && !advanced) return null
  const next: FolderLogin = { dir, ...(prior.since !== undefined ? { since: prior.since } : {}) }
  if (Number.isFinite(stopAt)) next.stopAt = stopAt
  if (Number.isFinite(okAt)) next.okAt = okAt
  const reason = stop && stop.at === stopAt ? stop.reason : prior.reason
  if (isExpired && reason) next.reason = reason
  return next
}

/**
 * Why new work or a move must not go to this profile: its folder's sign-in ran out, or null. Kept apart from
 * `signInProblem` (identity-host): a pane already there may still wake, resume and be signed in again in place; only NEW
 * work and moves never pick such a folder (routing, auto-switch, spread, move targets). Pure, so a host composes it with
 * `signInProblem` as `signInProblem(p) ?? loginExpiredProblem(p)`.
 */
export function loginExpiredProblem(profile: Pick<AccountProfile, 'label' | 'configDir' | 'login'>): string | null {
  const e = loginExpiryOf(profile)
  return e ? `"${profile.label}" can't take work: ${loginStopWords(e.reason)}. Sign it in again, or use the same account's other folder.` : null
}

/** A fresh sign-in on this folder (an accepted login event): it works from `now`; the stop it ends stays on record. */
export function signedInNow(dir: string | null, now: number, prior?: FolderLogin): FolderLogin {
  const same = prior && prior.dir === dir ? prior : undefined
  return { dir, ...(same?.since !== undefined ? { since: same.since } : {}), ...(same?.stopAt !== undefined ? { stopAt: same.stopAt } : {}), okAt: now }
}

/** An adopted folder (a re-sign): signed in at `now`, and it became this profile's folder at `now`. A pane whose process
 *  started before `since` still runs in the previous folder, so its evidence is not this folder's. */
export function adoptedNow(dir: string | null, now: number): FolderLogin {
  return { dir, since: now, okAt: now }
}
