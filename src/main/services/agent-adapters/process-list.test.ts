import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * listActiveAgentProcesses under polling. The agents pill polls every 15 s; each
 * call used to re-enrich every agent process (lsof for cwd + the adapter's
 * session probe), because the enrichment cache expired before the next poll.
 * These pin the bounded shape: steady polls spawn ps only, new processes are
 * enriched once, session ids are re-checked a few at a time, and concurrent
 * callers share one listing.
 */

const sys = vi.hoisted(() => ({
  ps: '',
  calls: [] as Array<{ cmd: string; args: string[] }>,
  lsofInFlight: 0,
  lsofPeak: 0,
  lsofDelayMs: 0,
  sessionCalls: [] as number[],
  /** pids whose lsof fails (timeout, rate limit, permission). */
  lsofFail: new Set<string>(),
}))

vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = (() => {
    throw new Error('callback form unused')
  }) as unknown as typeof import('child_process').execFile
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (cmd: string, args: string[]) => {
    sys.calls.push({ cmd, args })
    if (cmd === 'ps') return { stdout: sys.ps.split('\n').map(line => { const m = /^(\d+) (.*?01:00) (\S+)\s+(.*)$/.exec(line); return m ? args[1] === 'pid=,command=' ? `${m[1]} ${m[4]}` : `${m[1]} ${m[2]} ${m[3]}` : line }).join('\n'), stderr: '' }
    if (cmd === 'lsof') {
      sys.lsofInFlight++
      sys.lsofPeak = Math.max(sys.lsofPeak, sys.lsofInFlight)
      await new Promise((r) => setTimeout(r, sys.lsofDelayMs))
      sys.lsofInFlight--
      const pid = args[args.indexOf('-p') + 1]
      if (sys.lsofFail.has(pid)) throw new Error('lsof timed out')
      return { stdout: `p${pid}\nfcwd\nn/work/project-${pid}\n`, stderr: '' }
    }
    throw new Error(`unexpected ${cmd}`)
  }
  return { execFile, default: { execFile } }
})

vi.mock('./claude', () => ({
  claudeAdapter: {
    name: 'claude',
    matchProcess: (cmd: string) => /(^|\/)claude(\s|$)/.test(cmd),
    resolveSessionForPid: async (pid: number) => {
      sys.sessionCalls.push(pid)
      return `session-${pid}`
    },
  },
}))
vi.mock('./codex', () => ({ codexAdapter: { name: 'codex', matchProcess: () => false } }))
vi.mock('../claude-discovery', () => ({ sessionFileMtimeMs: async () => 123 }))

type Registry = typeof import('./index')
let reg: Registry

function psTable(pids: number[], commandOf: (pid: number) => string = () => 'claude --resume x'): string {
  return [...pids.map((pid) => `${pid} 1 ${pid} -1 0.0 100 01:00 ${'claude'.padEnd(24)} ${commandOf(pid)}`), `999 1 999 -1 0.0 100 01:00 ${'zsh'.padEnd(24)} /bin/zsh`].join('\n')
}
const lsofCalls = () => sys.calls.filter((c) => c.cmd === 'lsof').length

beforeEach(async () => {
  Object.assign(sys, { ps: '', calls: [], lsofInFlight: 0, lsofPeak: 0, lsofDelayMs: 0, sessionCalls: [], lsofFail: new Set() })
  vi.resetModules()
  reg = await import('./index')
  reg.clearProcessEnrichmentForTest()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('listActiveAgentProcesses (polling cost)', () => {
  it('enriches each process once; a steady poll spawns ps and nothing else', async () => {
    sys.ps = psTable([101, 102, 103])
    const first = await reg.listActiveAgentProcesses()
    expect(first.map((p) => [p.pid, p.cwd, p.sessionId])).toEqual([
      [101, '/work/project-101', 'session-101'],
      [102, '/work/project-102', 'session-102'],
      [103, '/work/project-103', 'session-103'],
    ])
    expect(lsofCalls()).toBe(3)
    expect(sys.sessionCalls).toHaveLength(3)

    sys.calls = []
    sys.sessionCalls = []
    const second = await reg.listActiveAgentProcesses()
    expect(second).toEqual(first)
    expect(sys.calls.map((c) => c.cmd)).toEqual([])
    expect(sys.sessionCalls).toHaveLength(0)
  })

  it('a new process is enriched; a recycled pid with a different command is a new process', async () => {
    sys.ps = psTable([101])
    await reg.listActiveAgentProcesses()
    sys.calls = []
    sys.sessionCalls = []
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 1100)
    sys.ps = psTable([101, 104], (pid) => (pid === 101 ? 'claude --continue' : 'claude --resume x'))
    await reg.listActiveAgentProcesses()
    expect(sys.calls.filter((c) => c.cmd === 'lsof').map((c) => c.args[c.args.indexOf('-p') + 1]).sort()).toEqual(['101', '104'])
    expect(sys.sessionCalls.sort()).toEqual([101, 104])
  })

  it('re-checks session ids lazily: after the TTL, a bounded few per call, without re-reading cwd', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const pids = Array.from({ length: 20 }, (_, i) => 200 + i)
    sys.ps = psTable(pids)
    await reg.listActiveAgentProcesses()
    sys.calls = []
    sys.sessionCalls = []
    vi.setSystemTime(1_000_000 + 61_000)
    await reg.listActiveAgentProcesses()
    expect(lsofCalls()).toBe(0) // cwd is kept for the process's life
    expect(sys.sessionCalls.length).toBeGreaterThan(0)
    expect(sys.sessionCalls.length).toBeLessThanOrEqual(8)
    // The next calls pick up the rest, oldest first, until all are fresh.
    const seen = new Set(sys.sessionCalls)
    for (let i = 0; i < 3; i++) {
      sys.sessionCalls = []
      await reg.listActiveAgentProcesses()
      for (const pid of sys.sessionCalls) seen.add(pid)
    }
    expect(seen.size).toBe(20)
  })

  it('concurrent callers share one listing, and lsof runs at most four at a time', async () => {
    sys.ps = psTable(Array.from({ length: 30 }, (_, i) => 300 + i))
    sys.lsofDelayMs = 2
    const [a, b, c] = await Promise.all([reg.listActiveAgentProcesses(), reg.listActiveAgentProcesses(), reg.listActiveAgentProcesses()])
    expect(a).toHaveLength(30)
    expect(b).toBe(a)
    expect(c).toBe(a)
    expect(sys.calls.filter((x) => x.cmd === 'ps')).toHaveLength(2)
    expect(lsofCalls()).toBe(30)
    expect(sys.lsofPeak).toBeLessThanOrEqual(4)
  })

  // A failed lsof must not pin cwd = null for the life of the process: under
  // load lsof times out, and a null cwd costs the agent its project, its
  // last-activity sort and its session lookup's cwd.
  it('a transient lsof failure recovers on a later poll, then steady polls are ps only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let t = 2_000_000
    vi.setSystemTime(t)
    sys.ps = psTable([101, 102])
    sys.lsofFail.add('101')
    const first = await reg.listActiveAgentProcesses()
    expect(first.find((p) => p.pid === 101)?.cwd).toBeNull()
    expect(first.find((p) => p.pid === 102)?.cwd).toBe('/work/project-102')

    sys.lsofFail.clear() // the rate limit passes
    vi.setSystemTime((t += 15_000)) // next pill poll
    sys.calls = []
    const second = await reg.listActiveAgentProcesses()
    expect(second.find((p) => p.pid === 101)).toMatchObject({ cwd: '/work/project-101', sessionId: 'session-101' })
    expect(lsofCalls()).toBe(1) // only the unknown one is re-checked

    vi.setSystemTime((t += 15_000))
    sys.calls = []
    sys.sessionCalls = []
    await reg.listActiveAgentProcesses()
    expect(sys.calls.map((c) => c.cmd)).toEqual(['ps', 'ps'])
    expect(sys.sessionCalls).toHaveLength(0)
  })

  it('a cwd that stays unreadable is retried with backoff, not on every poll', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let t = 3_000_000
    vi.setSystemTime(t)
    sys.ps = psTable([201])
    sys.lsofFail.add('201') // e.g. another user's process: never readable
    await reg.listActiveAgentProcesses()
    sys.calls = []
    for (let poll = 0; poll < 40; poll++) { // 10 minutes of 15 s polls
      vi.setSystemTime((t += 15_000))
      await reg.listActiveAgentProcesses()
    }
    const retries = lsofCalls()
    expect(retries).toBeGreaterThan(0)
    expect(retries).toBeLessThanOrEqual(8) // 10 s, 20 s, 40 s … capped at 5 min, not 40
  })

  it('cwd retries share the per-call budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let t = 4_000_000
    vi.setSystemTime(t)
    const pids = Array.from({ length: 20 }, (_, i) => 500 + i)
    sys.ps = psTable(pids)
    for (const pid of pids) sys.lsofFail.add(String(pid))
    await reg.listActiveAgentProcesses()
    sys.lsofFail.clear()
    sys.calls = []
    vi.setSystemTime((t += 15_000))
    const next = await reg.listActiveAgentProcesses()
    expect(lsofCalls()).toBe(8)
    expect(next.filter((p) => p.cwd !== null)).toHaveLength(8)
  })
})
