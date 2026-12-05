import { useEffect, useMemo, useRef, useState } from 'react'
import { isLaneBoard } from '../../../shared/lanes'
import { isUnread, primarySurface, SURFACE_READ_AFTER_MS, surfaceShelf, type OpenSize, type Surface, type ViewerDef } from '../../../shared/surfaces'
import { formatAge } from '../../lib/format-age'
import { CloseIcon } from '../shared/Icons'
import { ProviderMark } from '../shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import { PopOut, type PopAnchor } from './PopOut'
import type { Rect } from '../shared/CardPopover'
import { SurfaceContent } from './SurfaceContent'
import { SurfaceKindIcon } from './SurfacesBadge'
import { KIND_LABEL, lineageVersions, surfaceHead } from './surfaces-model'
import { openSurfaceInPane } from './open-in-pane'
import './surfaces.css'

/**
 * The card's pop-out: the agent's surfaces listed by kind icon on the left
 * (primary first), the selected one rendered on the right, with pin / open
 * in pane / history ‹ ›. Opening a surface marks it seen (the badge count
 * drops). Live updates arrive through SURFACES_UPDATED via the host.
 * 374: what the agent has moved on from (surfaceShelf) folds into "Earlier"
 * under the current list, so the count and the default pick mean "now".
 */
export function SurfacesPopOut({ surfaces, viewers, agentName, initialId, size = 'default', anchor, avoid, opener, paneId, now, onClose }: {
  surfaces: Surface[]
  viewers: ViewerDef[]
  agentName: string | null
  /** Open this one first; else the primary. */
  initialId?: string | null
  /** P-V3: 'large' = full view of the one surface (centred, the list folded away). Never anchored. */
  size?: OpenSize
  anchor?: PopAnchor | null
  /** The card (never covered). */
  avoid?: Rect | null
  opener?: Element | null
  paneId?: string
  now: number
  onClose: () => void
}) {
  // Popover (anchored) vs sheet (modal, no anchor). The popover is 420 px wide: the list is a column only when
  // pinned and ≥ 640 px; otherwise a compact list ⇄ detail toggle (152 §7).
  const [pinned, setPinned] = useState(false)
  const [showList, setShowList] = useState(false)
  const providerOf = useProviderOf()
  const shelf = useMemo(() => surfaceShelf(surfaces), [surfaces])
  const current = useMemo(() => [...shelf.current].sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0) || b.updatedAt.localeCompare(a.updatedAt)), [shelf])
  const earlier = shelf.earlier
  const [showEarlier, setShowEarlier] = useState<boolean | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(initialId ?? primarySurface(surfaces)?.id ?? null)
  const [versionIndex, setVersionIndex] = useState(0)
  // A row picked before its agent republished follows the lineage to the newest (keyed or keyless); what it replaced
  // stays reachable, on purpose only, through History ‹ › — each step rendered as its own record (id, version, assets).
  const picked = surfaces.find((s) => s.id === selectedId)
  const selected = (picked ? surfaceHead(surfaces, picked) : undefined) ?? current[0] ?? earlier[0]
  const versions = useMemo(() => (selected ? lineageVersions(surfaces, selected) : []), [surfaces, selected])
  const shown = versions[Math.min(versionIndex, Math.max(0, versions.length - 1))]
  const viewer = shown ? viewers.find((v) => v.id === shown.surface.viewer) : undefined
  useEffect(() => { if (picked && selected && picked.id !== selected.id) setSelectedId(selected.id) }, [picked, selected])

  useEffect(() => { setVersionIndex(0) }, [selected?.id, selected?.version])
  // §7 addendum 2: read = open for ≥ 1 s (or scrolled); a surface updated since it was read becomes unread again and
  // re-arms the timer, so the glyph's accent always means "something you haven't seen".
  const unread = selected ? isUnread(selected) : false
  const contentRef = useRef<HTMLDivElement>(null)
  // Opened over whatever the founder was typing in (an agent's `surfaces.open`, P-V3): take focus, as the judge card does, so Esc closes it at once.
  const popRef = useRef<HTMLElement>(null)
  useEffect(() => { popRef.current?.focus() }, [initialId, size])
  useEffect(() => {
    if (!selected || !unread) return
    const id = selected.id
    const mark = () => { void window.workspace.surfaces.seen(id) }
    const t = window.setTimeout(mark, SURFACE_READ_AFTER_MS)
    const el = contentRef.current; el?.addEventListener('scroll', mark, { once: true, passive: true })
    return () => { window.clearTimeout(t); el?.removeEventListener('scroll', mark) }
  }, [selected?.id, selected?.updatedAt, unread])

  // 374: lands where the human can see it (the agent's dock, or its own tab in the agent's project); the pop-out
  // closes only once the pane exists, so a failure leaves the human where they were.
  const openInPane = async () => {
    if (!selected) return
    try {
      await openSurfaceInPane(shown?.surface ?? selected)
      onClose()
    } catch { /* main reports */ }
  }

  const popover = !!anchor
  const large = size === 'large' && !popover
  // A published surface proves an agent: its recorded provider, else its pane's, else unknown. No surface: the pane's, if any.
  const provider = surfaces[0] ? surfaces[0].provenance.provider ?? providerOf(paneId) ?? 'unknown' : providerOf(paneId)
  const titleBlock = <><h2>{provider && <ProviderMark provider={provider} className="pm-gap" />}{agentName ?? 'Agent'} · surfaces</h2><p className="judge-meta">{current.length} current{earlier.length ? ` · ${earlier.length} earlier` : ''}{shelf.older.length ? ` · ${shelf.older.length} older version${shelf.older.length === 1 ? '' : 's'}` : ''}</p></>
  // Reveal an initial Earlier selection until the human explicitly chooses to fold/unfold it.
  const earlierOpen = showEarlier ?? earlier.some((s) => s.id === selected?.id)
  const row = (s: Surface) => (
    <button key={s.id} className="surfaces-row" data-selected={s.id === selected?.id} data-unseen={isUnread(s)} onClick={() => { setSelectedId(s.id); setShowList(false) }} title={`${KIND_LABEL[s.kind]} · ${s.viewer}`}>
      <SurfaceKindIcon kind={s.kind} />
      <span className="surfaces-row-main"><strong>{s.title}</strong><small>{s.viewer}{s.version > 1 ? ` · v${s.version}` : ''}{s.live ? ' · live' : ''} · {formatAge(now - Date.parse(s.updatedAt))} ago</small></span>
      {s.primary && <em className="surfaces-pin" title="Primary">pinned</em>}
      {isUnread(s) && <i className="surfaces-dot" aria-label="Unseen" />}
    </button>
  )
  const list = <nav className="surfaces-list" aria-label="Surfaces">
          {current.length === 0 && earlier.length === 0 && <p className="judge-muted">Nothing published yet — agents use workspace.surfaces.publish.</p>}
          {current.map(row)}
          {earlier.length > 0 && <>
            <button className="surfaces-earlier-toggle" aria-expanded={earlierOpen} onClick={() => setShowEarlier(!earlierOpen)} title="Surfaces this agent has moved on from">Earlier ({earlier.length}) {earlierOpen ? '▴' : '▾'}</button>
            {earlierOpen && earlier.map(row)}
          </>}
        </nav>
  return (
    <PopOut popRef={popRef} label={`Surfaces${agentName ? ` · ${agentName}` : ''}`} onClose={onClose} anchor={anchor} avoid={avoid} opener={opener} pinned={pinned} width={isLaneBoard(shown?.content.data) ? 560 : undefined} onPin={setPinned} pinKey={paneId ? `surfaces:${paneId}` : undefined} sizeKey={large ? 'surfaces:large' : undefined} header={titleBlock} wide className="surfaces-pop" data-popover={popover || undefined} data-size={large ? 'large' : undefined} data-list={popover && showList ? 'open' : undefined}>
      {!popover && <header className="judge-head surfaces-head">
        <div className="judge-title">{titleBlock}</div>
        <button className="judge-close" onClick={onClose} aria-label="Close" title="Close (Esc)"><CloseIcon size="sm" /></button>
      </header>}
      <div className="surfaces-body">
        {list}
        <section className="surfaces-view" aria-live="polite">
          {selected && shown ? (
            <>
              <div className="surfaces-toolbar">
                {popover && current.length + earlier.length > 1 && <button className="surface-btn surfaces-list-toggle" aria-expanded={showList} onClick={() => setShowList(v => !v)} title="All surfaces">{current.length} ▾</button>}
                <strong className="surfaces-view-title">{selected.title}</strong>
                <span className="judge-spacer" />
                {versions.length > 1 && (
                  <span className="surfaces-history" role="group" aria-label="History">
                    <button onClick={() => setVersionIndex((i) => Math.min(versions.length - 1, i + 1))} disabled={versionIndex >= versions.length - 1} title="Older">‹</button>
                    <span>v{shown.version}{shown.current ? '' : ' (older)'} · {formatAge(now - Date.parse(shown.at))} ago</span>
                    <button onClick={() => setVersionIndex((i) => Math.max(0, i - 1))} disabled={versionIndex === 0} title="Newer">›</button>
                  </span>
                )}
                <button className="surface-btn" aria-pressed={selected.primary} onClick={() => void window.workspace.surfaces.pin(selected.id, !selected.primary)} title="Show this one first on the card">{selected.primary ? 'Primary' : 'Make primary'}</button>
                <button className="surface-btn" onClick={() => void openInPane()} title="Open in a pane in the right dock">Open in pane</button>
              </div>
              <div className="surfaces-content" ref={contentRef}>
                <SurfaceContent key={shown.surface.id} surface={shown.surface} viewer={viewer} content={shown.content} version={shown.version} />
              </div>
            </>
          ) : <p className="judge-muted">Pick a surface</p>}
        </section>
      </div>
    </PopOut>
  )
}
