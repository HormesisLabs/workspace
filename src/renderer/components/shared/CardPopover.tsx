/**
 * The card popover (GUIDELINES §D6, PLAN-PERMA-AGENTS "pop-out anchored to the card"; founder 152 §7):
 * one primitive for everything that opens from a card glyph — surfaces, judge cards, and the inspector
 * when it is opened from a card. Anchored to the glyph with an arrow, placed on the side with room
 * (right → left → below → above), never covering the card, clamped to the viewport. The map does not
 * scroll or zoom; the card stays selected and visible.
 *
 * Non-modal: Esc and a click outside close it; focus moves into the panel on open and returns to the
 * opener on close. **Pin** turns it into a floating panel that stays put, draggable by its header, with
 * its position remembered per `pinKey`.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useResizable } from './useResizable'
import './card-popover.css'

export interface Rect { x: number; y: number; width: number; height: number }
export type PopoverSide = 'right' | 'left' | 'below' | 'above'
export interface Placement { left: number; top: number; width: number; height: number; side: PopoverSide; /** Arrow centre along the popover edge that faces the anchor, px from the popover's top/left. */ arrow: number }

const MARGIN = 12
const GAP = 10
export const POPOVER_WIDTH = 420
export const PINNED_MIN_WIDE = 640

/** Pure placement. `anchor` is the glyph, `avoid` the whole card (never covered); `size` the panel's
 *  wanted size. Sides are tried right → left → below → above; the first with room wins, else the one
 *  with the most room. The result is clamped inside the viewport with a 12 px margin. */
export function placePopover(anchor: Rect, avoid: Rect, size: { width: number; height: number }, viewport: { w: number; h: number }): Placement {
  const width = Math.min(size.width, viewport.w - 2 * MARGIN)
  const height = Math.min(size.height, viewport.h - 2 * MARGIN)
  const clampY = (t: number) => Math.max(MARGIN, Math.min(t, viewport.h - height - MARGIN))
  const clampX = (l: number) => Math.max(MARGIN, Math.min(l, viewport.w - width - MARGIN))
  const cy = anchor.y + anchor.height / 2, cx = anchor.x + anchor.width / 2
  const room: Record<PopoverSide, number> = {
    right: viewport.w - (avoid.x + avoid.width) - GAP - MARGIN,
    left: avoid.x - GAP - MARGIN,
    below: viewport.h - (avoid.y + avoid.height) - GAP - MARGIN,
    above: avoid.y - GAP - MARGIN,
  }
  const fits = (s: PopoverSide) => (s === 'right' || s === 'left') ? room[s] >= width : room[s] >= height
  const order: PopoverSide[] = ['right', 'left', 'below', 'above']
  const side = order.find(fits) ?? order.slice().sort((a, b) => room[b] / ((b === 'right' || b === 'left') ? width : height) - room[a] / ((a === 'right' || a === 'left') ? width : height))[0]
  let left: number, top: number
  if (side === 'right') { left = avoid.x + avoid.width + GAP; top = clampY(cy - Math.min(height / 2, 40)) }
  else if (side === 'left') { left = avoid.x - GAP - width; top = clampY(cy - Math.min(height / 2, 40)) }
  else if (side === 'below') { top = avoid.y + avoid.height + GAP; left = clampX(cx - width / 2) }
  else { top = avoid.y - GAP - height; left = clampX(cx - width / 2) }
  left = clampX(left); top = clampY(top)
  const arrow = side === 'right' || side === 'left' ? Math.max(14, Math.min(height - 14, cy - top)) : Math.max(14, Math.min(width - 14, cx - left))
  return { left, top, width, height, side, arrow }
}

/** Does the popover cover any part of the card? Pure, for tests and evidence. */
export function covers(p: { left: number; top: number; width: number; height: number }, card: Rect): boolean {
  return p.left < card.x + card.width && p.left + p.width > card.x && p.top < card.y + card.height && p.top + p.height > card.y
}

const PIN_KEY = 'hw.card-popover.pins.v1'
function readPins(): Record<string, { left: number; top: number }> { try { return JSON.parse(localStorage.getItem(PIN_KEY) ?? '{}') } catch { return {} } }
function writePin(key: string, pos: { left: number; top: number } | null) {
  try { const all = readPins(); if (pos) all[key] = pos; else delete all[key]; localStorage.setItem(PIN_KEY, JSON.stringify(all)) } catch { /* session only */ }
}

export function CardPopover({ anchor, avoid, label, onClose, width = POPOVER_WIDTH, maxHeightVh = 60, pinned = false, onPin, pinKey, sizeKey = pinKey, opener, onKeyDown, className = '', header, children, ...rest }: {
  /** The glyph the popover points at (screen px). */
  anchor: Rect
  /** The card it must never cover (screen px). Defaults to the anchor. */
  avoid?: Rect
  label: string
  onClose: () => void
  width?: number
  maxHeightVh?: number
  /** Floating panel mode: stays where it is, draggable, no arrow, no click-outside close. */
  pinned?: boolean
  onPin?: (pinned: boolean) => void
  /** Remembers the pinned position per key. */
  pinKey?: string
  /** Remembers the resized size per KIND of pop-out (the key's prefix, r3); defaults to `pinKey`. */
  sizeKey?: string
  /** Element that opened the popover; focus returns to it on close. */
  opener?: Element | null
  onKeyDown?: (e: ReactKeyboardEvent) => void
  className?: string
  /** Header row content; it is the drag handle when pinned. */
  header?: ReactNode
  children: ReactNode
  'data-state'?: string
  'data-deck'?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const [fitted, setFitted] = useState({ width, height: Math.round(window.innerHeight * maxHeightVh / 100) })
  // The wanted width can arrive after the first render (a surface that loads async): follow it.
  useEffect(() => { setFitted(s => (s.width === width ? s : { ...s, width })) }, [width])
  const [pos, setPos] = useState<{ left: number; top: number } | null>(() => (pinned && pinKey ? readPins()[pinKey] ?? null : null))
  // §7 addendum: a resized size overrides the fitted one. r3 (§30): the box is applied AS DRAGGED — a pinned panel moves
  // with a west/north edge; an anchored popover freezes its placement for the gesture and keeps that box afterwards
  // (`held`), so no edge but the dragged one ever moves. The hold ends with a double-click on the grip or a new anchor.
  const [held, setHeld] = useState<{ left: number; top: number } | null>(null)
  const resizable = useResizable(ref, sizeKey, { onBox: (box, done) => {
    if (!Number.isFinite(box.left)) { setHeld(null); return }
    if (pinned) { setPos({ left: box.left, top: box.top }); if (done && pinKey) writePin(pinKey, { left: box.left, top: box.top }) }
    else setHeld({ left: box.left, top: box.top })
  } })
  useEffect(() => { setHeld(null) }, [anchor.x, anchor.y, pinned])
  const size = resizable.size ?? fitted
  const wide = pinned && size.width >= PINNED_MIN_WIDE
  const vp = { w: window.innerWidth, h: window.innerHeight }
  const place = placePopover(anchor, avoid ?? anchor, size, vp)
  // The arrow keeps pointing at the glyph while the box is held (a north / west drag moved the edge it sits on).
  const arrow = held && resizable.size
    ? (place.side === 'right' || place.side === 'left' ? Math.max(14, Math.min(size.height - 14, anchor.y + anchor.height / 2 - held.top)) : Math.max(14, Math.min(size.width - 14, anchor.x + anchor.width / 2 - held.left)))
    : place.arrow
  const style: CSSProperties = pinned && pos
    ? { position: 'fixed', left: Math.max(0, Math.min(pos.left, vp.w - 80)), top: Math.max(0, Math.min(pos.top, vp.h - 40)), width: size.width, ...(resizable.size ? { height: size.height } : { maxHeight: `${maxHeightVh}vh` }) }
    : held && resizable.size
    ? { position: 'fixed', left: held.left, top: held.top, width: size.width, height: size.height }
    // Unresized: the cap is the ceiling, not the measured height — nested scroll areas (a surface's content) add nothing
    // to scrollHeight, so pinning maxHeight to the measurement froze a board at its header's height (lanes Addendum 2 §1).
    : { position: 'fixed', left: place.left, top: place.top, width: place.width, ...(resizable.size ? { height: place.height } : { maxHeight: Math.round(vp.h * maxHeightVh / 100) }) }

  // Measure the real height so the side choice uses it, not the 60 vh ceiling (only while the size is the fitted one).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || resizable.size) return
    const measure = () => {
      // A stylesheet may give the panel a definite height (the deck): place with what is drawn, never less.
      const h = Math.min(Math.max(el.scrollHeight, el.getBoundingClientRect().height), Math.round(window.innerHeight * maxHeightVh / 100))
      setFitted(s => Math.abs(h - s.height) > 2 ? { ...s, height: h } : s)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [resizable.size, maxHeightVh])
  // Focus in on open; back to the opener on close.
  const closeRef = useRef(onClose); closeRef.current = onClose
  const focusable = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])'
  const focusIn = useCallback(() => {
    const el = ref.current
    if (!el || el.inert || el.contains(document.activeElement)) return
    const visible = (n: HTMLElement) => n.getClientRects().length > 0
    const first = [...el.querySelectorAll<HTMLElement>(`.card-popover-body :is(${focusable})`)].find(visible) ?? [...el.querySelectorAll<HTMLElement>(focusable)].find(visible)
    ;(first ?? el).focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const previous = (opener as HTMLElement | null) ?? (document.activeElement as HTMLElement | null)
    // Next frame: the opener's click may still be focusing the map behind us; then keep focus inside while
    // async content lands (a re-render must not hand focus back to the map).
    const raf = requestAnimationFrame(focusIn)
    const observer = new MutationObserver(() => { if (!ref.current?.contains(document.activeElement)) focusIn() })
    if (ref.current) observer.observe(ref.current, { childList: true, subtree: true })
    const stop = window.setTimeout(() => observer.disconnect(), 1500)
    return () => { cancelAnimationFrame(raf); observer.disconnect(); window.clearTimeout(stop); previous?.focus?.({ preventScroll: true }) }
  }, [focusIn])
  // Esc closes; a click outside closes (not when pinned); the map's wheel closes an unpinned popover.
  const pinnedRef = useRef(pinned); pinnedRef.current = pinned
  useEffect(() => {
    // A child modal may portal outside this element and make the parent inert. Window capture
    // listeners still receive its events: leave dismissal and focus with that modal until it closes.
    const down = (e: PointerEvent) => { if (!ref.current?.inert && !pinnedRef.current && !ref.current?.contains(e.target as Node)) closeRef.current() }
    const key = (e: KeyboardEvent) => { if (!ref.current?.inert && e.key === 'Escape') { e.stopPropagation(); closeRef.current() } }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true) }
  }, [])
  // Drag by the header when pinned; remember per key.
  const drag = useRef<{ dx: number; dy: number; pointer: number } | null>(null)
  const onHeaderPointerDown = useCallback((e: React.PointerEvent) => {
    if (!pinnedRef.current || e.button !== 0 || (e.target as Element).closest('button, a, input')) return
    const r = ref.current!.getBoundingClientRect()
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, pointer: e.pointerId }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }, [])
  const onHeaderPointerMove = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    setPos({ left: e.clientX - d.dx, top: e.clientY - d.dy })
  }, [])
  const onHeaderPointerUp = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    drag.current = null
    const r = ref.current!.getBoundingClientRect()
    const next = { left: r.left, top: r.top }
    setPos(next); if (pinKey) writePin(pinKey, next)
  }, [pinKey])
  const togglePin = () => {
    const next = !pinned
    if (next) { const r = ref.current!.getBoundingClientRect(); const p = { left: r.left, top: r.top }; setPos(p); if (pinKey) writePin(pinKey, p) }
    else { setPos(null); if (pinKey) writePin(pinKey, null) }
    onPin?.(next)
  }

  return createPortal(
    <section ref={ref} className={`card-popover ${className}`} role="dialog" aria-label={label} tabIndex={-1} data-side={pinned ? undefined : place.side} data-pinned={pinned || undefined} data-wide={wide || undefined} data-resized={resizable.size ? '' : undefined} data-held={held && !pinned ? '' : undefined} style={style}
      onKeyDown={e => { onKeyDown?.(e) }} {...rest}>
      {!pinned && <span className="card-popover-arrow" aria-hidden style={place.side === 'right' || place.side === 'left' ? { top: arrow } : { left: arrow }} />}
      <header className="card-popover-head" onPointerDown={onHeaderPointerDown} onPointerMove={onHeaderPointerMove} onPointerUp={onHeaderPointerUp} onPointerCancel={onHeaderPointerUp} data-draggable={pinned || undefined}>
        <div className="card-popover-title">{header}</div>
        {onPin && <button type="button" className="card-popover-pin" aria-pressed={pinned} onClick={togglePin} title={pinned ? 'Unpin: back to the card' : 'Pin: keep it open as a floating panel'}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 17v5" /><path d="M9 3h6l-1 7 3 3H7l3-3z" /></svg>
          <span>{pinned ? 'Pinned' : 'Pin'}</span>
        </button>}
        <button type="button" className="card-popover-close" aria-label="Close" title="Close (Esc)" onClick={onClose}>×</button>
      </header>
      <div className="card-popover-body">{children}</div>
      {resizable.handles}
    </section>, document.body)
}
