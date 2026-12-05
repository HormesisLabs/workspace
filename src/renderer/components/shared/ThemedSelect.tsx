import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface SelectOption { value: string; label: string }

/** App-styled select: the popup is portalled past canvas overflow boundaries. */
export function ThemedSelect({ label, value, options, onChange, title, className = '' }: {
  label: string; value: string; options: SelectOption[]; onChange: (value: string) => void; title?: string; className?: string
}) {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false), [active, setActive] = useState(0)
  const [position, setPosition] = useState({ left: 0, top: 0, width: 200, maxHeight: 280 })
  const search = useRef({ text: '', at: 0 })
  const selected = options.find(option => option.value === value)
  const close = () => { setOpen(false) }
  const choose = (index: number) => {
    if (options[index]) onChange(options[index].value)
    close(); trigger.current?.focus()
  }
  const show = () => {
    setActive(Math.max(0, options.findIndex(option => option.value === value)))
    setOpen(true)
  }
  useEffect(() => {
    if (!open) return
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(Math.max(rect.width, 200), window.innerWidth - 16)
      const below = window.innerHeight - rect.bottom - 8, above = rect.top - 8
      const upward = below < 160 && above > below
      const maxHeight = Math.max(40, Math.min(280, upward ? above - 4 : below - 4))
      const height = Math.min(maxHeight, options.length * 36 + 8)
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: upward ? rect.top - height - 4 : rect.bottom + 4, width, maxHeight })
    }
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) close()
    }
    const scroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) place() }
    place()
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [open, options.length])
  useEffect(() => { if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: 'nearest' }) }, [open, active, id])
  return <>
    <button ref={trigger} type="button" role="combobox" aria-label={label} aria-expanded={open} aria-haspopup="listbox"
      aria-controls={open ? id : undefined} aria-activedescendant={open ? `${id}-${active}` : undefined} title={title}
      data-value={value} className={`flex items-center justify-between gap-3 text-left border border-[rgb(var(--border))] text-[rgb(var(--fg))] bg-[rgb(var(--bg))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--accent))] ${className}`}
      onClick={() => open ? close() : show()} onBlur={close}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); return }
        if (event.key === 'Tab') { close(); return }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
          event.preventDefault(); event.stopPropagation()
          if (!open) { show(); return }
          if (event.key === 'Enter' || event.key === ' ') { choose(active); return }
          setActive(index => event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
        } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.stopPropagation()
          const now = Date.now()
          search.current = { text: (now - search.current.at < 700 ? search.current.text : '') + event.key.toLowerCase(), at: now }
          const index = options.findIndex(option => option.label.toLowerCase().startsWith(search.current.text))
          if (index >= 0) { if (!open) setOpen(true); setActive(index) }
        }
      }}><span className="min-w-0 truncate" data-select-label>{selected?.label ?? 'Select…'}</span><span aria-hidden="true" className="shrink-0 text-[rgb(var(--fg-muted))]">⌄</span></button>
    {open && createPortal(<div ref={menu} id={id} role="listbox" aria-label={label}
      className="fixed z-[2000] overflow-y-auto rounded-md border border-[rgb(var(--border))] bg-[rgb(var(--bg-panel))] p-1 shadow-xl text-xs text-[rgb(var(--fg))]"
      style={position} onPointerDown={event => event.preventDefault()}>
      {options.map((option, index) => <div id={`${id}-${index}`} role="option" aria-selected={option.value === value} data-value={option.value} key={option.value}
        className={`flex items-center gap-2 min-h-8 rounded px-2 py-2 cursor-pointer ${active === index ? 'bg-[rgb(var(--bg-elev))]' : ''}`}
        onPointerMove={() => setActive(index)} onClick={() => choose(index)}>
        <span className="w-3 shrink-0 text-[rgb(var(--accent))]" aria-hidden="true">{option.value === value ? '✓' : ''}</span><span className="min-w-0 break-words">{option.label}</span>
      </div>)}
    </div>, document.body)}
  </>
}
