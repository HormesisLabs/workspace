import { afterEach, expect, it, vi } from 'vitest'
import { promisify } from 'util'

// 508: the janitor's liveSessionIds (scratch-gc host) calls listActiveClaudeProcesses, which started an lsof per claude
// process all at once (twice each: cwd, then the session). Spawning is synchronous work on main, ~3.7 ms each at this
// Mac's size: 29 claudes → one 214 ms main-thread block on release324's rig. agent-adapters bounds the same fan-out to 4.
const lsof = vi.hoisted(() => ({ inFlight: 0, peak: 0, calls: 0 }))
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: (cmd: string, args: string[]) => {
      if (cmd !== 'lsof') return Promise.reject(new Error(`unexpected ${cmd}`))
      lsof.calls++; lsof.inFlight++; lsof.peak = Math.max(lsof.peak, lsof.inFlight)
      return new Promise((resolve) => setTimeout(() => {
        lsof.inFlight--
        resolve({ stdout: args.includes('cwd') ? `p${args[args.indexOf('-p') + 1]}\nn/synthetic/508/cwd\n` : '', stderr: '' })
      }, 2))
    },
  })
  return { ...real, execFile, default: { ...real, execFile } }
})
const N = 29
vi.mock('./process-snapshot', () => ({
  readSharedProcessSnapshot: async () => ({ rows: Array.from({ length: N }, (_, i) => ({ pid: 990_000 + i, ppid: 1, command: '/usr/local/bin/claude --resume' })) }),
}))
afterEach(() => { lsof.inFlight = 0; lsof.peak = 0; lsof.calls = 0 })

it('lists every claude process with at most 4 lsof probes in flight', async () => {
  const { listActiveClaudeProcesses } = await import('./claude-discovery')
  const procs = await listActiveClaudeProcesses()
  expect(procs.map((p) => p.pid)).toEqual(Array.from({ length: N }, (_, i) => 990_000 + i))
  expect(procs.every((p) => p.cwd === '/synthetic/508/cwd')).toBe(true)
  expect(lsof.calls).toBe(2 * N)
  expect(lsof.peak).toBeLessThanOrEqual(4)
})
