/**
 * P-V1 / P-V2: the Home map camera as an API — `workspace.layout.frame(...)`.
 *
 * One contract for the three entries (HTTP `/api/layout/frame`, the preload's `window.workspace.layout.frame`, and the
 * MCP tool `workspace.layout.frame`) and for the map that carries it out. Main validates here and forwards; only the
 * renderer knows what is on the map, so only the renderer can say whether a subject exists (see map-frame-broker.ts).
 *
 * Zoom is K12: a uniform camera scale. 'far' / 'mid' / 'near' name a camera zoom, never a representation.
 */

export const FRAME_ZOOM = { far: 0.3, mid: 0.6, near: 1 } as const
export type FrameZoomName = keyof typeof FRAME_ZOOM
export const FRAME_EASINGS = ['ease-in-out', 'ease-out', 'ease-in', 'linear'] as const
export type FrameEasing = (typeof FRAME_EASINGS)[number]
export const FRAME_DEFAULT_MS = 900
export const FRAME_MAX_MS = 5000
/** The camera's own zoom range (home-camera.ts ZOOM_MIN / ZOOM_MAX); a numeric zoom outside it is refused, not clamped. */
export const FRAME_ZOOM_RANGE = [0.1, 3] as const

export interface FrameRequest {
  projectId?: string
  group?: string
  paneId?: string
  /** A judge card id: frames the map card that carries that Needs-you item. */
  cardId?: string
  zoom?: FrameZoomName | number
  durationMs: number
  easing: FrameEasing
  /** Spotlight: everything but the subject and its traces dims to 25 % until cleared. */
  focus: boolean
  /** Clear the spotlight and do nothing else (no camera move). */
  clearFocus: boolean
}

export type FrameSubjectKind = 'agent' | 'run' | 'group' | 'project' | 'map'
export interface FrameCamera { x: number; y: number; zoom: number }

/** The map's answer. `status` is the HTTP status the API returns it with. */
export type FrameResult =
  | { ok: true; durationMs: number; camera: FrameCamera; subject: { kind: FrameSubjectKind; key: string }; focus: boolean }
  | { ok: false; status: 404 | 409; error: string; candidates?: string[] }

const text = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined

export function parseFrameRequest(body: unknown): { ok: true; request: FrameRequest } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  for (const key of ['projectId', 'group', 'paneId', 'cardId'] as const) {
    if (b[key] !== undefined && typeof b[key] !== 'string') return { ok: false, error: `${key} must be a string` }
  }
  if (b.clearFocus !== undefined && typeof b.clearFocus !== 'boolean') return { ok: false, error: 'clearFocus must be a boolean' }
  if (b.focus !== undefined && typeof b.focus !== 'boolean') return { ok: false, error: 'focus must be a boolean' }
  if (b.clearFocus === true && b.focus === true) return { ok: false, error: 'focus and clearFocus cannot both be true' }
  if (b.paneId !== undefined && b.cardId !== undefined) return { ok: false, error: 'pass paneId or cardId, not both' }
  let zoom: FrameRequest['zoom']
  if (b.zoom !== undefined) {
    if (typeof b.zoom === 'string' && b.zoom in FRAME_ZOOM) zoom = b.zoom as FrameZoomName
    else if (typeof b.zoom === 'number' && Number.isFinite(b.zoom) && b.zoom >= FRAME_ZOOM_RANGE[0] && b.zoom <= FRAME_ZOOM_RANGE[1]) zoom = b.zoom
    else return { ok: false, error: `zoom must be one of ${Object.keys(FRAME_ZOOM).join(', ')} or a number in [${FRAME_ZOOM_RANGE.join(', ')}]` }
  }
  let durationMs = FRAME_DEFAULT_MS
  if (b.durationMs !== undefined) {
    if (typeof b.durationMs !== 'number' || !Number.isFinite(b.durationMs) || b.durationMs < 0 || b.durationMs > FRAME_MAX_MS) return { ok: false, error: `durationMs must be a number in [0, ${FRAME_MAX_MS}]` }
    durationMs = Math.round(b.durationMs)
  }
  let easing: FrameEasing = 'ease-in-out'
  if (b.easing !== undefined) {
    if (!(FRAME_EASINGS as readonly unknown[]).includes(b.easing)) return { ok: false, error: `easing must be one of ${FRAME_EASINGS.join(', ')}` }
    easing = b.easing as FrameEasing
  }
  return {
    ok: true,
    request: { projectId: text(b.projectId), group: text(b.group), paneId: text(b.paneId), cardId: text(b.cardId), zoom, durationMs, easing, focus: b.focus === true, clearFocus: b.clearFocus === true },
  }
}

export const frameZoomValue = (zoom: FrameRequest['zoom']): number | undefined => typeof zoom === 'string' ? FRAME_ZOOM[zoom] : zoom
