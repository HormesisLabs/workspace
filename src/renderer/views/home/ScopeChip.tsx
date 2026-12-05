import { useEffect, useRef, useState } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import type { HomeIconId } from '../../components/icons/home-icons'
import { scopeLabel, scopeQualifier, type HomeScope } from './inspector-model'

/**
 * The scope chip (mock board 1, GUIDELINES §2.1–2.2): what commands act on —
 * the selection if any, else the focused project, else all projects. Click
 * opens a small menu to change it: clear the selection, pick a project, or
 * every project.
 */
export function ScopeChip({ scope, projects, onPickProject, onAll, onClearSelection, tag }: {
  scope: HomeScope
  /** hr-live-2 §6: the selection came from a header count — the chip shows that glyph and count (`● 4`), not "4 selected". */
  tag?: { icon: HomeIconId; n: number }
  projects: Array<{ id: string; name: string }>
  onPickProject: (id: string) => void
  onAll: () => void
  onClearSelection: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', down, true); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key) }
  }, [open])
  const label = scopeLabel(scope), q = scopeQualifier(scope)
  return <div ref={ref} className="home-scope" data-scope={scope.kind}>
    {/* 223: the word "Scope" is the scope glyph on screen (still the button's accessible name); the tooltip carries the full
        scope, so a long project name the chip truncates is never lost. */}
    <button className="home-scope-chip" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)} title={`Scope: ${tag && scope.kind === 'selection' ? `${tag.n} selected` : label}${q && !tag ? ` (${q})` : ''} · commands act on this · click to change`}>
      <span className="home-scope-k"><HomeIcon id="scope" size={12} tone="muted" /><span className="sr-only">Scope ·</span></span>{tag && scope.kind === 'selection' ? <b className="home-scope-tag" data-icon={tag.icon}><HomeIcon id={tag.icon} size={12} /><span>{tag.n}</span></b> : <b>{label}</b>}{q && !tag && <small>({q})</small>}<HomeIcon id="collapse" size={12} tone="muted" />
    </button>
    {open && <div role="menu" aria-label="Scope" className="home-scope-menu" data-no-drag>
      {scope.kind === 'selection' && <button role="menuitem" onClick={() => { onClearSelection(); setOpen(false) }}>Clear selection</button>}
      {projects.map(p => <button key={p.id} role="menuitemradio" aria-checked={scope.kind === 'project' && scope.projectId === p.id} onClick={() => { onPickProject(p.id); setOpen(false) }}>{p.name}</button>)}
      <button role="menuitemradio" aria-checked={scope.kind === 'all'} onClick={() => { onAll(); setOpen(false) }}>All projects</button>
    </div>}
  </div>
}
