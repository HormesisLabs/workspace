import { useState } from 'react'
import {
  WORKSPACE_BUY_URL,
  WORKSPACE_PRICE_LABEL,
  WORKSPACE_PRICE_DETAIL,
  licenseFailureMessage,
  type LicenseStatus,
} from '../../../shared/license'

/**
 * Paste-a-key-and-activate. ONE implementation, mounted in two places:
 * Settings → License and the trial-ended screen.
 *
 * It is shared rather than duplicated because the two surfaces must never
 * disagree about what a rejected key means — the moment a paying customer is
 * told two different things about the same key, the product looks broken at
 * exactly the moment it is asking for money.
 *
 * Failure copy comes from shared/license.ts keyed by main's `reason`, so the
 * form says WHY (malformed vs bad signature vs wrong product) instead of the
 * flat "invalid" that tells a mis-paste and a forgery apart not at all.
 */
export function LicenseActivateForm({
  onActivated,
  autoFocus = false,
}: {
  /**
   * Called with the fresh status once a key is accepted. REQUIRED, because
   * this form deliberately does not render its own success state: both
   * surfaces that mount it already swap to a licensed view the moment the
   * status changes, so a success banner in here would be unreachable code
   * pretending to be UI. Success is the caller's to show — and both callers
   * name the licensee and say the panes are unlocked.
   */
  onActivated: (status: LicenseStatus) => void
  autoFocus?: boolean
}) {
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function activate() {
    if (!key.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.workspace.license.activate(key)
      if (r.ok) {
        setKey('')
        // Re-read rather than trusting the activate reply: one source of
        // truth for status, and it is the same call every other surface makes.
        onActivated(await window.workspace.license.status())
      } else {
        setError(licenseFailureMessage(r.reason))
      }
    } catch (err) {
      // An IPC-level failure is not a bad key — say so, so nobody goes hunting
      // for a problem with a key that was never actually read.
      setError(
        `Could not reach the license service: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <input
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void activate()
        }}
        placeholder="Paste your license key (HW1.…)"
        aria-label="License key"
        spellCheck={false}
        autoFocus={autoFocus}
        className="w-full bg-[rgb(var(--bg))] border border-[rgb(var(--border-strong))] rounded px-2 py-1.5 text-[11px] font-mono text-[rgb(var(--fg))] placeholder:text-[rgb(var(--fg-faint))] focus:outline-none focus:border-[rgb(var(--accent))]"
      />
      {error && (
        <div role="alert" className="text-[10px] text-[rgb(var(--err))] leading-relaxed">
          {error}
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        <button
          onClick={() => void activate()}
          disabled={busy || !key.trim()}
          className="text-[10px] px-2.5 py-1 rounded border border-[rgb(var(--accent))]/60 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors disabled:opacity-40"
        >
          {busy ? 'Checking…' : 'Activate'}
        </button>
        <button
          onClick={() => void window.workspace.openExternalUrl(WORKSPACE_BUY_URL)}
          className="text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--accent))] transition-colors text-right"
          title={`${WORKSPACE_PRICE_LABEL} — ${WORKSPACE_PRICE_DETAIL}`}
        >
          Buy a license — {WORKSPACE_PRICE_LABEL} →
        </button>
      </div>
    </div>
  )
}
