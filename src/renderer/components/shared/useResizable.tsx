import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { clampPopoverSize, cursorFor, readPopoverSize, resizeBox, RESIZE_EDGES, writePopoverSize, type Box, type ResizeEdge } from './popover-resize'

/**
 * The resize behaviour every pop-out shares (152 §7 addendum): eight handles (four edges, four corners; the
 * south-east corner carries the visible grip), the size remembered per `sizeKey`, double-click on the grip
 * forgets it (back to the fitted size). The pointer is captured on the handle, so a fast drag never loses it.
 * `onBox` receives every frame's box (screen px) — the host applies it as drawn (§30: a west/north drag moves that
 * edge only; an anchored popover keeps the box instead of re-placing, a pinned one moves with it). The size is
 * remembered per kind of pop-out.
 */
export function useResizable(ref: RefObject<HTMLElement | null>, sizeKey: string | undefined, opts: { onBox: (box: Box, done: boolean) => void }) {
  const vp = () => ({ w: window.innerWidth, h: window.innerHeight })
  const [size, setSize] = useState<{ width: number; height: number } | null>(() => readPopoverSize(sizeKey, vp()))
  useEffect(() => { setSize(readPopoverSize(sizeKey, vp())) }, [sizeKey])
  const drag = useRef<{ edge: ResizeEdge; pointer: number; x: number; y: number; start: Box } | null>(null)
  const onBox = useRef(opts.onBox); onBox.current = opts.onBox

  const down = useCallback((edge: ResizeEdge) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !ref.current) return
    e.preventDefault(); e.stopPropagation()
    const r = ref.current.getBoundingClientRect()
    drag.current = { edge, pointer: e.pointerId, x: e.clientX, y: e.clientY, start: { left: r.left, top: r.top, width: r.width, height: r.height } }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }, [ref])
  const move = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    // r3 (§30, Priya on r2): every edge is pointer-exact — the dragged edge follows the pointer, the opposite one stays put.
    // An anchored popover freezes its placement for the gesture (CardPopover holds the box), a pinned one moves with it.
    const box = resizeBox(d.start, d.edge, e.clientX - d.x, e.clientY - d.y, vp())
    setSize({ width: box.width, height: box.height })
    onBox.current(box, false)
  }, [])
  const up = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    drag.current = null
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const box = { left: r.left, top: r.top, width: r.width, height: r.height }
    const next = clampPopoverSize(box, vp())
    setSize(next); writePopoverSize(sizeKey, next)
    onBox.current({ ...box, ...next }, true)
  }, [ref, sizeKey])
  /** Double-click the grip: back to the fitted size. */
  const reset = useCallback(() => { setSize(null); writePopoverSize(sizeKey, null); onBox.current({ left: NaN, top: NaN, width: NaN, height: NaN }, true) }, [sizeKey])

  const handles = RESIZE_EDGES.map(edge => (
    <span key={edge} className={`card-popover-resize${edge === 'se' ? ' card-popover-grip' : ''}`} data-edge={edge} style={{ cursor: cursorFor(edge) }} aria-hidden
      onPointerDown={down(edge)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={edge === 'se' ? reset : undefined}
      title={edge === 'se' ? 'Drag to resize · double-click to fit' : undefined} />
  ))
  return { size, handles, reset }
}
