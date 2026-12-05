/**
 * 283: where Esc goes from Home's agent dock (founder, 1 Oct: "We're catching Escape from the terminal directly, so I
 * can't give Esc to Claude or Codex, which is wrong"). Replaces 233/237's idle-detection, which returned plain Esc to the
 * map whenever the agent looked idle or sat on the folder-trust question.
 *
 * - A focused terminal ALWAYS gets plain Esc, unmodified: interrupting a turn, closing an agent's menu, cancelling input.
 *   Nothing here reads the agent's state; there is no guess to get wrong.
 * - ⌘Esc (Ctrl+Esc off the Mac) is the way back to the map, from anywhere in the dock. The × stays.
 * - The dock's own text fields (the rename field) keep their plain Esc. Plain Esc on the dock's other chrome does
 *   nothing: the way back is the explicit chord or ×, never a key the agent also uses.
 * - Overlays and menus open on top (they hold focus, or close on their own listeners) still close on Esc first.
 */
export type DockEscRoute = 'map' | 'agent'

type EscEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'> & { shiftKey?: boolean }

export const isMacPlatform = (): boolean => typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)

/** The "always back" chord: ⌘Esc on the Mac, Ctrl+Esc elsewhere. */
export function isAlwaysBackChord(e: EscEvent, mac = isMacPlatform()): boolean {
  if (e.key !== 'Escape' || e.altKey || e.shiftKey) return false
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

/**
 * The route for a keydown in the dock, or null when the dock doesn't handle it (not Esc, not in the dock, another
 * chord, or plain Esc anywhere in the dock). 'agent' means: leave it alone, the terminal sends it to the agent.
 * Only the explicit chord returns 'map'.
 */
export function dockEscRoute(e: EscEvent, mac = isMacPlatform()): DockEscRoute | null {
  if (e.key !== 'Escape') return null
  const target = e.target instanceof Element ? e.target : null
  if (!target?.closest('[data-home-dock]')) return null
  if (isAlwaysBackChord(e, mac)) return 'map'
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  return target.closest('.xterm') ? 'agent' : null
}

/** The dock header's hint, in the platform's words. */
export const dockEscHint = (mac = isMacPlatform()): string => `Esc goes to the agent · ${mac ? '⌘Esc' : 'Ctrl+Esc'}: back to map`
