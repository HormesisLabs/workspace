import { resolve } from 'path'
import { fileURLToPath } from 'url'

/**
 * What the privileged main window may do (359, Codex Astra's security review, BLOCKER table). Pure functions, no
 * Electron import: `index.ts` passes in the facts (packaged or not, the environment) and acts on the answer.
 */

/**
 * SEC-H1: the startup window recorder (`tools/startup/replay-boot.sh --record`) saves up to 60 PNGs of the window into
 * `HW_REPLAY_FRAMES_DIR`. Frames can hold terminal output, drafts and project names, so a packaged app never records,
 * whatever its environment says; a dev run (the rig) keeps it. Returns the folder to record into, or null.
 */
export function bootFramesDir(env: NodeJS.ProcessEnv, packaged: boolean): string | null {
  if (packaged) return null
  const dir = env.HW_REPLAY_FRAMES_DIR
  return dir ? dir : null
}

/** An http(s) URL with no user name or password, or null (r2: a dev server is only ever http or https). */
function httpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw)
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u : null
  } catch {
    return null
  }
}

/** SEC-H3: the dev server's URL, only on the real dev branch (a dev run that electron-vite gave a URL). A packaged app
 *  ignores ELECTRON_RENDERER_URL: it neither loads from it nor drops its content-security policy for it. r2 (Astra):
 *  a configured URL that is not http(s) (file:, data:, blob:, ...) is refused too: the app then loads its packaged
 *  renderer file and keeps its CSP. */
export function devRendererUrl(env: NodeJS.ProcessEnv, dev: boolean): string | null {
  const raw = dev ? env.ELECTRON_RENDERER_URL : undefined
  return raw && httpUrl(raw) ? raw : null
}

/** The app's own document: the bundled index.html, and in a dev run the dev server. */
export interface OwnDocument { indexFile: string; devUrl: string | null }

const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)

/** SEC-H3: may the main frame show `url`? Only the app's own document, with any hash or query (its routes). */
export function mainFrameMayLoad(url: string, own: OwnDocument): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  // r2 (Astra): scheme AND origin of the http(s) dev server. A blob: document made by the dev page shares its origin
  // but is another document, so the scheme must match too; a dev URL that is not http(s) allows nothing.
  const devServer = own.devUrl ? httpUrl(own.devUrl) : null
  if (devServer && u.protocol === devServer.protocol && u.origin === devServer.origin) return true
  if (u.protocol !== 'file:' || (u.host !== '' && u.host !== 'localhost')) return false
  try { return samePath(fileURLToPath(u), own.indexFile) } catch { return false }
}

type NavigationEvent = { url?: string; isMainFrame?: boolean; preventDefault: () => void }
/** The part of Electron's WebContents the guard uses (an EventEmitter), so a test can drive it without Electron. */
interface NavigatingContents {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown
}

/** SEC-H3: keep the main window's main frame on the app's own document. A navigation away is stopped; a web or mail
 *  link opens in the browser instead (as the popup handler does for target=_blank links). A redirect away is stopped.
 *  Reloads, hash routes and programmatic loads do not raise these events; subframes keep their own navigation. Each
 *  refusal is logged by scheme and host only (a path or query could hold a token). */
export function guardMainFrame(wc: NavigatingContents, own: OwnDocument, deps: { openExternal: (url: string) => void; log: (msg: string) => void }): void {
  const where = (url: string): string => { try { const u = new URL(url); return `${u.protocol}//${u.host}` } catch { return 'an unparsable URL' } }
  wc.on('will-navigate', (e: NavigationEvent, positional?: string) => {
    const url = e.url ?? positional ?? ''
    if (mainFrameMayLoad(url, own)) return
    e.preventDefault()
    let external = false
    try { external = ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol) } catch { /* not a URL */ }
    if (external) deps.openExternal(url)
    deps.log(`[window] main-frame navigation to ${where(url)} stopped${external ? '; opened in the browser' : ''}`)
  })
  wc.on('will-redirect', (e: NavigationEvent, positional?: string) => {
    if (e.isMainFrame === false) return
    const url = e.url ?? positional ?? ''
    if (mainFrameMayLoad(url, own)) return
    e.preventDefault()
    deps.log(`[window] main-frame redirect to ${where(url)} stopped`)
  })
}
