import { protocol } from 'electron'
import { readFile } from 'fs/promises'
import { extname } from 'path'
import { fillTemplate, type Surface, type SurfaceContent, type ViewerDef } from '../../shared/surfaces'
import { parseSurfaceUrl, rewriteAssetRefs, SURFACE_ASSET_CSP, SURFACE_CSP, surfaceAssetUrl, surfaceHtmlDocument } from '../../shared/surface-html'
import { getLogger } from './logger'
import { get as getSurfaceById, viewersFor } from './surface-service'

/**
 * `hw-surface://surface/<id>/<version>` — an HTML surface as its own document,
 * from its own origin, with its own Content-Security-Policy HEADER.
 *
 * Why a protocol and not `srcdoc`: an `about:srcdoc` frame inherits the
 * embedding page's CSP. In the packaged app that is `script-src 'self'`, so
 * every surface script was blocked in releases (and a meta CSP cannot loosen
 * an inherited one); in dev there was no parent CSP at all. A document served
 * here carries `SURFACE_CSP` as a response header — the binding policy for
 * this origin, exempt from the app's onHeadersReceived append (csp-headers.ts)
 * — so scripts run in the sandboxed frame and nothing can reach the network,
 * in dev and packaged alike. Only snapshots under userData are read here.
 *
 * 374: `hw-surface://surface/<id>/<version>/asset/<n>` serves the n-th local
 * image the version's HTML referenced, from its publish-time snapshot (the
 * store fenced it: project / cwd / repo, never credential paths). The
 * document's matching `src`/`href` values point there; nothing else in the
 * agent's markup is changed.
 */

const logger = getLogger('hw-surface-protocol')
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export interface SurfaceDocDeps {
  getSurface: (id: string) => Surface | null
  getViewer: (surface: Surface) => ViewerDef | undefined
  readText: (path: string) => Promise<string>
  /** Asset bytes (374). */
  readBytes?: (path: string) => Promise<Uint8Array>
}

export type SurfaceDoc = { status: 200; body: string; asset?: undefined } | { status: 200; body: Uint8Array; asset: { contentType: string } } | { status: 404 | 400 | 500; body: string; asset?: undefined }

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }

/** The version's HTML with each snapshotted reference pointed at its asset URL. */
function withAssets(html: string, id: string, version: number, content: SurfaceContent): string {
  const assets = content.assets ?? []
  if (!assets.length) return html
  const index = new Map(assets.map((a, i) => [a.ref, i]))
  return rewriteAssetRefs(html, (ref) => { const i = index.get(ref); return i === undefined ? null : surfaceAssetUrl(id, version, i) })
}

/** The document for a surface version, or why not. Pure over its deps. */
export async function buildSurfaceDocument(url: string, deps: SurfaceDocDeps): Promise<SurfaceDoc> {
  const ref = parseSurfaceUrl(url)
  if (!ref) return { status: 400, body: 'bad surface url' }
  const s = deps.getSurface(ref.id)
  if (!s) return { status: 404, body: `no surface ${ref.id}` }
  const content = ref.version === s.version ? s.content : s.history.find((h) => h.version === ref.version)?.content
  if (!content) return { status: 404, body: `no version ${ref.version} of surface ${ref.id}` }
  if (ref.asset !== undefined) {
    const a = content.assets?.[ref.asset]
    const type = a ? IMAGE_TYPES[extname(a.snapshot).toLowerCase()] : undefined
    if (!a || !type || !deps.readBytes) return { status: 404, body: `no asset ${ref.asset} in version ${ref.version} of surface ${ref.id}` }
    try { return { status: 200, body: await deps.readBytes(a.snapshot), asset: { contentType: type } } } catch (err) { return { status: 404, body: err instanceof Error ? err.message : String(err) } }
  }
  const viewer = deps.getViewer(s)
  try {
    if (viewer?.template?.format === 'html') {
      const template = await deps.readText(viewer.template.path)
      const css = viewer.template.cssPath ? await deps.readText(viewer.template.cssPath).catch(() => '') : ''
      return { status: 200, body: surfaceHtmlDocument(fillTemplate(template, content.data, escapeHtml), content.data, css) }
    }
    if (content.file?.format === 'html') return { status: 200, body: surfaceHtmlDocument(withAssets(await deps.readText(content.file.snapshot), s.id, ref.version, content), content.data) }
    const d = content.data as { html?: unknown } | undefined
    if (d && typeof d.html === 'string') return { status: 200, body: surfaceHtmlDocument(withAssets(d.html, s.id, ref.version, content), content.data) }
    return { status: 404, body: 'this surface has no HTML content' }
  } catch (err) {
    return { status: 500, body: err instanceof Error ? err.message : String(err) }
  }
}

/** Response headers: the CSP that binds, no sniffing, no caching across versions. */
export function surfaceResponseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': SURFACE_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  }
}

/** An asset's headers: its image type, inert if opened as a document, never sniffed into something else. */
export function surfaceAssetHeaders(contentType: string): Record<string, string> {
  return { 'Content-Type': contentType, 'Content-Security-Policy': SURFACE_ASSET_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
}

export function registerHwSurfaceProtocol(deps: SurfaceDocDeps = liveDeps()): void {
  protocol.handle('hw-surface', async (request) => {
    const doc = await buildSurfaceDocument(request.url, deps)
    if (doc.status !== 200) logger.warn(`reject ${request.url} → ${doc.status} ${doc.body}`)
    const headers = doc.asset ? surfaceAssetHeaders(doc.asset.contentType) : doc.status === 200 ? surfaceResponseHeaders() : { 'Content-Type': 'text/plain', 'Content-Security-Policy': SURFACE_CSP }
    return new Response(doc.body as BodyInit, { status: doc.status, headers })
  })
}

function liveDeps(): SurfaceDocDeps {
  return {
    getSurface: (id) => getSurfaceById(id),
    getViewer: (s) => viewersFor(s.provenance.projectId ?? null).find((v) => v.id === s.viewer),
    readText: (p) => readFile(p, 'utf8'),
    readBytes: (p) => readFile(p),
  }
}
