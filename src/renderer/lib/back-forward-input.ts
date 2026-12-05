/**
 * Back / forward input: the mouse's thumb buttons, ⌘⌥← / ⌘⌥→, ⌘[ / ⌘] over the map, and Electron's `app-command`
 * (browser-backward / -forward; Windows and Linux only, harmless on a Mac). Moved out of App.tsx (419) so the routing
 * can be tested with real events.
 *
 * 419 routing: a press that belongs to the Home MAP walks the map's own camera history and never leaves Home (at the start
 * of that history nothing happens). Everything else walks the tab visit stack as before. "Belongs to the map":
 * - mouse buttons follow the POINTER: the element under it is inside the map (`.home-map-shell`);
 * - keys follow FOCUS: the focused element is inside the map;
 * - app-command carries no target, so it uses the last element the pointer was over;
 * and in every case Home is open and the element is not a terminal (`.xterm`): a terminal keeps its keys and today's
 * behaviour. Home's terminal dock is a sibling of the map, never inside it.
 * ⌘[ / ⌘] are back/forward ONLY over the map; elsewhere they stay TerminalGrid's previous/next pane (untouched here).
 */
export type Direction = 'back' | 'forward'

export interface BackForwardRoutes {
  /** 359 N1: Back first undoes a view change made for the human (lib/view-undo); true = this press is spent. */
  undo?: () => boolean
  /** The tab visit stack (today's behaviour). */
  tabStep: (dir: Direction) => void
  /** The map's camera history. False when no map is mounted (then the tab stack is used). */
  mapStep: (dir: Direction) => boolean
  /** Is Home showing right now. */
  homeOpen: () => boolean
  /** Subscribe to main's app-command relay; returns an unsubscribe. */
  onAppCommand?: (cb: (dir: Direction) => void) => (() => void) | undefined
}

/** Does an event with this target belong to the map? */
export function isMapTarget(target: EventTarget | null | undefined, homeOpen: boolean): boolean {
  if (!homeOpen || !(target instanceof Element)) return false
  return !!target.closest('.home-map-shell') && !target.closest('.xterm')
}

/** On Windows a thumb button arrives as BOTH a mouseup and an app-command, in either order: the twin from the OTHER
 *  source, same direction, within this window, is the same press. */
const SAME_PRESS_MS = 300
type Source = 'mouse' | 'command'

export function installBackForward(routes: BackForwardRoutes, win: Window = window): () => void {
  let lastPointerTarget: EventTarget | null = null
  const go = (dir: Direction, target: EventTarget | null) => {
    if (dir === 'back' && routes.undo?.()) return
    if (isMapTarget(target, routes.homeOpen()) && routes.mapStep(dir)) return
    routes.tabStep(dir)
  }
  // One press, one step, whichever source reports it first. Each event that steps leaves a note for its twin: the other
  // source, the same direction, until the window closes. An arriving event that matches a note consumes it (once) and
  // is dropped; an opposite direction, a repeat from the same source or a late event never matches, so it steps.
  let twins: Array<{ source: Source; dir: Direction; until: number }> = []
  const press = (source: Source, dir: Direction, target: EventTarget | null) => {
    const now = Date.now()
    twins = twins.filter(t => t.until > now)
    const i = twins.findIndex(t => t.source === source && t.dir === dir)
    if (i >= 0) { twins.splice(i, 1); return }
    twins.push({ source: source === 'mouse' ? 'command' : 'mouse', dir, until: now + SAME_PRESS_MS })
    go(dir, target)
  }

  // ⌘⌥← / ⌘⌥→ — VS Code's macOS binding. CAPTURE phase: a terminal has focus most of the time and xterm's own key
  // handling runs on the textarea, so a bubble-phase listener is at the mercy of whether xterm forwards the event.
  // Capturing means the shortcut works the same whether the focus is in a pane, the sidebar, or nothing at all.
  const onKey = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      e.stopPropagation()
      go(e.key === 'ArrowLeft' ? 'back' : 'forward', e.target)
      return
    }
    // 419: ⌘[ / ⌘] walk the map while it has focus; anywhere else they are not ours (TerminalGrid's pane keys).
    if (!e.altKey && (e.key === '[' || e.key === ']') && isMapTarget(e.target, routes.homeOpen())) {
      e.preventDefault()
      e.stopPropagation()
      routes.mapStep(e.key === '[' ? 'back' : 'forward')
    }
  }

  // Mouse thumb buttons. Chromium reports these as button 3 (back) and 4 (forward) and treats them as BROWSER history —
  // in an Electron renderer that can navigate the window away from the app entirely, leaving a blank window with no way
  // back. So every phase of the gesture is suppressed: preventDefault on mousedown alone is not enough, since the
  // navigation is triggered off mouseup/auxclick.
  const isThumb = (b: number) => b === 3 || b === 4
  const swallow = (e: MouseEvent) => {
    if (!isThumb(e.button)) return
    e.preventDefault()
    e.stopPropagation()
  }
  const onMouseUp = (e: MouseEvent) => {
    if (!isThumb(e.button)) return
    e.preventDefault()
    e.stopPropagation()
    press('mouse', e.button === 3 ? 'back' : 'forward', e.target)
  }
  // app-command carries no target: remember the element under the pointer, and forget it when the pointer leaves the
  // window (a pointerout to nothing) or the window loses focus, so a command arriving then is never routed to the map.
  const onPointerOver = (e: Event) => { lastPointerTarget = e.target }
  const onPointerOut = (e: Event) => { if (!(e as MouseEvent).relatedTarget) lastPointerTarget = null }
  const onBlur = (e: Event) => { if (e.target === e.currentTarget) lastPointerTarget = null }

  win.addEventListener('keydown', onKey, true)
  win.addEventListener('mousedown', swallow, true)
  win.addEventListener('mouseup', onMouseUp, true)
  win.addEventListener('auxclick', swallow, true)
  win.addEventListener('pointerover', onPointerOver, true)
  win.addEventListener('pointerout', onPointerOut, true)
  win.addEventListener('blur', onBlur, true)
  const offAppCommand = routes.onAppCommand?.((dir) => press('command', dir, lastPointerTarget))
  return () => {
    win.removeEventListener('keydown', onKey, true)
    win.removeEventListener('mousedown', swallow, true)
    win.removeEventListener('mouseup', onMouseUp, true)
    win.removeEventListener('auxclick', swallow, true)
    win.removeEventListener('pointerover', onPointerOver, true)
    win.removeEventListener('pointerout', onPointerOut, true)
    win.removeEventListener('blur', onBlur, true)
    offAppCommand?.()
  }
}
