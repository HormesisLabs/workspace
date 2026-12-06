import { spawn } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { endOrphan, ownedAlive, processStart, type OrphanPorts } from './orphan-process'

const isWin = process.platform === 'win32'

const SCRIPT = 'C:\\Users\\me\\AppData\\Roaming\\hormesis-workspace\\monitors\\snapshots\\abc\\.hormesis\\monitors\\sales.sh'
const row = (over: Partial<{ pid: number; createdAt: number | null; commandLine: string | null }> = {}) => ({ pid: 41, createdAt: 1_000_000, commandLine: `"C:\\Program Files\\Git\\bin\\bash.exe" "${SCRIPT}"`, ...over })
const ports = (over: Partial<OrphanPorts> = {}): OrphanPorts => ({
  platform: 'win32', ps: vi.fn(async () => null), winRows: async () => [row()], alive: () => true, killGroup: vi.fn(), killTree: vi.fn(), ...over,
})
const run = { pgid: 41, cmd: SCRIPT, lstart: '1000000' }

describe('a crashed app\'s monitor run on Windows', () => {
  it('its start time is recorded from the process table; `ps` is never run', async () => {
    const p = ports()
    expect(await processStart(41, p)).toBe('1000000')
    expect(await processStart(42, p)).toBeNull()
    expect(p.ps).not.toHaveBeenCalled()
  })

  it('is ours while the start time and the script match, whatever the case', async () => {
    expect(await ownedAlive(run, ports())).toBe(true)
    expect(await ownedAlive(run, ports({ winRows: async () => [row({ commandLine: SCRIPT.toUpperCase(), createdAt: 1_001_500 })] }))).toBe(true)
  })

  it('is not ours when the pid was reused, the script differs, the table is unreadable or no identity was recorded', async () => {
    expect(await ownedAlive(run, ports({ winRows: async () => [row({ createdAt: 9_000_000 })] }))).toBe(false)
    expect(await ownedAlive(run, ports({ winRows: async () => [row({ commandLine: 'notepad.exe' })] }))).toBe(false)
    expect(await ownedAlive(run, ports({ winRows: async () => [row({ commandLine: null })] }))).toBe(false)
    expect(await ownedAlive(run, ports({ winRows: async () => [row({ createdAt: null })] }))).toBe(false)
    expect(await ownedAlive(run, ports({ winRows: async () => null }))).toBe(false)
    expect(await ownedAlive({ pgid: 41, cmd: SCRIPT }, ports())).toBe(false)
    expect(await ownedAlive(run, ports({ alive: () => false }))).toBe(false)
  })

  it('is ended by its tree: a negative pid means nothing there', () => {
    const p = ports()
    endOrphan(41, p)
    expect(p.killTree).toHaveBeenCalledWith(41)
    expect(p.killGroup).not.toHaveBeenCalled()
  })
})

describe('macOS and Linux (unchanged)', () => {
  const posix = (answers: Record<string, string | null>) => ports({ platform: 'darwin', ps: vi.fn(async (f: string) => answers[f] ?? null), winRows: vi.fn(async () => null) })
  it('asks ps, and ends the process group', async () => {
    const p = posix({ 'lstart=': 'Mon 1 Dec', 'command=': 'sh /x/sales.sh' })
    expect(await processStart(41, p)).toBe('Mon 1 Dec')
    expect(await ownedAlive({ pgid: 41, cmd: '/x/sales.sh', lstart: 'Mon 1 Dec' }, p)).toBe(true)
    expect(await ownedAlive({ pgid: 41, cmd: '/x/sales.sh', lstart: 'Tue 2 Dec' }, p)).toBe(false)
    expect(await ownedAlive({ pgid: 41, cmd: '/x/other.sh', lstart: 'Mon 1 Dec' }, p)).toBe(false)
    endOrphan(41, p)
    expect(p.killGroup).toHaveBeenCalledWith(41)
    expect(p.winRows).not.toHaveBeenCalled()
  })
})

describe.skipIf(!isWin)('on this Windows machine', () => {
  it('recognises a real child by its start time and script, and ends it', async () => {
    const marker = `hw-orphan-${process.pid}.mjs`
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', marker], { stdio: 'ignore', windowsHide: true, env: hermeticEnv(process.env) })
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    try {
      const lstart = await processStart(child.pid!)
      expect(lstart).toMatch(/^\d+$/)
      expect(await ownedAlive({ pgid: child.pid!, cmd: marker, lstart: lstart! })).toBe(true)
      expect(await ownedAlive({ pgid: child.pid!, cmd: 'another.mjs', lstart: lstart! })).toBe(false)
      endOrphan(child.pid!)
      await gone
      expect(await ownedAlive({ pgid: child.pid!, cmd: marker, lstart: lstart! })).toBe(false)
    } finally {
      child.kill()
    }
  })
})
