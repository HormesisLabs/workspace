import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { CardPopover, type Rect } from '../shared/CardPopover'
import { useResizable } from '../shared/useResizable'
import { useRef, useState } from 'react'
import { useFloatingPanel } from '../shared/useFloatingPanel'
import { STATUS_BAR_HEIGHT_PX } from '../shared/StatusBar'
import '../judge/judge.css'

/**
 * The one pop-out shell shared by judge cards and agent surfaces: a dimmed
 * backdrop that closes on click, a focusable dialog panel. Anchored to a card
 * when the opener passes the card's screen rect (clamped to the viewport),
 * centred otherwise. Judge's class names are kept so judge.css styles both.
 */
export interface PopAnchor { x: number; y: number; width: number; height: number }

export function PopOut({ label, onClose, onKeyDown, popRef, anchor, avoid, opener, pinned, onPin, pinKey, sizeKey, header, wide, width, maxHeightVh, floating, className = '', children, ...rest }: {
  label: string
  onClose: () => void
  onKeyDown?: (e: KeyboardEvent) => void
  popRef?: RefObject<HTMLElement | null>
  /** The card glyph that opened it. With an anchor the pop-out is the card popover (152 §7); without, a centred modal. */
  anchor?: PopAnchor | null
  /** The card the popover must never cover; defaults to the anchor. */
  avoid?: Rect | null
  opener?: Element | null
  pinned?: boolean
  onPin?: (pinned: boolean) => void
  pinKey?: string
  /** Remembers the resized size per key (§7 addendum); defaults to `pinKey`. */
  sizeKey?: string
  /** Popover header content (title + meta). */
  header?: ReactNode
  /** Surfaces list + viewer want the wide layout (modal only). */
  wide?: boolean
  /** Anchored popover width (the decision deck wants room for images). */
  width?: number
  /** Anchored popover height ceiling, vh (CardPopover measures and places with it). */
  maxHeightVh?: number
  /** 225-r2: not anchored → a NON-MODAL floating panel (no dimming; the content behind stays usable), draggable by its
   *  grip or the card's header, position remembered per `floating` key and display; ⤓ / double-click the grip re-centres. */
  floating?: string
  className?: string
  children: ReactNode
  'data-state'?: string
  'data-deck'?: string
}) {
  if (anchor) {
    return <CardPopover anchor={anchor} avoid={avoid ?? undefined} label={label} onClose={onClose} onKeyDown={onKeyDown} opener={opener} pinned={pinned} onPin={onPin} pinKey={pinKey} sizeKey={sizeKey} header={header} width={width} maxHeightVh={maxHeightVh} className={className} {...rest}>{children}</CardPopover>
  }
  if (floating) return <FloatingPop label={label} onClose={onClose} onKeyDown={onKeyDown} popRef={popRef} sizeKey={sizeKey ?? pinKey} panelKey={floating} className={className} {...rest}>{children}</FloatingPop>
  // §7 addendum: the centred modal resizes too (its size remembered per pinKey / sizeKey).
  const own = useRef<HTMLElement | null>(null)
  const setRef = (el: HTMLElement | null) => { own.current = el; if (popRef) (popRef as React.MutableRefObject<HTMLElement | null>).current = el }
  // r4 (§30, Priya on r3): the centred deck is pointer-exact too — from the first move it is positioned fixed from the
  // drawn box (`held`), so a west drag moves the west edge only; double-click on the grip lets it centre again.
  const [held, setHeld] = useState<{ left: number; top: number } | null>(null)
  const resizable = useResizable(own, sizeKey ?? pinKey, { onBox: (box) => setHeld(Number.isFinite(box.left) ? { left: box.left, top: box.top } : null) })
  const style: React.CSSProperties | undefined = resizable.size
    ? { width: resizable.size.width, height: resizable.size.height, maxWidth: 'none', maxHeight: 'none', ...(held ? { position: 'fixed', left: held.left, top: held.top, margin: 0 } : {}) }
    : undefined
  return (
    <div className="judge-backdrop hw-pop-backdrop" data-anchored={!!anchor} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <section ref={setRef} className={`judge-pop hw-pop ${className}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} style={style} data-resized={resizable.size ? '' : undefined} data-held={held && resizable.size ? '' : undefined}
        onKeyDown={(e) => { if (onKeyDown) onKeyDown(e); else if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} {...rest}>
        {children}
        {resizable.handles}
      </section>
    </div>
  )
}

/** 225-r2: the non-modal floating form of the centred pop-out. The layer is click-through (`pointer-events: none`); only
 *  the panel takes the pointer, so the review behind it stays usable while a decision is open. No click-outside close:
 *  clicking the content behind is the point. Esc (focus in the panel) and × close it as before. */
function FloatingPop({ label, onClose, onKeyDown, popRef, sizeKey, panelKey, className, children, ...rest }: { label: string; onClose: () => void; onKeyDown?: (e: KeyboardEvent) => void; popRef?: RefObject<HTMLElement | null>; sizeKey?: string; panelKey: string; className: string; children: ReactNode; 'data-state'?: string; 'data-deck'?: string }) {
  const own = useRef<HTMLElement | null>(null)
  const setRef = (el: HTMLElement | null) => { own.current = el; if (popRef) (popRef as React.MutableRefObject<HTMLElement | null>).current = el }
  const panel = useFloatingPanel(own, panelKey, STATUS_BAR_HEIGHT_PX)
  const resizable = useResizable(own, sizeKey, { onBox: panel.onResizeBox })
  const style: React.CSSProperties = { ...panel.style, ...(resizable.size ? { width: resizable.size.width, height: resizable.size.height, maxWidth: 'none', maxHeight: 'none' } : {}) }
  return (
    <div className="hw-pop-float-layer" data-floating>
      <section ref={setRef} className={`judge-pop hw-pop hw-pop-floating ${className}`} role="dialog" aria-modal="false" aria-label={label} tabIndex={-1} style={style}
        data-moved={panel.moved || undefined} data-dragging={panel.dragging || undefined} data-resized={resizable.size ? '' : undefined} {...panel.handlers}
        onKeyDown={(e) => { if (onKeyDown) onKeyDown(e); else if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} {...rest}>
        <div className="hw-pop-grip" data-panel-drag onMouseDown={(e) => e.preventDefault()} onDoubleClick={panel.dockBack} title="Drag to move it off what you're reviewing · double-click to put it back in the middle">
          <span aria-hidden className="hw-pop-grip-dots">⠿</span>
          {panel.moved && <button type="button" className="hw-pop-grip-btn" aria-label="Put back in the middle" title="Put back in the middle" onMouseDown={(e) => e.preventDefault()} onClick={panel.dockBack}><span aria-hidden>⤓</span></button>}
        </div>
        {children}
        {resizable.handles}
      </section>
    </div>
  )
}

/** Legacy sheet placement (below/above, left-aligned). Kept for its tests; the anchored path now goes
 *  through CardPopover's `placePopover`, which never covers the card. */
export function anchoredStyle(a: PopAnchor, width: number, viewport: { w: number; h: number } = { w: window.innerWidth, h: window.innerHeight }): { position: 'fixed'; left: number; top: number; width: number; maxHeight: number } {
  const margin = 12
  const w = Math.min(width, viewport.w - 2 * margin)
  const left = Math.max(margin, Math.min(a.x, viewport.w - w - margin))
  const below = viewport.h - (a.y + a.height) - margin
  const above = a.y - margin
  const maxHeight = Math.max(240, Math.min(viewport.h * 0.8, Math.max(below, above)))
  const top = below >= maxHeight || below >= above ? a.y + a.height + 4 : Math.max(margin, a.y - 4 - maxHeight)
  return { position: 'fixed', left, top, width: w, maxHeight }
}
