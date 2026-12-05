import type { WebContents } from 'electron'

/**
 * 373 r2: which window pages are LISTENING for toasts now.
 *
 * `webContents.send` reaches only listeners that exist: a notice sent while the page loads, or after it has loaded but
 * before React has mounted the toast stack and subscribed, is lost without a trace. "Loaded" is not "listening", and no
 * delay after it is either. The page says so itself: the preload's `onToast` sends TOAST_LISTENING when it subscribes
 * (and when it unsubscribes), and a navigation of the main frame or a dead renderer ends it.
 *
 * `whenToastListener(show)` runs `show` once: now if a page is listening, else when the next one starts to.
 * Electron-free (types only), so it is driven by tests as it is by ipcMain.
 */

type Page = Pick<WebContents, 'isDestroyed' | 'on' | 'once'>

const listening = new Set<Page>()
const watched = new WeakSet<Page>()
const waiting: Array<() => void> = []

/** The page subscribed to TOAST_PUSH (`on`) or dropped its subscription. Called from the TOAST_LISTENING handler. */
export function noteToastListener(page: Page, on: boolean): void {
  if (!on || page.isDestroyed()) { listening.delete(page); return }
  if (!watched.has(page)) {
    watched.add(page)
    const gone = () => { listening.delete(page) }
    page.once('destroyed', gone)
    page.on('render-process-gone', gone)
    // A reload or a navigation of the page itself: its listeners die with the old document, with no unsubscribe.
    page.on('did-start-navigation', (_e: unknown, _url: unknown, isInPlace: unknown, isMainFrame: unknown) => { if (isMainFrame === true && isInPlace !== true) gone() })
  }
  listening.add(page)
  for (const show of waiting.splice(0)) show()
}

export function toastListenerReady(): boolean {
  for (const page of listening) { if (page.isDestroyed()) listening.delete(page) }
  return listening.size > 0
}

/** Run `show` once a page can receive it: at once when one is listening, else as soon as one says it is. */
export function whenToastListener(show: () => void): void {
  if (toastListenerReady()) show()
  else waiting.push(show)
}
