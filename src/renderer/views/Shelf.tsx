import { registerView, type ViewPaneProps } from './registry'
import { useToolShelfStore, type ShelfTool } from '../stores/toolShelfStore'
import { useTerminalStore } from '../stores/terminalStore'

/**
 * Tools shelf — lists every agent-authored Dynamic component the user has
 * accumulated (see stores/toolShelfStore). Each entry reopens as a fresh
 * `dynamic` pane with its saved spec + agent binding, so a generated tool
 * stops being a throwaway and becomes part of a growing toolset.
 *
 * The shelf is populated automatically: whenever a named Dynamic component
 * renders, it's remembered. This view is the read/reopen/remove surface.
 */

/** Compact relative age, e.g. "just now", "5m", "3h", "2d". */
function relTime(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function ShelfView({ tabId }: ViewPaneProps) {
  const tools = useToolShelfStore((s) => s.tools)
  const forget = useToolShelfStore((s) => s.forget)
  const entries = Object.values(tools).sort((a, b) => b.updatedAt - a.updatedAt)

  async function open(tool: ShelfTool) {
    // Reopen in the same project this shelf lives in (fall back to global).
    const domainId = useTerminalStore.getState().tabs[tabId]?.domainId ?? null
    const tab = await window.workspace.tabs.createViewPane({
      viewKind: 'dynamic',
      domainId,
      title: tool.name,
      initialState: { spec: tool.spec, name: tool.name, agentSession: tool.agentSession },
    })
    window.dispatchEvent(
      new CustomEvent('workspace-navigate', { detail: { domainId, tabId: tab.id } }),
    )
  }

  return (
    <div
      className="w-full h-full overflow-auto text-[rgb(var(--fg))]"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
    >
      <div className="px-3 py-2 border-b border-[rgb(var(--border))]/40 flex items-baseline gap-2">
        <span className="text-[10px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
          Tools shelf
        </span>
        <span className="text-[9px] text-[rgb(var(--fg-faint))]">
          {entries.length === 0 ? '' : `${entries.length} saved`}
        </span>
      </div>

      {entries.length === 0 ? (
        <div className="p-6 text-[11px] leading-relaxed text-[rgb(var(--fg-faint))] max-w-[440px]">
          No tools yet. When an agent authors a{' '}
          <span className="text-[rgb(var(--fg-muted))]">named</span> component (a Dynamic UI
          spec with a <code className="text-[rgb(var(--fg-muted))]">name</code>), it&rsquo;s
          saved here so you can reopen it anytime — buttons and all.
        </div>
      ) : (
        <ul className="p-2 flex flex-col gap-1">
          {entries.map((tool) => (
            <li
              key={tool.name}
              className="group flex items-center gap-2 px-2.5 py-2 rounded border border-[rgb(var(--border))]/40 hover:border-[rgb(var(--border))] hover:bg-[rgb(var(--bg-elev))]/40 transition-colors"
            >
              <button
                onClick={() => void open(tool)}
                className="flex-1 min-w-0 text-left"
                title="Reopen this tool"
              >
                <div className="text-[12px] font-medium truncate">{tool.name}</div>
                <div className="text-[10px] text-[rgb(var(--fg-faint))]">
                  updated {relTime(tool.updatedAt)}
                  {tool.agentSession ? '' : ' · no agent bound'}
                </div>
              </button>
              <button
                onClick={() => void open(tool)}
                className="text-[10px] px-2 py-1 rounded border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors flex-shrink-0"
              >
                Open
              </button>
              <button
                onClick={() => forget(tool.name)}
                title="Remove from shelf"
                className="text-[10px] px-1.5 py-1 rounded border border-[rgb(var(--border))]/60 text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--err))] hover:border-[rgb(var(--err))]/50 transition-colors flex-shrink-0 opacity-0 group-hover:opacity-100"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

registerView({
  kind: 'shelf',
  displayName: 'Tools shelf',
  component: ShelfView,
  initialState: () => ({}),
})
