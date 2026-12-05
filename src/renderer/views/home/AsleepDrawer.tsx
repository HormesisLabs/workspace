import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { HomeAgent } from '../home-map-model'
import { HomeIcon } from '../../components/icons/HomeIcon'
import { asleepGroupKey } from './fold-rule'
import { holdsForReveal, revealHeldAgent, wakeAsleepAgent } from './lead-and-wake'
import { ASLEEP_COPY, SLOT_COPY } from './home-copy'
import { agentFindWords } from './inspector-model'
import './asleep-drawer.css'

/**
 * 319 (founder pick 4 Oct, option B): a project's asleep agents live in a drawer behind one `☾ N` chip on its header,
 * not on the map. The drawer is an OVERLAY (a portal at the chip's screen rect): opening it moves nothing, not the camera,
 * not a project, not a group. It lists the sleepers by group in the saved group order, with a filter. A row follows the
 * map card gesture (PM RULING-r2, 323): a single click SELECTS it and previews it in the dock (`onInspect`; nothing wakes,
 * the drawer stays open); a DOUBLE-CLICK opens the agent's terminal (`onAgent`), waking it if asleep, into its own slot (the
 * owner keeps it a card from that frame: `onWoke`). No camera move either way. A group's "Show on map" is its own override
 * of the global setting. The Archived tier (asleep past the archive setting, nothing open) is listed apart, collapsed.
 */
export interface AsleepDrawerGroup { key: string; title: string; agents: HomeAgent[] }

const nameOf = (a: HomeAgent) => a.displayName || a.agentIdentity?.name || a.title || 'Agent'
const taskOf = (a: HomeAgent) => (a.title && a.title !== nameOf(a) ? a.title : '')

/** Sleepers by group, in the order their groups first appear in `order` (the map's saved group order), then by name. */
export function drawerGroups(agents: readonly HomeAgent[], order: readonly string[] = []): AsleepDrawerGroup[] {
  const byKey = new Map<string, AsleepDrawerGroup>()
  for (const a of agents) {
    const key = asleepGroupKey(a), g = byKey.get(key) ?? { key, title: a.group?.trim() || 'Ungrouped', agents: [] }
    g.agents.push(a); byKey.set(key, g)
  }
  const rank = (k: string) => { const i = order.indexOf(k); return i < 0 ? Number.MAX_SAFE_INTEGER : i }
  return [...byKey.values()].sort((x, y) => rank(x.key) - rank(y.key) || x.title.localeCompare(y.title))
}

/** The drawer's filter and 319's sleeper reveal read the same words as Find on map (477: `agentFindWords`). */
export function matchesFilter(a: HomeAgent, q: string): boolean {
  const t = q.trim().toLowerCase()
  return !t || agentFindWords(a, undefined).some(v => !!v && v.toLowerCase().includes(t))
}

/** Wake one sleeper: an archived pane resumes, a held one is revealed, a quiet live one is simply shown. */
export function wakeFromDrawer(a: HomeAgent, onWoke?: (paneId: string) => void): void {
  if (!a.paneId) return
  onWoke?.(a.paneId)
  if (a.asleep && a.tabId) void wakeAsleepAgent(a.tabId, a.paneId, nameOf(a))
  else if (holdsForReveal(a)) void revealHeldAgent(a.paneId)
}

/** `asleep` off the map plus `archived` (the tier): the number is both, the words say which (Codex pair, 4 Oct). */
/** 368: `groups`: how many of its groups are off the map because everyone in them is asleep (they take no room; the
 *  drawer lists them by group, and a double-click on an agent wakes it into its group). */
/** A3 (358): `idle`: how many of `asleep` are live agents folded for being idle (they are "idle", the status bar's word). */
export function AsleepChip({ project, asleep, archived = 0, groups = 0, idle = 0, open, onToggle }: { project: string; asleep: number; archived?: number; groups?: number; idle?: number; open: boolean; onToggle: (anchor: HTMLElement) => void }) {
  const count = asleep + archived
  return <button type="button" className="home-asleep-chip" data-asleep-count={count} data-asleep-groups={groups || undefined} data-idle-folded={idle || undefined} data-home-control data-home-toggle aria-expanded={open} aria-haspopup="dialog"
    aria-label={ASLEEP_COPY.chipAria(asleep, project, archived, groups, idle)} title={ASLEEP_COPY.chipTitle(asleep, project, archived, groups, idle)}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onToggle(e.currentTarget) }}>
    <HomeIcon id="asleep" size={12} /><span>{count}</span>{groups > 0 && <span className="home-asleep-chip-groups">{ASLEEP_COPY.chipGroups(groups)}</span>}
  </button>
}

/** Where the drawer opens: under the chip, or above it when there is more room above (a chip near the bottom edge), always
 *  inside the viewport, its list scrolling inside. */
export function drawerPlacement(chip: { left: number; top: number; bottom: number }, view: { width: number; height: number }, w = 320, gap = 6, margin = 8): { left: number; top?: number; bottom?: number; maxHeight: number } {
  const left = Math.max(margin, Math.min(chip.left, view.width - w - margin))
  const below = view.height - chip.bottom - gap - margin, above = chip.top - gap - margin
  return below >= 240 || below >= above ? { left, top: chip.bottom + gap, maxHeight: Math.max(0, below) } : { left, bottom: view.height - chip.top + gap, maxHeight: Math.max(0, above) }
}

export function AsleepDrawer({ anchor, project, groups: liveGroups, archived: liveArchived, shownGroup, onToggleGroup, onShowAll, onWoke, onInspect, onOpen, selectedPaneId, onClose, more = false }: {
  anchor: HTMLElement
  /** 331: the list behind a full slot's "+N more" chip (awake agents of one group): no asleep words, no Show on map. */
  more?: boolean
  /** 707 C: the "more" list's one action: put the group's hidden members on the map (centres the first). */
  onShowAll?: () => void
  project: string
  groups: AsleepDrawerGroup[]
  archived: HomeAgent[]
  shownGroup: (key: string) => boolean
  onToggleGroup: (key: string) => void
  onWoke?: (paneId: string) => void
  /** Single click: select and preview in the dock (the map card's `onInspect`). */
  onInspect?: (a: HomeAgent) => void
  /** Double-click: open its terminal (the map's `onAgent`, AgentInteractions `openAgent`). */
  onOpen?: (a: HomeAgent) => void
  selectedPaneId?: string
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // The list it opened with, kept while it is open: a click previews the agent, and Rule C then draws the inspected pane
  // on the map, which takes it out of the folded list. Its row must not vanish under the pointer (the double-click that
  // opens it lands on the same row). Reopening reads the live list.
  const [{ groups, archived }] = useState(() => ({ groups: liveGroups, archived: liveArchived }))
  const [q, setQ] = useState('')
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [at, setAt] = useState<ReturnType<typeof drawerPlacement>>()
  useLayoutEffect(() => { setAt(drawerPlacement(anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight })) }, [anchor])
  // Dismissed, focus goes back to the chip that opened it (unless a wake took it to the woken card).
  useEffect(() => () => { if (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement)) anchor.focus?.() }, [anchor])
  // A press outside, Escape, or a wheel over the map (the camera would leave the chip behind) closes it.
  useEffect(() => {
    const outside = (e: Event) => { const t = e.target as Node; if (!ref.current?.contains(t) && !anchor.contains(t)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('pointerdown', outside, true); document.addEventListener('wheel', outside, { capture: true, passive: true }); document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('wheel', outside, true); document.removeEventListener('keydown', key, true) }
  }, [anchor, onClose])
  const total = groups.reduce((n, g) => n + g.agents.length, 0), idle = groups.reduce((n, g) => n + g.agents.filter(a => !a.asleep).length, 0)
  const title = more ? SLOT_COPY.drawerTitle(total, project) : ASLEEP_COPY.drawerTitle(total, project, archived.length, idle)
  // A3 (358): a live idle agent is not asleep: its row wears the status bar's idle ring, and the filter names neither.
  const filterWords = more ? SLOT_COPY.filter : idle ? ASLEEP_COPY.filterAny : ASLEEP_COPY.filter
  const visible = useMemo(() => groups.map(g => ({ ...g, agents: g.agents.filter(a => matchesFilter(a, q)) })).filter(g => g.agents.length), [groups, q])
  const archivedHits = useMemo(() => archived.filter(a => matchesFilter(a, q)), [archived, q])
  const row = (a: HomeAgent, kind: 'asleep' | 'archived') => <li key={a.paneId}>
    <button type="button" className="home-asleep-row" data-pane={a.paneId} data-tier={kind} aria-pressed={selectedPaneId === a.paneId} data-selected={selectedPaneId === a.paneId || undefined} title={more && !a.asleep ? `${nameOf(a)}: click to preview it; double-click to open it.` : kind === 'archived' ? ASLEEP_COPY.archivedRowTitle(nameOf(a)) : a.asleep ? ASLEEP_COPY.rowTitle(nameOf(a)) : ASLEEP_COPY.idleRowTitle(nameOf(a))}
      onClick={() => onInspect?.(a)} onDoubleClick={() => { wakeFromDrawer(a, onWoke); onOpen?.(a); onClose() }}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); wakeFromDrawer(a, onWoke); onOpen?.(a); onClose() } }}>
      {(!more || a.asleep) && <HomeIcon id={kind === 'archived' ? 'archived' : a.asleep ? 'asleep' : 'idle'} size={12} />}<span className="home-asleep-name">{nameOf(a)}</span><span className="home-asleep-task">{taskOf(a)}</span>
    </button>
  </li>
  return createPortal(<div ref={ref} className="home-arrange home-asleep-drawer" data-more={more || undefined} role="dialog" aria-label={title} data-home-control
    style={at ? { left: at.left, top: at.top, bottom: at.bottom, maxHeight: at.maxHeight } : { visibility: 'hidden' }}>
    <div className="home-asleep-head">{!more && <HomeIcon id="asleep" size={12} />}<strong>{title}</strong><span className="home-asleep-hint">{ASLEEP_COPY.drawerHint}</span>{more && onShowAll && <button type="button" className="home-asleep-showall" onClick={onShowAll}>{SLOT_COPY.showAll}</button>}</div>
    <input className="home-asleep-filter" type="search" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={filterWords} aria-label={filterWords} />
    <div className="home-asleep-list">
      {visible.map(g => <section key={g.key} data-group={g.key}>
        <div className="home-asleep-group"><span className="home-map-label">{g.title} · {g.agents.length}</span>
          {!more && <button type="button" className="home-asleep-show" aria-pressed={shownGroup(g.key)} onClick={() => onToggleGroup(g.key)}>{shownGroup(g.key) ? ASLEEP_COPY.hideGroup : ASLEEP_COPY.showGroup}</button>}
        </div>
        <ul>{g.agents.map(a => row(a, 'asleep'))}</ul>
      </section>)}
      {!visible.length && !archivedHits.length && <p className="home-asleep-empty">{q.trim() ? ASLEEP_COPY.noMatch(q.trim()) : more ? SLOT_COPY.none : ASLEEP_COPY.none}</p>}
      {archivedHits.length > 0 && <section data-archived>
        <button type="button" className="home-asleep-group home-asleep-archived" aria-expanded={archivedOpen || !!q.trim()} title={ASLEEP_COPY.archivedTitle} onClick={() => setArchivedOpen(v => !v)}>
          <HomeIcon id="archived" size={12} /><span className="home-map-label">{ASLEEP_COPY.archivedHeading(archivedHits.length)}</span>
        </button>
        {(archivedOpen || !!q.trim()) && <ul>{archivedHits.map(a => row(a, 'archived'))}</ul>}
      </section>}
    </div>
  </div>, document.body)
}
