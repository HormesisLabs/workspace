import { fillTemplate, type Surface, type SurfaceContent, type ViewerDef, type ViewerKind } from '../../../shared/surfaces'
import { surfaceUrl } from '../../../shared/surface-html'

/**
 * Pure helpers behind the surface UI: render plans, version lists, kind
 * labels, table sort. HTML is never assembled here — main serves it over
 * hw-surface:// with its own CSP header (shared/surface-html.ts).
 */

/** Fill an md template for inline rendering; html templates are served by
 *  main over hw-surface:// (see shared/surface-html.ts). */
export function renderMdTemplate(template: string, data: unknown): string {
  return fillTemplate(template, data)
}

export const KIND_LABEL: Record<ViewerKind, string> = { document: 'Document', media: 'Media', table: 'Table', live: 'Live view', interactive: 'Interactive' }

/** What the content renderer should do for a surface + its viewer. */
export type SurfaceRenderPlan =
  | { mode: 'judge'; cardId: string }
  | { mode: 'md-template'; templatePath: string; data: unknown }
  /** HTML of any kind: served from its own origin with its own CSP header. */
  | { mode: 'frame'; url: string }
  | { mode: 'markdown-file'; path: string }
  | { mode: 'markdown-text'; text: string }
  | { mode: 'image'; path: string; label: string }
  | { mode: 'pair'; before: string; after: string }
  | { mode: 'table'; columns: string[]; rows: unknown[][] }
  | { mode: 'live'; data: unknown }
  | { mode: 'file'; path: string }
  | { mode: 'empty' }

export function planSurfaceRender(s: Pick<Surface, 'id' | 'viewer' | 'kind' | 'content' | 'judgeCardId' | 'title' | 'version'>, viewer: ViewerDef | undefined, content: SurfaceContent = s.content, version: number = s.version): SurfaceRenderPlan {
  if (s.viewer === 'judge' && s.judgeCardId) return { mode: 'judge', cardId: s.judgeCardId }
  if (viewer?.template?.format === 'html') return { mode: 'frame', url: surfaceUrl(s.id, version) }
  if (viewer?.template) return { mode: 'md-template', templatePath: viewer.template.path, data: content.data }
  if (content.pair) return { mode: 'pair', before: content.pair.before.snapshot, after: content.pair.after.snapshot }
  if (content.file) {
    const f = content.file
    if (f.format === 'image') return { mode: 'image', path: f.snapshot, label: s.title }
    if (f.format === 'md') return { mode: 'markdown-file', path: f.snapshot }
    if (f.format === 'html') return { mode: 'frame', url: surfaceUrl(s.id, version) }
    return { mode: 'file', path: f.snapshot }
  }
  const d = content.data as Record<string, unknown> | undefined
  if (s.kind === 'table' && d && Array.isArray(d.columns) && Array.isArray(d.rows)) return { mode: 'table', columns: (d.columns as unknown[]).map(String), rows: tableRows(d.columns as string[], d.rows as unknown[]) }
  if (d && typeof d.markdown === 'string') return { mode: 'markdown-text', text: d.markdown }
  if (d && typeof d.html === 'string') return { mode: 'frame', url: surfaceUrl(s.id, version) }
  if (content.data !== undefined) return { mode: 'live', data: content.data }
  return { mode: 'empty' }
}

/** Rows as arrays in column order, whether the agent sent arrays or objects. */
export function tableRows(columns: string[], rows: unknown[]): unknown[][] {
  return rows.map((r) => Array.isArray(r) ? r : r && typeof r === 'object' ? columns.map((c) => (r as Record<string, unknown>)[c]) : [r])
}

export function sortRows(rows: unknown[][], col: number, dir: 'asc' | 'desc'): unknown[][] {
  const v = (x: unknown) => (x == null ? '' : x)
  return [...rows].sort((a, b) => {
    const x = v(a[col]), y = v(b[col])
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
    return dir === 'asc' ? c : -c
  })
}

/** Versions of a surface, newest first: the current one, then its history. */
export function surfaceVersions(s: Surface): Array<{ version: number; at: string; content: SurfaceContent; current: boolean }> {
  return [{ version: s.version, at: s.updatedAt, content: s.content, current: true }, ...[...s.history].reverse().map((h) => ({ ...h, current: false }))]
}

/** 374: the newest surface of a publish lineage: follow `supersededBy` from `s` (a row selected before a republish). */
export function surfaceHead(surfaces: Surface[], s: Surface): Surface {
  const byId = new Map(surfaces.map((x) => [x.id, x]))
  const seen = new Set<string>()
  let cur = s
  while (cur.supersededBy && !seen.has(cur.id)) {
    seen.add(cur.id)
    const next = byId.get(cur.supersededBy)
    if (!next) break
    cur = next
  }
  return cur
}

/** One step of the History control: the record it belongs to (its own id and assets) and the version inside it. */
export interface LineageVersion { surface: Surface; version: number; at: string; content: SurfaceContent; current: boolean }

/** 374: every version reachable from a head surface, newest first: its own (current + in-place history), then those
 *  of each surface it superseded, keyed or keyless. A counted "older version" is always one of these. */
export function lineageVersions(surfaces: Surface[], head: Surface): LineageVersion[] {
  const members = new Set([head.id])
  for (let grew = true; grew;) {
    grew = false
    for (const x of surfaces) if (!members.has(x.id) && x.supersededBy && members.has(x.supersededBy)) { members.add(x.id); grew = true }
  }
  const older = surfaces.filter((x) => x.id !== head.id && members.has(x.id)).sort((a, b) => b.version - a.version || b.updatedAt.localeCompare(a.updatedAt))
  return [head, ...older].flatMap((x) => surfaceVersions(x).map((v) => ({ ...v, surface: x, current: v.current && x.id === head.id })))
}

/** Live data as rows for the generic dashboard: top-level scalars as tiles,
 *  the rest as JSON. */
export function liveTiles(data: unknown): { tiles: Array<{ key: string; value: string }>; rest: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { tiles: [], rest: JSON.stringify(data, null, 2) }
  const tiles: Array<{ key: string; value: string }> = []
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (v == null || ['string', 'number', 'boolean'].includes(typeof v)) tiles.push({ key: k, value: v == null ? '—' : String(v) })
    else rest[k] = v
  }
  return { tiles, rest: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : null }
}
