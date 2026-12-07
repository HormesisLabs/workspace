/**
 * 376: main's half of the window chrome the renderer lays out around. macOS draws the traffic lights; the renderer
 * insets its top row for them. In native full screen they are gone, so the renderer must know: main tells every
 * window's renderer on enter/leave and answers the current value at mount (a window restored into full screen never
 * fires an "enter" the renderer could have heard).
 */
import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { trafficLightPosition } from '../../shared/title-bar'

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

/**
 * The main window's frame options, by platform. Pure: the platform is passed in so a test can ask for any of them on
 * any host.
 *
 * - darwin: the inset title bar. macOS draws the traffic lights over the renderer's top row, at the position
 *   `shared/title-bar.ts` derives from that row's height.
 * - win32: exactly what it was before this function existed (the same options as macOS). Left alone on purpose.
 * - everything else (Linux): the desktop's own frame. The hidden-inset style is a macOS one; on Linux it can leave the
 *   window with no close, minimise or maximise controls, depending on the window manager. With neither option set,
 *   Electron uses the native frame and the desktop draws the controls. The renderer already reserves no traffic-light
 *   space off macOS (`isMac` in `renderer/lib/platform.ts`).
 */
export function windowChromeOptions(platform: string): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'trafficLightPosition'> {
  if (platform === 'darwin' || platform === 'win32') {
    return { titleBarStyle: 'hiddenInset', trafficLightPosition: trafficLightPosition() }
  }
  return {}
}
