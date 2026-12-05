import { describe, expect, it } from 'vitest'
import { IPC } from '../../shared/ipc-channels'
import { registerWindowChromeHandlers, trackFullScreen } from './window-chrome'

/** 376: macOS hides the traffic lights in native full screen; the renderer drops their inset only if main tells it. */
function fakeWindow(full = false) {
  const listeners: Record<string, () => void> = {}
  const sent: unknown[][] = []
  const win = {
    destroyed: false, full,
    on(event: string, cb: () => void) { listeners[event] = cb; return win },
    isFullScreen: () => win.full,
    isDestroyed: () => win.destroyed,
    webContents: { send: (...args: unknown[]) => { sent.push(args) } },
  }
  return { win, listeners, sent }
}

describe('376 window chrome: full screen reaches the renderer', () => {
  it('forwards enter and leave to the window\'s renderer on WINDOW_FULLSCREEN_CHANGED', () => {
    const { win, listeners, sent } = fakeWindow()
    trackFullScreen(win as never)
    listeners['enter-full-screen']()
    listeners['leave-full-screen']()
    expect(sent).toEqual([[IPC.WINDOW_FULLSCREEN_CHANGED, true], [IPC.WINDOW_FULLSCREEN_CHANGED, false]])
  })
  it('sends nothing to a destroyed window', () => {
    const { win, listeners, sent } = fakeWindow()
    trackFullScreen(win as never)
    win.destroyed = true
    listeners['enter-full-screen']()
    expect(sent).toEqual([])
  })
  it('answers the mount-time read for the window that asked (a window restored into full screen never fires "enter")', async () => {
    const handlers: Record<string, (e: { sender: unknown }) => unknown> = {}
    const full = fakeWindow(true).win, windowed = fakeWindow(false).win
    registerWindowChromeHandlers({ handle: (ch: string, fn: never) => { handlers[ch] = fn } } as never, (sender: unknown) => (sender === 'a' ? full : sender === 'b' ? windowed : null) as never)
    expect(await handlers[IPC.WINDOW_FULLSCREEN_GET]({ sender: 'a' })).toBe(true)
    expect(await handlers[IPC.WINDOW_FULLSCREEN_GET]({ sender: 'b' })).toBe(false)
    expect(await handlers[IPC.WINDOW_FULLSCREEN_GET]({ sender: 'gone' })).toBe(false)
  })
  it('is wired: main tracks its window and the IPC registry registers the handler', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    expect(readFileSync(join(__dirname, '../index.ts'), 'utf8')).toMatch(/trackFullScreen\(mainWindow\)/)
    expect(readFileSync(join(__dirname, '../ipc/handlers.ts'), 'utf8')).toMatch(/registerWindowChromeHandlers\(ipcMain,/)
  })
})
