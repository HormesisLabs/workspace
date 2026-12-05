import { useEffect, useState, useSyncExternalStore } from 'react'
import type { OpenSize, Surface, ViewerDef } from '../../../shared/surfaces'
import { unseenByPane, totalByPane } from '../../../shared/surfaces'
import type { PopAnchor } from './PopOut'
import { SurfacesPopOut } from './SurfacesPopOut'

/**
 * Mounted once in App. Opens the surfaces pop-out for an agent from the
 * card icon (`workspace-open-surfaces` {paneId, surfaceId?, anchor?}) or an
 * agent's `workspace.surfaces.open` (SURFACES_OPEN push; `size: 'large'` = the
 * centred full view of that one surface, P-V3), and keeps a small
 * external store of per-pane counts for the tile badges, refreshed from
 * SURFACES_UPDATED.
 */
export const OPEN_SURFACES_EVENT = 'workspace-open-surfaces'

export function openSurfaces(detail: { paneId: string; surfaceId?: string; anchor?: PopAnchor | null; avoid?: PopAnchor | null; opener?: Element | null }): void {
  window.dispatchEvent(new CustomEvent(OPEN_SURFACES_EVENT, { detail }))
}

// ── counts store (per pane) ───────────────────────────────────────────────
type Counts = { unseen: Record<string, number>; total: Record<string, number> }
let counts: Counts = { unseen: {}, total: {} }
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
let loaded = false

async function refreshCounts(): Promise<void> {
  try {
    const all = (await window.workspace.surfaces.list({ all: true })).surfaces
    counts = { unseen: unseenByPane(all), total: totalByPane(all) }
    loaded = true
    emit()
  } catch { /* main not ready */ }
}

let openPane: string | null = null
const openListeners = new Set<() => void>()
/** Which pane's surfaces popover is open (the card glyph shows the open state). */
export function useOpenSurfacesPane(): string | null {
  return useSyncExternalStore((l) => { openListeners.add(l); return () => { openListeners.delete(l) } }, () => openPane)
}

export function useSurfaceCounts(): Counts {
  useEffect(() => { if (!loaded) void refreshCounts() }, [])
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => counts)
}

/** Test seam. */
export function __setSurfaceCountsForTest(c: Counts | null): void {
  counts = c ?? { unseen: {}, total: {} }
  loaded = !!c
  emit()
}

export function SurfacesHost() {
  const [open, setOpen] = useState<{ paneId: string; surfaceId?: string; anchor?: PopAnchor | null; avoid?: PopAnchor | null; opener?: Element | null; size?: OpenSize } | null>(null)
  const [surfaces, setSurfaces] = useState<Surface[]>([])
  const [viewers, setViewers] = useState<ViewerDef[]>([])
  const [now, setNow] = useState(() => Date.now())

  const load = async (paneId: string) => {
    try {
      const r = await window.workspace.surfaces.list({ paneId, all: true })
      setSurfaces(r.surfaces)
      const projectId = r.surfaces[0]?.provenance.projectId ?? null
      setViewers((await window.workspace.surfaces.viewers(projectId)).viewers)
    } catch { /* main not ready */ }
  }

  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ paneId?: string; surfaceId?: string; anchor?: PopAnchor | null; avoid?: PopAnchor | null; opener?: Element | null }>).detail
      const paneId = d?.paneId
      if (!paneId) return
      // The same glyph again closes it (toggle); another card's glyph moves it.
      setOpen(cur => cur && cur.paneId === paneId && cur.anchor && d.anchor ? null : { paneId, surfaceId: d.surfaceId, anchor: d.anchor ?? null, avoid: d.avoid ?? null, opener: d.opener ?? null })
      void load(paneId)
    }
    window.addEventListener(OPEN_SURFACES_EVENT, onOpen)
    const unsubOpen = window.workspace.surfaces?.onOpen?.(async ({ surfaceId, size }) => {
      try {
        const { surface } = await window.workspace.surfaces.get(surfaceId)
        if (surface?.provenance.paneId) { setOpen({ paneId: surface.provenance.paneId, surfaceId, size: size === 'large' ? 'large' : 'default' }); void load(surface.provenance.paneId) }
      } catch { /* ignore */ }
    })
    const unsubUpd = window.workspace.surfaces?.onUpdated?.(({ surface }) => {
      void refreshCounts()
      setSurfaces((cur) => (open && surface.provenance.paneId === open.paneId ? [surface, ...cur.filter((s) => s.id !== surface.id)] : cur))
    })
    return () => { window.removeEventListener(OPEN_SURFACES_EVENT, onOpen); unsubOpen?.(); unsubUpd?.() }
  }, [open?.paneId])

  useEffect(() => {
    if (!open) return
    const t = setInterval(() => setNow(Date.now()), 15_000)
    setNow(Date.now())
    return () => clearInterval(t)
  }, [!!open])

  useEffect(() => { openPane = open?.paneId ?? null; for (const l of openListeners) l() }, [open?.paneId])
  if (!open) return null
  const first = surfaces[0]
  const agentName = first?.provenance.agentName ?? null
  return <SurfacesPopOut surfaces={surfaces} viewers={viewers} agentName={agentName} initialId={open.surfaceId} size={open.size} anchor={open.anchor} avoid={open.avoid} opener={open.opener} paneId={open.paneId} now={now} onClose={() => setOpen(null)} />
}
