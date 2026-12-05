/**
 * Promise-based confirm dialog, dispatched the same way as `toast` — a DOM
 * CustomEvent picked up by <ConfirmDialogHost> (mounted once in App). This
 * replaces the native `window.confirm`, whose chrome (the OS title bar,
 * default OK/Cancel buttons) can't be themed and looks foreign inside HW.
 *
 * Usage:
 *   if (await confirmDialog({ title: '…', message: '…' })) { … }
 *
 * Resolves true when the user confirms, false on cancel / Esc / backdrop
 * click. Only one dialog shows at a time; a second call while one is open
 * queues behind it.
 */

export interface ConfirmInput {
  title: string
  message: string
  /** Confirm button label. Defaults to "OK". */
  confirmLabel?: string
  /** Cancel button label. Defaults to "Cancel". */
  cancelLabel?: string
  /** "danger" tints the confirm button with the error color (destructive
   *  actions); "default" uses the accent color. */
  tone?: 'default' | 'danger'
}

export interface ConfirmRequest extends ConfirmInput {
  id: string
  resolve: (ok: boolean) => void
  /** Set synchronously by <ConfirmDialogHost> when it takes ownership of this
   *  request. Lets confirmDialog detect "nobody was listening" — see below. */
  claimed?: boolean
}

let counter = 0

export function confirmDialog(input: ConfirmInput): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const req: ConfirmRequest = {
      ...input,
      id: `confirm-${Date.now()}-${counter++}`,
      resolve,
    }
    window.dispatchEvent(new CustomEvent('workspace-confirm', { detail: req }))
    // No host mounted → the event was dropped on the floor and this promise
    // would never settle, hanging whatever awaited it (a close/quit path would
    // deadlock). dispatchEvent runs listeners synchronously, so an unclaimed
    // request here means there is no host: fail closed with "cancelled", which
    // is the safe answer for a destructive prompt nobody could see.
    if (!req.claimed) resolve(false)
  })
}
