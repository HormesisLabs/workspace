import { beforeEach, describe, expect, it, vi } from 'vitest'

const readFile = vi.fn(async (_path: string) => Buffer.from('CLAUDE_CONFIG_DIR=/home/alex/.claude-work\0'))
vi.mock('fs/promises', () => { const m = { readFile: (p: string) => readFile(p) }; return { ...m, default: m } })
const readClaudeProcessEnvs = vi.fn(async (..._args: unknown[]) => [])
vi.mock('./process-env', () => ({ readClaudeProcessEnvs: (...a: unknown[]) => readClaudeProcessEnvs(...a) }))

import { readLiveClaudeProcessEnvs, readProcEnviron } from './proc-environ'

/** The live wiring: on linux the real readers are handed to readClaudeProcessEnvs. Nothing here reads the real /proc. */
describe('readLiveClaudeProcessEnvs', () => {
  beforeEach(() => { readFile.mockClear(); readClaudeProcessEnvs.mockClear() })

  it('passes the /proc reader on linux, and that reader opens /proc/<pid>/environ', async () => {
    await readLiveClaudeProcessEnvs(null, 'linux')
    const [exec, win, platform, reader] = readClaudeProcessEnvs.mock.calls[0]
    expect([exec, win, platform]).toEqual([undefined, null, 'linux'])
    expect(reader).toBe(readProcEnviron)
    expect((await (reader as typeof readProcEnviron)(42)).toString()).toContain('CLAUDE_CONFIG_DIR=')
    expect(readFile).toHaveBeenCalledWith('/proc/42/environ')
  })

  it('passes no reader on darwin or win32, and forwards the Windows options', async () => {
    const win = { dirs: [], panePids: new Map(), readPidFile: () => null }
    await readLiveClaudeProcessEnvs(null, 'darwin')
    await readLiveClaudeProcessEnvs(win, 'win32')
    expect(readClaudeProcessEnvs.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([[null, 'darwin', null], [win, 'win32', null]])
  })
})
