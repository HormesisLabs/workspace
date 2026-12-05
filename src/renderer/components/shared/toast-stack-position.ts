/**
 * 225: where the toast / Needs-you stack sits (founder: "a card stuck over the content blocks the decision").
 *
 * The position is stored RELATIVE TO AN EDGE, not as raw left/top: the stack remembers which horizontal edge
 * (left | right) and which vertical edge (top | bottom of the area above the status bar) it is nearest to, and its
 * distance from each. A window resize or a different display therefore keeps it in the same corner or along the same
 * edge, and `clamp` pulls it back on screen. Remembered per display size (a laptop screen and an external monitor keep
 * their own spot), survives restarts (localStorage). Pure: no DOM reads here.
 */
export type StackPos = {
  h: 'left' | 'right'; v: 'top' | 'bottom'; x: number; y: number; tucked?: boolean
  /** 225-r4: which end of the stack the grip (and the cards' alignment) sits at, when it differs from `h`. Set on a drop
   *  that flips the anchored edge, so the grip stays where it was held instead of jumping to the other end. */
  grip?: 'left' | 'right'
}
export interface Box { left: number; top: number; width: number; height: number }
export interface Viewport { w: number; h: number; /** Pixels at the bottom the stack never covers (the status bar). */ bottomInset: number }

/** The stack's resting gap to an edge (the old `right-3` / `bottom: bar + 12`). */
export const STACK_MARGIN = 12
/** Released within this many px of an edge, it snaps to STACK_MARGIN from it (corners are two snapped edges). */
export const SNAP_PX = 24
/** Always keep at least this much of the stack's grip on screen. */
export const MIN_VISIBLE = 48
export const DEFAULT_POS: StackPos = { h: 'right', v: 'bottom', x: STACK_MARGIN, y: STACK_MARGIN }
export const STORAGE_KEY = 'hw.toastStack.position.v1'

export const isDefault = (p: StackPos) => p.h === DEFAULT_POS.h && p.v === DEFAULT_POS.v && p.x === DEFAULT_POS.x && p.y === DEFAULT_POS.y && !p.tucked && !p.grip

/** The end the grip sits at. */
export const gripSide = (p: StackPos): StackPos['h'] => p.grip ?? p.h

/** 225-r4: a drop keeps the grip at the end it was held (`side`); stored only when that differs from the new edge. */
export function keepGrip(p: StackPos, side: StackPos['h']): StackPos {
  const { grip: _drop, ...rest } = p
  return side === p.h ? rest : { ...rest, grip: side }
}

/** A dropped box → the edge-relative position, snapped to edges it was released near. */
export function fromBox(box: Box, vp: Viewport): StackPos {
  const usable = vp.h - vp.bottomInset
  const h: StackPos['h'] = box.left + box.width / 2 < vp.w / 2 ? 'left' : 'right'
  const v: StackPos['v'] = box.top + box.height / 2 < usable / 2 ? 'top' : 'bottom'
  let x = h === 'left' ? box.left : vp.w - (box.left + box.width)
  let y = v === 'top' ? box.top : usable - (box.top + box.height)
  if (x < SNAP_PX) x = STACK_MARGIN
  if (y < SNAP_PX) y = STACK_MARGIN
  return { h, v, x: Math.round(x), y: Math.round(y) }
}

/** Keep the grip on screen for the current viewport and the panel's current size (the floating deck; see clampWhole). */
export function clamp(p: StackPos, size: { width: number; height: number }, vp: Viewport): StackPos {
  const usable = vp.h - vp.bottomInset
  const maxX = Math.max(0, vp.w - Math.min(size.width, vp.w))
  const maxY = Math.max(0, usable - Math.min(size.height, MIN_VISIBLE))
  const x = Math.max(0, Math.min(p.x, maxX)), y = Math.max(0, Math.min(p.y, maxY))
  return x === p.x && y === p.y ? p : { ...p, x, y }
}

/**
 * 225-r4: keep the WHOLE stack (at its current, expanded size) on screen. `clamp` kept only the grip on screen, so after
 * a display change the expanded cards hung off the bottom. Offsets stay relative to the anchored edges. A stack larger
 * than the area keeps its start (the grip, on top) on screen.
 */
export function clampWhole(p: StackPos, size: { width: number; height: number }, vp: Viewport): StackPos {
  const usable = vp.h - vp.bottomInset
  // `start`: the box's left / top. It must lie in [0, extent - len]; when len > extent, at 0.
  const fit = (start: number, len: number, extent: number) => Math.max(0, Math.min(start, extent - len))
  const left = p.h === 'left' ? p.x : vp.w - p.x - size.width
  const top = p.v === 'top' ? p.y : usable - p.y - size.height
  const l = fit(left, size.width, vp.w), t = fit(top, size.height, usable)
  const x = p.h === 'left' ? l : vp.w - l - size.width
  const y = p.v === 'top' ? t : usable - t - size.height
  return x === p.x && y === p.y ? p : { ...p, x, y }
}

/** CSS for a resting stack: offsets from its edges. The bottom offset sits above the status bar. */
export function restingStyle(p: StackPos, vp: Pick<Viewport, 'bottomInset'>): { left?: number; right?: number; top?: number; bottom?: number } {
  return { ...(p.h === 'left' ? { left: p.x } : { right: p.x }), ...(p.v === 'top' ? { top: p.y } : { bottom: vp.bottomInset + p.y }) }
}

/** One remembered position per display size. */
export const displayKey = (screen: { width: number; height: number }) => `${screen.width}x${screen.height}`

/** `storageKey`: which surface (the toast stack by default; 225-r2: each floating panel kind has its own). */
export function readPos(key: string, storage: Pick<Storage, 'getItem'> | undefined = safeStorage(), storageKey = STORAGE_KEY, fallback: StackPos = DEFAULT_POS): StackPos {
  try {
    const all = JSON.parse(storage?.getItem(storageKey) ?? '{}') as Record<string, StackPos>
    const p = all[key]
    if (p && (p.h === 'left' || p.h === 'right') && (p.v === 'top' || p.v === 'bottom') && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      if (p.grip !== undefined && p.grip !== 'left' && p.grip !== 'right') { const { grip: _bad, ...rest } = p; return rest }
      return p
    }
  } catch { /* corrupt or unavailable: the default corner */ }
  return fallback
}

/** `p` null forgets the spot (dock back). */
export function writePos(key: string, p: StackPos | null, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage(), storageKey = STORAGE_KEY) {
  try {
    const all = JSON.parse(storage?.getItem(storageKey) ?? '{}') as Record<string, StackPos>
    if (!p || (storageKey === STORAGE_KEY && isDefault(p))) delete all[key]; else all[key] = p
    storage?.setItem(storageKey, JSON.stringify(all))
  } catch { /* session only */ }
}

function safeStorage(): Storage | undefined { try { return window.localStorage } catch { return undefined } }
