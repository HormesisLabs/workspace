import { useEffect, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import {
  trialIndicatorView,
  LICENSE_EXPIRED_EVENT,
  OPEN_LICENSE_SETTINGS_EVENT,
  type LicenseStatus,
} from '../../../shared/license'

/**
 * The trial's one permanent surface: a status-bar item that says how much time
 * is left, and gets out of the way otherwise.
 *
 * The escalation is deliberate and lives in `trialIndicatorView` (pure, and
 * tested there):
 *   - LICENSED → renders nothing. Someone who paid should never see a
 *     reminder that they paid.
 *   - TRIAL, >2 days → muted text, the same weight as the agent tallies next
 *     to it. Showing nothing at day 7 would be its own bug — a trial you are
 *     not told about ends as a surprise — but a banner for a week is a nag.
 *   - TRIAL, ≤2 days → warn colour and the full "2 days left". This is the
 *     point where the information becomes actionable.
 *   - EXPIRED → error colour, and the click opens the trial-ended screen.
 *
 * It NEVER blocks: it is a label in a 24px bar, and the only thing clicking it
 * does is open a screen you can close.
 *
 * Polling, not pushing: the clock only crosses a day boundary once a day, so a
 * slow interval is plenty and there is no main→renderer channel to maintain.
 * Re-checking also means an activation performed in Settings clears this item
 * without any cross-component wiring.
 */

/** Slow on purpose — see above. Also re-checked on window focus, which is what
 *  actually catches "the app was left open overnight". */
const POLL_MS = 60 * 60 * 1000

const TONE_CLASS = {
  quiet: 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))]',
  urgent: 'text-[rgb(var(--warn))] hover:bg-[rgb(var(--warn))]/10',
  ended: 'text-[rgb(var(--err))] hover:bg-[rgb(var(--err))]/10',
} as const

const DOT_CLASS = {
  quiet: 'bg-[rgb(var(--border-strong))]',
  urgent: 'bg-[rgb(var(--warn))]',
  ended: 'bg-[rgb(var(--err))]',
} as const

export function TrialIndicator() {
  const [status, setStatus] = useState<LicenseStatus | null>(null)

  useEffect(() => {
    // Flag-gated at the top: a founder build (licensing:false) must show no
    // trace of this, and that means not even asking main for a status.
    if (!FEATURES.licensing) return
    let alive = true
    const read = () => {
      // try/catch AND .catch: the bridge missing entirely throws synchronously,
      // which a promise catch would not see. This widget is a lodger in the
      // status bar — the bar carries the agent tallies and the bell, and a
      // licensing readout must never be able to take those down with it.
      try {
        void window.workspace.license
          ?.status()
          .then((s) => {
            if (alive) setStatus(s)
          })
          .catch(() => {
            // Status unavailable → show nothing. A licensing widget that
            // renders a guess is worse than one that renders nothing.
            if (alive) setStatus(null)
          })
      } catch {
        if (alive) setStatus(null)
      }
    }
    read()
    const id = setInterval(read, POLL_MS)
    window.addEventListener('focus', read)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener('focus', read)
    }
  }, [])

  if (!FEATURES.licensing) return null
  const view = trialIndicatorView(status)
  if (!view) return null

  return (
    <button
      type="button"
      data-trial-indicator
      onClick={() => {
        // Expired opens the full screen (it has to explain itself); a live
        // trial just goes to Settings → License, which is where the key box
        // and the buy link live.
        window.dispatchEvent(
          new CustomEvent(
            view.tone === 'ended' ? LICENSE_EXPIRED_EVENT : OPEN_LICENSE_SETTINGS_EVENT,
          ),
        )
      }}
      className={`flex items-center gap-1 flex-shrink-0 rounded px-1 py-0.5 transition-colors ${TONE_CLASS[view.tone]}`}
      title={view.title}
      aria-label={view.title}
    >
      <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${DOT_CLASS[view.tone]}`} />
      <span className={view.tone === 'quiet' ? 'hidden sm:inline' : undefined}>{view.label}</span>
    </button>
  )
}
