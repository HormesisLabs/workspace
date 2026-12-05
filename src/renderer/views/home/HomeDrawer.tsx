import { useEffect, useRef, useState } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import type { HomeIconId } from '../../components/icons/home-icons'
import './drawer.css'

/**
 * 223 (founder addendum 2, founder-65.png): lists that used to expand UNDER the map ("Open requests · N", "Show past runs · N")
 * are a count chip in the toolbar row and a drawer in the inspector's slot on the right. The map keeps the whole height.
 * The drawer is a scannable list grouped by project with its own search; a row does what the old row did; Esc / ✕ close it.
 */
export interface HomeDrawerRow { id: string; /** What the search matches (names, project, purpose, status). */ text: string; node: React.ReactNode }
/** 399 r2: a `collapsed` group shows its head and count only; a search still looks inside it. */
export interface HomeDrawerGroup { key: string; head: React.ReactNode; rows: HomeDrawerRow[]; collapsed?: boolean }
export interface HomeDrawerSpec {
  id: string
  /** The chip's words after the count ("open", "past runs"), and the drawer's title. */
  unit: string
  title: string
  icon: HomeIconId
  count: number
  /** The chip's tooltip: what the count is. */
  hint: string
  empty: string
  groups: HomeDrawerGroup[]
  /** 399 r2: the drawer's own title when it lists a part ("BirdBite BigLead · tasks"); the chip keeps `title`. */
  heading?: string
  /** 399 r2: how many the drawer lists when that is not the chip's `count` (one lead's tasks). */
  listed?: number
  /** 399 r2: one line under the title: what this list is, and a quiet way to the rest. */
  sub?: React.ReactNode
}

export function DrawerChip({ spec, open, onToggle }: { spec: HomeDrawerSpec; open: boolean; onToggle: () => void }) {
  // data-unit: the word for the chip's invisible three-digit copy (drawer.css, 485 A v3), which sets its width in the top row.
  return <button type="button" className="home-drawer-chip" data-drawer={spec.id} data-unit={spec.unit} data-zero={spec.count === 0 || undefined} aria-pressed={open} aria-haspopup="dialog"
    aria-label={`${spec.count} ${spec.unit}`} title={`${spec.count} ${spec.hint} — click to list them`} onClick={onToggle}>
    <HomeIcon id={spec.icon} size={12} /><span className="home-drawer-chip-n" aria-hidden>{spec.count}</span><span aria-hidden>{spec.unit}</span>
  </button>
}

export function HomeDrawer({ spec, onClose }: { spec: HomeDrawerSpec; onClose: () => void }) {
  const [q, setQ] = useState('')
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => { setQ(''); search.current?.focus({ preventScroll: true }) }, [spec.id])
  const needle = q.trim().toLowerCase()
  const groups = spec.groups.map(g => ({ ...g, rows: needle ? g.rows.filter(r => r.text.toLowerCase().includes(needle)) : g.rows })).filter(g => g.rows.length)
  const shown = groups.reduce((n, g) => n + g.rows.length, 0)
  // 399 r3: two numbers. `total` is what the title counts (open tasks); `rows` is how many rows the drawer holds, which
  // also has the closed ones. Emptiness and the search's "n of m" are about rows: a scope with one finished task is not
  // empty, and a search that finds it reads "1 of 1", never "1 of 0".
  const title = spec.heading ?? spec.title, total = spec.listed ?? spec.count
  const rows = spec.groups.reduce((n, g) => n + g.rows.length, 0)
  return <aside className="home-drawer" role="dialog" aria-label={title} data-drawer={spec.id} data-no-drag
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }}
    onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
    <header>
      <HomeIcon id={spec.icon} size={12} tone="muted" /><strong title={spec.heading}>{title}</strong><span className="home-drawer-n">{needle ? `${shown} of ${rows}` : total}</span>
      <button type="button" className="home-drawer-close" aria-label={`Close ${spec.title}`} title="Close · Esc" onClick={onClose}>×</button>
    </header>
    {spec.sub && <p className="home-drawer-sub">{spec.sub}</p>}
    <label className="home-drawer-search"><HomeIcon id="fit" size={12} tone="faint" /><input ref={search} aria-label={`Search ${spec.title}`} placeholder="Search names, projects…" value={q} onChange={e => setQ(e.target.value)} /></label>
    <div className="home-drawer-list">
      {!rows && <p className="home-drawer-empty">{spec.empty}</p>}
      {!!rows && !shown &&<p className="home-drawer-empty">No match for “{q.trim()}”.</p>}
      {/* 399 r2: a collapsed group is its head and count; a search opens whatever matches. */}
      {groups.map(g => <section key={g.key} aria-label={typeof g.head === 'string' ? g.head : undefined} data-collapsed={(g.collapsed && !needle) || undefined}>
        <div className="home-drawer-group">{g.head}<span className="home-drawer-group-n">{g.rows.length}</span></div>
        {!(g.collapsed && !needle) && g.rows.map(r => <div key={r.id} className="home-drawer-row">{r.node}</div>)}
      </section>)}
    </div>
  </aside>
}

/** Age for a drawer row: "now", "12m", "3h", "2d". */
export function drawerAge(at: number | undefined, now: number): string {
  if (!at) return ''
  const m = Math.max(0, Math.round((now - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}
