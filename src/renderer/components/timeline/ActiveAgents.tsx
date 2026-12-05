import { useEffect, useState } from 'react'
import { swatchForColorId } from '../../../shared/tabColors'
import { prettyPath } from '../../../shared/paths'

/**
 * Live agent strip — every Claude pane currently alive across every
 * project. Refreshes every 5s + on tab:changed (panes coming/going).
 * Shown at the top of the Workspace Timeline overlay. Clicking a chip
 * jumps to that project.
 */

interface ActivePane {
  tabId: string
  paneId: string
  sessionId: string
  claudeSessionId: string | null
  domainId: string | null
  cwd: string
  title: string | null
  tabTitle: string
  tabColorId: string | null
}

interface Props {
  onSelectDomain: (domainId: string) => void
}

const REFRESH_MS = 5_000

export function ActiveAgents({ onSelectDomain }: Props) {
  const [panes, setPanes] = useState<ActivePane[] | null>(null)

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      try {
        const data = await window.workspace.agents.active()
        if (!cancelled) setPanes(data)
      } catch {
        if (!cancelled) setPanes([])
      }
    }
    refresh()
    const interval = setInterval(refresh, REFRESH_MS)
    // Also refresh on tab changes — covers panes that come/go between ticks.
    const unsub = window.workspace.tabs.onChange(() => refresh())
    return () => {
      cancelled = true
      clearInterval(interval)
      unsub()
    }
  }, [])

  if (!panes) return null
  if (panes.length === 0) {
    return (
      <div className="px-3 py-2 border-b border-[rgb(var(--border))] text-[10px] text-[rgb(var(--fg-faint))] italic">
        No Claude panes active right now.
      </div>
    )
  }

  return (
    <div className="px-3 py-2 border-b border-[rgb(var(--border))] bg-[rgb(var(--bg))]/30">
      <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
        Agents picking up · {panes.length}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {panes.map((p) => {
          const dotColor = p.tabColorId ? swatchForColorId(p.tabColorId) : 'rgb(var(--accent))'
          const tooltip = [
            p.tabTitle,
            p.title && p.title !== p.tabTitle ? p.title : null,
            prettyPath(p.cwd),
            p.claudeSessionId ? `conv ${p.claudeSessionId.slice(0, 8)}` : null,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <button
              key={p.paneId}
              onClick={() => p.domainId && onSelectDomain(p.domainId)}
              disabled={!p.domainId}
              className="group flex items-center gap-1.5 px-2 py-1 rounded text-[10px] bg-[rgb(var(--bg-elev))] border border-[rgb(var(--border))] hover:border-[rgb(var(--border-strong))] transition-colors disabled:opacity-50"
              title={tooltip}
            >
              <span
                className="w-2 h-2 rounded-full flex-shrink-0 animate-pulse"
                style={{ backgroundColor: dotColor }}
                aria-hidden
              />
              <span className="text-[rgb(var(--fg))] font-medium truncate max-w-[120px]">
                {p.tabTitle.replace(/^▶ /, '')}
              </span>
              {p.title && p.title !== p.tabTitle && (
                <span className="text-[rgb(var(--fg-faint))] truncate max-w-[160px]">
                  · {p.title}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
