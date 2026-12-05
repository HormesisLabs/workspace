import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { __setSurfaceStorePathsForTest, getSurface, publishSurface, updateSurface } from './surface-store'
import type { ArtifactScope } from './artifact-snapshot'
import { buildSurfaceDocument, surfaceAssetHeaders } from './hw-surface-protocol'
import { BUILTIN_VIEWERS, type ViewerDef } from '../../shared/surfaces'
import { collectAssetRefs, parseSurfaceUrl, rewriteAssetRefs, SURFACE_ASSET_CSP, SURFACE_CSP, surfaceAssetUrl, surfaceHtmlDocument, surfaceUrl } from '../../shared/surface-html'
import type { AgentProvenance } from '../../shared/judge'

/**
 * Lane 374 (founder, 8 Oct): "every BEFORE/AFTER image shows a broken-image icon plus its alt text". An HTML
 * surface's page referenced its screenshots by relative path; only the .html was snapshotted, the document's CSP
 * allowed `img-src data:` only, and a relative `shots/a.png` resolved to hw-surface://surface/<id>/shots/a.png, which
 * the protocol read as the document again. Now the referenced local images are snapshotted with the version (same
 * fence as the file) and served from hw-surface://surface/<id>/<v>/asset/<n>.
 */

const prov = (over: Partial<AgentProvenance> = {}): AgentProvenance => ({
  paneId: 'pane-pm', sessionId: 's1', tabId: 't-pm', agentName: 'PM Roboshop Claude', provider: 'claude', group: null, projectId: 'roboshop', projectName: 'Roboshop',
  runId: null, nodeId: null, cwd: '/w', git: null, ...over,
})
const V = (id: string): ViewerDef => BUILTIN_VIEWERS.find(v => v.id === id)!
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

describe('374: an HTML surface keeps its local images', () => {
  let dir: string, repo: string, userData: string, scope: ArtifactScope
  const ud = () => userData
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-374-'))
    repo = join(dir, 'repo'); userData = join(dir, 'ud')
    mkdirSync(join(repo, 'batch', 'shots'), { recursive: true }); mkdirSync(join(repo, 'other'), { recursive: true }); mkdirSync(userData)
    mkdirSync(join(dir, 'home', '.ssh'), { recursive: true })
    writeFileSync(join(repo, 'batch', 'shots', 'before 390.png'), PNG)
    writeFileSync(join(repo, 'batch', 'shots', 'after-390.png'), PNG)
    writeFileSync(join(repo, 'other', 'abs.png'), PNG)
    writeFileSync(join(dir, 'outside.png'), PNG)
    writeFileSync(join(dir, 'home', '.ssh', 'key.png'), PNG)
    __setSurfaceStorePathsForTest(join(userData, 'surfaces.json'), join(userData, 'surfaces'))
    scope = { roots: [repo], home: join(dir, 'home'), userData }
  })
  afterEach(() => { __setSurfaceStorePathsForTest(null, null); rmSync(dir, { recursive: true, force: true }) })

  const page = () => [
    '<p>Click an image to open it at full size.</p>',
    '<a href="shots/before%20390.png"><img src="shots/before%20390.png" alt="BEFORE · 390px"></a>',
    "<a href='./shots/after-390.png'><img src=./shots/after-390.png alt=\"AFTER · 390px\"></a>",
    `<img src="${join(repo, 'other', 'abs.png')}" alt="abs">`,
    `<img src="${pathToFileURL(join(repo, 'other', 'abs.png')).href}" alt="file-url">`,
    `<img src="${join(dir, 'outside.png')}" alt="outside">`,
    `<img src="${join(dir, 'home', '.ssh', 'key.png')}" alt="cred">`,
    '<img src="shots/missing.png" alt="missing">',
    '<a href="../docs/brief.md">brief</a> <a href="https://example.com/x.png">web</a> <img src="data:image/png;base64,AA==">',
  ].join('\n')

  const publishPage = (html = page(), title = 'Batch: before / after (all screens + emails)') => {
    writeFileSync(join(repo, 'batch', 'index.html'), html)
    return publishSurface(ud, { viewer: V('document'), title, file: join(repo, 'batch', 'index.html'), pair: null, live: false, primary: false, key: null, supersedes: null, provenance: prov(), scope, now: '2026-10-08T06:00:00.000Z' }).surface
  }
  const deps = () => ({ getSurface: (id: string) => getSurface(ud, id), getViewer: () => undefined, readText: async (p: string) => readFileSync(p, 'utf8'), readBytes: async (p: string) => readFileSync(p) })

  it('snapshots every local image the page references (relative, absolute, file: URL) inside the fence, and only those', () => {
    const s = publishPage()
    const refs = (s.content.assets ?? []).map(a => a.ref)
    expect(refs).toEqual(['shots/before%20390.png', './shots/after-390.png', join(repo, 'other', 'abs.png'), pathToFileURL(join(repo, 'other', 'abs.png')).href])
    for (const a of s.content.assets!) {
      expect(a.snapshot.startsWith(join(userData, 'surfaces', s.id, 'v1', 'assets'))).toBe(true)
      expect(readFileSync(a.snapshot)).toEqual(PNG)
    }
    // Outside the project, a credential path and a missing file: skipped with a reason, never copied, never fatal.
    const w = s.content.assetWarnings!.join('\n')
    expect(w).toContain('outside.png')
    expect(w).toContain('key.png')
    expect(w).toContain('missing.png')
    expect(s.content.assets!.some(a => a.ref.includes('outside') || a.ref.includes('key.png'))).toBe(false)
  })

  it('the served document points the page\'s image and link references at the snapshots; the rest of the markup is untouched', async () => {
    const s = publishPage()
    const doc = await buildSurfaceDocument(surfaceUrl(s.id, 1), deps())
    expect(doc.status).toBe(200)
    const body = doc.body as string
    expect(body).toContain(`<a href="${surfaceAssetUrl(s.id, 1, 0)}"><img src="${surfaceAssetUrl(s.id, 1, 0)}" alt="BEFORE · 390px"></a>`)
    expect(body).toContain(`<a href="${surfaceAssetUrl(s.id, 1, 1)}"><img src="${surfaceAssetUrl(s.id, 1, 1)}" alt="AFTER · 390px"></a>`)
    expect(body).toContain('<img src="shots/missing.png" alt="missing">')
    expect(body).toContain('<a href="../docs/brief.md">brief</a> <a href="https://example.com/x.png">web</a> <img src="data:image/png;base64,AA==">')
    expect(body).toContain(`<img src="${join(dir, 'outside.png')}" alt="outside">`)
  })

  it('serves each asset as an image from the snapshot, inert if opened as a page; nothing else under the surface path', async () => {
    const s = publishPage()
    const a = await buildSurfaceDocument(surfaceAssetUrl(s.id, 1, 0), deps())
    expect(a.status).toBe(200)
    expect(a.asset?.contentType).toBe('image/png')
    expect(Buffer.from(a.body as Uint8Array)).toEqual(PNG)
    const h = surfaceAssetHeaders('image/png')
    expect(h['Content-Security-Policy']).toBe(SURFACE_ASSET_CSP)
    expect(SURFACE_ASSET_CSP).toContain('sandbox')
    expect(SURFACE_ASSET_CSP).not.toContain('script-src')
    expect(h['X-Content-Type-Options']).toBe('nosniff')
    expect((await buildSurfaceDocument(surfaceAssetUrl(s.id, 1, 99), deps())).status).toBe(404)
    // The old failure mode: a relative path under the surface served the DOCUMENT again. Now refused.
    expect(parseSurfaceUrl(`${surfaceUrl(s.id, 1)}/shots/before.png`)).toBeNull()
    expect(parseSurfaceUrl(`${surfaceUrl(s.id, 1)}/asset/0/x`)).toBeNull()
    expect(parseSurfaceUrl(`${surfaceUrl(s.id, 1)}/asset/-1`)).toBeNull()
    expect(parseSurfaceUrl(surfaceAssetUrl('a b', 3, 7))).toEqual({ id: 'a b', version: 3, asset: 7 })
  })

  it('the document policy lets the frame load those images (and still nothing from the network or other files)', () => {
    expect(SURFACE_CSP).toMatch(/img-src data: hw-surface:;/)
    expect(SURFACE_CSP).not.toMatch(/img-src[^;]*(http|hw-file|file:)/)
  })

  it('"click an image to open it at full size": a link to an asset opens it in an overlay inside the frame', () => {
    document.body.innerHTML = `<a id="l" href="${surfaceAssetUrl('s', 1, 0)}">BEFORE</a><a id="ext" href="https://x">x</a>`
    // Our own head script (a constant of surface-html.ts, no agent bytes), run the way the frame runs it.
    const script = surfaceHtmlDocument('', null).match(/<script>([\s\S]*?)<\/script>/)![1]
    new Function(script)()
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    document.getElementById('l')!.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    const img = document.querySelector('#hw-lightbox img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(surfaceAssetUrl('s', 1, 0))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.getElementById('hw-lightbox')).toBeNull()
    const ext = new MouseEvent('click', { bubbles: true, cancelable: true })
    document.getElementById('ext')!.dispatchEvent(ext)
    expect(ext.defaultPrevented).toBe(false)
  })

  it('a data.html surface may reference absolute paths in the fence; relative ones are reported, not guessed', () => {
    const s = publishSurface(ud, { viewer: V('document'), title: 'inline', data: { html: `<img src="${join(repo, 'other', 'abs.png')}"><img src="shots/a.png">` }, file: null, pair: null, live: false, primary: false, key: null, supersedes: null, provenance: prov(), scope, now: '2026-10-08T06:00:00.000Z' }).surface
    expect(s.content.assets?.map(a => a.ref)).toEqual([join(repo, 'other', 'abs.png')])
    expect(s.content.assetWarnings?.join()).toMatch(/shots\/a\.png: a relative reference needs an HTML file/)
  })

  it('a new version brings its own images; the earlier version keeps serving its own', async () => {
    const s = publishPage()
    writeFileSync(join(repo, 'batch', 'v2.html'), '<p>no images</p>')
    const u = updateSurface(ud, s.id, { file: join(repo, 'batch', 'v2.html'), pair: null }, scope, '2026-10-08T07:00:00.000Z')
    expect(u.content.assets).toBeUndefined()
    expect(u.content.assetWarnings).toBeUndefined()
    expect(u.history[0].content.assets?.length).toBe(4)
    expect((await buildSurfaceDocument(surfaceAssetUrl(s.id, 1, 0), deps())).status).toBe(200)
    expect((await buildSurfaceDocument(surfaceAssetUrl(s.id, 2, 0), deps())).status).toBe(404)
    expect(existsSync(join(userData, 'surfaces', s.id, 'v1', 'assets'))).toBe(true)
  })
})

describe('374: asset reference helpers', () => {
  it('collects local refs only, decoded once, in order', () => {
    expect(collectAssetRefs('<img src="a.png"><img src="a.png"><a href="b&amp;c.png">x</a><img data-src="no.png"><img srcset="no2.png 2x"><a href="#top"></a><a href="//cdn/x.png"></a><a href="mailto:x"></a>')).toEqual(['a.png', 'b&c.png'])
  })
  it('rewrites only the references it is given a URL for', () => {
    expect(rewriteAssetRefs('<img src="a.png" alt="a.png"><img src=\'b.png\'>', r => (r === 'a.png' ? 'hw-surface://surface/s/1/asset/0' : null))).toBe('<img src="hw-surface://surface/s/1/asset/0" alt="a.png"><img src=\'b.png\'>')
  })
})
