import { useEffect, useState } from 'react'
import type { StorageSettingsStatus } from '../../../shared/storage-settings'
import { WorkerTreeReclaim } from './WorkerTreeReclaim'
export function StorageSettings() {
  const [status, setStatus] = useState<StorageSettingsStatus | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void window.workspace.storage.status().then(s => { if (alive) setStatus(s) }).catch(e => { if (alive) setError(String(e)) })
    return () => { alive = false }
  }, [])
  const save = async (enabled: boolean) => {
    setBusy(true); setError('')
    try { setStatus(await window.workspace.storage.setEnabled(enabled)) } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <section className="space-y-3" aria-label="Automatic cleanup">
    <h3 className="settings-field-label">Clean up automatically</h3>
    <button type="button" role="switch" aria-label="Clean up automatically" aria-checked={status?.enabled ?? false} disabled={!status || busy} onClick={() => void save(!status?.enabled)} className="inline-flex items-center gap-2 text-[11px] disabled:opacity-40">
      <span aria-hidden className={`relative inline-block w-8 h-4 rounded-full ${status?.enabled ? 'bg-[rgb(var(--accent))]' : 'bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]'}`}><span className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-[rgb(var(--bg))] ${status?.enabled ? 'translate-x-4' : ''}`} /></span>
      <span className="text-[rgb(var(--fg-muted))]">{status?.enabled ? 'On' : 'Off'}</span>
    </button>
    <p className="settings-hint">Runs hourly when on. Closed-lane copies and old review copies are rescued before removal, including unpushed commits as git bundles. Session temp is fully rescued after its pane closes, or 24 hours after a session with no pane on record ends. Anything whose agent is asleep or archived stays, so it can resume; so do running sessions and open files.</p>
    <p className="settings-hint">Also cleans expired trash, unused shared toolchains and verified test output. Release trees, unknown copies and foreign sessions stay listed for your review. Agent logs have their own setting below.</p>
    {status && <p className="settings-hint">{status.candidateBytes === null ? 'Cleanup estimate pending.' : `${(status.candidateBytes / 1e9).toFixed(2)} GB of candidates at the last scan; rescue archives and shared blocks affect actual savings.`} {status.enabled ? 'The next scheduled pass checks eligibility again.' : 'Automatic cleanup is off.'}</p>}
    {status?.lastRun ? <p className="settings-hint">Last run {new Date(status.lastRun.at).toLocaleString()} · {status.lastRun.deleted} entries · {(status.lastRun.freedBytes / 1e9).toFixed(2)} GB removed{status.lastRun.deltaBytes != null ? ` · ${(status.lastRun.deltaBytes / 1e9).toFixed(2)} GB disk free-space increase` : ' · free-space change unavailable'}.</p> : <p className="settings-hint">No cleanup run recorded this session.</p>}
    {error && <p role="alert" className="text-xs">Couldn’t update cleanup settings. {error}</p>}
    <WorkerTreeReclaim />
  </section>
}
