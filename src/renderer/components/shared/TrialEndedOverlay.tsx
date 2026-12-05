import { useEffect, useState } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import { LicenseActivateForm } from './LicenseActivateForm'
import {
  LICENSE_EXPIRED_EVENT,
  WORKSPACE_PRICE_LABEL,
  WORKSPACE_PRICE_DETAIL,
  TRIAL_DAYS_LABEL,
  type LicenseStatus,
} from '../../../shared/license'

/**
 * The trial-ended screen.
 *
 * WHY IT EXISTS: the gate in main throws when an expired trial tries to spawn
 * a claude/codex pane, and a thrown IPC error reaches the human as a red
 * "Could not open pane — Error invoking remote method…" toast. That is a bug
 * report, not a sales conversation. RELEASE-CHECKLIST S6: "the gate is
 * correct; the presentation must be kind."
 *
 * What kind means here, concretely:
 *   - Say what happened in the first line, without euphemism.
 *   - Say what still works, because most of it does — this gate covers NEW
 *     agent panes only. Every open conversation, shell, ssh session and the
 *     Tools shelf carry on. Nobody is stranded mid-conversation, and the
 *     screen says so rather than leaving it to be discovered.
 *   - Give both exits, priced honestly: buy, or paste a key you already have.
 *   - CLOSE IS ALWAYS AVAILABLE (Esc, backdrop, the button). It is a screen,
 *     not a wall — the work behind it is still live and reachable.
 */
export function TrialEndedOverlay() {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<LicenseStatus | null>(null)
  // Distinguishes "you just paid" from "you were already licensed". Same
  // state, different moment — the first one deserves a thank-you.
  const [justActivated, setJustActivated] = useState(false)

  useEffect(() => {
    if (!FEATURES.licensing) return
    const onOpen = () => {
      setOpen(true)
      setJustActivated(false)
      void window.workspace.license
        .status()
        .then(setStatus)
        .catch(() => setStatus(null))
    }
    window.addEventListener(LICENSE_EXPIRED_EVENT, onOpen)
    return () => window.removeEventListener(LICENSE_EXPIRED_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  if (!FEATURES.licensing || !open) return null

  // Opened after a successful activation elsewhere (or the gate fired on a
  // stale status) — don't lecture someone who is already licensed.
  const licensed = status?.state === 'licensed'

  return (
    <div
      className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Trial ended"
    >
      <div
        className="w-full max-w-[420px] rounded-lg border border-[rgb(var(--border-strong))] bg-[rgb(var(--bg-panel))] shadow-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {licensed ? (
          <>
            <h2 className="text-[13px] font-semibold text-[rgb(var(--ok))]">
              {justActivated ? 'Activated — thank you.' : "You're licensed — carry on."}
            </h2>
            <p className="text-[11px] text-[rgb(var(--fg-muted))] leading-relaxed">
              Licensed to {status?.email}. New agent panes are unlocked
              {justActivated ? ', and this copy of Workspace is yours for good' : ''}.
            </p>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <h2 className="text-[13px] font-semibold text-[rgb(var(--fg))]">
                Your {TRIAL_DAYS_LABEL}-day trial has ended.
              </h2>
              <p className="text-[11px] text-[rgb(var(--fg-muted))] leading-relaxed">
                Opening <em>new</em> Claude and Codex panes is paused until you activate a
                license.
              </p>
            </div>

            {/* The reassurance is not filler — it is the difference between
                "my work is locked in there" and "I'll buy this after lunch". */}
            <div className="rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))]/40 p-3">
              <p className="text-[10px] text-[rgb(var(--fg-muted))] leading-relaxed">
                <span className="text-[rgb(var(--ok))]">Still working:</span> every pane you
                already have open, your full scrollback, shells and ssh sessions, the Tools
                shelf, and all your projects. Nothing has been closed, and nothing is going
                to be.
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
                {WORKSPACE_PRICE_LABEL} · {WORKSPACE_PRICE_DETAIL}
              </div>
              <p className="text-[10px] text-[rgb(var(--fg-muted))] leading-relaxed">
                One payment, yours permanently, with a year of updates included. Already
                bought? Paste your key below.
              </p>
              <LicenseActivateForm
                autoFocus
                onActivated={(s) => {
                  setStatus(s)
                  setJustActivated(true)
                }}
              />
            </div>
          </>
        )}

        <div className="flex justify-end pt-1">
          <button
            onClick={() => setOpen(false)}
            className="text-[10px] px-2.5 py-1 rounded border border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
          >
            {licensed ? 'Close' : 'Back to my work'}
          </button>
        </div>
      </div>
    </div>
  )
}
