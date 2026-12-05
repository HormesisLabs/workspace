import { useEffect, useState, useMemo, useCallback } from 'react'
import type { Domain } from '../../../shared/types'
import { TimelineList, type TimelineItem, type TimelineGroup } from './TimelineList'
import { ActiveAgents } from './ActiveAgents'
import { swatchForColorId } from '../../../shared/tabColors'

/**
 * Workspace-wide timeline overlay (⌘⇧T). Pulls aggregated events across
 * every project from the main-side aggregator and renders them on the
 * shared TimelineCanvas. Click an item to jump to its project.
 *
 * Mounted as a modal-style overlay matching ClaudeSessionBrowser /
 * QuickSwitcher — backdrop + centered card, Esc to close.
 */

interface Props {
  domains: Domain[]
  onSelectDomain: (domain: Domain) => void
  onClose: () => void
}

type FetchedEvent = Awaited<ReturnType<typeof fetchEvents>>[number]

async function fetchEvents() {
  return window.workspace.timeline.aggregate({ pastDays: 14, futureDays: 30 })
}

export function WorkspaceTimeline({ domains, onSelectDomain, onClose }: Props) {
  const [events, setEvents] = useState<FetchedEvent[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Filter UI: which event kinds to show. Persist user preference in state
  // only — small enough to live for the session.
  const [showTasks, setShowTasks] = useState(true)
  const [showPlanItems, setShowPlanItems] = useState(true)
  const [showPlanEdits, setShowPlanEdits] = useState(false)

  const refresh = useCallback(async () => {
    setError(null)
    try {
      const data = await fetchEvents()
      setEvents(data)
    } catch (err) {
      console.error('[WorkspaceTimeline] aggregate failed', err)
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    refresh()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [refresh, onClose])

  const domainById = useMemo(() => {
    const m = new Map<string, Domain>()
    for (const d of domains) m.set(d.id, d)
    return m
  }, [domains])

  // Map fetched events → TimelineCanvas items, applying filters.
  // Group by project so each project is a collapsible "big feature" bar.
  const { items, groups } = useMemo<{ items: TimelineItem[]; groups: TimelineGroup[] }>(() => {
    if (!events) return { items: [], groups: [] }
    const groupById = new Map<string, TimelineGroup>()
    const outItems: TimelineItem[] = []
    for (const e of events) {
      if ((e.kind === 'task-created' || e.kind === 'task-completed') && !showTasks) continue
      if (e.kind === 'plan-item' && !showPlanItems) continue
      if (e.kind === 'plan-edited' && !showPlanEdits) continue

      const groupId = e.projectId ?? '__unassigned__'
      let group = groupById.get(groupId)
      if (!group) {
        group = {
          id: `proj-${groupId}`,
          label: e.projectName,
          itemIds: [],
          color: e.projectColorId ? swatchForColorId(e.projectColorId) : undefined,
        }
        groupById.set(groupId, group)
      }
      outItems.push({
        id: e.id,
        label: e.label,
        date: e.date ? new Date(e.date) : null,
        status: e.status,
        project: e.projectId
          ? {
              id: e.projectId,
              name: e.projectName,
              color: e.projectColorId ? swatchForColorId(e.projectColorId) : undefined,
            }
          : undefined,
        meta: { kind: e.kind, projectId: e.projectId },
        groupId: group.id,
      })
      group.itemIds.push(e.id)
    }
    return { items: outItems, groups: Array.from(groupById.values()) }
  }, [events, showTasks, showPlanItems, showPlanEdits])

  function handleItemClick(item: TimelineItem) {
    const meta = item.meta as { projectId: string | null } | undefined
    if (!meta?.projectId) return
    const domain = domainById.get(meta.projectId)
    if (domain) onSelectDomain(domain)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-[min(1100px,92vw)] h-[min(620px,80vh)] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {error ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--err))]">
            Failed to load timeline: {error}
          </div>
        ) : !events ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[rgb(var(--fg-faint))]">
            Loading timeline…
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0">
            <ActiveAgents
              onSelectDomain={(id) => {
                const d = domainById.get(id)
                if (d) onSelectDomain(d)
              }}
            />
            <div className="flex-1 min-h-0">
            <TimelineList
              items={items}
              groups={groups}
              title="Workspace timeline · last 14d ↔ next 30d"
            headerSlot={
              <>
                <FilterToggle label="Tasks" on={showTasks} onClick={() => setShowTasks((v) => !v)} />
                <FilterToggle label="Dated plan items" on={showPlanItems} onClick={() => setShowPlanItems((v) => !v)} />
                <FilterToggle label="Plan edits" on={showPlanEdits} onClick={() => setShowPlanEdits((v) => !v)} />
                <button
                  onClick={refresh}
                  className="px-2 h-5 text-[9px] uppercase tracking-wider rounded text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
                  title="Refresh"
                >
                  Refresh
                </button>
                <button
                  onClick={onClose}
                  className="w-5 h-5 flex items-center justify-center rounded text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
                  title="Close (Esc)"
                >
                  <svg width="10" height="10" viewBox="0 0 8 8" fill="none">
                    <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </button>
              </>
            }
            onItemClick={handleItemClick}
            />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function FilterToggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`px-2 h-5 text-[9px] uppercase tracking-wider rounded transition-colors ${
        on
          ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]'
          : 'text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg-muted))]'
      }`}
    >
      {label}
    </button>
  )
}
