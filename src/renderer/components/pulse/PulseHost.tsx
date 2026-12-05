import { useEffect, useState } from 'react'
import { PopOut } from '../surfaces/PopOut'
import { PulseBoard } from './PulseBoard'
import { useTerminalStore } from '../../stores/terminalStore'
import { leaves } from '../../../shared/splitTree'
import { FEATURES } from '../../../shared/feature-flags'

/**
 * Mounted once in App (lane 360). Opens a project's Pulse as a floating card: non-modal (the map stays usable),
 * draggable and resizable, its place and size remembered. "Open as tab" turns it into the project's Pulse tab
 * (view kind `project-pulse`), reusing one already open.
 */
export const OPEN_PULSE_EVENT = 'workspace-open-pulse'
export function openPulse(projectId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_PULSE_EVENT, { detail: { projectId } }))
}

/** The project's Pulse tab: the open one when there is one (it is activated), else a new view pane. */
export async function openPulseTab(projectId: string): Promise<void> {
  for (const t of Object.values(useTerminalStore.getState().tabs)) {
    const pane = leaves(t.tree).find((l) => l.paneKind === 'view' && l.viewKind === 'project-pulse' && (l.viewState as { projectId?: unknown } | undefined)?.projectId === projectId)
    if (pane) { await window.workspace.tabs.setActiveTab(t.domainId ?? null, t.id, 'human'); return }
  }
  await window.workspace.tabs.createViewPane({ viewKind: 'project-pulse', domainId: projectId, title: 'Pulse', initialState: { projectId } })
}

/** Founder builds only (FEATURES.projectPulse): off, App mounts nothing and no open event is listened for. */
export function PulseHost() {
  return FEATURES.projectPulse ? <PulseHostLive /> : null
}

function PulseHostLive() {
  const [projectId, setProjectId] = useState<string | null>(null)
  useEffect(() => {
    const open = (e: Event) => { const id = (e as CustomEvent<{ projectId?: string }>).detail?.projectId; if (id) setProjectId(id) }
    window.addEventListener(OPEN_PULSE_EVENT, open)
    return () => window.removeEventListener(OPEN_PULSE_EVENT, open)
  }, [])
  if (!projectId) return null
  return <PopOut label="Project Pulse" floating="pulse" sizeKey="pulse" className="pulse-pop" onClose={() => setProjectId(null)}>
    <PulseBoard projectId={projectId} mode="card" onOpenTab={() => { const id = projectId; setProjectId(null); void openPulseTab(id) }} />
  </PopOut>
}
