import { BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { IPC } from '../../shared/ipc-channels'

/** activateTab answers only after the renderer has revealed the destination row. */
export function activateAndRevealTab(domainId: string | null, tabId: string): Promise<{ ok: boolean; reason?: string }> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
  if (!win) return Promise.resolve({ ok: false, reason: 'No workspace window is available.' })
  const navigationId = randomUUID()
  return new Promise(resolve => {
    const finish = (result: { ok: boolean; reason?: string }) => {
      clearTimeout(timer)
      ipcMain.removeListener(IPC.WINDOW_NAVIGATE_RESULT, reply)
      resolve(result)
    }
    const reply = (event: Electron.IpcMainEvent, result: { navigationId?: string; ok?: boolean; reason?: string }) => {
      if (event.sender !== win.webContents || result?.navigationId !== navigationId) return
      finish(result.ok === true ? { ok: true } : { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'The tab could not be revealed.' })
    }
    const timer = setTimeout(() => finish({ ok: false, reason: 'The workspace window did not confirm that the tab was revealed. Try again.' }), 5000)
    ipcMain.on(IPC.WINDOW_NAVIGATE_RESULT, reply)
    try { win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId, navigationId }) }
    catch { finish({ ok: false, reason: 'The workspace window closed before navigation.' }) }
  })
}
