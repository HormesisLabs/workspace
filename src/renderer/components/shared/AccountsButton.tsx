import { useEffect, useState } from 'react'
import { openAccountsSettings } from './accountsEvents'
import './AccountsButton.css'

/** Status bar accounts chip: the active default for new agents, ⟳ when
 *  automatic moves are on. Opens the one Accounts surface (Settings → Accounts). */
export function AccountsButton() {
  const [label, setLabel] = useState<string | null>(null)
  const [auto, setAuto] = useState(false)

  useEffect(() => {
    let live = true
    const load = () => {
      const api = window.workspace?.accounts
      api?.list?.()
        .then((r) => { if (live && r.ok) setLabel(r.snapshot.profiles.find((p) => p.id === r.snapshot.defaultId)?.label ?? null) })
        .catch(() => undefined)
      api?.autoSwitch?.get()
        .then((s) => { if (live) setAuto(s.enabled) })
        .catch(() => undefined)
    }
    load()
    const off = window.workspace?.accounts?.onChanged?.(load)
    return () => { live = false; off?.() }
  }, [])

  return (
    <button
      type="button"
      className="accounts-button"
      aria-label="Accounts…"
      title={`Claude accounts${label ? ` · new agents use ${label}` : ''}${auto ? ' · automatic moves on' : ''}`}
      onClick={() => openAccountsSettings()}
    >
      {label ? <><span className="accounts-button-dot" aria-hidden>●</span> {label}</> : 'Accounts…'}
      {auto && <span className="accounts-button-auto" aria-label="automatic moves on"> ⟳</span>}
    </button>
  )
}
