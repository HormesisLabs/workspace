import { readFileSync } from 'fs'
import { join } from 'path'
import { beforeEach, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc-channels'

/**
 * 373 r2: the ends of the "a page listens for toasts" signal. The REAL preload runs here against a fake `electron`
 * (its ipcRenderer is a small bus that records what is sent and delivers main's pushes to the listeners that exist), and
 * what it sends is fed to the real toast-listener the way the IPC handler does. handlers.ts itself cannot be loaded in a
 * unit test: its one line is read from the source.
 */

const bus = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...a: unknown[]) => void>>()
  const sent: Array<[string, unknown]> = []
  const api: { workspace?: { onToast: (cb: (p: unknown) => void) => () => void } } = {}
  const ipcRenderer = {
    on: (ch: string, cb: (...a: unknown[]) => void) => { listeners.set(ch, [...(listeners.get(ch) ?? []), cb]) },
    removeListener: (ch: string, cb: (...a: unknown[]) => void) => { listeners.set(ch, (listeners.get(ch) ?? []).filter((x) => x !== cb)) },
    listenerCount: (ch: string) => (listeners.get(ch) ?? []).length,
    send: (ch: string, payload: unknown) => { sent.push([ch, payload]) },
    invoke: async () => undefined,
    setMaxListeners: () => {},
  }
  /** main → this page: reaches whoever listens NOW, like webContents.send. */
  const push = (ch: string, payload: unknown) => (listeners.get(ch) ?? []).map((cb) => cb({}, payload)).length
  return { listeners, sent, api, ipcRenderer, push }
})
vi.mock('electron', () => ({
  ipcRenderer: bus.ipcRenderer,
  contextBridge: { exposeInMainWorld: (name: string, value: unknown) => { (bus.api as Record<string, unknown>)[name] = value } },
  webUtils: { getPathForFile: () => '' },
}))

beforeEach(() => { vi.resetModules(); bus.listeners.clear(); bus.sent.length = 0 })

const page = () => ({ isDestroyed: () => false, on: () => {}, once: () => {} })

it('a notice held for the listener reaches the page; the same notice sent before the page subscribed reached nobody', async () => {
  await import('../../preload/index')
  const listener = await import('./toast-listener')
  const wc = page()
  // What handlers.ts does with each TOAST_LISTENING the page sends.
  const deliver = () => { for (const [ch, on] of bus.sent.splice(0)) if (ch === IPC.TOAST_LISTENING) listener.noteToastListener(wc as never, on === true) }

  // The page has loaded; React has not mounted the toast stack yet.
  expect(bus.push(IPC.TOAST_PUSH, { id: 'lost', title: 'Update available' }), 'r1: sent now, received by no one').toBe(0)
  const got: unknown[] = []
  let sentTo = -1
  listener.whenToastListener(() => { sentTo = bus.push(IPC.TOAST_PUSH, { id: 'u1', title: 'Update available' }) })
  deliver()
  expect(sentTo, 'not sent yet').toBe(-1)

  // The toast stack mounts and subscribes.
  const unsub = bus.api.workspace!.onToast((p) => { got.push(p) })
  expect(bus.sent).toEqual([[IPC.TOAST_LISTENING, true]])
  deliver()
  expect(sentTo, 'sent to exactly the one listener').toBe(1)
  expect(got).toEqual([{ id: 'u1', title: 'Update available' }])

  // It unmounts: the page says so, and the next notice waits again.
  unsub()
  expect(bus.sent).toEqual([[IPC.TOAST_LISTENING, false]])
  deliver()
  expect(listener.toastListenerReady()).toBe(false)
})

it('with two subscribers the page stays "listening" until the last one leaves', async () => {
  await import('../../preload/index')
  const a = bus.api.workspace!.onToast(() => {})
  const b = bus.api.workspace!.onToast(() => {})
  a()
  expect(bus.sent.filter(([, on]) => on === false)).toHaveLength(0)
  b()
  expect(bus.sent.at(-1)).toEqual([IPC.TOAST_LISTENING, false])
})

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

it('main records the signal from the sending page, registered with the other handlers (before any window is created)', () => {
  expect(src('src/main/ipc/handlers.ts')).toContain('ipcMain.on(IPC.TOAST_LISTENING, (e, on: unknown) => noteToastListener(e.sender, on === true))')
  const index = src('src/main/index.ts')
  expect(index.indexOf('registerIpcHandlers()')).toBeGreaterThan(0)
  expect(index.indexOf('registerIpcHandlers()')).toBeLessThan(index.lastIndexOf('createWindow()'))
})

it('the updater sends both notices through the gate, and no timer or load event stands in for it', () => {
  const updater = src('src/main/services/update-notifier.ts')
  // "Update available", "Update ready", and (412 r2) the in-place correction of "available" when its download fails:
  // it must reach the page after the notice it corrects, so it waits at the same gate.
  expect(updater.match(/whenToastListener\(\(\) => pushToast\(/g)).toHaveLength(3)
  expect(updater).not.toMatch(/did-finish-load|isLoading\(\)|UI_SETTLE_MS/)
})
