import { useEffect, useState } from 'react'
import { ThemedSelect, type SelectOption } from '../components/shared/ThemedSelect'
export function MemoryParameter({ kind, value, onChange }: { kind: 'role' | 'space'; value: string; onChange: (value: string) => void }) {
  const [options, setOptions] = useState<SelectOption[]>([]), [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    window.workspace.memory.request({ action: 'list' }).then(catalog => {
      if (!disposed) setOptions((kind === 'role' ? catalog.roles.filter((role: { lifecycle?: string }) => !role.lifecycle || role.lifecycle === 'active') : catalog.spaces).map((item: { id: string; name: string }) => ({ value: item.id, label: item.name })))
    }).catch(e => { if (!disposed) setError(String(e)) })
    return () => { disposed = true }
  }, [kind])
  return <><ThemedSelect label={kind === 'role' ? 'Context role' : 'Memory space'} value={value} onChange={onChange}
    className="w-full rounded p-2 text-xs" options={[{ value: '', label: kind === 'role' ? 'Select role' : 'Select space' }, ...options, ...(value && !options.some(option => option.value === value) ? [{ value, label: 'Saved selection unavailable' }] : [])]} />{error && <span role="alert">{error}</span>}</>
}
