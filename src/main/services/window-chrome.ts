/**
 * 376: main's half of the window chrome the renderer lays out around. macOS draws the traffic lights; the renderer
 * insets its top row for them. In native full screen they are gone, so the renderer must know: main tells every
 * window's renderer on enter/leave and answers the current value at mount (a window restored into full screen never
 * fires an "enter" the renderer could have heard).
 */
import type { BrowserWindow, IpcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'

type ChromeWindow = Pick<BrowserWindow, 'on' | 'isFullScreen' | 'isDestroyed'> & { webContents: Pick<BrowserWindow['webContents'], 'send'> }

/** Forward this window's full-screen changes to its renderer. */
export function trackFullScreen(win: ChromeWindow): void {
  const send = (on: boolean) => { if (!win.isDestroyed()) win.webContents.send(IPC.WINDOW_FULLSCREEN_CHANGED, on) }
  win.on('enter-full-screen', () => send(true))
  win.on('leave-full-screen', () => send(false))
}

/** The renderer's mount-time read: is the window that asked in full screen? */
export function registerWindowChromeHandlers(ipc: Pick<IpcMain, 'handle'>, fromSender: (sender: Electron.WebContents) => Pick<BrowserWindow, 'isFullScreen' | 'isDestroyed'> | null): void {
  ipc.handle(IPC.WINDOW_FULLSCREEN_GET, (e) => {
    const win = fromSender(e.sender)
    return !!win && !win.isDestroyed() && win.isFullScreen()
  })
}
