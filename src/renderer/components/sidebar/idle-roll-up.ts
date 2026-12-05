import type { AgentPaneState } from '../../../shared/agent-busy'
import type { TerminalTab } from '../../stores/terminalStore'
import { leaves } from '../../utils/splitTree'
import { mostSalientState } from '../../stores/agentPaneStates'

/**
 * Idle members fold into one `○ +N` mark on the last shown idle row (mock
 * board 1: "Kip ○ +32"). Everything that could want the person stays a row:
 * working, needs-you, starting, monitoring, no-updates, non-agent tabs, the
 * active tab and the project's return-hint tab. One idle row stays so the
 * fold has somewhere to sit; `open` shows every member.
 */
export function idleRollUp(tabs: TerminalTab[], states: Record<string, AgentPaneState>, opts: { activeTabId?: string | null; returnHintTabId?: string | null; open?: boolean }): { shown: TerminalTab[]; hidden: number; foldedOn: string | null } {
  if (opts.open) return { shown: tabs, hidden: 0, foldedOn: null }
  const idleOf = (t: TerminalTab): boolean => {
    if (t.id === opts.activeTabId || t.id === opts.returnHintTabId) return false
    const ids = leaves(t.tree).filter(l => (l.paneKind === 'claude' || l.paneKind === 'codex') && !l.archived).map(l => l.sessionId)
    return ids.length > 0 && mostSalientState(ids, states) === 'idle'
  }
  const shown: TerminalTab[] = []
  let firstIdle: TerminalTab | null = null
  let hidden = 0
  for (const t of tabs) {
    if (!idleOf(t)) { shown.push(t); continue }
    if (!firstIdle) { firstIdle = t; shown.push(t); continue }
    hidden++
  }
  return { shown, hidden, foldedOn: hidden > 0 && firstIdle ? firstIdle.id : null }
}

export interface IdleFold { shown: TerminalTab[]; hidden: number; foldedOn: string | null }

/** Nothing moves under the pointer (§3.7, §13): while a group is held — the
 *  pointer inside it, or within HOLD_MS of a press, key or menu inside it —
 *  the fold that was showing stays; the freshly computed one applies on
 *  leave or when the hold runs out. A tab that no longer exists is dropped
 *  from a held fold (never shown stale), and a new tab waits. */
export const FOLD_HOLD_MS = 10_000
export function holdFold(prev: IdleFold | undefined, next: IdleFold, held: boolean, tabs: TerminalTab[]): IdleFold {
  if (!held || !prev) return next
  const alive = new Set(tabs.map(t => t.id))
  const shown = prev.shown.filter(t => alive.has(t.id)).map(t => tabs.find(x => x.id === t.id)!)
  const dropped = prev.shown.length - shown.length
  return { shown, hidden: Math.max(0, tabs.length - shown.length), foldedOn: prev.foldedOn && alive.has(prev.foldedOn) && tabs.length - shown.length > 0 ? prev.foldedOn : dropped || !prev.foldedOn ? null : prev.foldedOn }
}
