import { useState } from 'react'
import { validModel } from '../../../shared/agent-model'

/** Human model selection; main owns the idle/draft checks and the resume. */
export function ModelDialog({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const [model, setModel] = useState('claude-fable-5-2')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40" onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !saving) onClose() }}>
    <form role="dialog" aria-modal="true" aria-label="Change Claude model" className="rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] p-4 space-y-3 text-xs" onSubmit={async e => {
      e.preventDefault()
      if (!validModel(model.trim())) { setError('Enter a valid CLI model name.'); return }
      setSaving(true); setError('')
      try {
        const result = await window.workspace.accounts.changeModel(paneId, model.trim())
        if (result.ok) onClose()
        else setError(result.error)
      } catch (err) { setError(String(err)) }
      finally { setSaving(false) }
    }}>
      <label className="block">Model<input autoFocus aria-label="Model" className="block mt-2 p-2 rounded bg-[rgb(var(--bg))] border border-[rgb(var(--border))]" value={model} disabled={saving} onChange={e => setModel(e.target.value)} /></label>
      <p>The pane restarts with the same conversation once it is idle.</p>
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-3"><button type="button" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" disabled={saving}>{saving ? 'Changing…' : 'Change model'}</button></div>
    </form>
  </div>
}
