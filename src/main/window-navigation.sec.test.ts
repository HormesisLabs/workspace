import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'
import { describe, expect, it, vi } from 'vitest'

/**
 * SEC-H3 (359, Codex Astra's review): the privileged main window (it carries the preload bridge) had no same-window
 * navigation boundary. Its main frame may only show the app's own document: the bundled index.html, or the dev
 * server in a dev run. The CSP exception follows the same dev-server branch, not the environment variable alone.
 *
 * Every legitimate main-window navigation, checked before denying (see the delivery note): the first load
 * (loadFile / the dev server's loadURL), reloads (index.ts render-process-gone recovery, ErrorBoundary's
 * location.reload, Vite's full reload in dev), hash and query changes of the same document, and links, which all
 * open with target="_blank" (the popup handler, unchanged). hw-file:/hw-surface: load only in subframes.
 */

type Safety = {
  devRendererUrl?: (env: NodeJS.ProcessEnv, dev: boolean) => string | null
  mainFrameMayLoad?: (url: string, own: { indexFile: string; devUrl: string | null }) => boolean
  guardMainFrame?: (wc: EventEmitter, own: { indexFile: string; devUrl: string | null }, deps: { openExternal: (url: string) => void; log: (msg: string) => void }) => void
}
const safety = async (): Promise<Safety> => { const name = './window-safety'; return import(/* @vite-ignore */ name).catch(() => ({})) }
const INDEX = readFileSync(resolve('src/main/index.ts'), 'utf8')

const indexFile = resolve('/Applications/Hormesis Workspace.app/Contents/Resources/app.asar/out/renderer/index.html')
const own = pathToFileURL(indexFile).href
const packaged = { indexFile, devUrl: null }
const dev = { indexFile, devUrl: 'http://localhost:5173/' }

describe('SEC-H3 · the main window never leaves the app document', () => {
  it('only the bundled document (any hash or query), or the dev server in a dev run, may fill the main frame', async () => {
    const { mainFrameMayLoad } = await safety()
    expect(typeof mainFrameMayLoad, 'mainFrameMayLoad decides').toBe('function')
    for (const url of [own, `${own}#/home`, `${own}?boot=1#x`]) expect(mainFrameMayLoad!(url, packaged), url).toBe(true)
    const outside = [
      'https://evil.example/', 'http://127.0.0.1:7020/api/projects', 'http://localhost:5173/', 'file:///etc/passwd',
      pathToFileURL(join(indexFile, '../other.html')).href, pathToFileURL(join(indexFile, '../index.html.evil')).href,
      'hw-file:///Users/x/report.html', 'hw-surface://s/index.html', 'data:text/html,<script>1</script>',
      'javascript:alert(1)', 'about:blank', 'mailto:a@b.c', 'not a url', '',
    ]
    for (const url of outside) expect(mainFrameMayLoad!(url, packaged), url).toBe(false)
    for (const url of ['http://localhost:5173/', 'http://localhost:5173/#/x', 'http://localhost:5173/src/main.tsx', own]) expect(mainFrameMayLoad!(url, dev), url).toBe(true)
    for (const url of ['http://localhost:5174/', 'https://localhost:5173/', 'https://evil.example/']) expect(mainFrameMayLoad!(url, dev), url).toBe(false)
  })

  it('the dev server counts only on the real dev branch: a packaged app ignores ELECTRON_RENDERER_URL', async () => {
    const { devRendererUrl } = await safety()
    expect(typeof devRendererUrl).toBe('function')
    expect(devRendererUrl!({ ELECTRON_RENDERER_URL: 'https://evil.example/' }, false)).toBeNull()
    expect(devRendererUrl!({ ELECTRON_RENDERER_URL: 'http://localhost:5173/' }, true)).toBe('http://localhost:5173/')
    expect(devRendererUrl!({}, true)).toBeNull()
  })

  it('a navigation away is stopped (a web or mail link opens in the browser); a redirect away is stopped; own document and subframes pass', async () => {
    const { guardMainFrame } = await safety()
    expect(typeof guardMainFrame).toBe('function')
    const wc = new EventEmitter()
    const openExternal = vi.fn()
    const log = vi.fn()
    guardMainFrame!(wc, packaged, { openExternal, log })
    const fire = (name: string, url: string, isMainFrame = true) => {
      const e = { url, isMainFrame, isSameDocument: false, preventDefault: vi.fn() }
      wc.emit(name, e, url, false, isMainFrame)
      return e.preventDefault.mock.calls.length > 0
    }
    expect(fire('will-navigate', 'https://evil.example/x')).toBe(true)
    expect(openExternal).toHaveBeenLastCalledWith('https://evil.example/x')
    expect(fire('will-navigate', 'file:///etc/passwd')).toBe(true)
    expect(fire('will-navigate', 'javascript:alert(1)')).toBe(true)
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(fire('will-navigate', `${own}#/settings`)).toBe(false)
    expect(fire('will-redirect', 'https://evil.example/r')).toBe(true)
    expect(fire('will-redirect', 'https://evil.example/r', false), 'a subframe redirect is the frame\'s own business').toBe(false)
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.flat().join(' ')).not.toContain('/x')
  })

  it('index.ts installs the guard on the main window and ties the dev URL and the CSP exception to the dev branch', () => {
    expect(INDEX).toMatch(/guardMainFrame\(mainWindow\.webContents,/)
    expect(INDEX).not.toContain('if (!process.env.ELECTRON_RENDERER_URL)')
    expect(INDEX).not.toContain('mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)')
    expect(INDEX.match(/devRendererUrl\(process\.env, is\.dev\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })
})

describe('SEC-H3 r2 (Astra) · in a dev run, only the configured http(s) dev server, by scheme AND origin', () => {
  it('a document of another scheme that shares the dev origin (blob:) never fills the main frame; Vite reloads still do', async () => {
    const { mainFrameMayLoad, guardMainFrame } = await safety()
    for (const url of ['blob:http://localhost:5173/6f1c-uuid', 'data:text/html,<p>x</p>', 'file:///tmp/evil.html', 'javascript:alert(1)']) {
      expect(mainFrameMayLoad!(url, dev), url).toBe(false)
    }
    for (const url of ['http://localhost:5173/', 'http://localhost:5173/?t=1733390000', 'http://localhost:5173/#/home']) expect(mainFrameMayLoad!(url, dev), url).toBe(true)
    const wc = new EventEmitter()
    const openExternal = vi.fn()
    guardMainFrame!(wc, dev, { openExternal, log: vi.fn() })
    const fire = (name: string, url: string) => {
      const e = { url, isMainFrame: true, isSameDocument: false, preventDefault: vi.fn() }
      wc.emit(name, e, url, false, true)
      return e.preventDefault.mock.calls.length > 0
    }
    expect(fire('will-navigate', 'blob:http://localhost:5173/6f1c-uuid')).toBe(true)
    expect(fire('will-redirect', 'blob:http://localhost:5173/6f1c-uuid')).toBe(true)
    expect(fire('will-navigate', 'http://localhost:5173/')).toBe(false)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('a configured dev URL that is not http(s) is refused: the app loads its packaged file and keeps its CSP', async () => {
    const { devRendererUrl, mainFrameMayLoad } = await safety()
    for (const url of ['file:///tmp/evil.html', 'data:text/html,<p>x</p>', 'javascript:alert(1)', 'blob:http://localhost:5173/x', 'hw-file:///x.html', 'ftp://localhost/', 'not a url', 'http://user:pw@localhost:5173/']) {
      expect(devRendererUrl!({ ELECTRON_RENDERER_URL: url }, true), url).toBeNull()
    }
    for (const url of ['http://localhost:5173/', 'https://127.0.0.1:5173']) expect(devRendererUrl!({ ELECTRON_RENDERER_URL: url }, true), url).toBe(url)
    // Defence in depth: even if a non-http(s) dev URL reached the predicate, it would allow nothing of its own.
    expect(mainFrameMayLoad!('file:///tmp/evil.html', { indexFile, devUrl: 'file:///tmp/evil.html' })).toBe(false)
    expect(mainFrameMayLoad!('blob:http://localhost:5173/x', { indexFile, devUrl: 'blob:http://localhost:5173/x' })).toBe(false)
    expect(mainFrameMayLoad!(own, { indexFile, devUrl: 'file:///tmp/evil.html' }), 'the packaged file it falls back to').toBe(true)
  })
})

