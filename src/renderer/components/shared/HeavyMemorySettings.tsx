import { useEffect, useState } from 'react'
import { HEAVY_MEMORY_FLOOR_MIN, HEAVY_MEMORY_FLOOR_MAX, normalizeHeavyMemoryFloor } from '../../../shared/heavy-memory-policy'
import { Field } from './SettingsControls'

export function HeavyMemorySettings({ value, onSave }: { value: number; onSave: (value: number) => Promise<void> }) {
  const [draft, setDraft] = useState(String(value))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setDraft(String(value)) }, [value])
  async function save() {
    if (saving) return
    if (!draft.trim() || !Number.isFinite(Number(draft))) {
      setDraft(String(value))
      return
    }
    const next = normalizeHeavyMemoryFloor(Number(draft))
    setDraft(String(next))
    if (next === value) return
    setSaving(true)
    setError('')
    try { await onSave(next) }
    catch { setError("Couldn't save the memory limit. Try again.") }
    finally { setSaving(false) }
  }
  return <Field label="Free memory required for heavy runs"
    hint="New builds and tests wait below this percentage. Lower values allow more work. Default 1%; range 1–40%. Changes apply within 30 seconds. Critical memory pressure always pauses new starts.">
    <div className="flex items-center gap-2">
      <input type="number" aria-label="Free memory required for heavy runs"
        min={HEAVY_MEMORY_FLOOR_MIN} max={HEAVY_MEMORY_FLOOR_MAX} step={1}
        value={draft} disabled={saving} onChange={e => setDraft(e.target.value)}
        onBlur={() => { void save() }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        className="w-20 px-2 py-1 text-[11px] rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))] text-[rgb(var(--fg))]" />
      <span className="settings-hint">%{saving ? ' · Saving…' : ''}</span>
    </div>
    {error && <p role="alert" className="settings-hint">{error}</p>}
  </Field>
}
