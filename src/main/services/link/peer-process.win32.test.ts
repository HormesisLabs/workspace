import { describe, expect, it, vi } from 'vitest'

const { exec, read } = vi.hoisted(() => ({
  exec: vi.fn((_cmd: string, _args: string[], _opts: unknown, done: (err: null, stdout: string) => void) => done(null, '321')),
  read: vi.fn(),
}))
vi.mock('child_process', () => ({ execFile: exec, default: { execFile: exec } }))
vi.mock('../win-process-table', () => ({ readWin32Processes: read }))
import { peerProcessOf } from './peer-process'

describe('Windows socket owner ancestry', () => {
  it('requests a table started after the socket lookup and fails closed if the owner has exited', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1234)
    try {
      read.mockResolvedValueOnce([{ pid: 400, ppid: 1 }])
      expect(await peerProcessOf(12345, 10000, 'win32')).toBeNull()
      expect(read).toHaveBeenCalledWith({ startedAfter: 1234 })
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(exec.mock.invocationCallOrder[0])
      read.mockResolvedValueOnce([{ pid: 321, ppid: 400 }, { pid: 400, ppid: 1 }])
      expect(await peerProcessOf(12345, 10000, 'win32')).toMatchObject({ pid: 321, ancestry: [321, 400] })
    } finally { clock.mockRestore() }
  })
})
