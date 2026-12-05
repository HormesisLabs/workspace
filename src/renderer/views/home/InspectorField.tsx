import { useEffect, useState, type KeyboardEvent } from 'react'
import { parseInspectorValue, stepInspectorValue } from './inspector-model'

/**
 * One x / y / w / h field (L8): a number input in world units. Enter or blur commits, Esc reverts to the shown value,
 * ↑ / ↓ step ±1 (⇧ ±10) and commit at once. A mixed value (NaN) shows "—" and takes no edit.
 */
export function InspectorField({ name, value, disabled, onCommit }: { name: string; value: number; disabled?: boolean; onCommit: (value: number) => void }) {
  const mixed = !Number.isFinite(value)
  const shown = mixed ? '—' : String(value)
  const [draft, setDraft] = useState(shown)
  useEffect(() => { setDraft(shown) }, [shown])
  const commit = (text: string) => { const n = parseInspectorValue(text); if (n === undefined || n === value) { setDraft(shown); return } onCommit(n) }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(draft); e.currentTarget.blur() }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(shown); e.currentTarget.blur() }
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !mixed) { e.preventDefault(); const base = parseInspectorValue(draft) ?? value; const next = stepInspectorValue(base, e.key, e.shiftKey); setDraft(String(next)); onCommit(next) }
    e.stopPropagation()
  }
  return <label className="home-inspector-fld" data-mixed={mixed || undefined}>
    <span>{name.toUpperCase()}</span>
    <input type="text" inputMode="numeric" className="home-inspector-num" aria-label={`${name.toUpperCase()} (world units)`} value={draft} disabled={disabled || mixed} title={mixed ? 'Mixed: the selection disagrees' : 'Enter or leave the field to commit · Esc reverts · ↑↓ ±1 · ⇧↑↓ ±10'}
      onChange={e => setDraft(e.target.value)} onBlur={() => commit(draft)} onKeyDown={onKeyDown} onFocus={e => e.currentTarget.select()} />
  </label>
}
