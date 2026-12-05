import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

/**
 * 559: the sidebar's long row lists render only the rows that intersect the Projects scroller (plus an overscan), with
 * padding standing in for the rest. Every tab row is one fixed height (`--sb-row`, 28 px; measured from the first row
 * drawn, so a CSS change follows), so a row's offset is exact and the scroll position never moves.
 *
 * The tree stays a tree: the window lives INSIDE each list (a group's rows, the ungrouped band, the Archived group), so
 * group headers, drop targets, menus and the idle fold are untouched. A list shorter than `minRows` renders whole, and
 * so does every list when no scroller is provided (tests that mount the tree bare, Recent, popovers).
 *
 * Rows that must exist whatever the window: the ones the caller pins (the active tab, the project's return hint), the
 * row holding keyboard focus, and the row being dragged. A pinned row outside the window is drawn at its own slot
 * (absolute), so nothing shifts when it scrolls in.
 *
 * `scrollSidebarRowIntoWindow(key)`: a reveal (Home selection, auto-reveal) asks for a row that is not drawn; the list
 * that owns it scrolls the scroller so its slot is in view, the row renders on that update, and the caller's own
 * `scrollIntoView` retry finds it (sidebar-reveal.ts, auto-reveal.ts both retry for ROW_APPEAR_GRACE_MS).
 */

export const SIDEBAR_ROW_PX = 28
/** Lists shorter than this render every row: a window would only add bookkeeping. */
export const WINDOW_MIN_ROWS = 40
export const WINDOW_OVERSCAN = 8

/** `layout` counts the scroller's content changes (anything above a list can move it: a section collapsing, a group
 *  opening) so a list re-measures its offset even when scrollTop, the viewport and its own rows are unchanged (r2). */
interface ScrollerSnapshot { top: number; height: number; layout: number }
export interface SidebarScroller {
  el: HTMLElement
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => ScrollerSnapshot
  /** Re-read the scroller now (after a programmatic scroll: no scroll event is waited for); `true` = its content changed. */
  refresh: (layoutChanged?: boolean) => void
}

const Ctx = createContext<SidebarScroller | null>(null)
const NONE: ScrollerSnapshot = { top: 0, height: 0, layout: 0 }

/** Wraps the lists that scroll inside `el` (the Projects nav). `el` null = no window (everything renders). */
export function SidebarScrollerProvider({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  const store = useMemo<SidebarScroller | null>(() => {
    if (!el) return null
    let snapshot: ScrollerSnapshot = { top: el.scrollTop, height: el.clientHeight, layout: 0 }
    const listeners = new Set<() => void>()
    const refresh = (layoutChanged = false) => {
      const top = el.scrollTop, height = el.clientHeight
      if (!layoutChanged && top === snapshot.top && height === snapshot.height) return
      snapshot = { top, height, layout: snapshot.layout + (layoutChanged ? 1 : 0) }
      for (const l of listeners) l()
    }
    return { el, refresh, getSnapshot: () => snapshot, subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } } }
  }, [el])
  useEffect(() => {
    if (!store) return
    const el = store.el
    let frame = 0
    const onScroll = () => { if (frame) return; frame = requestAnimationFrame(() => { frame = 0; store.refresh() }) }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => store.refresh()) : null
    ro?.observe(el)
    const onResize = () => store.refresh()
    window.addEventListener('resize', onResize)
    // Content above a list moved it (a section collapsed, a group opened, rows arrived): one layout tick per frame.
    let layoutFrame = 0
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => { if (layoutFrame) return; layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; store.refresh(true) }) }) : null
    mo?.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style', 'class', 'data-collapsed', 'aria-expanded'] })
    store.refresh()
    return () => { el.removeEventListener('scroll', onScroll); ro?.disconnect(); mo?.disconnect(); window.removeEventListener('resize', onResize); if (frame) cancelAnimationFrame(frame); if (layoutFrame) cancelAnimationFrame(layoutFrame) }
  }, [store])
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>
}

const noSubscribe = () => () => {}
const noneSnapshot = () => NONE

/** Every mounted window: how to bring one of its rows on screen. */
interface WindowHandle { has: (key: string) => boolean; scrollTo: (key: string) => void }
const windows = new Set<WindowHandle>()

/** A row the lists know but have not drawn: scroll its slot into the scroller (nearest edge). Returns whether a list
 *  owns that key. The row renders on the scroller update that follows. */
export function scrollSidebarRowIntoWindow(key: string): boolean {
  for (const w of windows) if (w.has(key)) { w.scrollTo(key); return true }
  return false
}

export function WindowedRows<T>({ rows, keyOf, pin, render, minRows = WINDOW_MIN_ROWS, overscan = WINDOW_OVERSCAN }: {
  rows: readonly T[]
  keyOf: (row: T) => string
  /** Rows drawn whatever the window (the active tab, the return hint). */
  pin?: (row: T) => boolean
  render: (row: T) => ReactNode
  minRows?: number
  overscan?: number
}) {
  const scroller = useContext(Ctx)
  const windowed = !!scroller && rows.length >= minRows
  const view = useSyncExternalStore(windowed ? scroller.subscribe : noSubscribe, windowed ? scroller.getSnapshot : noneSnapshot)
  const wrap = useRef<HTMLDivElement>(null)
  // The list's top within the scroller's content, and the row height as drawn.
  const [offset, setOffset] = useState(0)
  const [rowH, setRowH] = useState(SIDEBAR_ROW_PX)
  // Keys held on screen by the person: keyboard focus, a drag in progress.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set())
  const hold = (key: string | null, on: boolean) => { if (!key) return; setHeld((prev) => { if (prev.has(key) === on) return prev; const next = new Set(prev); if (on) next.add(key); else next.delete(key); return next }) }
  const keyAt = (e: { target: EventTarget | null }) => (e.target as Element | null)?.closest?.('[data-wk]')?.getAttribute('data-wk') ?? null

  /** The list's top within the scroller's content, read from the DOM now. */
  const measureOffset = () => {
    const el = scroller?.el, w = wrap.current
    if (!el || !w) return offset
    const top = w.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    return Number.isFinite(top) ? top : offset
  }
  useLayoutEffect(() => {
    if (!windowed || !wrap.current) return
    const top = measureOffset()
    if (Math.abs(top - offset) >= 0.5) setOffset(top)
    const first = wrap.current.querySelector<HTMLElement>('[data-wk] > *')
    const h = first?.offsetHeight
    if (h && h !== rowH) setRowH(h)
  }, [windowed, view.top, view.height, view.layout, rows.length, scroller, offset, rowH])

  const index = useMemo(() => { const m = new Map<string, number>(); rows.forEach((r, i) => m.set(keyOf(r), i)); return m }, [rows, keyOf])
  useEffect(() => {
    if (!windowed) return
    const handle: WindowHandle = {
      has: (key) => index.has(key),
      scrollTo: (key) => {
        const i = index.get(key)
        if (i === undefined) return
        // Measured now, not the cached offset: a section above may have moved this list since the last layout tick.
        const el = scroller.el, rowTop = measureOffset() + i * rowH, rowBottom = rowTop + rowH
        if (rowTop < el.scrollTop) el.scrollTop = rowTop
        else if (rowBottom > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, rowBottom - el.clientHeight)
        scroller.refresh(true)
      },
    }
    windows.add(handle)
    return () => { windows.delete(handle) }
  }, [windowed, index, scroller, offset, rowH])

  if (!windowed) return <>{rows.map(render)}</>

  const measured = view.height > 0
  const viewTop = view.top - offset
  const start = measured ? Math.max(0, Math.min(rows.length, Math.floor(viewTop / rowH) - overscan)) : 0
  const end = measured ? Math.max(start, Math.min(rows.length, Math.ceil((viewTop + view.height) / rowH) + overscan)) : Math.min(rows.length, minRows)
  // One child list in index order: the window's rows in flow, a pinned row outside it at its own slot (absolute). One
  // list, keyed by row, so a row that leaves the window while focused or dragged keeps its element (and its focus).
  const drawn: Array<[T, number, boolean]> = []
  if (pin || held.size) rows.forEach((r, i) => { if (i < start && (held.has(keyOf(r)) || pin?.(r))) drawn.push([r, i, true]) })
  for (let i = start; i < end; i++) drawn.push([rows[i], i, false])
  if (pin || held.size) rows.forEach((r, i) => { if (i >= end && (held.has(keyOf(r)) || pin?.(r))) drawn.push([r, i, true]) })
  return (
    <div ref={wrap} className="sb-window" data-window-rows={rows.length} data-window-drawn={drawn.length}
      style={{ position: 'relative', paddingTop: start * rowH, paddingBottom: (rows.length - end) * rowH }}
      onFocusCapture={(e) => hold(keyAt(e), true)} onBlurCapture={(e) => hold(keyAt(e), false)}
      onDragStartCapture={(e) => hold(keyAt(e), true)} onDragEndCapture={(e) => hold(keyAt(e), false)}>
      {drawn.map(([r, i, outside]) => <div key={keyOf(r)} data-wk={keyOf(r)} data-window-pinned={outside || undefined}
        style={outside ? { position: 'absolute', top: i * rowH, left: 0, right: 0 } : { display: 'contents' }}>{render(r)}</div>)}
    </div>
  )
}

/** The element the Projects nav is, as state (a ref alone is not set on the first render). */
export function useScrollerElement(): [HTMLElement | null, (el: HTMLElement | null) => void] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const set = useCallback((next: HTMLElement | null) => setEl((prev) => (prev === next ? prev : next)), [])
  return [el, set]
}
