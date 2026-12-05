/** 329 (audit 325-layout 3): the renderer's map layout store reports whether its saves land
 *  (renderer/views/home/layout-store.ts). A refused save is a Health finding until one lands: until then every layout
 *  edit lives only in memory and is gone at the next restart. Fire-and-forget IPC; the last report wins. */
export type HomeLayoutSaveState = { failing: true; attempts: number; since: number; error?: string; bytes?: number; geometryDropped?: boolean }

let state: HomeLayoutSaveState | null = null

export function setHomeLayoutSaveState(raw: unknown): void {
  const r = (raw ?? {}) as Record<string, unknown>
  if (r.failing !== true) { state = null; return }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
  state = {
    failing: true,
    attempts: num(r.attempts) ?? 1,
    since: num(r.since) ?? Date.now(),
    ...(typeof r.error === 'string' ? { error: r.error.slice(0, 200) } : {}),
    ...(num(r.bytes) !== undefined ? { bytes: num(r.bytes) } : {}),
    ...(r.geometryDropped === true ? { geometryDropped: true } : {}),
  }
}

export function homeLayoutSaveState(): HomeLayoutSaveState | null { return state }
