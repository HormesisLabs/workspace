import { describe, expect, it, vi } from 'vitest'

// The app log (electron-log): scopes asked for, and each line as '<level> <text>'.
const appLog = vi.hoisted(() => ({ scopes: [] as string[], lines: [] as string[] }))
vi.mock('./logger', () => ({
  getLogger: (scope: string) => {
    appLog.scopes.push(scope)
    const at = (level: string) => (text: string) => { appLog.lines.push(level + ' ' + text) }
    return { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') }
  },
}))

import { appWinTableSource, createWinProcessTable, NATIVE_TTL_MS, parseWinProcessTable, STATS_EVERY_MS, TTL_MS, WIN_PROCESS_TABLE_ARGS, type WinTableSource } from './win-process-table-engine'

// Shaped like the script's real output (captured 4 Oct on Windows 11: HW main → cmd.exe shell → claude.exe → MCP node).
const row = (p: number, pp: number, n: string, t: number | null, c: string | null = n, extra: Record<string, unknown> = {}) => ({ p, pp, n, c, e: null, t, w: 1000, u: 5, ...extra })
const TABLE = [
  row(0, 0, 'System Idle Process', 1000, null),
  row(4, 0, 'System', 1000, null),
  row(12448, 900, 'Hormesis Workspace.exe', 2000),
  row(24084, 12448, 'cmd.exe', 3000, 'C:\\WINDOWS\\system32\\cmd.exe'),
  row(25820, 24084, 'claude.exe', 4000, 'claude  --resume bac425a3-4149-4584-8fd4-c3d15ba5ae9a', { e: 'C:\\Users\\me\\.local\\bin\\claude.exe' }),
  row(20080, 25820, 'node.exe', 5000, '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\me\\HW\\dist\\mcp-server\\server.js'),
  // A reused pid: 700's parent died and its pid 24084 now belongs to the shell born at 3000 — after 700 (born 2500).
  row(700, 24084, 'csrss.exe', 2500, null),
]
const json = (rows: unknown) => JSON.stringify(rows)

describe('parseWinProcessTable', () => {
  it('maps every field, epoch ms and CPU ms as computed in PowerShell', () => {
    const rows = parseWinProcessTable(json(TABLE))!
    expect(rows).toHaveLength(TABLE.length)
    expect(rows.find((r) => r.pid === 25820)).toEqual({
      pid: 25820, ppid: 24084, name: 'claude.exe', commandLine: 'claude  --resume bac425a3-4149-4584-8fd4-c3d15ba5ae9a',
      executablePath: 'C:\\Users\\me\\.local\\bin\\claude.exe', createdAt: 4000, workingSet: 1000, cpuMs: 5,
    })
    expect(rows.find((r) => r.pid === 4)?.commandLine).toBeNull()
  })

  it('cuts a parent link whose pid now names a process born after the child (Windows never reparents)', () => {
    const rows = parseWinProcessTable(json(TABLE))!
    expect(rows.find((r) => r.pid === 700)?.ppid).toBe(0)
    expect(rows.find((r) => r.pid === 25820)?.ppid).toBe(24084) // a real child keeps its parent
  })

  it('keeps the link when either creation time is unknown, or the parent is not listed', () => {
    const rows = parseWinProcessTable(json([row(10, 0, 'a', null), row(11, 10, 'b', 5), row(12, 99, 'c', 1), row(13, 11, 'd', null), row(14, 11, 'e', 5)]))!
    expect(rows.map((r) => r.ppid)).toEqual([0, 10, 99, 11, 11]) // equal times keep it too
  })

  it('a one-row answer (bare object) is a table; a BOM is ignored', () => {
    expect(parseWinProcessTable(`\uFEFF${json(row(4, 0, 'System', 1))}`)).toHaveLength(1)
  })

  it('anything that is not a usable table is null (unknown), never an empty table', () => {
    for (const bad of ['', '   ', 'not json', '[]', 'null', '42', '"x"', json([{ n: 'no pid' }]), '[{"p":1,'])
      expect(parseWinProcessTable(bad)).toBeNull()
  })

  it('the script is passed encoded (no argv quoting) and computes times in PowerShell', () => {
    expect(WIN_PROCESS_TABLE_ARGS.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    const script = Buffer.from(WIN_PROCESS_TABLE_ARGS[3], 'base64').toString('utf16le')
    expect(script).toContain('Get-CimInstance Win32_Process')
    expect(script).toContain('ToUnixTimeMilliseconds()')
    expect(script).toContain('ConvertTo-Json -InputObject $rows -Compress')
  })
})

describe('createWinProcessTable', () => {
  const clock = () => { let t = 0; return { now: () => t, tick: (ms: number) => { t += ms } } }
  /** A runner the test releases by hand, counting its starts. */
  const gated = (out = () => json(TABLE)) => {
    const s = { runs: 0, release: [] as Array<() => void> }
    const run = async () => { s.runs++; await new Promise<void>((r) => s.release.push(r)); return out() }
    return { s, run }
  }

  it('one spawn per window: concurrent and later callers inside the TTL share it', async () => {
    const c = clock()
    let runs = 0
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const table = createWinProcessTable({ now: c.now, ttlMs: 5000, selfPid: 25820, run: async () => { runs++; await gate; return json(TABLE) } })
    const a = table.read(), b = table.read()
    release()
    const [ra, rb] = await Promise.all([a, b])
    expect(runs).toBe(1)
    expect(ra).toBe(rb)
    expect(ra?.rows).toHaveLength(TABLE.length)
    c.tick(4999)
    expect(await table.read()).toBe(ra)
    expect(runs).toBe(1)
    c.tick(1)
    await table.read()
    expect(runs).toBe(2)
  })

  it('takenAt is when the read STARTED, not when it finished or when a caller got the cached table', async () => {
    const c = clock()
    c.tick(1_000_000)
    const { s, run } = gated()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run, log: () => {} })
    const p = table.read()
    c.tick(2900) // the 4 Oct listing: 2.9 s
    s.release[0]()
    expect((await p)?.takenAt).toBe(1_000_000)
    c.tick(3000)
    expect((await table.read())?.takenAt).toBe(1_000_000) // cached: still dated by its read's start
  })

  it('maxAgeMs: a cache younger than asked is reused; an older one triggers one read', async () => {
    const c = clock()
    let runs = 0
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run: async () => { runs++; return json(TABLE) } })
    const first = await table.read()
    c.tick(800)
    expect(await table.read({ maxAgeMs: 1000 })).toBe(first) // 0.8 s old: fresh enough for the readiness probe
    expect(runs).toBe(1)
    c.tick(400)
    const second = await table.read({ maxAgeMs: 1000 }) // 1.2 s old: too old for it
    expect(runs).toBe(2)
    expect(second).not.toBe(first)
    expect(second?.takenAt).toBe(1200)
    c.tick(3000)
    expect(await table.read()).toBe(second) // the 5 s default reuses the newer table
    expect(runs).toBe(2)
  })

  it('maxAgeMs: every caller that finds the cache too old shares ONE read, whatever age each asked for', async () => {
    const c = clock()
    const { s, run } = gated()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run })
    const p0 = table.read()
    s.release[0]()
    const old = await p0
    c.tick(6000)
    const waiting = [table.read({ maxAgeMs: 1000 }), table.read(), table.read({ maxAgeMs: 1000 }), table.read({ maxAgeMs: 250 })]
    expect(s.runs).toBe(2)
    s.release[1]()
    const got = await Promise.all(waiting)
    expect(s.runs).toBe(2)
    expect(new Set(got).size).toBe(1)
    expect(got[0]).not.toBe(old)
    expect(got[0]?.takenAt).toBe(6000)
  })

  it('a read in progress is joined, not doubled, even by a caller asking for a newer table than the cache', async () => {
    const c = clock()
    const { s, run } = gated()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run })
    const a = table.read()
    c.tick(1500)
    const b = table.read({ maxAgeMs: 1000 }) // no cache yet, a read in flight: it is the newest there will be
    expect(s.runs).toBe(1)
    s.release[0]()
    expect(await b).toBe(await a)
  })

  it('failure is null, never a rejection and never "no processes"; it is cached for the window too', async () => {
    const c = clock()
    let runs = 0
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run: async () => { runs++; throw new Error('spawn powershell.exe ETIMEDOUT') } })
    await expect(table.read()).resolves.toBeNull()
    await expect(table.read()).resolves.toBeNull()
    expect(runs).toBe(1)
    c.tick(1000)
    await table.read({ maxAgeMs: 1000 }) // a caller asking for 1 s retries after 1 s, not on every poll
    expect(runs).toBe(2)
    c.tick(5000)
    await table.read()
    expect(runs).toBe(3)
  })

  it('a failed read keeps the last good table for every caller it still satisfies; a caller asking for newer gets null', async () => {
    const c = clock()
    let fail = false
    let runs = 0
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, log: () => {}, run: async () => { runs++; if (fail) throw new Error('spawn powershell.exe ETIMEDOUT'); return json(TABLE) } })
    const good = await table.read() // lands at 0
    fail = true
    c.tick(1200)
    expect(await table.read({ maxAgeMs: 1000 })).toBeNull() // the gate's 1 s read fails (at 1.2 s)
    expect(runs).toBe(2)
    c.tick(500) // the good table is 1.7 s old, the failure 0.5 s
    expect(await table.read()).toBe(good) // archive / governor / runtime (5 s): the last good table, not "cannot tell"
    expect(await table.read({ maxAgeMs: 1000 })).toBeNull() // nothing that new exists, and the failure holds its window
    expect(runs).toBe(2)
    c.tick(500) // the failure is 1 s old: the 1 s caller retries, at the old rate
    expect(await table.read({ maxAgeMs: 1000 })).toBeNull()
    expect(runs).toBe(3)
    expect(await table.read()).toBe(good) // and the 5 s callers still get the last good one (2.2 s old)
    c.tick(2800) // the good table is 5 s old: too old for everyone
    expect(await table.read()).toBeNull()
    expect(runs).toBe(3) // the failure (2.8 s old) still holds the 5 s window: no spawn
    fail = false
    c.tick(2200)
    const next = await table.read()
    expect(next).not.toBe(good)
    expect(next?.takenAt).toBe(7200) // still the read's start
  })

  it('a table that does not list this process is incomplete: null', async () => {
    const table = createWinProcessTable({ selfPid: 31337, run: async () => json(TABLE) })
    expect(await table.read()).toBeNull()
  })

  it('an empty or garbled answer is null', async () => {
    expect(await createWinProcessTable({ selfPid: 1, run: async () => '' }).read()).toBeNull()
    expect(await createWinProcessTable({ selfPid: 1, run: async () => 'Get-CimInstance : Access denied' }).read()).toBeNull()
  })

  it('a read over 2 s is logged once with its duration and outcome; a quick one is not', async () => {
    const c = clock()
    const lines: string[] = []
    let ms = 0
    let fail = false
    const table = createWinProcessTable({
      now: c.now, selfPid: 25820, log: (l) => lines.push(l),
      run: async () => { c.tick(ms); if (fail) throw new Error('Command failed: powershell.exe ETIMEDOUT'); return json(TABLE) },
    })
    ms = 2000
    await table.read()
    expect(lines).toEqual([]) // exactly 2 s is not over 2 s
    c.tick(5000)
    ms = 2913
    await table.read()
    expect(lines).toEqual([`slow read: 2913 ms, ${TABLE.length} rows, source=powershell`])
    c.tick(5000)
    ms = 20_000
    fail = true
    await table.read()
    expect(lines[1]).toBe('slow read: 20000 ms, failed: Command failed: powershell.exe ETIMEDOUT, source=powershell')
    expect(lines).toHaveLength(2)
  })

  it("a failed read's line leaves out the encoded script execFile's message repeats", async () => {
    const c = clock()
    const lines: string[] = []
    const table = createWinProcessTable({
      now: c.now, selfPid: 25820, log: (l) => lines.push(l),
      run: async () => { c.tick(20_000); throw new Error(`Command failed: powershell.exe ${WIN_PROCESS_TABLE_ARGS.join(' ')}\nstderr text`) },
    })
    await table.read()
    expect(lines).toEqual(['slow read: 20000 ms, failed: Command failed: powershell.exe -NoProfile -NonInteractive -EncodedCommand …, source=powershell'])
  })

  it('by default (the shared instance has no log of its own) a slow read goes to the app log, which writes main.log', async () => {
    // Main-process console output never reaches main.log on an installed build; the electron-log logger does.
    appLog.lines.length = 0
    appLog.scopes.length = 0
    const c = clock()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run: async () => { c.tick(3100); return json(TABLE) } })
    await table.read()
    expect(appLog.scopes).toEqual(['win-process-table'])
    expect(appLog.lines).toEqual([`warn slow read: 3100 ms, ${TABLE.length} rows, source=powershell`])
  })
})

// Health and other advisory readers must not wait 1–25 s for PowerShell (perf plan A4, §01 Problem 2).
describe('sources: native or PowerShell behind one reader', () => {
  const clock = () => { let t = 0; return { now: () => t, tick: (ms: number) => { t += ms } } }
  const rows = () => parseWinProcessTable(json(TABLE))!
  /** A source whose name the test flips (the fallback switching over) and whose reads it counts. */
  const switching = (name: 'native' | 'powershell' = 'native') => {
    const s = { name, reads: 0, misses: 0, fail: false, ms: 0, tick: (_ms: number) => {} }
    const source: WinTableSource = {
      name: () => s.name,
      read: async () => { s.reads++; s.tick(s.ms); if (s.fail) throw new Error('timed out after 5000 ms'); s.misses += 3; return rows() },
      takeStats: () => { const m = s.misses; s.misses = 0; return { cmdlineMisses: m } },
    }
    return { s, source }
  }

  it('the native source gets the 2 s window; PowerShell keeps 5 s, and the window follows a switch', async () => {
    const c = clock()
    const { s, source } = switching()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, source, log: () => {} })
    await table.read()
    c.tick(NATIVE_TTL_MS - 1)
    await table.read()
    expect(s.reads).toBe(1)
    c.tick(1)
    await table.read()
    expect(s.reads).toBe(2)
    s.name = 'powershell' // backing off after a native failure
    c.tick(NATIVE_TTL_MS)
    await table.read()
    expect(s.reads).toBe(2) // 2 s old: inside PowerShell's 5 s
    c.tick(TTL_MS - NATIVE_TTL_MS)
    await table.read()
    expect(s.reads).toBe(3)
  })

  it('the incomplete check applies to every source: a native table without this process is null', async () => {
    const { source } = switching()
    expect(await createWinProcessTable({ selfPid: 31337, source }).read()).toBeNull()
  })

  it('a slow read names its source', async () => {
    const c = clock()
    const lines: string[] = []
    const { s, source } = switching()
    s.tick = c.tick
    s.ms = 2500
    await createWinProcessTable({ now: c.now, selfPid: 25820, source, log: (l) => lines.push(l) }).read()
    expect(lines).toEqual([`slow read: 2500 ms, ${TABLE.length} rows, source=native`])
  })

  it('every 10 min one info line: reads, p50/p95/max, failures, cmdline misses, the sources that answered', async () => {
    const c = clock()
    const info: string[] = []
    const { s, source } = switching()
    s.tick = c.tick
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, source, log: () => {}, info: (l) => info.push(l) })
    for (const ms of [8, 12, 9, 40, 11, 10, 7, 10, 9, 250]) {
      s.ms = ms
      await table.read()
      c.tick(30_000)
    }
    expect(info).toEqual([])
    s.fail = true
    s.name = 'powershell'
    s.ms = 5
    c.tick(STATS_EVERY_MS)
    await table.read() // lands past the 10 min mark: writes the line
    expect(info).toEqual([`reads=11 p50/p95/max=10/250/250 ms, failed=1, cmdline misses=30, source=native+powershell`])
    s.fail = false
    c.tick(60_000)
    await table.read()
    expect(info).toHaveLength(1) // the next window starts at that line
  })
})

// perf plan C14: an account move's boundary check must not see a task that ended a moment ago as running.
describe('startedAfter: only a read started at or after the ask answers it', () => {
  const clock = () => { let t = 0; return { now: () => t, tick: (ms: number) => { t += ms } } }
  const gated = () => {
    const s = { runs: 0, release: [] as Array<() => void> }
    const run = async () => { s.runs++; await new Promise<void>((r) => s.release.push(r)); return json(TABLE) }
    return { s, run }
  }
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('a cached table read before the ask is not reused, however young: one new read', async () => {
    const c = clock()
    let runs = 0
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run: async () => { runs++; return json(TABLE) } })
    const old = await table.read()
    c.tick(100)
    const got = await table.read({ startedAfter: c.now() })
    expect(runs).toBe(2)
    expect(got).not.toBe(old)
    expect(got?.takenAt).toBe(100)
    expect(await table.read()).toBe(got) // and it refreshes the window for ordinary callers
    expect(await table.read({ startedAfter: 100 })).toBe(got) // a read started at the ask answers it
  })

  it('a read in progress that started before the ask is waited out, then ONE new read serves every such ask', async () => {
    const c = clock()
    const { s, run } = gated()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run, log: () => {} })
    const early = table.read()
    c.tick(500)
    const a = table.read({ startedAfter: c.now() })
    const b = table.read({ startedAfter: c.now() })
    expect(s.runs).toBe(1) // never two reads at once
    s.release[0]()
    const first = await early
    await settle()
    expect(s.runs).toBe(2)
    s.release[1]()
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toBe(rb)
    expect(ra).not.toBe(first)
    expect(ra?.takenAt).toBe(500)
  })

  it('a read in progress that started at or after the ask is joined', async () => {
    const c = clock()
    const { s, run } = gated()
    const table = createWinProcessTable({ now: c.now, selfPid: 25820, run, log: () => {} })
    const asked = c.now()
    const p = table.read()
    const fresh = table.read({ startedAfter: asked })
    s.release[0]()
    expect(await fresh).toBe(await p)
    expect(s.runs).toBe(1)
  })
})

describe('appWinTableSource: who answers the app table', () => {
  const ps: WinTableSource = { name: () => 'powershell', read: async () => null }

  it('HW_PROCESS_TABLE=powershell forces the old path, even where the native reader is available', () => {
    const src = appWinTableSource({ HW_PROCESS_TABLE: 'powershell' }, { fallback: ps, available: () => true, createWorker: () => { throw new Error('no worker expected') } })
    expect(src.name()).toBe('powershell')
    expect(src.health()).toMatchObject({ source: 'powershell', reason: 'HW_PROCESS_TABLE=powershell' })
  })

  it('otherwise the native reader answers where it is available', () => {
    expect(appWinTableSource({}, { fallback: ps, available: () => true }).name()).toBe('native')
    expect(appWinTableSource({}, { fallback: ps, available: () => false }).name()).toBe('powershell')
  })

  it('in a test run there is no built worker next to this file: PowerShell', () => {
    expect(appWinTableSource({}, { fallback: ps }).name()).toBe('powershell')
  })
})
