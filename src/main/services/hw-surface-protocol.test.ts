import { describe, expect, it, vi } from 'vitest'
import { buildSurfaceDocument, surfaceResponseHeaders } from './hw-surface-protocol'
import { cspHeadersFor } from './csp-headers'
import { parseSurfaceUrl, SURFACE_CSP, SURFACE_IFRAME_SANDBOX, surfaceHtmlDocument, surfaceUrl } from '../../shared/surface-html'
import type { Surface, ViewerDef } from '../../shared/surfaces'

/**
 * S1: an HTML surface is served from its own origin (hw-surface://) with its
 * own Content-Security-Policy HEADER, so the policy binds in the packaged app
 * (an srcdoc frame inherits the app's `script-src 'self'` and loses every
 * script) and can't be sidestepped by the agent's markup in dev.
 */

const APP_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; frame-src 'self' blob: data: hw-file: hw-surface:; connect-src 'self' http://127.0.0.1:7020"

const surface = (over: Partial<Surface> = {}): Surface => ({
  id: 's1', viewer: 'document', kind: 'document', title: 'Dash', key: null, version: 2, supersedes: null, supersededBy: null, primary: false, live: true,
  content: { data: { html: '<h1 id="h">v2</h1><script>document.getElementById("h").textContent = "js " + window.SURFACE.n</script>', n: 2 } },
  history: [{ version: 1, at: 't1', content: { data: { html: '<h1>v1</h1>', n: 1 } } }],
  provenance: { paneId: 'p', sessionId: null, tabId: null, agentName: 'A', provider: 'claude', group: null, projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: null, git: null },
  createdAt: 't', updatedAt: 't2', seenAt: null, ...over,
})

describe('surfaceHtmlDocument (shared)', () => {
  it('puts the CSP meta in OUR head as the first bytes; agent markup is never scanned', () => {
    const evil = '<!-- <head> --><html><head><script>fetch("http://127.0.0.1:7020/api/agents")</script></head><body>x</body></html>'
    const doc = surfaceHtmlDocument(evil, { a: 1 })
    expect(doc.startsWith('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true)
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<!-- <head> -->'))
    expect(doc.indexOf('<body>')).toBeLessThan(doc.indexOf(evil))
  })
  it('the policy allows no network at all and the frame is an opaque origin', () => {
    expect(SURFACE_CSP).toContain("default-src 'none'")
    expect(SURFACE_CSP).toContain("connect-src 'none'")
    expect(SURFACE_CSP).toContain("frame-src 'none'")
    expect(SURFACE_CSP).not.toMatch(/img-src[^;]*(http|hw-file)/)
    expect(SURFACE_IFRAME_SANDBOX).toBe('allow-scripts')
    expect(SURFACE_IFRAME_SANDBOX).not.toContain('allow-same-origin')
  })
  it('injects data without letting it close the script, and css without closing the style', () => {
    const doc = surfaceHtmlDocument('x', { s: '</script><script>alert(1)</script>' }, 'b{} </style><script>alert(2)</script>')
    expect(doc).not.toContain('</script><script>alert(1)')
    expect(doc).not.toContain('</style><script>alert(2)')
    expect(doc).toContain('\\u003c/script>')
  })
  it('P-V4: <mark> gets the accent (gold) highlight by default, before the agent css so it can restyle it', () => {
    const doc = surfaceHtmlDocument('<p><mark>caught</mark></p>', null, 'mark{background:red}')
    const ours = doc.indexOf('mark{background:rgb(212 165 116')
    expect(ours).toBeGreaterThan(0)
    expect(ours).toBeLessThan(doc.indexOf('mark{background:red}'))
  })
  it('url round-trips', () => {
    expect(surfaceUrl('a b', 3)).toBe('hw-surface://surface/a%20b/3')
    expect(parseSurfaceUrl('hw-surface://surface/a%20b/3')).toEqual({ id: 'a b', version: 3 })
    expect(parseSurfaceUrl('hw-surface://other/a/1')).toBeNull()
    expect(parseSurfaceUrl('hw-file:///etc/passwd')).toBeNull()
    expect(parseSurfaceUrl('hw-surface://surface/a/0')).toBeNull()
  })
})

describe('buildSurfaceDocument (the protocol handler)', () => {
  const deps = { getSurface: (id: string) => (id === 's1' ? surface() : null), getViewer: () => undefined, readText: vi.fn(async () => '<p>file</p>') }
  it('serves the current version with the data script, and older versions from history', async () => {
    const cur = await buildSurfaceDocument(surfaceUrl('s1', 2), deps)
    expect(cur.status).toBe(200)
    expect(cur.body).toContain('window.SURFACE={"html":')
    expect(cur.body).toContain('<h1 id="h">v2</h1>')
    const old = await buildSurfaceDocument(surfaceUrl('s1', 1), deps)
    expect(old.body).toContain('<h1>v1</h1>')
    expect((await buildSurfaceDocument(surfaceUrl('s1', 9), deps)).status).toBe(404)
    expect((await buildSurfaceDocument(surfaceUrl('nope', 1), deps)).status).toBe(404)
    expect((await buildSurfaceDocument('hw-surface://surface/../x', deps)).status).toBe(400)
  })
  it('serves an html FILE snapshot and a filled html template (values escaped)', async () => {
    const fileDeps = { ...deps, getSurface: () => surface({ content: { file: { source: '/w/a.html', snapshot: '/ud/surfaces/s1/v2/01-a.html', format: 'html' } } }) }
    const d = await buildSurfaceDocument(surfaceUrl('s1', 2), fileDeps)
    expect(d.body).toContain('<p>file</p>')
    expect(fileDeps.readText).toHaveBeenCalledWith('/ud/surfaces/s1/v2/01-a.html')
    const tplViewer: ViewerDef = { id: 'v', title: 'v', kind: 'document', scope: 'project', accepts: ['data'], template: { format: 'html', path: '/p/template.html' } }
    const tplDeps = { getSurface: () => surface({ viewer: 'v', content: { data: { who: '<i>you</i>' } } }), getViewer: () => tplViewer, readText: async () => '<b>Hi {{who}}</b>' }
    expect((await buildSurfaceDocument(surfaceUrl('s1', 2), tplDeps)).body).toContain('<b>Hi &lt;i&gt;you&lt;/i&gt;</b>')
  })
  it('a surface with no html content is a 404, never an empty scriptable page', async () => {
    const r = await buildSurfaceDocument(surfaceUrl('s1', 2), { ...deps, getSurface: () => surface({ content: { data: { depth: 1 } } }) })
    expect(r.status).toBe(404)
  })
  it('response headers carry the binding CSP', () => {
    const h = surfaceResponseHeaders()
    expect(h['Content-Security-Policy']).toBe(SURFACE_CSP)
    expect(h['Content-Type']).toContain('text/html')
    expect(h['X-Content-Type-Options']).toBe('nosniff')
  })
})

describe('packaged mode: the app CSP hook', () => {
  it('leaves a hw-surface:// document with its own strict policy and gives everything else the app policy', () => {
    const own = cspHeadersFor(surfaceUrl('s1', 2), { 'content-security-policy': SURFACE_CSP, 'Content-Type': 'text/html' }, APP_CSP)
    expect(own['Content-Security-Policy']).toBe(SURFACE_CSP)
    expect(Object.keys(own).filter((k) => k.toLowerCase() === 'content-security-policy')).toHaveLength(1)
    expect(String(own['Content-Security-Policy'])).not.toContain("'self'")
    const app = cspHeadersFor('file:///app/dist/renderer/index.html', { 'Content-Type': 'text/html' }, APP_CSP)
    expect(app['Content-Security-Policy']).toEqual([APP_CSP])
    const img = cspHeadersFor('hw-file:///Users/f/a.png', {}, APP_CSP)
    expect(img['Content-Security-Policy']).toEqual([APP_CSP])
  })
  it('a hw-surface:// response that somehow lost its header falls CLOSED, not open', () => {
    expect(cspHeadersFor(surfaceUrl('s1', 1), {}, APP_CSP)['Content-Security-Policy']).toEqual(["default-src 'none'"])
  })
  it('the app policy frames hw-surface: so the iframe can load at all', () => {
    expect(APP_CSP).toMatch(/frame-src[^;]*hw-surface:/)
  })
})
