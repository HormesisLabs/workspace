import { useEffect, useRef, useState } from 'react'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { TerminalTab } from '../../stores/terminalStore'
import { FOLD_HOLD_MS, holdFold, idleRollUp, type IdleFold } from './idle-roll-up'

/**
 * The idle fold for one group, held still while the pointer is inside the
 * group's element (or for FOLD_HOLD_MS after a press, key or menu there).
 * Attach `handlers` to the group's wrapper.
 */
export function useIdleFold(tabs: TerminalTab[], states: Record<string, AgentPaneState>, opts: { activeTabId?: string | null; returnHintTabId?: string | null; open?: boolean }): { fold: IdleFold; handlers: { onPointerEnter: () => void; onPointerLeave: () => void; onPointerDown: () => void; onKeyDown: () => void; onContextMenu: () => void } } {
  const [inside, setInside] = useState(false)
  const [gestureAt, setGestureAt] = useState<number | null>(null)
  const shown = useRef<IdleFold>(undefined)
  useEffect(() => {
    if (gestureAt == null) return
    const timer = setTimeout(() => setGestureAt(null), Math.max(0, gestureAt + FOLD_HOLD_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [gestureAt])
  const held = inside || gestureAt != null
  const fold = holdFold(shown.current, idleRollUp(tabs, states, opts), held, tabs)
  shown.current = fold
  const gesture = () => setGestureAt(Date.now())
  return { fold, handlers: { onPointerEnter: () => setInside(true), onPointerLeave: () => { setInside(false); setGestureAt(null) }, onPointerDown: gesture, onKeyDown: gesture, onContextMenu: gesture } }
}
