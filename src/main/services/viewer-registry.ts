import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { BUILTIN_VIEWERS, normalizeRegister, type ViewerDef } from '../../shared/surfaces'

/**
 * Viewer registry: built-ins plus plugin viewers on disk.
 *
 *   project:  <projectPath>/.hormesis/viewers/<id>/viewer.json + template.(html|md) [+ style.css]
 *   global:   <userData>/viewers/<id>/…
 *
 * A viewer is a template with `{{field}}` placeholders (fillTemplate) that
 * the renderer fills with the surface's `data`; html templates run in a
 * sandboxed iframe with no network. Registration writes those files; the
 * catalog is read from disk each time (cheap, and an agent can also edit the
 * folder by hand).
 */

export interface ViewerManifest {
  id: string
  title: string
  kind: ViewerDef['kind']
  format: 'html' | 'md'
  description?: string | null
  schema?: unknown
  createdAt: string
  updatedAt: string
}

function readViewerDir(dir: string, id: string, scope: 'global' | 'project', projectId: string | null): ViewerDef | null {
  const manifestPath = join(dir, 'viewer.json')
  if (!existsSync(manifestPath)) return null
  let m: ViewerManifest
  try { m = JSON.parse(readFileSync(manifestPath, 'utf8')) as ViewerManifest } catch { return null }
  const format = m.format === 'md' ? 'md' : 'html'
  const templatePath = join(dir, `template.${format}`)
  if (!existsSync(templatePath)) return null
  const cssPath = join(dir, 'style.css')
  return {
    id, title: m.title || id, kind: m.kind ?? 'document', scope, projectId,
    description: m.description ?? undefined, accepts: ['data', 'file'],
    template: { format, path: templatePath, ...(existsSync(cssPath) ? { cssPath } : {}) },
    schema: m.schema,
  }
}

function scanRoot(root: string, scope: 'global' | 'project', projectId: string | null): ViewerDef[] {
  if (!existsSync(root)) return []
  const out: ViewerDef[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const v = readViewerDir(join(root, entry.name), entry.name, scope, projectId)
    if (v) out.push(v)
  }
  return out
}

export function globalViewersRoot(userData: string): string {
  return join(userData, 'viewers')
}
export function projectViewersRoot(projectPath: string): string {
  return join(projectPath, '.hormesis', 'viewers')
}

/** Built-ins, then global, then the project's — a project viewer with the
 *  same id as a global one wins (nearest scope). Built-in ids can't be
 *  shadowed (normalizeRegister refuses them). */
export function listViewers(userData: string, project: { id: string; path: string | null } | null): ViewerDef[] {
  const byId = new Map<string, ViewerDef>()
  for (const v of BUILTIN_VIEWERS) byId.set(v.id, v)
  for (const v of scanRoot(globalViewersRoot(userData), 'global', null)) if (!BUILTIN_VIEWERS.some(b => b.id === v.id)) byId.set(v.id, v)
  if (project?.path) for (const v of scanRoot(projectViewersRoot(project.path), 'project', project.id)) if (!BUILTIN_VIEWERS.some(b => b.id === v.id)) byId.set(v.id, v)
  return [...byId.values()]
}

export function getViewer(userData: string, project: { id: string; path: string | null } | null, id: string): ViewerDef | undefined {
  return listViewers(userData, project).find(v => v.id === id)
}

export type RegisterResult = { ok: true; viewer: ViewerDef; created: boolean } | { ok: false; error: string }

/** Write (or overwrite) a plugin viewer's folder. */
export function registerViewer(userData: string, project: { id: string; path: string | null } | null, raw: unknown, now: string): RegisterResult {
  const v = normalizeRegister(raw)
  if (!v.ok) return v
  const { id, title, kind, format, template, css, description, schema, scope } = v.value
  let root: string, projectId: string | null
  if (scope === 'project') {
    if (!project?.path) return { ok: false, error: 'a project viewer needs a project with a folder; pass scope: "global" for a machine-wide one' }
    root = projectViewersRoot(project.path); projectId = project.id
  } else {
    root = globalViewersRoot(userData); projectId = null
  }
  const dir = join(root, id)
  const manifestPath = join(dir, 'viewer.json')
  const existed = existsSync(manifestPath)
  let createdAt = now
  if (existed) { try { createdAt = (JSON.parse(readFileSync(manifestPath, 'utf8')) as ViewerManifest).createdAt ?? now } catch { /* keep now */ } }
  mkdirSync(dir, { recursive: true })
  const manifest: ViewerManifest = { id, title, kind, format, description, schema, createdAt, updatedAt: now }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  writeFileSync(join(dir, `template.${format}`), template, 'utf8')
  if (css) writeFileSync(join(dir, 'style.css'), css, 'utf8')
  const viewer = readViewerDir(dir, id, scope, projectId)!
  return { ok: true, viewer, created: !existed }
}
