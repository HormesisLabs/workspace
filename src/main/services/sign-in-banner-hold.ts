import { getOsNotificationShownSync, markOsNotificationShown } from './settings'
import { getLogger } from './logger'

/**
 * 557: no OS banner while the human is signing in on a fresh install.
 *
 * macOS asks "allow notifications?" the first time an app posts one. On a stranger's first launch that first banner was
 * the sign-in item itself: Claude's sign-in sends them to the browser, the Workspace window loses focus, and the banner
 * (or the look-away banner for the same item) put macOS's prompt in the middle of the sign-in (526 REPORT rank 3). While
 * a pane the HUMAN opened shows a sign-in screen and this install has never posted a banner, no banner is posted; the
 * in-app card carries the sign-in. Once one banner has been posted, macOS has already asked, so nothing is held: the
 * founder's banners are never held by this (a doubt, such as a cold settings cache, also never holds one).
 */

let probe: (() => boolean) | null = null
let marked = false
/** Has macOS asked already? Any doubt (a cold cache, a settings read that throws) answers yes: a doubt never holds a banner. */
function askedBefore(): boolean {
  try { return getOsNotificationShownSync() } catch { return true }
}

/** The agent-dialog watch says whether a pane the human opened shows a sign-in screen now (agent-liveness-wiring). */
export function setHumanSignInProbe(p: (() => boolean) | null): void { probe = p }

/** Why the next OS banner is held, or null when it may be posted. */
export function osBannerHold(): string | null {
  if (marked || askedBefore()) return null
  let signingIn = false
  try { signingIn = probe?.() === true } catch { signingIn = false }
  return signingIn ? 'a pane you opened shows a sign-in screen and macOS has not asked about notifications yet' : null
}

/** An OS banner was posted: macOS has asked (or will not ask again), so later banners are never held. Recorded once. */
export function noteOsBannerShown(now = Date.now()): void {
  if (marked) return
  marked = true
  if (askedBefore()) return
  try { void markOsNotificationShown(now).catch((err) => getLogger('toast').warn(`first OS notification not recorded: ${err}`)) } catch { /* never breaks a banner */ }
}

/** Tests: forget this process's "a banner was posted". */
export function resetOsBannerHoldForTests(): void { marked = false; probe = null }
