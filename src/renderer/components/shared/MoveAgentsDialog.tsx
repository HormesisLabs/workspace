import { useEffect, useRef, useState } from 'react'
import { matchesMoveFilter, type MoveFilter, type FilteredMovePreview, type FilteredMoveBatch } from '../../../shared/filtered-move'
import './MoveAgentsDialog.css'

export function MoveAgentsDialog({ account = '', onClose }: { account?: string; onClose(): void }) {
  const [filter, setFilter] = useState<MoveFilter>({ account })
  const [preview, setPreview] = useState<FilteredMovePreview>({ panes: [], targets: [] })
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState('')
  const [batch, setBatch] = useState<FilteredMoveBatch | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close() }, [])
  useEffect(() => {
    let live = true, reading = false
    const refresh = async () => {
      if (reading) return; reading = true
      try {
        if (batch) { const b = await window.workspace.accounts.filteredMoveStatus(batch.id); if (live && b) setBatch(b) }
        else { const p = await window.workspace.accounts.filteredMovePreview(); if (live) { setPreview(p); setLoading(false) } }
      } catch (err) { if (live) { setError(`Couldn't load agents. ${String(err)}`); setLoading(false) } }
      finally { reading = false }
    }
    void refresh(); const timer = setInterval(() => void refresh(), 2000)
    return () => { live = false; clearInterval(timer) }
  }, [batch?.id])
  const matches = preview.panes.filter(p => matchesMoveFilter(p, filter))
  const onTarget = (p: FilteredMovePreview['panes'][number]) => p.account === target || !!p.accountAliases?.includes(target)
  const selected = matches.filter(p => !excluded.has(p.paneId) && !p.reason && !onTarget(p))
  const destination = preview.targets.find(t => t.id === target)
  const busy = submitting || !!batch?.busy
  const options = (key: 'project' | 'group' | 'role' | 'state' | 'account') => key === 'account' ? preview.targets.map(t => [t.id, t.label]) : [...new Map(preview.panes.filter(p => p[key]).map(p => [p[key], key === 'project' ? p.projectName || p.project : p[key]])).entries()]
  const set = (key: keyof MoveFilter, value: string) => { setFilter(f => ({ ...f, [key]: value })); setError('') }
  const statusLabel: Record<string, string> = { pending: 'Pending', moving: 'Moving', waiting: 'Waiting for turn to finish', moved: 'Moved', failed: 'Couldn’t move', skipped: 'Skipped', cancelled: 'Cancelled', undone: 'Restored', 'undo-waiting': 'Waiting to restore' }
  return <dialog ref={dialog} className="move-agents-dialog" aria-labelledby="move-agents-title" onCancel={e => { e.preventDefault(); onClose() }} onKeyDown={e => e.stopPropagation()}>
    <header><h2 id="move-agents-title">Move agents</h2><button type="button" aria-label="Close Move agents" onClick={onClose}>Close</button></header>
    {!batch ? <>
      <p>Choose agents and an account. Conversations stay in the same panes; working agents move after their turns finish.</p>
      <div className="move-agents-filters">
        <label>Model<input autoFocus list="move-models" placeholder="All models · e.g. opus" value={filter.model ?? ''} onChange={e => set('model', e.target.value)} disabled={busy} /></label>
        <datalist id="move-models">{['opus','sonnet','claude-fable-*', ...new Set(preview.panes.flatMap(p => p.model ? [p.model] : []))].map(m => <option key={m} value={m} />)}</datalist>
        <label>Provider<select value={filter.provider ?? ''} onChange={e => set('provider', e.target.value)} disabled={busy}><option value="">All providers</option><option value="claude">Claude</option><option value="codex">Codex</option></select></label>
        {(['project','group','role','state','account'] as const).map(key => <label key={key}>{key === 'account' ? 'Current account' : key[0].toUpperCase() + key.slice(1)}<select aria-label={key === 'account' ? 'Current account' : key[0].toUpperCase() + key.slice(1)} value={filter[key] ?? ''} onChange={e => set(key, e.target.value)} disabled={busy}><option value="">All {key === 'account' ? 'accounts' : key + 's'}</option>{options(key).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>)}
      </div>
      <div className="move-agents-destination">
        <label>Move to<select aria-label="Move to" value={target} onChange={e => setTarget(e.target.value)} disabled={busy}><option value="">Choose an account</option>{preview.targets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        {destination && <div className="move-agents-gauges">{([['Week', destination.weekLeft], ['5 hours', destination.fiveHourLeft]] as const).map(([name, left]) => left === null ? null : <label key={name}>{name} · {left} % left{destination.stale ? ' · older reading' : ''}<meter min={0} max={100} value={left} aria-label={`${name} capacity left`} /></label>)}{destination.reason && <p role="alert">{destination.reason}</p>}</div>}
      </div>
      <p role="status">{loading ? 'Loading agents…' : `${matches.length} matching · ${selected.length} selected`}</p>
      <div className="move-agents-table"><table><thead><tr><th scope="col">Move</th><th scope="col">Agent</th><th scope="col">Project</th><th scope="col">Model</th><th scope="col">Account</th><th scope="col">State</th></tr></thead><tbody>
        {matches.map(p => <tr key={p.paneId}><td><input type="checkbox" aria-label={`Move ${p.name}`} checked={!excluded.has(p.paneId) && !p.reason && !onTarget(p)} disabled={busy || !!p.reason || onTarget(p)} onChange={e => setExcluded(old => { const next = new Set(old); if (e.target.checked) next.delete(p.paneId); else next.add(p.paneId); return next })} /></td><td>{p.name}{(p.reason || onTarget(p)) && <small>{p.reason ?? 'Already on this account'}</small>}</td><td>{p.projectName}</td><td>{p.model}</td><td>{p.accountLabel}</td><td>{p.state}</td></tr>)}
      </tbody></table>{!loading && !matches.length && <p>No agents match. Change a filter to see more agents.</p>}</div>
      <p className="move-agents-note">The first reply on the new account reads the conversation again and uses more quota. Unsent drafts and running subagents wait too.</p>
      <footer><button type="button" disabled={busy || loading || !selected.length || !destination || !!destination.reason} onClick={async () => {
        setSubmitting(true); setError('')
        try { const r = await window.workspace.accounts.moveFiltered(filter, selected.map(p => p.paneId), target); if (r.ok) setBatch(r.batch); else setError(r.error) }
        catch (err) { setError(String(err)) } finally { setSubmitting(false) }
      }}>{submitting ? 'Starting moves…' : `Move ${selected.length} agents${destination ? ` to ${destination.label}` : ''}`}</button></footer>
    </> : <>
      <p role="status">{batch.rows.filter(r => ['moved','undone'].includes(r.status)).length} of {batch.rows.length} {batch.undoing ? 'restored' : 'moved'} · {batch.rows.filter(r => ['waiting','undo-waiting'].includes(r.status)).length} waiting{busy ? ' · Moving…' : ''}</p>
      <ul className="move-agents-outcomes">{batch.rows.map(r => <li key={r.paneId}><strong>{r.name}</strong><span>{statusLabel[r.status]}</span>{r.detail && <small>{r.detail}</small>}</li>)}</ul>
      <p>You can close this dialog. Queued moves continue when each agent is idle.</p>
      <footer><button type="button" disabled={busy || batch.undoing} onClick={async () => { setSubmitting(true); try { const r = await window.workspace.accounts.undoFilteredMove(batch.id); if (r.ok) setBatch(r.batch); else setError(r.error) } catch (err) { setError(String(err)) } finally { setSubmitting(false) } }}>Undo moves</button></footer>
    </>}
    {error && <p role="alert">{error}</p>}
  </dialog>
}
