export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      onClick={() => !disabled && onChange(!checked)}
      disabled={disabled}
      className={`inline-flex items-center gap-2 text-[11px] transition-colors ${
        disabled ? 'opacity-40 cursor-not-allowed' : ''
      }`}
    >
      <span
        className={`relative inline-block w-8 h-4 rounded-full transition-colors ${
          checked ? 'bg-[rgb(var(--accent))]' : 'bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))]'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-3 h-3 rounded-full bg-[rgb(var(--bg))] transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </span>
      {label && <span className="text-[rgb(var(--fg-muted))]">{label}</span>}
    </button>
  )
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <label className="block">
      <span className="settings-field-label">
        {label}
      </span>
      <div className="mt-1">{children}</div>
      {hint && (
        <p className="settings-hint mt-1">{hint}</p>
      )}
    </label>
  )
}
