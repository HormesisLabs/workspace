import { AgentGraphIcon } from '../components/shared/Icons'
import type { ReactNode } from 'react'
import type { TerminalTab } from '../stores/terminalStore'
import { leaves } from './splitTree'

// ── View-pane tab styling ──────────────────────────────────────────────────
// View-pane tabs (Tasks, Daily) are categorically different from terminal
// tabs: they host an app view, not a shell. Terminal tabs only ever carry a
// thin color stripe / dot, so a *leading glyph* + fixed accent + semibold
// label makes these instantly recognizable and impossible to confuse with a
// terminal — both in the top tab strip and the sidebar tree.

export function TasksTabIcon({ size = 11 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden>
      <rect x="1" y="1" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.4 6L5.1 7.7L8.6 4.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function DailyTabIcon({ size = 11 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden>
      <rect x="1" y="2" width="10" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
      <path d="M1 4.6H11M3.6 1V3M8.4 1V3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/** Project Pulse (lane 360): the threads board — a ring around a dot (the map chip's glyph) with a pulse line. */
export function PulseTabIcon({ size = 11 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden>
      <circle cx="6" cy="6" r="4.6" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="6" cy="6" r="1.6" fill="currentColor" />
    </svg>
  )
}

export interface ViewTabMeta {
  /** Fixed accent — overrides the per-tab color so every Tasks/Daily tab reads
   *  the same, regardless of the palette color assigned to it. */
  accent: string
  Icon: (props: { size?: number }) => ReactNode
}

// Cool palette hues (teal / rose) — deliberately distinct from the warm-brown
// tint most terminal tabs land on, so view tabs "pop" out of the strip/tree.
export const VIEW_TAB_META: Record<string, ViewTabMeta> = {
  issues: { accent: '#8FB8B3', Icon: TasksTabIcon },
  'agent-graph': { accent: '#A7AED6', Icon: () => <AgentGraphIcon size="xs" /> },
  daily: { accent: '#C2A0B8', Icon: DailyTabIcon },
  'project-pulse': { accent: '#D4A574', Icon: PulseTabIcon },
}

/** Meta for a tab whose SOLE leaf is a known app view (Tasks/Daily). Split
 *  tabs and terminal tabs return undefined — they're styled as terminals. */
export function viewMetaForTab(tab: TerminalTab): ViewTabMeta | undefined {
  const lv = leaves(tab.tree)
  if (lv.length !== 1) return undefined
  const l = lv[0]
  if (l.paneKind === 'view' && l.viewKind) return VIEW_TAB_META[l.viewKind]
  return undefined
}
