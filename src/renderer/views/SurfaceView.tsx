import { useEffect, useState } from 'react'
import type { Surface, ViewerDef } from '../../shared/surfaces'
import { SurfaceContent } from '../components/surfaces/SurfaceContent'
import { ProviderMark } from '../components/shared/ProviderMark'
import { registerView, type ViewPaneProps } from './registry'
import '../components/surfaces/surfaces.css'

/**
 * "Open in pane": one surface in its own view pane, kept live from
 * SURFACES_UPDATED. State: `{ surfaceId }`.
 */
export function SurfaceView({ state }: ViewPaneProps) {
  const surfaceId = typeof state?.surfaceId === 'string' ? state.surfaceId : null
  const [surface, setSurface] = useState<Surface | null>(null)
  const [viewer, setViewer] = useState<ViewerDef | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!surfaceId) { setError('No surface id'); return }
    let alive = true
    const load = async () => {
      try {
        const { surface: s } = await window.workspace.surfaces.get(surfaceId)
        if (!alive) return
        if (!s) { setError(`No surface ${surfaceId}`); return }
        setSurface(s)
        const { viewers } = await window.workspace.surfaces.viewers(s.provenance.projectId ?? null)
        if (alive) setViewer(viewers.find((v) => v.id === s.viewer))
      } catch (e) { if (alive) setError(String(e)) }
    }
    void load()
    const unsub = window.workspace.surfaces?.onUpdated?.(({ surface: s }) => { if (s.id === surfaceId) setSurface(s) })
    return () => { alive = false; unsub?.() }
  }, [surfaceId])
  if (error) return <div className="surface-pane"><p className="judge-error">{error}</p></div>
  if (!surface) return <div className="surface-pane"><p className="judge-muted">Loading…</p></div>
  return (
    <div className="surface-pane">
      <header className="surface-pane-head"><strong>{surface.title}</strong><span><ProviderMark provider={surface.provenance.provider} className="pm-gap" />{surface.provenance.agentName ?? 'Agent'} · {surface.viewer}{surface.version > 1 ? ` · v${surface.version}` : ''}</span></header>
      <div className="surfaces-content"><SurfaceContent surface={surface} viewer={viewer} /></div>
    </div>
  )
}

registerView({ kind: 'surface', displayName: 'Surface', component: SurfaceView, initialState: () => ({}) })
