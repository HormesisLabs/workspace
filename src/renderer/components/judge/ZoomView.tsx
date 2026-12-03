import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { FolderIcon } from '../shared/Icons'
import { HomeIcon } from '../icons/HomeIcon'
import { AUTO, anchoredScroll, effectiveScale, fillScale, fillsAtFit, isZoomed, stepScale, toggleActual, wheelFactor, wheelZooms, zoomLabel, zoomTo, type Scroll, type Size, type ZoomState } from './zoom-model'
import { fileManager, isMac, kbd } from '../../lib/platform'

/**
 * 343: the zoomable picture view of a judge card. A scroll box (`.jd-zv`) holds the picture drawn at its scale
 * (`.jd-zv-content`), centred while smaller than the box, so panning IS scrolling: the wheel and two-finger scroll pan
 * natively, a drag pans, arrows pan (the viewer's keys). One controller (`useZoom`) can drive several views at once — the
 * two image sides of a document pair zoom and pan together; the slider's two pictures are one view already.
 */

/** `fills`: at a WHOLE fit the content fills the view and the picture is drawn contain (the slider's 271 box); a tall pair's
 *  width fit and any free scale size it (fillsAtFit). */
interface ViewEntry { natural: Size | null; fills: boolean; pending?: Scroll }
const viewSize = (el: HTMLElement): Size => ({ w: el.clientWidth, h: el.clientHeight })
/** The scale a view draws its picture at, and the drawn size (null until the picture's size is known). */
const viewScale = (e: Pick<ViewEntry, 'natural' | 'fills'>, s: ZoomState, v: Size): number => (e.fills && fillsAtFit(s, e.natural, v) ? fillScale(e.natural, v) : effectiveScale(s, e.natural, v))
const drawnSize = (e: Pick<ViewEntry, 'natural' | 'fills'>, s: ZoomState, v: Size): Size | null => {
  if (!e.natural) return null
  const k = viewScale(e, s, v)
  return { w: Math.round(e.natural.w * k), h: Math.round(e.natural.h * k) }
}

export interface ZoomController {
  state: ZoomState
  /** The scale on screen (the first picture's), for the level readout; documents alone read the free scale or 100 %. */
  scale: number
  /** The first picture's readable-fit scale (1 with no picture): a document side's text zoom is relative to it. */
  fitScale: number
  zoomed: boolean
  zoomIn: (anchor?: { x: number; y: number }) => void
  zoomOut: (anchor?: { x: number; y: number }) => void
  zoomBy: (factor: number, anchor?: { x: number; y: number }) => void
  reset: () => void
  toggleActual: (anchor?: { x: number; y: number }) => void
  /** Pans every view; false when nothing can move on that axis (the key then belongs to the card). */
  panBy: (dx: number, dy: number) => boolean
  /** @internal ZoomView plumbing */
  register: (el: HTMLDivElement, natural: Size | null, fills: boolean) => () => void
  /** @internal */
  entry: (el: HTMLDivElement) => ViewEntry | undefined
  /** @internal */
  syncScroll: (from: HTMLDivElement) => void
  /** @internal */
  resized: () => void
}

export function useZoom(resetKey?: unknown, fit: ZoomState['fit'] = 'auto'): ZoomController {
  const initial = { ...AUTO, fit }
  const [state, setState] = useState<ZoomState>(initial)
  // bumped when a view registers, leaves or resizes: the level readout follows the fit
  const [, setTick] = useState(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const views = useRef(new Map<HTMLDivElement, ViewEntry>())
  const syncing = useRef(false)
  useEffect(() => { const next = { ...AUTO, fit }; stateRef.current = next; setState(next) }, [resetKey, fit])

  const shownScale = useCallback((s: ZoomState): number => {
    for (const [el, e] of views.current) if (e.natural) return viewScale(e, s, viewSize(el))
    return s.fit ? 1 : s.scale
  }, [])
  const apply = useCallback((next: ZoomState, anchor?: { x: number; y: number }) => {
    const cur = stateRef.current
    for (const [el, e] of views.current) {
      const v = viewSize(el)
      const before = drawnSize(e, cur, v), after = drawnSize(e, next, v)
      if (before && after) e.pending = anchoredScroll({ left: el.scrollLeft, top: el.scrollTop }, v, before, after, anchor ?? { x: v.w / 2, y: v.h / 2 })
    }
    stateRef.current = next
    setState(next)
  }, [])
  const register = useCallback((el: HTMLDivElement, natural: Size | null, fills: boolean) => {
    views.current.set(el, { natural, fills })
    setTick(t => t + 1)
    return () => { views.current.delete(el); setTick(t => t + 1) }
  }, [])
  const resized = useCallback(() => setTick(t => t + 1), [])
  const entry = useCallback((el: HTMLDivElement) => views.current.get(el), [])
  const syncScroll = useCallback((from: HTMLDivElement) => {
    if (syncing.current || views.current.size < 2) return
    syncing.current = true
    const fx = from.scrollWidth > from.clientWidth ? from.scrollLeft / (from.scrollWidth - from.clientWidth) : 0
    const fy = from.scrollHeight > from.clientHeight ? from.scrollTop / (from.scrollHeight - from.clientHeight) : 0
    for (const el of views.current.keys()) {
      if (el === from) continue
      el.scrollLeft = fx * Math.max(0, el.scrollWidth - el.clientWidth)
      el.scrollTop = fy * Math.max(0, el.scrollHeight - el.clientHeight)
    }
    // the followers' own scroll events arrive before the next frame; they must not echo back
    requestAnimationFrame(() => { syncing.current = false })
  }, [])

  return {
    state,
    scale: shownScale(state),
    fitScale: shownScale(initial),
    zoomed: isZoomed(state),
    zoomIn: (a) => apply(zoomTo(stepScale(shownScale(stateRef.current), 1)), a),
    zoomOut: (a) => apply(zoomTo(stepScale(shownScale(stateRef.current), -1)), a),
    zoomBy: (factor, a) => apply(zoomTo(shownScale(stateRef.current) * factor), a),
    reset: () => apply(initial),
    toggleActual: (a) => apply(toggleActual(stateRef.current), a),
    panBy: (dx, dy) => {
      let moved = false
      for (const el of views.current.keys()) {
        const canX = dx !== 0 && el.scrollWidth > el.clientWidth + 1
        const canY = dy !== 0 && el.scrollHeight > el.clientHeight + 1
        if (!canX && !canY) continue
        moved = true
        el.scrollBy?.({ left: canX ? dx : 0, top: canY ? dy : 0 })
      }
      return moved
    },
    register, resized, entry, syncScroll,
  }
}

/**
 * One zoomable view. `natural` is the picture's own size (null until it loads: the content then fills the box and the
 * picture is drawn contain, as before 343). `dragPan` 'space' is the slider's: a plain drag moves the bar, Space + drag
 * (or the middle button) pans.
 */
export function ZoomView({ zoom, natural, fills = false, children, dragPan = 'always', onDoubleClick, className, label }: {
  zoom: ZoomController
  natural: Size | null
  fills?: boolean
  children: ReactNode
  dragPan?: 'always' | 'space'
  onDoubleClick?: (anchor: { x: number; y: number }) => void
  className?: string
  label?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<Size | null>(null)
  const [space, setSpace] = useState(false)
  const [panning, setPanning] = useState(false)
  const { register, resized, entry } = zoom

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    return register(el, natural, fills)
  }, [register, natural?.w, natural?.h, fills])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => { const n = viewSize(el); setView(v => (v && v.w === n.w && v.h === n.h ? v : n)); resized() }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [resized])

  const size = view && !(fills && fillsAtFit(zoom.state, natural, view)) ? drawnSize({ natural, fills }, zoom.state, view) : null
  // A scale change set where to scroll so the point under the pointer stays put; apply it once the new size is laid out.
  useLayoutEffect(() => {
    const el = ref.current
    const e = el && entry(el)
    if (!el || !e?.pending) return
    el.scrollLeft = e.pending.left
    el.scrollTop = e.pending.top
    e.pending = undefined
  })

  // The wheel zooms with a modifier (a trackpad pinch arrives as ctrl+wheel). React's wheel listener is passive, so this
  // one is native: only then can it stop the page (and Electron's own pinch) from taking the gesture.
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!wheelZooms(e)) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomRef.current.zoomBy(wheelFactor(e.deltaY, e.deltaMode), { x: e.clientX - r.left, y: e.clientY - r.top })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Space held (the slider's pan modifier): tracked on the window while this view exists.
  useEffect(() => {
    if (dragPan !== 'space') return
    const down = (e: KeyboardEvent) => { if (e.key === ' ' && !(e.target instanceof HTMLTextAreaElement)) setSpace(true) }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setSpace(false) }
    const blur = () => setSpace(false)
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [dragPan])

  const drag = useRef<{ x: number; y: number; left: number; top: number; id: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = ref.current
    if (!el) return
    const pans = e.button === 1 || (e.button === 0 && (dragPan === 'always' || space))
    if (!pans || (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)) return
    e.preventDefault()
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, id: e.pointerId }
    el.setPointerCapture?.(e.pointerId)
    setPanning(true)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = ref.current
    if (!d || !el || d.id !== e.pointerId) return
    el.scrollLeft = d.left - (e.clientX - d.x)
    el.scrollTop = d.top - (e.clientY - d.y)
  }
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return
    drag.current = null
    ref.current?.releasePointerCapture?.(e.pointerId)
    setPanning(false)
  }

  const overflows = !!size && !!view && (size.w > view.w + 1 || size.h > view.h + 1)
  const s = view && natural ? viewScale({ natural, fills }, zoom.state, view) : null
  return (
    <div ref={ref} className={['jd-zv', className].filter(Boolean).join(' ')} aria-label={label}
      data-fit={zoom.state.fit ?? 'free'} data-scale={s !== null ? s.toFixed(3) : undefined} data-pan={overflows ? (dragPan === 'space' && !space ? 'space' : 'drag') : undefined}
      data-space={space || undefined} data-panning={panning || undefined}
      onScroll={(e) => zoom.syncScroll(e.currentTarget)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
      onDoubleClick={onDoubleClick ? (e) => { const r = e.currentTarget.getBoundingClientRect(); onDoubleClick({ x: e.clientX - r.left, y: e.clientY - r.top }) } : undefined}>
      <div className="jd-zv-content" data-sized={size ? '' : undefined} style={size ? { width: `${size.w}px`, height: `${size.h}px` } : undefined}>
        {children}
      </div>
    </div>
  )
}

/** A judge picture in a zoom view: reads its own size when it loads. */
export function ZoomPicture({ zoom, src, alt, onDoubleClick }: { zoom: ZoomController; src: string; alt: string; onDoubleClick?: (anchor: { x: number; y: number }) => void }) {
  const [natural, setNatural] = useState<(Size & { src: string }) | null>(null)
  const n = natural?.src === src ? natural : null
  return (
    <ZoomView zoom={zoom} natural={n} onDoubleClick={onDoubleClick ?? ((a) => zoom.toggleActual(a))} label={alt}>
      <img src={src} alt={alt} draggable={false} onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (w > 0 && h > 0) setNatural({ src, w, h }) }} />
    </ZoomView>
  )
}

/** Opens a file in Workspace's Preview dock: the same route as a terminal path click (App's workspace-open-preview handler,
 *  tabs.openPreviewInRegion right), so it lands where workspace.layout.openPreview puts an agent's file. The card stays open. */
export function openInPreview(path: string): void {
  window.dispatchEvent(new CustomEvent('workspace-open-preview', { detail: { path } }))
}
/** The keys that zoom with the wheel, as this platform names them. */
const WHEEL_KEYS = isMac ? '⌥/⌘' : 'Alt/Ctrl'
export function revealInFinder(path: string): void {
  void window.workspace.revealInFinder?.(path)?.catch?.(() => undefined)
}

/**
 * The picture bar: − level + · Fit · Preview · Finder (· Enlarge). The level is a button: it returns to the readable fit.
 * `file` is what Preview and Reveal open (`fileLabel` names a pair side).
 */
export function ZoomBar({ zoom, file, fileLabel, onEnlarge, docs = false }: { zoom: ZoomController; file?: string | null; fileLabel?: string; onEnlarge?: () => void; docs?: boolean }) {
  const what = fileLabel ? `${fileLabel} ` : ''
  return (
    <span className="jd-zbar" role="toolbar" aria-label="Picture">
      <button type="button" className="jd-zbtn" onClick={() => zoom.zoomOut()} aria-label="Zoom out" title={`Zoom out (${kbd('⌘−')}, or ${WHEEL_KEYS} + wheel, or pinch)`}>−</button>
      <button type="button" className="jd-zbtn jd-zlevel" onClick={() => zoom.reset()} aria-label={`Zoom ${zoomLabel(zoom.scale)}${zoom.zoomed ? ', reset to fit' : ''}`} title={zoom.zoomed ? `Back to fit (${kbd('⌘0')} or Esc)` : docs ? 'Text size' : 'Fitted · double-click the picture for 100 %'} data-zoomed={zoom.zoomed || undefined}>{zoomLabel(zoom.scale)}</button>
      <button type="button" className="jd-zbtn" onClick={() => zoom.zoomIn()} aria-label="Zoom in" title={`Zoom in (${kbd('⌘+')}, or ${WHEEL_KEYS} + wheel, or pinch)`}>+</button>
      {zoom.zoomed && <button type="button" className="jd-zbtn jd-zfit" onClick={() => zoom.reset()} aria-label="Reset zoom" title={`Back to fit (${kbd('⌘0')} or Esc)`}>Fit</button>}
      {file && <button type="button" className="jd-zbtn jd-zopen" onClick={() => openInPreview(file)} aria-label={`Open ${what}in Preview`} title={`Open ${what}in Workspace's Preview (P) · the card stays open`}>Preview</button>}
      {file && <button type="button" className="jd-zbtn" onClick={() => revealInFinder(file)} aria-label={`Reveal ${what}in ${fileManager}`} title={`Reveal ${what}in ${fileManager}`}><FolderIcon size="sm" /></button>}
      {onEnlarge && <button type="button" className="jd-zbtn" onClick={onEnlarge} aria-label="Zoom" title="Enlarge (Z)"><HomeIcon id="fit" size={12} /></button>}
    </span>
  )
}
