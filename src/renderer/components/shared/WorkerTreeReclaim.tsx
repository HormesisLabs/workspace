import { useState } from 'react'
import type { ReclaimPreview, ReclaimResult } from '../../../shared/worker-tree-reclaim'
const buttonClass = 'text-xs px-2 py-1 rounded border border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))] disabled:opacity-40'

export function WorkerTreeReclaim() {
  const [rows, setRows] = useState<ReclaimPreview[] | null>(null)
  const [preview, setPreview] = useState<ReclaimPreview | null>(null)
  const [result, setResult] = useState<ReclaimResult | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <section className="space-y-3" aria-label="Free disk">
    <h3 className="settings-field-label">Free disk</h3>
    <button type="button" disabled={busy} className={buttonClass} onClick={() => void run(async () => { setRows(await window.workspace.storage.workerTrees()); setPreview(null); setResult(null) })}>Review finished copies</button>
    <p className="settings-hint">Remove finished copies after saving and checking a rescue bundle. Open work and copies that can resume stay. Each copy is checked again before removal.</p>
    {busy && <p role="status" className="settings-hint">Checking files and recovery…</p>}
    {rows?.length === 0 && <p className="settings-hint">No recorded worker copies to review.</p>}
    {!preview && rows?.map(row => <div key={row.tree} className="space-y-1">
      <p className="text-xs break-all">{row.tree}</p>
      <p className="settings-hint">{row.reason}</p>
      {row.eligible && <button type="button" disabled={busy} className={buttonClass} onClick={() => void run(async () => { setResult(null); setPreview(await window.workspace.storage.reclaimPreview(row.tree)) })}>Preview removal</button>}
    </div>)}
    {preview && <div className="space-y-2">
      <p className="text-xs break-all">{preview.tree}</p>
      <p className="settings-hint">{preview.owner} · {preview.bytes == null ? '' : `${(preview.bytes / 1e9).toFixed(2)} GB in files`}. Rescue space and shared blocks affect actual savings. {preview.reason}</p>
      <div className="flex flex-wrap gap-2">
      {preview.eligible && preview.token && <button type="button" disabled={busy} className={buttonClass} onClick={() => void run(async () => {
        setResult(await window.workspace.storage.reclaimExecute(preview.tree, preview.token!)); setPreview(null); setRows(null)
      })}>Free disk: remove finished copies (kept as rescue bundles)</button>}
      <button type="button" disabled={busy} className={buttonClass} onClick={() => setPreview(null)}>Cancel</button>
      </div>
    </div>}
    {result && <div role="status" className="settings-hint break-all"><p>{result.reason}</p>{result.deltaBytes != null && <p>Measured free-space change: {(result.deltaBytes / 1e9).toFixed(2)} GB.</p>}{result.rescue && <p>Rescue and recovery manifest: {result.rescue}</p>}</div>}
    {error && <p role="alert" className="text-xs">Couldn’t reclaim this copy. {error} Review again to retry.</p>}
  </section>
}
