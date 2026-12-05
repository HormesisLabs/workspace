import { useEffect, useState } from 'react'
import type { AgentAllowReceipt, AgentAllowRule } from '../../../shared/agent-allow-rules'
import './AllowedForAgent.css'

/**
 * 441 r2: the pane's "Allowed for this agent" list — every standing allow the founder gave this pane from a permission
 * card, how often it was used, and Remove (the next such call asks again). Shown in the pane's menu and in the agent's
 * details on the map. Rules live in main (userData); this only reads them and asks main to remove one.
 */
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

export function AllowedForAgent({ paneId, showEmpty = false, className }: { paneId: string; showEmpty?: boolean; className?: string }) {
  const [rules, setRules] = useState<AgentAllowRule[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    const api = window.workspace?.agentAllow
    if (!api) return
    let live = true
    const load = () => { void api.list(paneId).then((r) => { if (live) setRules(r.rules) }).catch(() => {}) }
    load()
    const off = api.onUpdated((p) => { if (p.paneId === paneId) load() })
    return () => { live = false; off() }
  }, [paneId])
  if (!rules || (!rules.length && !showEmpty)) return null
  const remove = async (id: string) => {
    setBusy(id)
    try { await window.workspace.agentAllow.remove(id) } finally { setBusy(null) }
  }
  return (
    <section className={`allowed-for-agent${className ? ` ${className}` : ''}`} aria-label="Allowed for this agent">
      <div className="allowed-for-agent-title">Allowed for this agent</div>
      {!rules.length && <p className="allowed-for-agent-empty">Nothing yet. "Allow for this agent" on a permission card adds one here.</p>}
      <ul>
        {rules.map((r) => (
          <li key={r.id}>
            <span className="allowed-for-agent-rule" title={r.label}>{r.label}</span>
            <span className="allowed-for-agent-uses">{r.uses ? `used ${r.uses}×${r.lastUsedAt ? ` · ${clock(r.lastUsedAt)}` : ''}` : 'not used yet'}</span>
            <button type="button" className="allowed-for-agent-remove" disabled={busy === r.id} onClick={(e) => { e.stopPropagation(); void remove(r.id) }}
              aria-label={`Remove ${r.label}`} title="Remove: the next such call asks again">Remove</button>
          </li>
        ))}
      </ul>
    </section>
  )
}

export type { AgentAllowReceipt }
