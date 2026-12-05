import { useEffect, useState } from 'react'
import { TERMS_AUTO_LABEL, termsAcceptHow, termsAcceptLabel, type TermsAutoSettings, type TermsTraining } from '../../../shared/terms-accept'
import { confirmDialog } from '../../lib/confirm'

/**
 * 519: Settings → Accounts, "Accept new Claude terms automatically", with its own required choice of "Help improve our
 * AI models": nothing preselected, and it cannot be turned on until On or Off is chosen (the founder, card v3: "one
 * should be able to choose training on or off"). OFF by default and founder-only: it is set through the app window's
 * IPC alone (no API route, no MCP tool), like automatic moves. When on, a pane that shows Claude's "Updates to Consumer
 * Terms and Policies" screen is answered with the same checked sequence as the Needs-you buttons (main:
 * terms-accept-host.ts), with a quiet notice.
 */
export function TermsAutoSettingsPanel() {
  const [settings, setSettings] = useState<TermsAutoSettings | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    window.workspace.accounts.termsAuto?.get().then((s) => { if (live) setSettings(s) }).catch(() => undefined)
    return () => { live = false }
  }, [])

  async function save(patch: { enabled?: boolean; training?: TermsTraining }) {
    setBusy(true)
    setError('')
    try {
      const r = await window.workspace.accounts.termsAuto.set(patch)
      setSettings(r.settings)
      if (!r.ok && r.error) setError(r.error)
    } finally {
      setBusy(false)
    }
  }

  async function toggle(on: boolean) {
    if (on && (!settings?.training || !(await confirmDialog({
      title: 'Accept new Claude terms automatically?',
      message: `When Claude shows "Updates to Consumer Terms and Policies" in a pane: ${termsAcceptHow(settings.training)} A screen it does not recognise is left for you.`,
      confirmLabel: 'Turn on',
      cancelLabel: 'Keep off',
    })))) return
    await save({ enabled: on })
  }

  if (!settings) return null
  const pair = `“${termsAcceptLabel('ON')}” and “${termsAcceptLabel('OFF')}”`
  return (
    <div className="accounts-settings-auto" aria-label="Claude terms">
      <label className="accounts-settings-auto-toggle">
        <input type="checkbox" checked={settings.enabled} disabled={busy || !settings.training} onChange={(e) => void toggle(e.target.checked)} />
        <span>{TERMS_AUTO_LABEL}</span>
      </label>
      <div className="accounts-settings-auto-group" role="radiogroup" aria-label="Help improve our AI models">
        <span>Help improve our AI models:</span>
        {(['ON', 'OFF'] as const).map((t) => (
          <label key={t} className="accounts-settings-auto-member">
            <input type="radio" name="terms-auto-training" checked={settings.training === t} disabled={busy} onChange={() => void save({ training: t })} />
            <span>{t === 'ON' ? 'On' : 'Off'}</span>
          </label>
        ))}
      </div>
      <p className="accounts-settings-hint">
        {!settings.training ? `Choose On or Off first: nothing is chosen for you. Until this is turned on, each pane on that screen waits in Needs you, with ${pair}.`
          : settings.enabled ? `Turned on: a pane on that screen is answered by itself, training ${settings.training === 'ON' ? 'on' : 'off'}.`
            : `Turned off: each pane on that screen waits in Needs you, with ${pair}.`}
      </p>
      {error && <p className="accounts-settings-notice" role="alert">{error}</p>}
    </div>
  )
}
