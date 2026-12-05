import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { describe, expect, it } from 'vitest'
import { leakedPtmxFds, PTMX_FDS_LEAKED_PER_ENDED_PTY, PTMX_FDS_PER_LIVE_PTY } from './invariants'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * The terminal-budget constants against REAL PTYs from the bundled node-pty.
 * If a node-pty upgrade (the D29 fix) changes how many /dev/ptmx descriptors a
 * live PTY holds or an ended one leaks, this fails: update the constants.
 */

type Pty = { kill(): void; onExit(cb: () => void): void }
let spawn: ((file: string, args: string[], opts: object) => Pty) | null = null
try { spawn = createRequire(import.meta.url)('node-pty').spawn } catch { spawn = null }
const runnable = process.platform === 'darwin' && !!spawn

const ptmxFds = () => {
  if (process.platform === 'win32') throw new Error('Darwin lsof/ptmx probe; suite skips Windows')
  return execFileSync('lsof', ['-p', String(process.pid), '-Fn'], { encoding: 'utf8', env: hermeticEnv(process.env) }).split('\n').filter((l) => l === 'n/dev/ptmx').length
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function spawnLive(n: number): Promise<Pty[]> {
  if (process.platform === 'win32') throw new Error('Darwin ptmx probe; suite skips Windows')
  const ptys = Array.from({ length: n }, () => spawn!('/bin/cat', [], { cols: 80, rows: 24, env: hermeticEnv(process.env) }))
  await sleep(300)
  return ptys
}
async function end(ptys: Pty[]): Promise<void> {
  await Promise.all(ptys.map((p) => new Promise<void>((resolve) => { p.onExit(() => resolve()); p.kill() })))
  await sleep(300)
}

describe.skipIf(!runnable)('terminal model with real PTYs', () => {
  it('holds the modelled descriptors per live PTY, leaks the modelled number per ended PTY, and leakedPtmxFds agrees', async () => {
    const base = ptmxFds()
    const first = await spawnLive(3)
    expect(ptmxFds() - base).toBe(3 * PTMX_FDS_PER_LIVE_PTY)
    await end(first)
    const leakedAfterFirst = ptmxFds() - base
    expect(leakedAfterFirst).toBe(3 * PTMX_FDS_LEAKED_PER_ENDED_PTY)
    const second = await spawnLive(3)
    const held = ptmxFds() - base
    expect(held).toBe(3 * PTMX_FDS_PER_LIVE_PTY + 3 * PTMX_FDS_LEAKED_PER_ENDED_PTY)
    expect(leakedPtmxFds({ ptmxFds: held, livePtys: 3 })).toBe(3 * PTMX_FDS_LEAKED_PER_ENDED_PTY)
    await end(second)
  }, 20_000)
})
