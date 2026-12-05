/**
 * 359 N1: is the human in the middle of something an agent's switch must not interrupt?
 *
 *  - TYPING: a key went into a text field or a terminal (xterm's input is a textarea) less than `typingIdleMs` ago, and
 *    the focus is still in a text field or terminal. Shortcuts (⌘/Ctrl chords) and bare modifiers are not typing, so
 *    ⌘⌥← (Back) never makes the human look busy.
 *  - DRAGGING: a pointer button went down on the Home map (`.home-map-shell`) and has not come up yet.
 *
 * `whenHumanFree` runs a job now when neither holds, else once both stop. One job waits at a time: a newer one replaces
 * it (the latest switch is the one that lands). A job still waiting after `maxWaitMs` is dropped.
 */

export const HUMAN_BUSY = {
  /** Quiet time after the last key before the human counts as done typing. */
  typingIdleMs: 3000,
  /** A job still waiting after this long is dropped (the switch is stale by then). */
  maxWaitMs: 60_000,
}

export type DropReason = 'replaced' | 'expired'
type Job = { run: () => void; drop?: (why: DropReason) => void; since: number }

let lastTypedAt = -Infinity
let pressingOnMap = false
let pending: Job | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let installed: (() => void) | null = null

function isTextEntry(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el.closest('.xterm')) return true
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image'].includes(el.type)
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'])

export function humanTyping(now = Date.now()): boolean {
  return now - lastTypedAt < HUMAN_BUSY.typingIdleMs && isTextEntry(document.activeElement)
}

export function humanDraggingOnMap(): boolean { return pressingOnMap }

export function humanBusy(now = Date.now()): boolean { return pressingOnMap || humanTyping(now) }

function check(): void {
  clearTimeout(timer); timer = undefined
  const job = pending
  if (!job) return
  const now = Date.now()
  if (now - job.since >= HUMAN_BUSY.maxWaitMs) { pending = null; job.drop?.('expired'); return }
  if (!humanBusy(now)) { pending = null; job.run(); return }
  // Dragging re-checks on release; typing at the end of its quiet time (and never later than the job's limit).
  const typingLeft = humanTyping(now) ? lastTypedAt + HUMAN_BUSY.typingIdleMs - now : Infinity
  const wait = Math.min(typingLeft, job.since + HUMAN_BUSY.maxWaitMs - now)
  if (Number.isFinite(wait)) timer = setTimeout(check, Math.max(0, wait) + 1)
}

/**
 * Run `run` when the human is free: now (returns true), or later (returns false). A later job replaces an earlier one,
 * whose `drop` is called with 'replaced'; a job past `maxWaitMs` is dropped with 'expired'.
 */
export function whenHumanFree(run: () => void, drop?: (why: DropReason) => void): boolean {
  const replaced = pending
  pending = null
  replaced?.drop?.('replaced')
  if (!humanBusy()) { clearTimeout(timer); timer = undefined; run(); return true }
  pending = { run, drop, since: Date.now() }
  check()
  return false
}

/** Install the listeners once (App does, at start). Returns the uninstall. */
export function installHumanBusy(win: Window = window): () => void {
  if (installed) return installed
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || MODIFIER_KEYS.has(e.key)) return
    if (isTextEntry(e.target as Element | null)) lastTypedAt = Date.now()
  }
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    if (e.target instanceof Element && e.target.closest('.home-map-shell')) pressingOnMap = true
  }
  const release = () => { if (!pressingOnMap) return; pressingOnMap = false; check() }
  // A focus change can end typing before its quiet time (the human clicked away from the field, or left it).
  const onFocus = () => { if (pending) setTimeout(check, 0) }
  win.addEventListener('keydown', onKey, true)
  win.addEventListener('pointerdown', onDown, true)
  win.addEventListener('pointerup', release, true)
  win.addEventListener('pointercancel', release, true)
  win.addEventListener('blur', release)
  win.addEventListener('focusin', onFocus, true)
  win.addEventListener('focusout', onFocus, true)
  installed = () => {
    win.removeEventListener('keydown', onKey, true)
    win.removeEventListener('pointerdown', onDown, true)
    win.removeEventListener('pointerup', release, true)
    win.removeEventListener('pointercancel', release, true)
    win.removeEventListener('blur', release)
    win.removeEventListener('focusin', onFocus, true)
    win.removeEventListener('focusout', onFocus, true)
    installed = null
    resetHumanBusy()
  }
  return installed
}

/** Tests and uninstall: forget every gesture and drop the waiting job without running it. */
export function resetHumanBusy(): void {
  lastTypedAt = -Infinity
  pressingOnMap = false
  clearTimeout(timer); timer = undefined
  pending = null
}
