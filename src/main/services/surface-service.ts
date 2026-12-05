import { BrowserWindow, app } from 'electron'
import { eq } from 'drizzle-orm'
import { IPC } from '../../shared/ipc-channels'
import type { JudgeCard } from '../../shared/judge'
import { canUpdateFrom, normalizePublish, unseenByPane, totalByPane, type OpenSize, type Surface, type ViewerDef } from '../../shared/surfaces'
import { callerProvenance, callerScope, type AgentCaller } from './agent-provenance'
import { ArtifactError } from './artifact-snapshot'
import { getDb, domains } from './database'
import { getLogger } from './logger'
import { getSurface, listSurfaces, markSurfaceSeen, publishSurface, setSurfacePrimary, SurfaceError, updateSurface, upsertJudgeSurface, type ListSurfacesFilter } from './surface-store'
import { getViewer, listViewers, registerViewer } from './viewer-registry'

/**
 * Agent surfaces wired to the workspace: provenance from the calling pane,
 * the viewer catalog per project, publish / update / list / open / seen /
 * pin, and the renderer broadcast. Store and registry stay pure.
 */

const logger = getLogger('surfaces')
const userData = () => app.getPath('userData')
const nowIso = () => new Date().toISOString()

function project(projectId: string | null): { id: string; path: string | null } | null {
  if (!projectId) return null
  try {
    const row = getDb().select({ path: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()
    return { id: projectId, path: row?.path ?? null }
  } catch {
    return { id: projectId, path: null }
  }
}

function broadcast(surface: Surface): void {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.SURFACES_UPDATED, { surface })
}

export function viewersFor(projectId: string | null): ViewerDef[] {
  return listViewers(userData(), project(projectId))
}

export type RegisterViewerResult = { ok: true; viewer: ViewerDef; created: boolean } | { ok: false; error: string; status: number }

export function registerViewerFor(projectId: string | null, raw: unknown): RegisterViewerResult {
  const r = registerViewer(userData(), project(projectId), raw, nowIso())
  if (!r.ok) return { ok: false, error: r.error, status: 400 }
  logger.info('viewer-registered', { id: r.viewer.id, scope: r.viewer.scope, projectId })
  return r
}

export type PublishResult = { ok: true; surface: Surface; superseded: string[] } | { ok: false; error: string; status: number }

export async function publish(raw: unknown, caller: AgentCaller): Promise<PublishResult> {
  const viewerId = raw && typeof raw === 'object' ? String((raw as { viewer?: unknown }).viewer ?? '') : ''
  const viewer = viewerId ? getViewer(userData(), project(caller.projectId), viewerId) : undefined
  const v = normalizePublish(raw, viewer)
  if (!v.ok) return { ok: false, error: v.error, status: 400 }
  const provenance = await callerProvenance(caller)
  try {
    const r = publishSurface(userData, { ...v.value, viewer: viewer!, provenance, scope: callerScope(provenance.projectId, provenance.cwd, userData(), caller.principal), now: nowIso() })
    for (const old of r.superseded) broadcast(old)
    broadcast(r.surface)
    logger.info('surface-published', { id: r.surface.id, viewer: r.surface.viewer, key: r.surface.key, version: r.surface.version, paneId: provenance.paneId, projectId: provenance.projectId })
    return { ok: true, surface: r.surface, superseded: r.superseded.map(s => s.id) }
  } catch (err) {
    if (err instanceof ArtifactError || err instanceof SurfaceError) return { ok: false, error: err.message, status: 400 }
    throw err
  }
}

export type UpdateResult = { ok: true; surface: Surface } | { ok: false; error: string; status: number }

export async function update(raw: unknown, caller: AgentCaller): Promise<UpdateResult> {
  const r = (raw ?? {}) as { surfaceId?: unknown; key?: unknown; note?: unknown; train?: unknown; data?: unknown; file?: unknown; pair?: unknown; title?: unknown }
  // `key` names the CALLER's own surface (e.g. a lead's `status` board) when no id is given.
  let id = typeof r.surfaceId === 'string' ? r.surfaceId : ''
  if (!id && typeof r.key === 'string' && r.key.trim() && caller.paneId) id = listSurfaces(userData, { paneId: caller.paneId, key: r.key.trim() })[0]?.id ?? ''
  if (!id) return { ok: false, error: 'surfaceId is required (or `key` for one of your own surfaces)', status: 400 }
  const existing = getSurface(userData, id)
  if (!existing) return { ok: false, error: `no surface ${id}`, status: 404 }
  // A lead's generated status board (docs/PLAN-LANES.md addendum): rows come from
  // the lane store and are never hand-edited; `note` is the one free field.
  if ((typeof r.note === 'string' || r.train !== undefined) && existing.viewer === 'status' && existing.provenance.paneId === caller.paneId && caller.paneId) {
    const { lanes } = await import('./lanes/host')
    if (typeof r.note === 'string') {
      const res = await lanes().setNote(caller.paneId, r.note)
      if (!res.ok) return { ok: false, error: res.error ?? 'note refused', status: 400 }
    }
    // Release-level header facts (installable, next build, gate, DMG): the one other field a lead sets (Addendum 2).
    if (r.train !== undefined) {
      const res = await lanes().setTrain(caller.paneId, r.train)
      if (!res.ok) return { ok: false, error: res.error ?? 'train refused', status: 400 }
    }
    const fresh = getSurface(userData, id)
    return fresh ? { ok: true, surface: fresh } : { ok: false, error: `no surface ${id}`, status: 404 }
  }
  const file = typeof r.file === 'string' && r.file.trim() ? r.file.trim() : null
  const pairRaw = r.pair && typeof r.pair === 'object' ? (r.pair as { before?: unknown; after?: unknown }) : null
  const pair = pairRaw && typeof pairRaw.before === 'string' && typeof pairRaw.after === 'string' ? { before: pairRaw.before, after: pairRaw.after } : null
  if (r.data === undefined && !file && !pair) return { ok: false, error: 'update needs `data`, `file` or `pair`', status: 400 }
  if (r.data !== undefined) { try { if (JSON.stringify(r.data).length > 1024 * 1024) return { ok: false, error: 'data too large (1 MB cap)', status: 400 } } catch { return { ok: false, error: 'data must be JSON-serialisable', status: 400 } } }
  // Every caller — a pane, a cwd-resolved script, a curl with the API key —
  // must resolve to the surface's own project; no project, no update (S2).
  // The updater's scope, not the original publisher's, fences its files.
  const provenance = await callerProvenance(caller)
  const allowed = canUpdateFrom(existing.provenance.projectId, provenance.projectId)
  if (!allowed.ok) return { ok: false, error: allowed.error, status: 403 }
  try {
    const s = updateSurface(userData, id, { data: r.data, file, pair, title: typeof r.title === 'string' ? r.title.trim().slice(0, 200) : null }, callerScope(provenance.projectId, provenance.cwd, userData(), caller.principal), nowIso())
    broadcast(s)
    return { ok: true, surface: s }
  } catch (err) {
    if (err instanceof ArtifactError || err instanceof SurfaceError) return { ok: false, error: err.message, status: 400 }
    throw err
  }
}

export function list(filter: ListSurfacesFilter = {}): Surface[] {
  return listSurfaces(userData, filter)
}

export function get(id: string): Surface | null {
  return getSurface(userData, id)
}

export function seen(id: string): Surface | null {
  const before = getSurface(userData, id)
  const s = markSurfaceSeen(userData, id, nowIso())
  if (s && !before?.seenAt) broadcast(s)
  return s
}

export function pin(id: string, primary: boolean): Surface | null {
  const s = setSurfacePrimary(userData, id, primary)
  if (s) for (const o of listSurfaces(userData, { paneId: s.provenance.paneId ?? undefined, all: true })) broadcast(o)
  return s
}

/** Per-pane counts for the card badge. */
export function counts(): { unseen: Record<string, number>; total: Record<string, number> } {
  const all = listSurfaces(userData, {})
  return { unseen: unseenByPane(all), total: totalByPane(all) }
}

/** Ask the renderer to open a surface's pop-out (agent `open`). */
export function openInRenderer(surface: Surface, size: OpenSize = 'default'): void {
  const payload = size === 'large' ? { surfaceId: surface.id, size } : { surfaceId: surface.id }
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.SURFACES_OPEN, payload)
}

/** Judge cards are surfaces too: keep the card's row current. */
export function syncJudgeSurface(card: JudgeCard): void {
  try {
    const before = getSurface(userData, `judge-${card.id}`)?.content
    const surface = upsertJudgeSurface(userData, card, nowIso())
    if (surface.content !== before) broadcast(surface)
  } catch (err) {
    logger.warn('judge surface sync failed', err)
  }
}

/** A compact row for lists and MCP replies (no snapshot paths, no data). */
export function summarize(s: Surface) {
  return {
    id: s.id, viewer: s.viewer, kind: s.kind, title: s.title, key: s.key, version: s.version, primary: s.primary, live: s.live,
    supersedes: s.supersedes, supersededBy: s.supersededBy, seen: !!s.seenAt, createdAt: s.createdAt, updatedAt: s.updatedAt,
    agent: s.provenance.agentName, paneId: s.provenance.paneId, projectId: s.provenance.projectId, runId: s.provenance.runId,
    file: s.content.file?.source ?? null, hasData: s.content.data !== undefined, judgeCardId: s.judgeCardId ?? null,
    // 374: what the publisher needs to know about its page's images (how many were snapshotted, which were not).
    ...(s.content.assets?.length ? { images: s.content.assets.length } : {}),
    ...(s.content.assetWarnings?.length ? { imageWarnings: s.content.assetWarnings } : {}),
  }
}
