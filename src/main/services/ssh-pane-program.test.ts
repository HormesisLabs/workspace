import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve('') }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))

const spawned = vi.hoisted(() => [] as Array<{ file: string; args: string[] }>)
vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[]) => {
    spawned.push({ file, args })
    return { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
  },
}))

import { ptyManager, sshProgram } from './pty-manager'

const isWin = process.platform === 'win32'

describe('the program an SSH pane runs', () => {
  it('has its extension on Windows, where node-pty finds nothing without one', () => {
    expect(sshProgram('win32')).toBe('ssh.exe')
    expect(sshProgram('darwin')).toBe('ssh')
    expect(sshProgram('linux')).toBe('ssh')
  })

  it('is what create() spawns, with the caller\'s arguments', () => {
    ptyManager.create({ cwd: process.cwd(), kind: 'ssh', ssh: ['-t', 'user@host'] })
    expect(spawned.at(-1)).toEqual({ file: sshProgram(), args: ['-t', 'user@host'] })
  })

  it.skipIf(!isWin)('the real node-pty refuses a bare name here and starts the real ssh', async () => {
    const pty = await vi.importActual<typeof import('node-pty')>('node-pty')
    expect(() => pty.spawn('ssh', ['-V'], { cwd: process.cwd() })).toThrow(/File not found/)
    const child = pty.spawn(sshProgram(), ['-V'], { cwd: process.cwd(), useConptyDll: true })
    let out = ''
    child.onData((d) => { out += d })
    const { exitCode } = await new Promise<{ exitCode: number }>((resolve) => child.onExit(resolve))
    expect(exitCode).toBe(0)
    expect(out).toMatch(/OpenSSH/)
  })
})
