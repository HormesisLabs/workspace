import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { clampWhole, DEFAULT_POS, displayKey, fromBox, gripSide, isDefault, keepGrip, readPos, restingStyle, writePos, type StackPos } from './toast-stack-position'
import './toast-stack.css'

/**
 * 225: the toast / Needs-you stack is movable (founder: "a card stuck over the content blocks the decision").
 *
 * - Drag it by its grip anywhere on screen. Pointer-exact: the box follows the pointer from the grab point, no jump,
 *   and none on release either: a drop that flips the anchored edge keeps the grip at the end it was held (225-r4).
 * - Released near an edge it snaps to it (corners are two edges); the spot is remembered per display size across
 *   restarts, and the whole expanded stack is pulled back on screen after a resize or display change.
 * - ⤓ (or a double-click on the grip) docks it back in the default bottom-right corner.
 * - Tuck turns it into a slim tab on its edge that still shows the count and the newest title: never hides that
 *   something needs him. Clicking the tab brings the stack back.
 * - New cards arrive in the moved stack (they are its children), never back in the corner.
 * - Nothing here takes focus: every press is `preventDefault`ed on mousedown, so the terminal or the review keeps the
 *   keyboard. The grip is still reachable with Tab and moves with the arrow keys (⇧ = 10×).
 */
export function useStackPosition() {
  const [key, setKey] = useState(() => displayKey(window.screen))
  const [pos, setPos] = useState<StackPos>(() => readPos(key))
  // A display change (window moved to another screen) or a resize: re-read the per-display spot.
  useEffect(() => {
    const onResize = () => { const k = displayKey(window.screen); setKey(prev => { if (prev !== k) setPos(readPos(k)); return k }) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const save = useCallback((p: StackPos) => { setPos(p); writePos(key, p) }, [key])
  return { pos, save, dockBack: useCallback(() => save(DEFAULT_POS), [save]), setTucked: useCallback((tucked: boolean) => setPos(p => { const next = { ...p, tucked: tucked || undefined }; writePos(key, next); return next }), [key]) }
}

/** The tucked tab's height: what must stay on screen while tucked. */
const TAB_SIZE = { width: 0, height: 28 }
const keepFocus = (e: React.MouseEvent | React.PointerEvent) => e.preventDefault()

export function MovableStack({ pos, save, dockBack, setTucked, bottomInset, count, newest, onUntuck, panelRef, children }: ReturnType<typeof useStackPosition> & {
  bottomInset: number
  /** Outstanding notifications (the bell's count); shown on the grip and the tucked tab. */
  count: number
  /** The newest card's title, for the tucked tab. */
  newest?: string
  onUntuck?: () => void
  panelRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const own = useRef<HTMLDivElement | null>(null)
  const setRef = (el: HTMLDivElement | null) => { own.current = el; if (panelRef) (panelRef as React.MutableRefObject<HTMLDivElement | null>).current = el }
  const [drag, setDrag] = useState<{ left: number; top: number; dx: number; dy: number; pointer: number } | null>(null)
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight, bottomInset }))
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight, bottomInset })
    onResize(); window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [bottomInset])
  useLayoutEffect(() => {
    const el = own.current
    if (!el || pos.tucked) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setSize(s => r.width === s.width && r.height === s.height ? s : { width: r.width, height: r.height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [pos.tucked])
  const shown = clampWhole(pos, pos.tucked ? TAB_SIZE : size, vp)

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button:not([data-stack-grip])')) return
    e.preventDefault()
    const r = own.current!.getBoundingClientRect()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    setDrag({ left: r.left, top: r.top, dx: e.clientX - r.left, dy: e.clientY - r.top, pointer: e.pointerId })
  }
  const move = (e: React.PointerEvent) => { if (drag && e.pointerId === drag.pointer) setDrag({ ...drag, left: e.clientX - drag.dx, top: e.clientY - drag.dy }) }
  const up = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return
    const r = own.current!.getBoundingClientRect()
    setDrag(null)
    save(keepGrip(clampWhole(fromBox({ left: drag.left, top: drag.top, width: r.width, height: r.height }, vp), r, vp), gripSide(shown)))
  }
  const nudge = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 160 : 16
    const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[e.key]
    if (!d || !own.current) return
    e.preventDefault()
    const r = own.current.getBoundingClientRect()
    save(keepGrip(clampWhole(fromBox({ left: r.left + d[0], top: r.top + d[1], width: r.width, height: r.height }, vp), r, vp), gripSide(shown)))
  }
  const moved = !isDefault({ ...shown, tucked: undefined })
  const edge = shown.h, side = gripSide(shown)

  if (shown.tucked) {
    return <button type="button" className="toast-tab" data-edge={edge} data-v={shown.v} style={restingStyle({ ...shown, x: 0 }, vp)} onMouseDown={keepFocus}
      onClick={() => { setTucked(false); onUntuck?.() }} aria-label={`${count} ${count === 1 ? 'notification needs' : 'notifications need'} you${newest ? `, newest: ${newest}` : ''} · show`}
      title={newest ? `${newest} · click to show the cards` : 'Click to show the cards'}>
      <span className="toast-tab-n" data-zero={count === 0 || undefined}>{count}</span>
      {newest && <span className="toast-tab-title">{newest}</span>}
    </button>
  }

  const style = drag ? { left: drag.left, top: drag.top } : restingStyle(shown, vp)
  return (
    <div ref={setRef} className={`fixed z-50 flex flex-col gap-1.5 pointer-events-none toast-stack ${side === 'right' ? 'items-end' : 'items-start'}`} data-edge={edge} data-grip={side} data-v={shown.v}
      data-moved={moved || undefined} data-dragging={drag ? '' : undefined} style={style}>
      <div className="toast-grip" data-edge={side} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onMouseDown={keepFocus}
        onDoubleClick={dockBack} title="Drag to move these cards · double-click to put them back in the corner">
        <button type="button" data-stack-grip className="toast-grip-handle" aria-label="Move notifications (arrow keys; double-click docks back)" onKeyDown={nudge} onMouseDown={keepFocus}>
          <span aria-hidden>⠿</span>{count > 0 && <span className="toast-grip-n" aria-hidden>{count}</span>}
        </button>
        {moved && <button type="button" className="toast-grip-btn" aria-label="Dock back to the corner" title="Dock back to the corner" onMouseDown={keepFocus} onClick={dockBack}><span aria-hidden>⤓</span></button>}
        <button type="button" className="toast-grip-btn" aria-label="Tuck to the edge" title="Tuck to a tab on the edge (it keeps the count and the newest title)" onMouseDown={keepFocus} onClick={() => setTucked(true)}>
          <span aria-hidden>{edge === 'right' ? '⇥' : '⇤'}</span>
        </button>
      </div>
      {children}
    </div>
  )
}
