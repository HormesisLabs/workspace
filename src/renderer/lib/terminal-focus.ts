/** Retained hidden tabs and collapsed docks do not own keyboard focus. */
export function isKeyboardVisible(element: Element): boolean {
  if (!element.isConnected) return false
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute('hidden') || node.hasAttribute('inert') || node.getAttribute('aria-hidden') === 'true') return false
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  }
  return true
}

/** One event-driven recovery decision; never change native window focus or input.
 * Reveal is an explicit navigation handoff. Return only repairs abandoned focus.
 */
export function canRestoreTerminalFocus(container: HTMLElement, reason: 'reveal' | 'return'): boolean {
  if (!isKeyboardVisible(container)) return false
  const doc = container.ownerDocument
  if (Array.from(doc.querySelectorAll('[role="dialog"], [role="listbox"], [role="menu"]')).some(isKeyboardVisible)) return false
  const focused = doc.activeElement as HTMLElement | null
  if (!focused || focused === doc.body || focused === doc.documentElement || !isKeyboardVisible(focused)) return true
  if (container.contains(focused)) return true
  if (focused.closest('.xterm')) return reason === 'reveal'
  if (focused.matches('input, textarea, select') || focused.isContentEditable) return false
  return reason === 'reveal'
}

/** 221 B: an explicit "put the keyboard in this pane's terminal" — Home's Open
 *  lands the founder in the dock ready to answer. The pane takes it only when it
 *  is visible and nothing modal holds the keyboard (the same rule as a reveal).
 *
 *  r2 (verifier E, B-R1): the request is STICKY. In the real app the dock's pane
 *  is not visible yet when Open fires (the rail awaits the tab snapshot, then
 *  the dock renders), so a one-shot event was dropped and focus stayed on the
 *  button. It is now re-offered every `FOCUS_RETRY_MS` until the pane takes it
 *  (`takeTerminalFocusRequest`) or `FOCUS_REQUEST_MS` passes; a newer request
 *  replaces it. */
export const FOCUS_TERMINAL_EVENT = 'workspace-focus-terminal'
export const FOCUS_REQUEST_MS = 1500
export const FOCUS_RETRY_MS = 100
let pending: { paneId: string; until: number } | undefined
export function requestTerminalFocus(paneId: string): void {
  const request = { paneId, until: Date.now() + FOCUS_REQUEST_MS }
  pending = request
  const offer = () => {
    if (pending !== request) return // taken, or replaced by a newer request
    if (Date.now() > request.until) { pending = undefined; return }
    window.dispatchEvent(new CustomEvent(FOCUS_TERMINAL_EVENT, { detail: { paneId } }))
    if (pending === request) setTimeout(offer, FOCUS_RETRY_MS)
  }
  requestAnimationFrame(() => requestAnimationFrame(offer))
}
/** The pane took the keyboard: the request is done. */
export function takeTerminalFocusRequest(paneId: string): void {
  if (pending?.paneId === paneId) pending = undefined
}
