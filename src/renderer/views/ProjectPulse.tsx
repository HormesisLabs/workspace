import { registerView, type ViewPaneProps } from './registry'
import { PulseBoard } from '../components/pulse/PulseBoard'
import { FEATURES } from '../../shared/feature-flags'

/** Project Pulse as a tab (lane 360): the same board as the pop-out card, full width, for a second screen. */
function ProjectPulseView({ state }: ViewPaneProps) {
  const projectId = typeof state?.projectId === 'string' ? state.projectId : null
  if (!projectId) return <div className="pulse-view pulse-empty">No project: open Pulse from a project's header on Home.</div>
  return <div className="pulse-view"><PulseBoard projectId={projectId} mode="tab" /></div>
}

// Founder builds only (FEATURES.projectPulse); off, the kind is neither registered nor advertised (api-server view kinds).
if (FEATURES.projectPulse) registerView({ kind: 'project-pulse', displayName: 'Project Pulse', component: ProjectPulseView, initialState: () => ({}) })
