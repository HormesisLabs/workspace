import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { randomUUID } from 'crypto'
import type { AgentProvenance } from '../../shared/judge'
import { SURFACE_LIMITS, surfaceFormatFor, type Surface, type SurfaceAsset, type SurfaceContent, type SurfaceFile, type ViewerDef } from '../../shared/surfaces'
import { collectAssetRefs } from '../../shared/surface-html'
import { admitArtifact, snapshotArtifact, type ArtifactScope } from './artifact-snapshot'

/**
 * Durable store for agent surfaces: `userData/surfaces.json` (atomic write)
 * plus `userData/surfaces/<id>/v<n>/` snapshots. Same shape and rules as
 * judge-store: nothing is deleted, a new version of the same key
 * supersedes the earlier one (history kept), files are admitted through the
 * shared artifact fence before anything is copied.
 */

type Store = Record<string, Surface>

let pathOverride: string | null = null
let snapshotOverride: string | null = null
let cache: { path: string; store: Store } | null = null

export function __setSurfaceStorePathsForTest(surfaces: string | null, snapshots: string | null): void {
  pathOverride = surfaces
  snapshotOverride = snapshots
  cache = null
}

const storePath = (ud: () => string) => pathOverride ?? join(ud(), 'surfaces.json')
const snapshotRoot = (ud: () => string) => snapshotOverride ?? join(ud(), 'surfaces')

function load(path: string): Store {
  if (cache && cache.path === path) return cache.store
  let store: Store = {}
  if (existsSync(path)) {
    try { store = JSON.parse(readFileSync(path, 'utf8')) as Store } catch {
      try { renameSync(path, `${path}.corrupt-${Date.now()}`) } catch { /* best effort */ }
      store = {}
    }
  }
  cache = { path, store }
  return store
}

function save(path: string, store: Store): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
  renameSync(tmp, path)
  cache = { path, store }
}

function fileOf(given: string, scope: ArtifactScope, dir: string, slot: string): SurfaceFile {
  return { source: given, snapshot: snapshotArtifact(given, scope, SURFACE_LIMITS.fileBytes, dir, slot), format: surfaceFormatFor(given) }
}

const MAX_ASSET_WARNINGS = 20

/** The file a local reference names: relative to the HTML file's folder, absolute, or a file: URL. */
function assetPath(ref: string, baseDir: string | null): string | { error: string } {
  try {
    if (/^file:/i.test(ref)) return fileURLToPath(ref)
    const clean = decodeURIComponent(ref.split(/[?#]/)[0])
    if (isAbsolute(clean)) return clean
    return baseDir ? resolve(baseDir, clean) : { error: 'a relative reference needs an HTML file to resolve against (publish `file`, not `data.html`)' }
  } catch {
    return { error: 'not a valid path' }
  }
}

/** 374: the local images an HTML surface references, snapshotted beside it under `assets/`. Each goes through the
 *  same fence as the surface's own file (project / cwd / repo only, never a credential path, no exec bit, size cap);
 *  a refused or missing one is skipped with a warning, never fatal — the page still shows, minus that image.
 *  Non-image references (links to other pages, scripts) are not snapshotted. */
function snapshotAssets(html: string, baseDir: string | null, scope: ArtifactScope, dir: string): { assets: SurfaceAsset[]; warnings: string[] } {
  const assets: SurfaceAsset[] = []
  const warnings: string[] = []
  const warn = (w: string) => { if (warnings.length < MAX_ASSET_WARNINGS) warnings.push(w) }
  let total = 0
  for (const ref of collectAssetRefs(html)) {
    const path = assetPath(ref, baseDir)
    if (typeof path !== 'string') { warn(`${ref}: ${path.error}`); continue }
    if (surfaceFormatFor(path) !== 'image') continue
    if (assets.length >= SURFACE_LIMITS.assets) { warn(`${ref}: more than ${SURFACE_LIMITS.assets} images`); continue }
    try {
      const { size } = admitArtifact(path, scope, SURFACE_LIMITS.fileBytes)
      if (total + size > SURFACE_LIMITS.assetBytes) { warn(`${ref}: images over ${SURFACE_LIMITS.assetBytes} bytes in total`); continue }
      total += size
      assets.push({ ref, snapshot: snapshotArtifact(path, scope, SURFACE_LIMITS.fileBytes, join(dir, 'assets'), String(assets.length).padStart(3, '0')) })
    } catch (err) {
      warn(`${ref}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { assets, warnings }
}

/** Admit everything first, then copy, so a refused file writes nothing. */
function snapshotContent(input: { data?: unknown; file: string | null; pair: { before: string; after: string } | null }, scope: ArtifactScope, dir: string): SurfaceContent {
  if (input.file) admitArtifact(input.file, scope, SURFACE_LIMITS.fileBytes)
  if (input.pair) { admitArtifact(input.pair.before, scope, SURFACE_LIMITS.fileBytes); admitArtifact(input.pair.after, scope, SURFACE_LIMITS.fileBytes) }
  const content: SurfaceContent = {}
  if (input.data !== undefined) content.data = input.data
  if (input.file) content.file = fileOf(input.file, scope, dir, '01')
  if (input.pair) content.pair = { before: fileOf(input.pair.before, scope, dir, '01-before'), after: fileOf(input.pair.after, scope, dir, '01-after') }
  // The HTML as snapshotted (what was checked), relative references against the folder the agent wrote it in.
  const html = content.file?.format === 'html' ? { text: readFileSync(content.file.snapshot, 'utf8'), base: dirname(input.file!) }
    : typeof (input.data as { html?: unknown } | undefined)?.html === 'string' ? { text: (input.data as { html: string }).html, base: null }
    : null
  if (html) {
    const { assets, warnings } = snapshotAssets(html.text, html.base, scope, dir)
    if (assets.length) content.assets = assets
    if (warnings.length) content.assetWarnings = warnings
  }
  return content
}

export class SurfaceError extends Error {}

export interface PublishParams {
  viewer: ViewerDef
  title: string
  data?: unknown
  file: string | null
  pair: { before: string; after: string } | null
  live: boolean
  primary: boolean
  key: string | null
  supersedes: string | null
  provenance: AgentProvenance
  scope: ArtifactScope
  now: string
}

const sameAgent = (a: Surface, prov: AgentProvenance) => (a.provenance.paneId ?? null) === (prov.paneId ?? null) && (a.provenance.projectId ?? null) === (prov.projectId ?? null)

/** Publish a surface. Same `key` from the same agent (or an explicit
 *  `supersedes`) makes it v(n+1) and voids the earlier one, which stays for
 *  history. `primary` unpins the agent's other surfaces. */
export function publishSurface(ud: () => string, p: PublishParams): { surface: Surface; superseded: Surface[] } {
  const path = storePath(ud)
  const store = load(path)
  const explicit = p.supersedes ? store[p.supersedes] : undefined
  if (p.supersedes && !explicit) throw new SurfaceError(`supersedes: no surface ${p.supersedes}`)
  if (explicit && !sameAgent(explicit, p.provenance)) throw new SurfaceError(`supersedes: surface ${p.supersedes} belongs to another agent or project`)
  const id = randomUUID()
  const content = snapshotContent({ data: p.data, file: p.file, pair: p.pair }, p.scope, join(snapshotRoot(ud), id, 'v1'))
  const key = p.key ?? explicit?.key ?? null
  const lineage = new Map<string, Surface>()
  if (explicit) lineage.set(explicit.id, explicit)
  if (key) for (const s of Object.values(store)) if (s.key === key && sameAgent(s, p.provenance)) lineage.set(s.id, s)
  // 374: without a key, the same agent republishing the same page (same title, or the same source file) is a new
  // version of it — not one more "current" surface for every round of a batch page.
  if (!key && !explicit) {
    for (const s of Object.values(store)) {
      if (s.key || s.supersededBy || s.viewer === 'judge' || !sameAgent(s, p.provenance)) continue
      if (s.title === p.title || (p.file && s.content.file?.source === p.file)) lineage.set(s.id, s)
    }
  }
  const earlier = [...lineage.values()].filter(s => !s.supersededBy)
  const version = lineage.size ? Math.max(...[...lineage.values()].map(s => s.version)) + 1 : 1
  const supersedes = earlier.sort((a, b) => b.version - a.version)[0]?.id ?? null
  const surface: Surface = {
    id, viewer: p.viewer.id, kind: p.viewer.kind, title: p.title, key, version, supersedes, supersededBy: null,
    primary: p.primary || (earlier.some(s => s.primary)), live: p.live, content, history: [],
    provenance: p.provenance, createdAt: p.now, updatedAt: p.now, seenAt: null,
  }
  const superseded: Surface[] = []
  for (const old of earlier) { old.supersededBy = id; old.primary = false; superseded.push(old) }
  if (surface.primary) for (const s of Object.values(store)) if (s.id !== id && sameAgent(s, p.provenance)) s.primary = false
  store[id] = surface
  save(path, store)
  return { surface, superseded }
}

/** Replace a surface's content in place (live views); the previous content
 *  goes to `history`, bounded. Files are re-snapshotted under v<n>. */
export function updateSurface(ud: () => string, id: string, input: { data?: unknown; file: string | null; pair: { before: string; after: string } | null; title?: string | null }, scope: ArtifactScope, now: string): Surface {
  const path = storePath(ud)
  const store = load(path)
  const s = store[id]
  if (!s) throw new SurfaceError(`no surface ${id}`)
  if (s.supersededBy) throw new SurfaceError(`surface ${id} was superseded by ${s.supersededBy}; update the newer one`)
  const next = s.version + 1
  const fresh = snapshotContent(input, scope, join(snapshotRoot(ud), id, `v${next}`))
  // `update` may send only data for a file+data surface: keep what it didn't send. Assets belong to the HTML they
  // were taken from: a new file or new data.html brings its own (or none), never the previous version's.
  const content: SurfaceContent = { ...s.content, ...fresh }
  if (fresh.file || typeof (fresh.data as { html?: unknown } | undefined)?.html === 'string') {
    if (!fresh.assets) delete content.assets
    if (!fresh.assetWarnings) delete content.assetWarnings
  }
  s.history = [...s.history, { version: s.version, at: s.updatedAt, content: s.content }].slice(-SURFACE_LIMITS.history)
  s.content = content
  s.version = next
  s.updatedAt = now
  s.seenAt = null
  if (input.title) s.title = input.title
  save(path, store)
  return s
}

export function getSurface(ud: () => string, id: string): Surface | null {
  return load(storePath(ud))[id] ?? null
}

export interface ListSurfacesFilter {
  paneId?: string
  projectId?: string | null
  runId?: string
  viewer?: string
  key?: string
  /** Include superseded versions (history). Default false. */
  all?: boolean
}

/** Newest first. */
export function listSurfaces(ud: () => string, f: ListSurfacesFilter = {}): Surface[] {
  return Object.values(load(storePath(ud)))
    .filter(s => f.all || !s.supersededBy)
    .filter(s => !f.paneId || s.provenance.paneId === f.paneId)
    .filter(s => f.projectId === undefined || (s.provenance.projectId ?? null) === (f.projectId ?? null))
    .filter(s => !f.runId || s.provenance.runId === f.runId)
    .filter(s => !f.viewer || s.viewer === f.viewer)
    .filter(s => !f.key || s.key === f.key)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function markSurfaceSeen(ud: () => string, id: string, now: string): Surface | null {
  const path = storePath(ud)
  const store = load(path)
  const s = store[id]
  if (!s) return null
  if (s.seenAt) return s
  s.seenAt = now
  save(path, store)
  return s
}

/** Pin as the agent's primary (unpins the rest); `primary: false` unpins. */
export function setSurfacePrimary(ud: () => string, id: string, primary: boolean): Surface | null {
  const path = storePath(ud)
  const store = load(path)
  const s = store[id]
  if (!s) return null
  if (primary) for (const o of Object.values(store)) if (o.id !== id && sameAgent(o, s.provenance)) o.primary = false
  s.primary = primary
  save(path, store)
  return s
}

/** Record a judge card as a surface so the card's surfaces list shows it.
 *  Idempotent by card id. */
export function upsertJudgeSurface(ud: () => string, card: { id: string; title: string; question: string; provenance: AgentProvenance; createdAt: string; state: string; supersededBy: string | null }, now: string): Surface {
  const path = storePath(ud)
  const store = load(path)
  const id = `judge-${card.id}`
  const existing = store[id]
  const supersededBy = card.supersededBy ? `judge-${card.supersededBy}` : null
  const data = existing?.content.data as { cardId?: string; title?: string; state?: string } | undefined
  // Delivery retries do not change the surface projection. Keep its content
  // identity and timestamp so the service can also skip the renderer broadcast.
  if (existing && data?.cardId === card.id && data.title === card.title && data.state === card.state &&
      existing.supersededBy === supersededBy && (card.state === 'pending' || existing.seenAt !== null)) return existing
  const s: Surface = existing ?? {
    id, viewer: 'judge', kind: 'interactive', title: card.question, key: null, version: 1, supersedes: null, supersededBy: null,
    primary: false, live: false, content: { data: { cardId: card.id, title: card.title } }, history: [], provenance: card.provenance,
    createdAt: card.createdAt, updatedAt: now, seenAt: null, judgeCardId: card.id,
  }
  s.supersededBy = supersededBy
  s.content = { data: { cardId: card.id, title: card.title, state: card.state } }
  s.updatedAt = now
  if (card.state !== 'pending') s.seenAt = s.seenAt ?? now
  store[id] = s
  save(path, store)
  return s
}
