import { EventEmitter } from 'node:events'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ windows: [] as any[] }))
vi.mock('electron', async () => ({ ipcMain: new (await import('node:events')).EventEmitter(), BrowserWindow: {
  getFocusedWindow: () => state.windows[0], getAllWindows: () => state.windows,
} }))
import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { activateAndRevealTab } from './tab-navigation'
beforeEach(() => { vi.useFakeTimers(); state.windows = [] })
afterEach(() => { vi.useRealTimers(); (ipcMain as unknown as EventEmitter).removeAllListeners() })
it('waits for the addressed window and returns its refusal instead of optimistic success', async () => {
  const send = vi.fn()
  const wc = { send }
  state.windows = [{ webContents: wc, isDestroyed: () => false }]
  const result = activateAndRevealTab('project', 'tab')
  const request = send.mock.calls[0][1]
  ipcMain.emit(IPC.WINDOW_NAVIGATE_RESULT, { sender: {} }, { navigationId: request.navigationId, ok: true })
  ipcMain.emit(IPC.WINDOW_NAVIGATE_RESULT, { sender: wc }, { navigationId: request.navigationId, ok: false, reason: 'Home is open' })
  await expect(result).resolves.toEqual({ ok: false, reason: 'Home is open' })
  expect(ipcMain.listenerCount(IPC.WINDOW_NAVIGATE_RESULT)).toBe(0)
})
it('a missing window or missing acknowledgement is an explained failure', async () => {
  await expect(activateAndRevealTab(null, 'tab')).resolves.toMatchObject({ ok: false })
  state.windows = [{ webContents: { send: vi.fn() }, isDestroyed: () => false }]
  const result = activateAndRevealTab(null, 'tab')
  await vi.advanceTimersByTimeAsync(5000)
  await expect(result).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('did not confirm') })
  expect(ipcMain.listenerCount(IPC.WINDOW_NAVIGATE_RESULT)).toBe(0)
})
