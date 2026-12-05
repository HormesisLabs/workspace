import { describe, expect, it, vi } from 'vitest'
import Module from 'node:module'
import { readWin32Processes, readWinProcessTable } from './win-process-table'

describe.skipIf(process.platform === 'win32')('the native table on a non-Windows host', () => {
  it('keeps koffi unloaded even if the worker entry receives a request', async () => {
    const loader = Module as unknown as { _load: (name: string, ...rest: unknown[]) => unknown }
    const load = vi.spyOn(loader, '_load')
    let ask: ((msg: { id: number }) => void) | undefined
    const postMessage = vi.fn()
    const parentPort = {
      on: (_event: string, handler: typeof ask) => { ask = handler }, postMessage,
    }
    vi.doMock('worker_threads', () => ({ parentPort, default: { parentPort } }))
    try {
      expect(await readWinProcessTable()).toBeNull()
      await expect(readWin32Processes()).rejects.toThrow()
      await import('./win-native-table.worker')
      expect(ask).toBeTypeOf('function')
      ask!({ id: 7 })
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 7, fatal: true }))
      expect(load.mock.calls.some(([name]) => name === 'koffi')).toBe(false)
    } finally {
      load.mockRestore()
      vi.doUnmock('worker_threads')
    }
  })
})
