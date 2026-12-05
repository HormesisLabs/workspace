/**
 * Renderer-side toast emitter. Same payload shape as the main-process
 * TOAST_PUSH broadcast, just dispatched as a DOM CustomEvent so the
 * existing ToastContainer can render it without round-tripping through
 * IPC and main's pushToast.
 *
 * Use this for user-driven failures (button click that errored) and
 * client-side info ("Copied to clipboard") that doesn't need to leave
 * the renderer. For main-process events (Claude hook fired, restore
 * partial failure) keep using main's pushToast.
 */

export interface ToastInput {
  severity?: 'info' | 'warn' | 'error'
  title: string
  detail?: string
  ttlMs?: number
  /** Optional action buttons. Renderer-local toasts can wire any action
   *  string; the renderer-side `toastAction` IPC will hit main, which
   *  dispatches to whichever handler registered for that action. */
  actions?: Array<{ label: string; action: string; accent?: boolean }>
  /** When set, clicking the toast body activates this project (and tab,
   *  if given) before dismissing. Use for pane-scoped notifications so
   *  the user can jump to the source instead of hunting for it. */
  source?: { domainId?: string; tabId?: string }
}

let counter = 0

export function toast(input: ToastInput): void {
  const id = `r-${Date.now()}-${counter++}`
  const payload = {
    id,
    // Send time, so ToastContainer's "time ago" label anchors to emission —
    // same field the main-process TOAST_PUSH path stamps.
    createdAt: Date.now(),
    severity: input.severity ?? 'info',
    title: input.title,
    detail: input.detail,
    ttlMs: input.ttlMs,
    actions: input.actions,
    source: input.source,
  }
  window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: payload }))
}

/** Shorthand for an error toast surfaced from a user-driven action.
 *  Pass the original error; we'll format the detail consistently. */
export function toastError(title: string, err: unknown): void {
  toast({
    severity: 'error',
    title,
    detail: err instanceof Error ? err.message : String(err),
    ttlMs: 6000,
  })
}
