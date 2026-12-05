import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { clamp, DEFAULT_POS, displayKey, fromBox, readPos, restingStyle, writePos, type Box, type StackPos } from './toast-stack-position'

/**
 * 225-r2: a NON-MODAL floating panel (the decision deck). Founder: he reviews side-by-side images while answering, and
 * the centred modal with its full-screen dimming blocked him. The panel starts centred; drag it by its grip (or the
 * card's header) anywhere — pointer-exact, snapping to edges — and it stays there: remembered per panel kind and per
 * display size (edge-relative, so a resize keeps it in its corner, and clamped back on screen). Dock back = forget the
 * spot (centred again). A resize from any edge moves only that edge and is remembered the same way.
 */
export const FLOAT_STORAGE_KEY = 'hw.floatPanel.position.v1'
const NONE: StackPos = { ...DEFAULT_POS }
const DRAG_FROM = '[data-panel-drag], .judge-head'
const NOT_FROM = 'button, a, input, textarea, select, label, [contenteditable]:not([contenteditable="false"]), [data-no-panel-drag], .card-popover-resize'

export function useFloatingPanel(ref: RefObject<HTMLElement | null>, panelKey: string, bottomInset: number) {
  const storeKey = useCallback(() => `${panelKey}@${displayKey(window.screen)}`, [panelKey])
  const read = useCallback(() => { const p = readPos(storeKey(), undefined, FLOAT_STORAGE_KEY, NONE); return p === NONE ? null : p }, [storeKey])
  const [pos, setPos] = useState<StackPos | null>(read)
  const [live, setLive] = useState<{ left: number; top: number; dx: number; dy: number; pointer: number } | null>(null)
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight, bottomInset }))
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    // A resize re-clamps; a different display (window moved to another screen) has its own remembered spot.
    let display = displayKey(window.screen)
    const onResize = () => { setVp({ w: window.innerWidth, h: window.innerHeight, bottomInset }); const d = displayKey(window.screen); if (d !== display) { display = d; setPos(read()) } }
    onResize(); window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [bottomInset, read])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setSize(s => r.width === s.width && r.height === s.height ? s : { width: r.width, height: r.height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  const save = useCallback((p: StackPos | null) => { setPos(p); writePos(storeKey(), p, undefined, FLOAT_STORAGE_KEY) }, [storeKey])
  const settle = (box: Box) => save(clamp(fromBox(box, vp), box, vp))

  const onPointerDown = (e: React.PointerEvent) => {
    const t = e.target as Element
    if (e.button !== 0 || !t.closest(DRAG_FROM) || t.closest(NOT_FROM) || !ref.current) return
    e.preventDefault() // no text selection, and the press does not move focus (the review keeps it)
    const r = ref.current.getBoundingClientRect()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    setLive({ left: r.left, top: r.top, dx: e.clientX - r.left, dy: e.clientY - r.top, pointer: e.pointerId })
  }
  const onPointerMove = (e: React.PointerEvent) => { if (live && e.pointerId === live.pointer) setLive({ ...live, left: e.clientX - live.dx, top: e.clientY - live.dy }) }
  const onPointerUp = (e: React.PointerEvent) => {
    if (!live || e.pointerId !== live.pointer || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setLive(null); settle({ left: live.left, top: live.top, width: r.width, height: r.height })
  }
  /** useResizable's onBox: an edge drag moves only that edge; on release the box is where the panel rests. */
  const onResizeBox = (box: Box, done: boolean) => {
    if (!Number.isFinite(box.left)) return
    if (done) { setLive(null); settle(box) } else setLive({ left: box.left, top: box.top, dx: 0, dy: 0, pointer: -1 })
  }
  const dockBack = useCallback(() => { setLive(null); save(null) }, [save])
  const style: React.CSSProperties | undefined = live
    ? { position: 'fixed', left: live.left, top: live.top, margin: 0 }
    : pos ? { position: 'fixed', ...restingStyle(clamp(pos, size, vp), vp), margin: 0 } : undefined
  return { style, moved: !!pos, dragging: !!live && live.pointer >= 0, dockBack, onResizeBox, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } }
}
