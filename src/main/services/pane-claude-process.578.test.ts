import { describe, expect, it } from 'vitest'
import { censusMismatch, identityMismatch, parsePidRows, readProcessTable, sameIdentity, ownerChain, type ProcIdentity, type ProcRow } from './pane-claude-process'
import { lstartMs, parseProcessSnapshot } from './process-snapshot'

// 578 r2: the census reads `lstart`, so both sides of a first binding are absolute and must be equal. A late `ps` has no
// estimate to throw off, and a reused pid has no window to start inside. The end-to-end run under a late `ps` is
// pty-manager-census-load.578.test.ts.
const row = (pid: number, ppid: number, startedAt?: number): [number, ProcRow] => [pid, { pid, ppid, args: 'x', ...(startedAt !== undefined ? { startedAt } : {}) }]
const live = (claudeStart: number, shellStart = 900_000) => new Map([row(6000, 4242, claudeStart), row(4242, 1, shellStart)])
const census: ProcIdentity[] = [{ pid: 6000, ppid: 4242, startedAt: 1_000_000 }, { pid: 4242, ppid: 1, startedAt: 900_000 }]
const shell = (claudeStart: number) => new Map<number, ProcRow>([
  [6000, { pid: 6000, ppid: 4242, args: 'claude', startedAt: claudeStart }],
  [4242, { pid: 4242, ppid: 1, args: '/bin/zsh -l', startedAt: 900_000 }],
])

describe('578 r2: the census compare is exact', () => {
  it('the review\'s case: a pid reused under the same parent 5 s later is another process', () => {
    expect(censusMismatch(census, shell(1_005_000), 4242, 6000)).toBe('pid 6000 started 5000 ms from the earlier read')
  })

  it('one whole second apart, on either side, is another process: nothing is tolerated', () => {
    expect(sameIdentity(census, live(1_001_000))).toBe(false)
    expect(sameIdentity(census, live(999_000))).toBe(false)
    expect(sameIdentity(census, live(1_000_000))).toBe(true)
  })

  it('every link is held to it, the terminal included', () => {
    expect(sameIdentity(census, live(1_000_000, 901_000))).toBe(false)
  })

  it('a census row with no start time proves nothing, on either side', () => {
    expect(sameIdentity([{ pid: 6000, ppid: 4242 }, census[1]], live(1_000_000))).toBe(false)
    expect(sameIdentity(census, new Map([row(6000, 4242), row(4242, 1, 900_000)]))).toBe(false)
    expect(sameIdentity(census, live(NaN))).toBe(false)
  })
})

describe('578: the refusal names what failed', () => {
  it('names the link and the clause', () => {
    expect(identityMismatch([], live(1_000_000))).toBe('no chain to compare')
    expect(identityMismatch(census, new Map([row(4242, 1, 900_000)]))).toBe('pid 6000 is gone')
    expect(identityMismatch(census, new Map([row(6000, 5555, 1_000_000), row(4242, 1, 900_000)]))).toBe('pid 6000 has parent 5555, expected 4242')
    expect(identityMismatch(census, new Map([row(6000, 4242), row(4242, 1, 900_000)]))).toBe('pid 6000 has no start time')
    expect(identityMismatch(census, live(1_060_000))).toBe('pid 6000 started 60000 ms from the earlier read')
    expect(identityMismatch(census, live(1_000_000))).toBeNull()
  })

  it('censusMismatch adds the chain length and an agent above the caller', () => {
    expect(censusMismatch(census, new Map([row(6000, 7777, 1_000_000), row(4242, 1, 900_000)]), 4242, 6000)).toBe('1 links, the census showed 2')
    expect(censusMismatch(census, new Map([[6000, { pid: 6000, ppid: 4242, args: 'claude', startedAt: 1_000_000 }], [4242, { pid: 4242, ppid: 1, args: 'codex', startedAt: 900_000 }]]), 4242, 6000)).toBe('an agent runs above it')
    expect(censusMismatch([], new Map(), 4242, 6000)).toBe('no chain to compare')
    expect(censusMismatch(census, shell(1_000_000), 4242, 6000)).toBeNull()
  })
})

describe('578 r2: the census row carries lstart', () => {
  const at = Date.UTC(2026, 9, 7, 5, 41, 0)
  const line = (start: string, comm: string) => `   20     1    20    -1   0.6   1234       01:22 ${start}     ${comm}`

  it('reads it as UTC, with a padded day, and keeps a comm with spaces', () => {
    const [got] = parseProcessSnapshot(line('Wed Oct  7 05:41:00 2026', '/Applications/Google Chrome Helper'), '')
    expect(got).toMatchObject({ pid: 20, elapsed: '01:22', startedAt: at, comm: '/Applications/Google Chrome Helper' })
  })

  it('a census row and a pid-specific row of one process read the same', () => {
    const [census] = parseProcessSnapshot(line('Wed Oct  7 05:41:00 2026', 'claude'), '')
    expect(parsePidRows('   20     1 Wed Oct  7 05:41:00 2026     claude --resume x\n').get(20)?.startedAt).toBe(census.startedAt)
  })

  it('a row with `-` or no lstart stays a row, with no start time: other readers still need it', () => {
    const [dash] = parseProcessSnapshot(line('-', 'claude'), '')
    expect(dash.comm).toBe('claude')
    expect(dash.startedAt).toBeUndefined()
    const [none] = parseProcessSnapshot('20 1 20 -1 0.6 1234 01:22 claude', '')
    expect(none.comm).toBe('claude')
    expect(none.startedAt).toBeUndefined()
  })

  it('an unknown month or a bad value is no start time, never a guess', () => {
    expect(lstartMs('Wed Foo  7 05:41:00 2026')).toBeUndefined()
    expect(lstartMs('nonsense')).toBeUndefined()
    expect(lstartMs('Wed Oct  7 05:41:00 2026')).toBe(at)
  })
})

describe.skipIf(process.platform === 'win32')('578 r2: on the real `ps`', () => {
  it('the census and a pid-specific read print one start for this process and its parent', async () => {
    const census = await readProcessTable({ fresh: true })
    const nominated = ownerChain(census, process.ppid, process.pid)
    expect(nominated.map((c) => c.pid)).toEqual([process.pid, process.ppid])
    expect(nominated.every((c) => Number.isFinite(c.startedAt))).toBe(true)
    expect(identityMismatch(nominated, await readProcessTable({ pids: nominated.map((c) => c.pid) }))).toBeNull()
  })
})
