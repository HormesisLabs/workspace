/**
 * Licensing SURFACE constants + pure presentation logic.
 *
 * `shared/` is bundled into main AND renderer, so this is the one place that
 * knows the buy URL, the price copy, the expiry sentinel, and how a status
 * turns into words. The crypto lives in main/services/license.ts and is not
 * touched from here — this module never decides whether a key is valid, only
 * how the answer is worded.
 *
 * Why the URL is a constant: `/workspace/buy` 404s today (RELEASE-CHECKLIST
 * B3). When it ships — or moves — exactly one line changes. A URL pasted into
 * three components is three places to forget.
 */

/** The purchase page. 404 until B3 lands; see docs/RELEASE-CHECKLIST.md. */
export const WORKSPACE_BUY_URL = 'https://hormesislabs.com/workspace/buy'

/** Price copy, per docs/DECISION-LICENSE-PRICING-2026-07.md (§ approved).
 *  One-time purchase — the app runs forever, updates included for a year. */
export const WORKSPACE_PRICE_LABEL = '€79 one-time'
export const WORKSPACE_PRICE_DETAIL = 'founding price €59 for the first 200'

/** Trial length, mirrored from main's TRIAL_DAYS for copy only. The clock
 *  itself is computed in main; nothing here is authoritative. */
export const TRIAL_DAYS_LABEL = 7

/** At or below this many days left, the indicator stops being wallpaper.
 *  Above it the trial is a fact you can check; at 2 days it is news. */
export const TRIAL_URGENT_DAYS = 2

/**
 * Sentinel embedded in the main-process spawn refusal.
 *
 * Electron wraps a handler's thrown Error as "Error invoking remote method
 * '…': Error: <message>", so the renderer cannot rely on `err.name` or on an
 * exact message match to recognise it — but a substring survives every layer
 * of that wrapping intact.
 */
export const LICENSE_EXPIRED_CODE = 'HW_LICENSE_EXPIRED'

/** True when a rejected IPC call is the trial gate rather than a real fault.
 *  Everything else stays an error toast — a licensing screen shown for a
 *  broken PTY would be a lie. */
export function isLicenseExpiredError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return msg.includes(LICENSE_EXPIRED_CODE)
}

/** Fired to open the trial-ended screen (renderer-internal). */
export const LICENSE_EXPIRED_EVENT = 'workspace-license-expired'
/** Fired to open Settings on its License tab. */
export const OPEN_LICENSE_SETTINGS_EVENT = 'workspace-open-license-settings'

export interface LicenseStatus {
  state: 'licensed' | 'trial' | 'expired'
  /** Whole days left in trial (0 when licensed/expired). */
  trialDaysLeft: number
  /** Present when licensed. */
  email?: string
  updatesUntil?: string
  /** True when updatesUntil has passed — the app still works forever; only
   *  the auto-updater should stop offering new versions. */
  updatesLapsed?: boolean
}

// ── Activation failure reasons ───────────────────────────────────────────
//
// "Invalid license key" is the same four words whether you pasted half a key,
// a key for another product, or a key someone edited. A PAYING customer whose
// paste dropped a character deserves to be told that, not to be told no.

export type LicenseFailureReason =
  | 'empty'
  | 'malformed'
  | 'signature'
  | 'product'
  | 'version'
  | 'payload'

const FAILURE_COPY: Record<LicenseFailureReason, string> = {
  empty: 'Paste your license key first.',
  malformed:
    "That doesn't look like a license key. Keys begin with “HW1.” and contain two dots — copy the whole line from your purchase email, with nothing after it.",
  signature:
    "This key's signature doesn't check out — it looks edited, retyped, or truncated. Paste it again directly from your purchase email.",
  product: 'This key is for a different Hormesis product, not Workspace.',
  version:
    'This key was issued for a newer version of Workspace. Update the app, then activate again.',
  payload:
    'This key is signed but incomplete — no email on it. Reply to your purchase email and we will reissue it.',
}

/** Human sentence for a failure reason. Falls back to the blunt line rather
 *  than throwing, so an unknown reason from an older/newer main still shows
 *  something a person can read. */
export function licenseFailureMessage(reason: string | undefined): string {
  if (reason && reason in FAILURE_COPY) return FAILURE_COPY[reason as LicenseFailureReason]
  return 'This license key was not accepted.'
}

// ── Trial indicator presentation ─────────────────────────────────────────

export type TrialTone = 'quiet' | 'urgent' | 'ended'

export interface TrialIndicatorView {
  tone: TrialTone
  /** Status-bar sized. The bar has room for "Trial · 5d", not a sentence. */
  label: string
  /** The sentence, for the tooltip and screen readers. */
  title: string
}

/**
 * Status → what the status bar shows, as a pure function so every state is
 * testable without a DOM.
 *
 * The shape of the escalation: nothing at all when licensed (a paying
 * customer should never be reminded they paid), a quiet fact for most of the
 * trial, and something that actually catches the eye only in the last two
 * days. Returning null is a real answer here — most of the time there is
 * genuinely nothing to say.
 */
export function trialIndicatorView(status: LicenseStatus | null): TrialIndicatorView | null {
  if (!status) return null
  if (status.state === 'licensed') return null
  if (status.state === 'expired') {
    return {
      tone: 'ended',
      label: 'Trial ended',
      title: 'Your trial has ended — new agent panes are paused. Click to activate a license.',
    }
  }
  const d = Math.max(0, status.trialDaysLeft)
  const days = `${d} day${d === 1 ? '' : 's'}`
  if (d <= TRIAL_URGENT_DAYS) {
    return {
      tone: 'urgent',
      label: `Trial · ${days} left`,
      title: `${days} left in your trial. Click to activate a license or buy one.`,
    }
  }
  return {
    tone: 'quiet',
    label: `Trial · ${d}d`,
    title: `${days} left in your ${TRIAL_DAYS_LABEL}-day trial. Click for license options.`,
  }
}
