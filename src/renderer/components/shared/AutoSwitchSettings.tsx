import { useEffect, useState } from 'react'
import { AUTO_SWITCH_POLICY_TEXT, type AutoSwitchSettings, type PlacementStatus } from '../../../shared/accounts'
import { confirmDialog } from '../../lib/confirm'
import type { AccountRow } from './AccountsSettings'
import { chipLabel } from './statusbar-v2-model'

/**
 * "Automatic moves" in Settings → Accounts (accounts-auto slice B). OFF by
 * default. Turning it on requires accepting the usage-terms notice, and at
 * least two signed-in accounts in the group.
 * 511 S4: "Spread new workers across accounts", OFF by default, behind the same notice (accepted once for both).
 * 652 (founder card 24be0dbd): "All signed-in accounts" puts every account in the group, ticked or not; same notice.
 */
export function AutoSwitchSettingsPanel({ rows }: { rows: AccountRow[] }) {
  const [settings, setSettings] = useState<AutoSwitchSettings | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [spread, setSpread] = useState<PlacementStatus | null>(null)

  useEffect(() => {
    let live = true
    window.workspace.accounts.autoSwitch?.get().then((s) => { if (live) setSettings(s) }).catch(() => undefined)
    return () => { live = false }
  }, [])
  // Where the next worker would go: read again whenever the setting or the accounts change.
  useEffect(() => {
    let live = true
    window.workspace?.accounts?.placement?.status?.().then((s) => { if (live) setSpread(s) }).catch(() => undefined)
    return () => { live = false }
  }, [settings?.placement, settings?.policyAcceptedAt, rows.map((r) => `${r.id}:${r.canTakeWork}`).join()])

  async function save(patch: Parameters<typeof window.workspace.accounts.autoSwitch.set>[0]) {
    setBusy(true)
    setError('')
    try {
      const r = await window.workspace.accounts.autoSwitch.set(patch)
      setSettings(r.settings)
      if (!r.ok && r.error) setError(r.error)
    } finally {
      setBusy(false)
    }
  }

  async function toggle(on: boolean) {
    if (!settings) return
    if (!on) return save({ enabled: false })
    const group = settings.profileIds.length >= 2 ? settings.profileIds : rows.filter((r) => r.canTakeWork).map((r) => r.id)
    const accept = await confirmDialog({
      title: 'Turn on automatic moves?',
      message: `${AUTO_SWITCH_POLICY_TEXT} Workspace moves an agent only when it hits its usage limit, only between ${settings.allAccounts ? 'all your signed-in accounts' : 'the accounts you tick'}, and shows every move with Undo.`,
      confirmLabel: 'I accept · turn on',
      cancelLabel: 'Keep off',
      tone: 'danger',
    })
    if (!accept) return
    return save({ enabled: true, acceptPolicy: true, profileIds: group })
  }

  async function toggleAll(on: boolean) {
    if (!settings) return
    if (!on || settings.policyAcceptedAt) return save({ allAccounts: on })
    const accept = await confirmDialog({
      title: 'Automatic moves across all your accounts?',
      message: `${AUTO_SWITCH_POLICY_TEXT} Every account you are signed in to joins the group, ticked or not. An agent moves only to an account with more than 10 % of its week left.`,
      confirmLabel: 'I accept · all accounts',
      cancelLabel: 'Keep my ticks',
      tone: 'danger',
    })
    if (!accept) return
    return save({ allAccounts: true, acceptPolicy: true })
  }

  async function toggleSpread(on: boolean) {
    if (!settings) return
    if (!on) return save({ placement: 'default' })
    if (settings.policyAcceptedAt) return save({ placement: 'spread' })
    const accept = await confirmDialog({
      title: 'Spread new workers across accounts?',
      message: `${AUTO_SWITCH_POLICY_TEXT} A worker an agent starts goes to the account with the most room in its 5-hour window, then its week. Leads, resumed agents and the agents you start stay where they are.`,
      confirmLabel: 'I accept · spread',
      cancelLabel: 'Keep off',
      tone: 'danger',
    })
    if (!accept) return
    return save({ placement: 'spread', acceptPolicy: true })
  }

  if (!settings) return null
  const eligible = rows.filter((r) => r.canTakeWork)
  const nextRow = spread?.next ? rows.find((r) => r.id === spread.next!.id || r.profileIds.includes(spread.next!.id)) : undefined
  return (
    <div className="accounts-settings-auto" aria-label="Automatic moves">
      {/* Quota-aware default (no move of running agents, so no policy notice): on unless the human turns it off. */}
      <label className="accounts-settings-auto-toggle" title="A new agent starts on the signed-in account with the most of its week left (at least 20 points more than the default, or the default under 10 %). Off: always the chosen default.">
        <input type="checkbox" checked={settings.routeNewAgentsByHeadroom !== false} disabled={busy} onChange={(e) => void save({ routeNewAgentsByHeadroom: e.target.checked })} />
        <span>New agents go to the account with the most headroom</span>
      </label>
      {/* 511 S4: its own switch, before Automatic moves: the account boxes and the threshold below belong to the moves. */}
      <div className="accounts-settings-auto-row">
      <label className="accounts-settings-auto-toggle" title="Only workers an agent starts move off the usual account. Leads, resumed agents and the agents you start stay where they are.">
        <input type="checkbox" checked={settings.placement === 'spread'} disabled={busy || (eligible.length < 2 && settings.placement !== 'spread')} onChange={(e) => void toggleSpread(e.target.checked)} />
        <span>Spread new workers across accounts</span>
      </label>
      {spread?.on && (
        <p className="accounts-settings-hint" title={spread.next?.why}>
          {spread.next ? `Next worker → ${nextRow ? (nextRow.chip ? chipLabel(nextRow.chip) : nextRow.label) : spread.next.id}` : 'No account has room now: new workers start on the usual account'}
        </p>
      )}
      </div>
      <label className="accounts-settings-auto-toggle">
        <input type="checkbox" checked={settings.enabled} disabled={busy || eligible.length < 2} onChange={(e) => void toggle(e.target.checked)} />
        <span>⟳ Automatic moves</span>
      </label>
      {/* 688 (founder, 23 Nov: "we must make it so we only switch when they're outta tokens"). */}
      <p className="accounts-settings-hint accounts-settings-auto-when">Moves an agent only when it hits its usage limit. An agent that can still work stays where it is: a move to another sign-in loses its saved thinking and makes it reread the session.</p>
      {eligible.length < 2 && <span className="accounts-settings-note" title="Needs two signed-in accounts">⊘ 2 accounts</span>}
      <div className="accounts-settings-auto-group" aria-label="Interchangeable accounts">
        <label className="accounts-settings-auto-member" title="Every account you are signed in to, now and later, ticked or not">
          <input type="checkbox" checked={settings.allAccounts === true} disabled={busy || (eligible.length < 2 && !settings.allAccounts)} onChange={(e) => void toggleAll(e.target.checked)} />
          <span>All signed-in accounts</span>
        </label>
        {eligible.map((r) => (
          <label key={r.id} className="accounts-settings-auto-member">
            <input
              type="checkbox"
              checked={settings.allAccounts === true || r.profileIds.some((id) => settings.profileIds.includes(id))}
              disabled={busy || settings.allAccounts === true}
              onChange={(e) => void save({ profileIds: e.target.checked ? [...new Set([...settings.profileIds, r.id])] : settings.profileIds.filter((id) => !r.profileIds.includes(id)) })}
            />
            <span>{r.chip ? chipLabel(r.chip) : r.label}</span>
          </label>
        ))}
      </div>
      <label className="accounts-settings-auto-threshold" title="Used % on the 5-hour or weekly window at which an account counts as full: never a move's destination, and new agents start elsewhere. It moves no agent by itself.">
        <span>≥</span>
        <input type="number" min={50} max={100} value={settings.thresholdPercent} disabled={busy} aria-label="Exhausted at used percent"
          onChange={(e) => void save({ thresholdPercent: Number(e.target.value) })} />
        <span>%</span>
      </label>
      <p className="accounts-settings-hint">{AUTO_SWITCH_POLICY_TEXT}</p>
      {error && <p className="accounts-settings-notice" role="alert">{error}</p>}
    </div>
  )
}
