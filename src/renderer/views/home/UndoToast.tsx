import { useEffect, useRef, useState } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import { kbd } from '../../lib/platform'

export const UNDO_TOAST_MS = 5_000

/**
 * The Undo toast (mock board 1, GUIDELINES §2.3, §9.2–9.3): after an arrange,
 * one line with the count and scope, Undo ⌘Z, and dismiss. It leaves by
 * itself after 5 s, paused while hovered or focused; the one-step undo (⌘Z,
 * the menu's Undo) stays valid after it is gone — the host owns that. With
 * reduced motion it simply disappears (no fade to wait for).
 */
/** `onUndo` absent: a notice about something undo can't take back (200: an agent started) — no Undo button. */
export function UndoToast({ message, onUndo, onDismiss, lifetimeMs = UNDO_TOAST_MS }: { message: string; onUndo?: () => void; onDismiss: () => void; lifetimeMs?: number }) {
  const [held, setHeld] = useState(false)
  const remaining = useRef(lifetimeMs)
  const startedAt = useRef<number | null>(null)
  useEffect(() => {
    if (held) return
    startedAt.current = Date.now()
    const timer = setTimeout(onDismiss, remaining.current)
    return () => { clearTimeout(timer); if (startedAt.current !== null) remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current)); startedAt.current = null }
  }, [held, onDismiss])
  return <div className="home-undo-toast home-layout-status" role="status" data-held={held || undefined}
    onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHeld(false) }}>
    <HomeIcon id="delivered" size={12} tone="ok" />
    <span>{message}</span>
    {onUndo && <button className="home-undo-btn" aria-label="Undo" onClick={onUndo}>Undo <kbd aria-hidden>{kbd('⌘Z')}</kbd></button>}
    <button className="home-undo-x" aria-label="Dismiss" onClick={onDismiss}><HomeIcon id="failed" size={12} tone="muted" /></button>
  </div>
}
