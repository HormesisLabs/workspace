import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './home-map-toolbar.css'

/** One collapsible Home toolbar control. `node` renders identically inline and inside the overflow menu. */
export interface HomeToolbarItem { id: string; label: string; node: React.ReactNode; /** Rendered after the selection slot, in the right-hand cluster. */ end?: boolean; /** §16: the right-hand cluster's groups (view | layout | inspect); a divider separates consecutive groups. */ group?: 'view' | 'layout' | 'inspect'; /** Folded with "⋯" closed, the node stays mounted, hidden (see HOME_TOOLBAR_KEEP_MOUNTED). */ keepMounted?: boolean }

/** 447 r2 (Hani F.'s review): items whose node must stay mounted while folded into a closed "⋯" — the Layout menu: ⇧⌘L opens
 *  it from wherever it is (folded, it opens under "⋯"), and a request it never saw mounted is never replayed. */
export const HOME_TOOLBAR_KEEP_MOUNTED: ReadonlySet<string> = new Set(['arrange'])

/** Most important first: the last entries collapse into "⋯" first. Ids not listed collapse before any listed id.
 * 447 (founder: "We should be able to easily access this"): Layout ranked right after Scope, so it folded only when nothing
 * but Fit and Scope fit (release307 folded it at a 1100 px window, behind the counts and the drawer chips).
 * A3 (358, founder card b251fca3): Layout is the LAST to fold: on a map too narrow for Scope and Layout, Scope goes into
 * "⋯" and Layout (Arrange, the way out of a bad arrangement) stays in the row. */
export const HOME_TOOLBAR_PRIORITY = ['arrange', 'fit', 'scope', 'counts', 'drawer-tasks', 'drawer-requests', 'drawer-runs', 'inspector', 'find', 'legend', 'messages', 'zoom', 'search', 'select-area', 'runs', 'traffic', 'unknown', 'message-log', 'in-view'] as const

/** 223 (founder: "we have to have enough space to move shit"): the row is the window's title bar, so it always keeps one
 * clear window-drag stretch at least this wide. Controls fold into "⋯" before the stretch gets any shorter. */
export const TOOLBAR_GRAB_MIN = 120

const rank = (id: string) => { const i = (HOME_TOOLBAR_PRIORITY as readonly string[]).indexOf(id); return i < 0 ? HOME_TOOLBAR_PRIORITY.length : i }
export const byPriority = (ids: string[]) => [...ids].sort((a, b) => rank(a) - rank(b) || ids.indexOf(a) - ids.indexOf(b))

/** Which items go into the overflow menu. `available` is the toolbar's content width; `fixed` is everything that is
 * always inline (the TOOLBAR_GRAB_MIN drag stretch, which also holds the selection cue); `more` is the "⋯" button. Items are kept strictly in priority order, so a
 * lower-priority control is never visible while a higher-priority one is hidden. Unmeasured items count as 0. */
export function toolbarOverflow({ ids, widths, available, fixed, more, gap }: { ids: string[]; widths: ReadonlyMap<string, number>; available: number; fixed: number; more: number; gap: number }): string[] {
  if (available <= 0 || !ids.length) return []
  const width = (id: string) => widths.get(id) ?? 0
  const all = ids.reduce((sum, id) => sum + width(id) + gap, fixed)
  if (all <= available + .5) return []
  let used = fixed + more + gap
  const ordered = byPriority(ids), keep = new Set<string>()
  for (const id of ordered) { if (used + width(id) + gap > available + .5) break; used += width(id) + gap; keep.add(id) }
  return ordered.filter(id => !keep.has(id))
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** The Home map header. It is one fixed-height row at every width: controls that do not fit move into "⋯", and the
 * selection count/cue lives in a reserved fixed-width slot, so neither selection nor resizing changes its height.
 * 223: it is also the window's title bar (there is no blank band above Home): the whole row is a window-drag region,
 * every control opts out by its own box (index.css), and a grab stretch of ≥ TOOLBAR_GRAB_MIN is always left clear. */
export function HomeMapToolbar({ items, selection, overlay }: { items: HomeToolbarItem[]; selection: React.ReactNode; overlay?: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const widths = useRef(new Map<string, number>())
  const [hidden, setHidden] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const ids = items.map(i => i.id)
  const idsKey = ids.join('|')

  const measureRef = useRef<() => void>(() => {})
  measureRef.current = () => {
    const bar = root.current
    if (!bar) return
    for (const el of bar.querySelectorAll<HTMLElement>(':scope > [data-toolbar-item]')) widths.current.set(el.dataset.toolbarItem!, el.getBoundingClientRect().width)
    const box = bar.getBoundingClientRect(), style = getComputedStyle(bar)
    const gap = parseFloat(style.columnGap) || 0
    const available = box.width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
    const next = box.width > 0 ? toolbarOverflow({ ids, widths: widths.current, available, fixed: TOOLBAR_GRAB_MIN + gap, more: moreButton.current?.getBoundingClientRect().width || 30, gap }) : []
    setHidden(prev => prev.join('|') === next.join('|') ? prev : next)
    placeRef.current()
  }
  // Size changes (window, dock, Work rail, fonts, a control's own label) arrive through one observer; the callback reads
  // the live DOM, so it is safe to call with any entries.
  const observer = useRef<ResizeObserver | undefined>(undefined)
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(() => measureRef.current())
    return () => { observer.current?.disconnect(); observer.current = undefined }
  }, [])
  useLayoutEffect(() => {
    const bar = root.current, o = observer.current
    if (!bar) return
    if (o) { o.disconnect(); o.observe(bar); for (const el of bar.querySelectorAll<HTMLElement>(':scope > [data-toolbar-item]')) o.observe(el) }
    measureRef.current()
  }, [idsKey, hidden])

  const overflow = byPriority(hidden.filter(id => ids.includes(id)))
  const hasMore = overflow.length > 0
  useEffect(() => { if (!hasMore) setOpen(false) }, [hasMore])
  /** 447 (founder: "None of the layout options work"): a control in the panel may open its own popover, portalled apart
   *  (the Layout menu, `data-toolbar-popover`). That popover is part of the panel: a press or the focus inside it must not
   *  close the panel, or the control unmounts under the press and the click lands on nothing. */
  const ours = (node: Node | null) => !!node && (!!panel.current?.contains(node) || !!moreButton.current?.contains(node) || !!(node as Element).closest?.('[data-toolbar-popover]'))
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!ours(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  // The menu is portalled and fixed so a narrow map (the dock open on a small window) never clips or squeezes it.
  const [place, setPlace] = useState<{ top: number; left: number }>()
  const placeRef = useRef<() => void>(() => {})
  placeRef.current = () => {
    const button = moreButton.current?.getBoundingClientRect(), width = panel.current?.getBoundingClientRect().width ?? 0
    if (!open || !button) return
    const left = Math.max(8, Math.min(button.right - width, window.innerWidth - width - 8))
    setPlace(prev => prev && prev.top === button.bottom + 6 && prev.left === left ? prev : { top: button.bottom + 6, left })
  }
  useLayoutEffect(() => {
    if (!open) { setPlace(undefined); return }
    placeRef.current()
    const onResize = () => placeRef.current()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, overflow.join('|')])
  useEffect(() => { if (open) panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus() }, [open])
  const close = () => { setOpen(false); moreButton.current?.focus() }
  const panelKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { if (e.defaultPrevented) return; e.preventDefault(); e.stopPropagation(); close(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const target = e.target as HTMLElement
    if (target.tagName === 'SELECT' || target.closest('[role="menu"]')) return
    const focusable = [...panel.current!.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const i = focusable.indexOf(target)
    if (!focusable.length) return
    e.preventDefault()
    focusable[(i + (e.key === 'ArrowDown' ? 1 : -1) + focusable.length) % focusable.length].focus()
  }

  const inline = (item: HomeToolbarItem) => overflow.includes(item.id) ? null : <div key={item.id} className="home-toolbar-item" data-toolbar-item={item.id} data-toolbar-group={item.group}>{item.node}</div>
  // 447 r2: folded with "⋯" closed, a keep-mounted item waits here, hidden (no width, no focus), not unmounted.
  const offstage = open ? [] : items.filter(i => overflow.includes(i.id) && (i.keepMounted ?? HOME_TOOLBAR_KEEP_MOUNTED.has(i.id)))
  return <div ref={root} className="home-map-toolbar draggable-region select-none" data-overflowing={hasMore}>
    {items.filter(i => !i.end).map(inline)}
    {/* The selection cue sits INSIDE the grab stretch, right-aligned: its words stay window-draggable (spans in the drag region),
        so the row no longer reserves a separate, mostly empty slot that pushed controls into "⋯". */}
    <div className="home-toolbar-grab" data-drag-gutter><div ref={slot} className="home-toolbar-selection" data-toolbar-slot>{selection}</div></div>
    {items.filter(i => i.end).map(inline)}
    {hasMore && <span className="home-toolbar-divider" aria-hidden />}
    {offstage.length > 0 && <div className="home-toolbar-offstage" hidden>{offstage.map(i => <div key={i.id} data-toolbar-offstage-item={i.id}>{i.node}</div>)}</div>}
    {hasMore && <div className="home-toolbar-more">
      <button ref={moreButton} type="button" className="home-toolbar-more-button" aria-label="More map controls" title={overflow.map(id => items.find(i => i.id === id)?.label).join(', ')}
        aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(!open)}
        onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true) } }}>⋯</button>
      {open && createPortal(<div ref={panel} id={panelId} data-no-drag role="group" aria-label="More map controls" className="home-toolbar-overflow" onKeyDown={panelKeys}
        style={{ top: place?.top ?? 0, left: place?.left ?? 0 }}
        onBlur={e => { const to = e.relatedTarget as Node | null; if (to && !ours(to)) setOpen(false) }}>
        {overflow.map(id => { const item = items.find(i => i.id === id)!; return <div key={id} className="home-toolbar-overflow-row" data-toolbar-overflow-item={id}>{item.node}</div> })}
      </div>, document.body)}
    </div>}
    {overlay}
  </div>
}
