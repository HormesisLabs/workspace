import type { AgentProvenance } from './judge'

/**
 * Agent surfaces: anything an agent exposes for humans (or other agents) to
 * open from its card — a document, a screenshot, a table, a live view, a
 * judge card. Spec: docs/PLAN-PERMA-AGENTS.md "agent surfaces".
 *
 * Two objects:
 *  - a VIEWER is a reusable renderer (plugin): built-in (`document`, `media`,
 *    `table`, `live`, `judge`) or registered per project / globally with an
 *    html or md template;
 *  - a SURFACE is an instance: content (file and/or data) shown through a
 *    viewer, attached to the publishing agent (and its run / project), with
 *    history kept per surface.
 *
 * Pure contract shared by main, renderer and the MCP server.
 */

export type ViewerKind = 'document' | 'media' | 'table' | 'live' | 'interactive'

export interface ViewerDef {
  id: string
  title: string
  kind: ViewerKind
  scope: 'builtin' | 'global' | 'project'
  projectId?: string | null
  description?: string
  /** What a surface must carry for this viewer. */
  accepts: Array<'file' | 'data'>
  /** Plugin viewers: the template on disk. Built-ins have none. */
  template?: { format: 'html' | 'md'; path: string; cssPath?: string }
  /** Informational JSON schema for `data`; not enforced. */
  schema?: unknown
  /** For named built-ins (`release-notes` …): the base renderer. */
  base?: 'document' | 'media' | 'table' | 'live'
}

/** Built-in viewers. The named ones exist so the role contract (integrator:
 *  release-notes, reviewer: verdict, monitor: daily-report + queue) works
 *  before anyone registers a template; they render through their base. */
export const BUILTIN_VIEWERS: ViewerDef[] = [
  { id: 'document', title: 'Document', kind: 'document', scope: 'builtin', accepts: ['file', 'data'], description: 'Markdown or HTML file (HTML in a sandboxed frame), or `data.markdown` / `data.html`.' },
  { id: 'media', title: 'Media', kind: 'media', scope: 'builtin', accepts: ['file'], description: 'A screenshot / image, or a before/after pair (`pair: {before, after}`).' },
  { id: 'table', title: 'Table', kind: 'table', scope: 'builtin', accepts: ['data'], description: '`data: {columns: string[], rows: unknown[][] | object[]}` with sort.' },
  { id: 'live', title: 'Live view', kind: 'live', scope: 'builtin', accepts: ['data'], description: 'A small dashboard bound to `data` the agent keeps current with workspace.surfaces.update.' },
  { id: 'judge', title: 'Judge card', kind: 'interactive', scope: 'builtin', accepts: ['data'], description: 'A taste decision for the human (workspace.judge.request posts these).' },
  { id: 'release-notes', title: 'Release notes', kind: 'document', scope: 'builtin', accepts: ['file', 'data'], base: 'document', description: 'What shipped: the integrator publishes docs/releases/<version>.md on delivery.' },
  { id: 'review-verdict', title: 'Review verdict', kind: 'document', scope: 'builtin', accepts: ['file', 'data'], base: 'document', description: 'A reviewer\'s REVIEW.md with its VERDICT.' },
  { id: 'daily-report', title: 'Daily report', kind: 'document', scope: 'builtin', accepts: ['file', 'data'], base: 'document', description: 'A monitor\'s daily report (customer data stays local).' },
  { id: 'queue', title: 'Queue', kind: 'live', scope: 'builtin', accepts: ['data'], base: 'live', description: 'Live queue depth / backlog the monitor keeps current.' },
  { id: 'status', title: 'Status', kind: 'live', scope: 'builtin', accepts: ['data'], base: 'live', description: 'A lead\'s live status board.' },
  { id: 'metric', title: 'Metric', kind: 'live', scope: 'builtin', accepts: ['data'], base: 'live', description: 'A map widget: `data: {value, delta?, unit?, label?, series?}` — big number, delta, sparkline (map-widgets).' },
  { id: 'chart', title: 'Chart', kind: 'live', scope: 'builtin', accepts: ['data'], base: 'live', description: 'A map widget: `data: {series: [{name?, points: [[x, y], …]}], unit?}` (map-widgets).' },
]

/** Surfaces a group role is expected to keep published (SKILL contract). */
export const EXPECTED_SURFACES: Record<string, string[]> = {
  integrator: ['release-notes'],
  reviewer: ['review-verdict'],
  monitor: ['daily-report', 'queue'],
  lead: ['status'],
}

export type SurfaceFileFormat = 'md' | 'html' | 'image' | 'other'

export interface SurfaceFile {
  source: string
  snapshot: string
  format: SurfaceFileFormat
}

/** 374: a local image an HTML surface references (`src="shots/a.png"`), snapshotted with the version. `ref` is the
 *  reference exactly as the HTML spells it (entities decoded); the document serves it at
 *  `hw-surface://surface/<id>/<v>/asset/<index>`. */
export interface SurfaceAsset {
  ref: string
  snapshot: string
}

export interface SurfaceContent {
  data?: unknown
  file?: SurfaceFile
  pair?: { before: SurfaceFile; after: SurfaceFile }
  /** Local images the HTML references, snapshotted at publish (374). */
  assets?: SurfaceAsset[]
  /** References that were NOT snapshotted, and why (outside the project, missing, not an image…); bounded. */
  assetWarnings?: string[]
}

export interface SurfaceVersion {
  version: number
  at: string
  content: SurfaceContent
}

export interface Surface {
  id: string
  viewer: string
  kind: ViewerKind
  title: string
  /** Stable per agent: publishing again with the same key supersedes. */
  key: string | null
  version: number
  supersedes: string | null
  supersededBy: string | null
  /** The card's primary ("Show latest …"); at most one per agent. */
  primary: boolean
  /** Data the agent keeps current with `update`. */
  live: boolean
  content: SurfaceContent
  /** Earlier contents of THIS surface (live updates), newest last, bounded. */
  history: SurfaceVersion[]
  provenance: AgentProvenance
  createdAt: string
  updatedAt: string
  /** When the human last opened it here; null = unseen (badge count). */
  seenAt: string | null
  /** For judge surfaces: the card id. */
  judgeCardId?: string
}

export const SURFACE_LIMITS = {
  title: 200,
  key: 120,
  dataBytes: 1024 * 1024,
  fileBytes: 64 * 1024 * 1024,
  history: 20,
  /** 374: local images snapshotted per HTML version, and their total size. */
  assets: 400,
  assetBytes: 256 * 1024 * 1024,
  viewerId: /^[a-z0-9][a-z0-9-]{1,48}$/,
} as const

export function surfaceFormatFor(path: string): SurfaceFileFormat {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  if (ext === '.md' || ext === '.markdown') return 'md'
  if (ext === '.html' || ext === '.htm') return 'html'
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext)) return 'image'
  return 'other'
}

export interface PublishInput {
  viewer: string
  title: string
  data?: unknown
  file?: string
  pair?: { before: string; after: string }
  live?: boolean
  primary?: boolean
  key?: string
  supersedes?: string
  projectId?: string | null
}

export type PublishValidation =
  | { ok: true; value: { viewer: string; title: string; data: unknown; file: string | null; pair: { before: string; after: string } | null; live: boolean; primary: boolean; key: string | null; supersedes: string | null } }
  | { ok: false; error: string }

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Validate a publish body against the viewer it names. Pure; file existence
 *  is the store's job. */
export function normalizePublish(raw: unknown, viewer: ViewerDef | undefined): PublishValidation {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'body must be an object' }
  const r = raw as Record<string, unknown>
  const viewerId = str(r.viewer, 60)
  if (!viewerId) return { ok: false, error: 'viewer is required (workspace.viewers.list shows the catalog)' }
  if (!viewer) return { ok: false, error: `unknown viewer "${viewerId}" — use workspace.viewers.list, or register one with workspace.viewers.register` }
  const title = str(r.title, SURFACE_LIMITS.title)
  if (!title) return { ok: false, error: 'title is required' }
  const file = str(r.file, 4096)
  const pairRaw = r.pair && typeof r.pair === 'object' ? (r.pair as Record<string, unknown>) : null
  const pair = pairRaw && str(pairRaw.before, 4096) && str(pairRaw.after, 4096) ? { before: str(pairRaw.before, 4096)!, after: str(pairRaw.after, 4096)! } : null
  const data = r.data === undefined ? undefined : r.data
  if (data !== undefined) {
    let size = 0
    try { size = JSON.stringify(data).length } catch { return { ok: false, error: 'data must be JSON-serialisable' } }
    if (size > SURFACE_LIMITS.dataBytes) return { ok: false, error: `data too large (${size} bytes, cap ${SURFACE_LIMITS.dataBytes})` }
  }
  const hasFile = !!(file || pair)
  if (!hasFile && data === undefined) return { ok: false, error: 'a surface needs `file`, `pair` or `data`' }
  if (viewer.kind === 'media' && !hasFile) return { ok: false, error: 'a media surface needs `file` (image) or `pair` {before, after}' }
  if ((viewer.kind === 'table' || viewer.kind === 'live') && data === undefined) return { ok: false, error: `a ${viewer.kind} surface needs \`data\`` }
  if (viewer.kind === 'table') {
    const d = data as { columns?: unknown; rows?: unknown }
    if (!Array.isArray(d?.columns) || !Array.isArray(d?.rows)) return { ok: false, error: 'table data is {columns: string[], rows: unknown[][] | object[]}' }
  }
  if (viewer.id === 'judge') return { ok: false, error: 'judge surfaces are posted with workspace.judge.request' }
  const key = str(r.key, SURFACE_LIMITS.key)
  const supersedes = str(r.supersedes, 100)
  return { ok: true, value: { viewer: viewer.id, title, data, file, pair, live: r.live === true || viewer.kind === 'live', primary: r.primary === true, key, supersedes } }
}

export type RegisterValidation =
  | { ok: true; value: { id: string; title: string; kind: ViewerKind; format: 'html' | 'md'; template: string; css: string | null; description: string | null; schema: unknown; scope: 'global' | 'project' } }
  | { ok: false; error: string }

/** Validate a viewer registration: id, kind, and an inline template. */
export function normalizeRegister(raw: unknown): RegisterValidation {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'body must be an object' }
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (!SURFACE_LIMITS.viewerId.test(id)) return { ok: false, error: 'id must be 2–49 chars of a-z, 0-9 and -, starting with a letter or digit' }
  if (BUILTIN_VIEWERS.some(v => v.id === id)) return { ok: false, error: `"${id}" is a built-in viewer; pick another id or just use it` }
  const title = str(r.title, 80)
  if (!title) return { ok: false, error: 'title is required' }
  const kind = r.kind
  if (kind !== 'document' && kind !== 'live' && kind !== 'table' && kind !== 'media' && kind !== 'interactive') return { ok: false, error: 'kind must be document | live | table | media | interactive' }
  const format = r.format === 'md' ? 'md' : r.format === 'html' ? 'html' : null
  if (!format) return { ok: false, error: 'format must be html or md' }
  const template = typeof r.template === 'string' && r.template.trim() ? r.template : ''
  if (!template) return { ok: false, error: 'template (the html or md source, with {{field}} placeholders) is required' }
  if (template.length > 512 * 1024) return { ok: false, error: 'template too large (512 KB cap)' }
  const css = typeof r.css === 'string' && r.css.trim() ? r.css.slice(0, 128 * 1024) : null
  const scope = r.scope === 'global' ? 'global' : 'project'
  return { ok: true, value: { id, title, kind, format, template, css, description: str(r.description, 300), schema: r.schema, scope } }
}

/** `{{a.b}}` substitution for md/html templates. Values are escaped for html
 *  templates by the renderer; here it is plain text replacement. */
export function fillTemplate(template: string, data: unknown, escape: (s: string) => string = (s) => s): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, path: string) => {
    let cur: unknown = data
    for (const seg of path.split('.')) {
      if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[seg]
      else return ''
    }
    if (cur == null) return ''
    return escape(typeof cur === 'string' ? cur : typeof cur === 'number' || typeof cur === 'boolean' ? String(cur) : JSON.stringify(cur))
  })
}

/** §7 addendum 2 (founder on 163: a read surface must not stay golden): unread = never opened, OR updated since it was
 *  last opened — a new version makes it unread again, so the accent always means "something you haven't seen". */
export function isUnread(s: Pick<Surface, 'seenAt' | 'updatedAt'>): boolean {
  if (!s.seenAt) return true
  const seen = Date.parse(s.seenAt), updated = Date.parse(s.updatedAt)
  return Number.isFinite(seen) && Number.isFinite(updated) && updated > seen
}
/** How long a surface must be open before it counts as read (§7 addendum 2). */
export const SURFACE_READ_AFTER_MS = 1000

/** 374: how far behind an agent's newest surface an older one may be and still count as current. Once the agent has
 *  moved on (published or updated something newer) by more than this, the older surface folds into "Earlier": still
 *  there, still openable, but no longer counted on the card or picked as what the card shows. */
export const SURFACE_MOVED_ON_MS = 6 * 60 * 60 * 1000

type ShelfFields = Pick<Surface, 'provenance' | 'supersededBy' | 'updatedAt'> & Partial<Pick<Surface, 'viewer' | 'content' | 'primary'>>

/** A judge card that was decided (or withdrawn/expired) is history, not something current to look at. */
export function isDecidedJudge(s: Partial<Pick<Surface, 'viewer' | 'content'>>): boolean {
  if (s.viewer !== 'judge') return false
  const state = (s.content?.data as { state?: unknown } | undefined)?.state
  return typeof state === 'string' && state !== 'pending'
}

/**
 * 374: one agent's surfaces sorted onto three shelves. The rule behind the card's count and what it opens:
 *  - `older`: superseded versions (same key, or explicit `supersedes`) — reachable only as history;
 *  - `earlier`: latest versions the agent has moved on from — a surface last touched more
 *    than SURFACE_MOVED_ON_MS before the agent's newest one;
 *  - `current`: everything else, newest first. The agent's newest surface is always current.
 * Decided judge/permission cards belong to Decisions history, not these shelves.
 * Relative to the agent's own activity, not the clock: an agent that stopped publishing keeps its last work current.
 */
export function surfaceShelf<T extends ShelfFields>(surfaces: T[]): { current: T[]; earlier: T[]; older: T[] } {
  const older: T[] = [], latest: T[] = []
  for (const s of surfaces) {
    if (isDecidedJudge(s)) continue
    ;(s.supersededBy ? older : latest).push(s)
  }
  latest.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const newestByPane = new Map<string, number>()
  for (const s of latest) {
    const key = s.provenance.paneId ?? ''
    const at = Date.parse(s.updatedAt)
    if (Number.isFinite(at) && at > (newestByPane.get(key) ?? -Infinity)) newestByPane.set(key, at)
  }
  const current: T[] = [], earlier: T[] = []
  for (const s of latest) {
    const at = Date.parse(s.updatedAt)
    const newest = newestByPane.get(s.provenance.paneId ?? '')
    const movedOn = Number.isFinite(at) && newest !== undefined && newest - at > SURFACE_MOVED_ON_MS
    ;(movedOn ? earlier : current).push(s)
  }
  return { current, earlier, older }
}

/** Unread surfaces per agent pane, for the card glyph; only current ones count (superseded or moved-on never do). */
export function unseenByPane(surfaces: Array<ShelfFields & Pick<Surface, 'seenAt'>>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of surfaceShelf(surfaces).current) {
    const pane = s.provenance.paneId
    if (!pane || !isUnread(s)) continue
    out[pane] = (out[pane] ?? 0) + 1
  }
  return out
}

/** Current surfaces per agent pane (the card's count). */
export function totalByPane(surfaces: ShelfFields[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of surfaceShelf(surfaces).current) {
    const pane = s.provenance.paneId
    if (!pane) continue
    out[pane] = (out[pane] ?? 0) + 1
  }
  return out
}

/** The card's primary: the pinned one while it is current, else the newest current surface. A pin the agent has
 *  moved on from no longer decides what the card opens (374: the card kept opening an old pinned page). */
export function primarySurface<T extends ShelfFields>(surfaces: T[]): T | undefined {
  const { current } = surfaceShelf(surfaces)
  return current.find(s => s.primary) ?? current[0]
}

/** May this caller update the surface? Every caller — a pane, a cwd-resolved
 *  script, a curl with the API key — must resolve to the surface's own
 *  project; a caller with no project is refused (S2). */
export function canUpdateFrom(surfaceProjectId: string | null, callerProjectId: string | null): { ok: true } | { ok: false; error: string } {
  if (!callerProjectId) return { ok: false, error: "update refused: the caller resolves to no project (run it from the surface's project, or pass projectId)" }
  if ((surfaceProjectId ?? null) !== callerProjectId) return { ok: false, error: 'a surface can only be updated from its own project' }
  return { ok: true }
}

/** P-V3/P-V5: how big an opened surface or judge card is. `large` = the centred full view (presentation, demo);
 *  `default` = the size the viewer has always opened at. */
export type OpenSize = 'default' | 'large'

/** A request's `size`: absent → default; anything but the two names is refused (null) so a typo can't silently
 *  open small. */
export function parseOpenSize(raw: unknown): OpenSize | null {
  if (raw === undefined || raw === null || raw === 'default') return 'default'
  return raw === 'large' ? 'large' : null
}
