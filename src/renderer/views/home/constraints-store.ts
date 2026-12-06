import { create } from 'zustand'
import { toast } from '../../lib/toast'
import { kbd } from '../../lib/platform'

/**
 * Container constraints as the sidebar shows them (GUIDELINES §4.1): the set
 * of locked containers, keyed like the badge store (`project:<id>`,
 * `group:<projectKey>::<group>`). Home's constraint owner (hr-containers)
 * publishes; the tree only reads. Empty until something is locked.
 */
/** 458 (PM ruling): a pin is what makes Arrange keep a project, so it outlives the app session (a lock stays per session). */
export const PINS_KEY = 'hw.home.pins.v1'
function savedPins(): Set<string> {
  try { const v = JSON.parse(localStorage.getItem(PINS_KEY) ?? '[]'); return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string').slice(0, 2_000) : []) } catch { return new Set() }
}
export const useHomeConstraints = create<{ locked: Set<string>; pinned: Set<string> }>(() => ({ locked: new Set(), pinned: savedPins() }))

export function publishHomeConstraints(next: { locked?: Iterable<string>; pinned?: Iterable<string> }): void {
  const prev = useHomeConstraints.getState()
  const locked = next.locked ? new Set(next.locked) : prev.locked
  const pinned = next.pinned ? new Set(next.pinned) : prev.pinned
  if (same(locked, prev.locked) && same(pinned, prev.pinned)) return
  useHomeConstraints.setState({ locked, pinned })
  if (!same(pinned, prev.pinned)) try { localStorage.setItem(PINS_KEY, JSON.stringify([...pinned])) } catch { /* pins stay for this session */ }
}
/** 458: pin or unpin one container by its layout key (the header's pin and the Layout menu's "Pin … in place"). */
export function toggleHomePin(layoutKey: string): void {
  const k = constraintKeyOfLayoutKey(layoutKey)
  if (!k) return
  const pinned = new Set(useHomeConstraints.getState().pinned)
  if (pinned.has(k)) pinned.delete(k); else pinned.add(k)
  publishHomeConstraints({ pinned })
}
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(k => b.has(k))

/** A map layout key → its constraint key: `header:["project",k]` → `project:k`,
 *  `header:["group",k]` → `group:k`, `node:["pane",id]` → `pane:id`. Runs and
 *  ephemeral nodes have none. */
export function constraintKeyOfLayoutKey(layoutKey: string): string | undefined {
  const at = layoutKey.indexOf(':')
  if (at < 0) return undefined
  const kind = layoutKey.slice(0, at)
  try {
    const parts = JSON.parse(layoutKey.slice(at + 1)) as [string, string]
    if (kind === 'header' && (parts[0] === 'project' || parts[0] === 'group')) return `${parts[0]}:${parts[1]}`
    if (kind === 'node' && parts[0] === 'pane') return `pane:${parts[1]}`
  } catch { /* not a JSON key */ }
  return undefined
}

/** Pinned by the Inspector (locked counts as pinned: nothing may move it). */
export function isPinnedByConstraint(layoutKey: string, state = useHomeConstraints.getState()): boolean {
  const k = constraintKeyOfLayoutKey(layoutKey)
  return !!k && (state.pinned.has(k) || state.locked.has(k))
}

/** Locked by the Inspector: no move, no resize. */
export function isLockedByConstraint(layoutKey: string, state = useHomeConstraints.getState()): boolean {
  const k = constraintKeyOfLayoutKey(layoutKey)
  return !!k && state.locked.has(k)
}

export const UNLOCK_ACTION_PREFIX = 'home:unlock:'
/** §4.2 reason for a refused geometry change on a locked object. */
export function lockedReason(name: string, verb: 'move' | 'resize' | 'fit' = 'move'): { title: string; detail: string } {
  return { title: `Can't ${verb}: ${name} is locked.`, detail: `Unlock with ${kbd('⇧⌘L')} or in the inspector.` }
}
/** Never a silent no-op (rule 4): the refusal is shown with the way out. One toast per key per 4 s. */
const lastRefusal = new Map<string, number>()
export function reportLockedRefusal(layoutKey: string, name: string, verb: 'move' | 'resize' | 'fit' = 'move', now = Date.now()): void {
  const k = constraintKeyOfLayoutKey(layoutKey)
  if (!k) return
  if (now - (lastRefusal.get(k) ?? 0) < 4_000) return
  lastRefusal.set(k, now)
  const r = lockedReason(name, verb)
  toast({ severity: 'info', title: r.title, detail: r.detail, actions: [{ label: 'Unlock', action: `${UNLOCK_ACTION_PREFIX}${k}`, accent: true }] })
}
/** The toast's Unlock action: drop the lock (and the pin it implied). */
export function unlockFromAction(action: string): boolean {
  if (!action.startsWith(UNLOCK_ACTION_PREFIX)) return false
  const k = action.slice(UNLOCK_ACTION_PREFIX.length)
  const locked = new Set(useHomeConstraints.getState().locked); locked.delete(k)
  publishHomeConstraints({ locked })
  return true
}
