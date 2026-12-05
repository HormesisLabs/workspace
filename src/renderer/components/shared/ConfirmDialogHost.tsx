import { useEffect, useRef, useState } from 'react'
import type { ConfirmRequest } from '../../lib/confirm'

/**
 * Renders the themed confirm dialog fired by `confirmDialog()`. Mounted once
 * in App, next to <ToastContainer>. Listens for the `workspace-confirm`
 * CustomEvent, shows a single modal at a time (extra requests queue), and
 * resolves each request's promise with the user's choice.
 *
 * Replaces native `window.confirm`, matching the app's overlay style (backdrop
 * blur, panel surface, Esc-to-cancel) — see TrashOverlay for the shared idiom.
 */
export function ConfirmDialogHost() {
  const [queue, setQueue] = useState<ConfirmRequest[]>([])
  const current = queue[0]

  // Autofocus the confirm button so Enter confirms immediately, matching the
  // native dialog's default-button behaviour.
  const confirmBtnRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (current) confirmBtnRef.current?.focus()
  }, [current])

  // Mirror the queue so the unmount cleanup can see the live value.
  const queueRef = useRef<ConfirmRequest[]>([])
  useEffect(() => {
    queueRef.current = queue
  }, [queue])

  useEffect(() => {
    const onConfirm = (e: Event) => {
      const req = (e as CustomEvent<ConfirmRequest>).detail
      // Claim it synchronously so confirmDialog knows a host existed; without
      // this it can't tell "queued" from "dropped on the floor".
      req.claimed = true
      setQueue((q) => [...q, req])
    }
    window.addEventListener('workspace-confirm', onConfirm)
    return () => {
      window.removeEventListener('workspace-confirm', onConfirm)
      // Never strand a caller awaiting a dialog we can no longer show.
      for (const r of queueRef.current) r.resolve(false)
    }
  }, [])

  // Resolve the CURRENT request and pop it off by id.
  //
  // The resolve must happen outside the setQueue updater. Resolving inside it
  // meant two settle() calls batched into one React pass each popped a
  // *different* head — so a queued dialog could be resolved without ever being
  // rendered, silently confirming a `tone: 'danger'` action the user never saw.
  // It also broke the pure-updater contract (StrictMode double-invokes updaters).
  // Keying by id makes a double-settle for the same request a no-op.
  function settle(ok: boolean) {
    const req = current
    if (!req) return
    req.resolve(ok)
    setQueue((q) => q.filter((r) => r.id !== req.id))
  }

  useEffect(() => {
    if (!current) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        settle(false)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        settle(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [current])

  if (!current) return null

  const danger = current.tone === 'danger'
  const confirmColor = danger ? 'var(--err)' : 'var(--accent)'

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={() => settle(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        className="w-[min(420px,92vw)] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))]">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
            {current.title}
          </h2>
        </header>
        <div className="px-4 py-4">
          <p className="text-[13px] leading-relaxed text-[rgb(var(--fg-muted))]">
            {current.message}
          </p>
        </div>
        <footer className="px-4 py-3 border-t border-[rgb(var(--border))] flex items-center justify-end gap-2">
          <button
            onClick={() => settle(false)}
            className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:bg-[rgb(var(--bg-elev))] hover:text-[rgb(var(--fg))] transition-colors"
          >
            {current.cancelLabel ?? 'Cancel'}
          </button>
          <button
            ref={confirmBtnRef}
            onClick={() => settle(true)}
            className="text-[11px] px-3 py-1 rounded border transition-colors"
            style={{
              borderColor: `rgb(${confirmColor} / 0.5)`,
              color: `rgb(${confirmColor})`,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = `rgb(${confirmColor} / 0.12)`
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent'
            }}
          >
            {current.confirmLabel ?? 'OK'}
          </button>
        </footer>
      </div>
    </div>
  )
}
