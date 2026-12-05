import { Toggle, Field } from './SettingsControls'
import { useEffect, useState } from 'react'
import { TRANSCRIPT_ARCHIVE_DEFAULTS, TRANSCRIPT_ARCHIVE_ACTIVE_DAYS, type TranscriptArchivePolicy, type TranscriptArchiveStatus, type TranscriptArchiveCandidate } from '../../../shared/transcript-archive'

const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`
export function TranscriptArchiveHealth() {
  const [policy, setPolicy] = useState<TranscriptArchivePolicy>(TRANSCRIPT_ARCHIVE_DEFAULTS)
  const [status, setStatus] = useState<TranscriptArchiveStatus | null>(null)
  useEffect(() => {
    let live = true
    const read = () => { void window.workspace?.transcriptArchive?.status().then(r => { if (live) { setStatus(r.status); setPolicy(r.policy) } }).catch(() => {}) }
    read(); const timer = setInterval(read, 15000)
    return () => { live = false; clearInterval(timer) }
  }, [])
  if (!status) return null
  return <div className="health-empty" aria-label="Transcript archive status">
    <strong>Archive old agent logs</strong>
    <p>Archive after {policy.afterActiveDays ?? 7} of your active days</p>
    <p title="Savings compare file sizes; shared APFS blocks can make physical disk savings differ.">{gb(status.archivedBytes)} archived · {gb(status.savedBytes)} estimated saved · {status.failures} failures</p>
    <p>{!policy.enabled ? 'Off' : status.running ? 'Archiving one transcript at a time' : status.paused ? 'Paused while the computer is busy' : status.lastRun ? `Last run ${new Date(status.lastRun).toLocaleString()}` : 'First run pending'}</p>
    {!!status.mergedSplits && <p>{status.mergedSplits} split transcript{status.mergedSplits === 1 ? '' : 's'} merged</p>}
    {status.lastError && <details><summary>Last failure</summary>{status.lastError}</details>}
  </div>
}

export function TranscriptArchiveSettings() {
  const [policy, setPolicy] = useState<TranscriptArchivePolicy>(TRANSCRIPT_ARCHIVE_DEFAULTS)
  const [listing, setListing] = useState<TranscriptArchiveCandidate[] | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => { void window.workspace?.transcriptArchive?.status().then(r => setPolicy(r.policy)).catch(e => setError(String(e))) }, [])
  const save = async (patch: Partial<TranscriptArchivePolicy>) => {
    setBusy(true); setError('')
    try { setPolicy(await window.workspace.transcriptArchive.setPolicy(patch)) } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <section className="py-3 border-t border-[rgb(var(--border))]" aria-label="Transcript storage">
    <Field label="Archive old agent logs" hint="Old agent logs are compressed and restored when you resume from Workspace. Resuming one in your own terminal won't find it. Leads and agents on the map are never archived. Days away don't count.">
      <Toggle checked={policy.enabled} disabled={busy} onChange={enabled => void save({ enabled })} label={policy.enabled ? 'On' : 'Off'} />
    </Field>
    <label className={`flex items-center gap-2 text-xs my-2 ${!policy.enabled ? 'opacity-40' : ''}`}>After
      <select aria-label="Archive after days without use" value={policy.afterActiveDays ?? 7} disabled={busy || !policy.enabled} onChange={e => void save({ afterActiveDays: Number(e.target.value) })} className="px-2 py-1 rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]">
        {TRANSCRIPT_ARCHIVE_ACTIVE_DAYS.map(days => <option key={days} value={days}>{days}</option>)}
      </select>
      days without use
    </label>
    <button className="text-[11px] px-2 py-1 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] disabled:opacity-50" disabled={busy} onClick={async () => { setBusy(true); setError(''); try { setListing(await window.workspace.transcriptArchive.dryRun()) } catch (e) { setError(String(e)) } finally { setBusy(false) } }}>Preview archive candidates</button>
    {busy && <p role="status">Working…</p>}
    {error && <p role="alert">Couldn’t update transcript storage. {error}</p>}
    {listing && <details open><summary>{listing.length} transcripts · {gb(listing.reduce((n, f) => n + f.bytes, 0))} eligible</summary><div className="max-h-48 overflow-auto text-[10px]">{listing.map(f => <p key={f.path}>{f.path} · {gb(f.bytes)}{f.idleActiveDays !== undefined && <> · {f.idleActiveDays} of your active days</>}</p>)}</div></details>}
  </section>
}
