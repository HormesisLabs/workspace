import { spawn } from 'child_process'
import { realpathSync } from 'fs'
import { createRequire } from 'module'
import { describe, expect, it, vi } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'
import { bindKoffi, createNtSnapshotter, cutStaleParents, DETAIL_RETRY_YOUNGER_MS, filetimeToEpochMs, parseProcessInformation, SPI, STATUS_INFO_LENGTH_MISMATCH, type NtApi } from './win-native-table-ntqsi'

const EPOCH_FT = 116444736000000000n
const ft = (epochMs: number): bigint => EPOCH_FT + BigInt(epochMs) * 10000n

interface FixtureProc { pid: number; ppid: number; name: string; created: number; userMs?: number; kernelMs?: number; ws?: number }

/** A SystemProcessInformation answer as the kernel lays it out: entries chained by NextEntryOffset, each ImageName
 *  pointing at its UTF-16 text later in the same buffer. `base` is the address the buffer pretends to live at. */
function fixture(procs: FixtureProc[], base = 0x7ff0_0000_0000n): { buf: Buffer; length: number; base: bigint } {
  const ENTRY = 256
  const names = procs.map((p) => Buffer.from(p.name, 'utf16le'))
  const length = procs.length * ENTRY + names.reduce((n, b) => n + b.length + 8, 0)
  const buf = Buffer.alloc(length + 64) // slack past `length`, as in a real reusable buffer
  let text = procs.length * ENTRY
  procs.forEach((p, i) => {
    const off = i * ENTRY
    buf.writeUInt32LE(i === procs.length - 1 ? 0 : ENTRY, off + SPI.nextEntryOffset)
    buf.writeBigInt64LE(p.created ? ft(p.created) : 0n, off + SPI.createTime)
    buf.writeBigInt64LE(BigInt(p.userMs ?? 0) * 10000n, off + SPI.userTime)
    buf.writeBigInt64LE(BigInt(p.kernelMs ?? 0) * 10000n, off + SPI.kernelTime)
    buf.writeUInt16LE(names[i].length, off + SPI.imageNameLength)
    buf.writeUInt16LE(names[i].length + 2, off + SPI.imageNameLength + 2)
    buf.writeBigUInt64LE(names[i].length ? base + BigInt(text) : 0n, off + SPI.imageNameBuffer)
    buf.writeBigUInt64LE(BigInt(p.pid), off + SPI.uniqueProcessId)
    buf.writeBigUInt64LE(BigInt(p.ppid), off + SPI.inheritedFromUniqueProcessId)
    buf.writeBigUInt64LE(BigInt(p.ws ?? 0), off + SPI.workingSetSize)
    names[i].copy(buf, text)
    text += names[i].length + 8
  })
  return { buf, length, base }
}

// HW main → cmd.exe → claude.exe, plus the two processes the kernel leaves unnamed and a reused-pid orphan.
const PROCS: FixtureProc[] = [
  { pid: 0, ppid: 0, name: '', created: 0 },
  { pid: 4, ppid: 0, name: '', created: 1000 },
  { pid: 12448, ppid: 900, name: 'Hormesis Workspace.exe', created: 2000 },
  { pid: 24084, ppid: 12448, name: 'cmd.exe', created: 3000 },
  { pid: 25820, ppid: 24084, name: 'claude.exe', created: 4000, userMs: 1500, kernelMs: 250, ws: 329_633_792 },
  { pid: 700, ppid: 24084, name: 'csrss.exe', created: 2500 },
]

describe('parseProcessInformation: the kernel buffer walk (every OS, from a fixture)', () => {
  it('reads pid, ppid, name, creation time, CPU and working set at the x64 offsets', () => {
    const { buf, length, base } = fixture(PROCS)
    const rows = parseProcessInformation(buf, length, base)!
    expect(rows.map((r) => r.pid)).toEqual([0, 4, 12448, 24084, 25820, 700])
    expect(rows[4]).toEqual({ pid: 25820, ppid: 24084, name: 'claude.exe', createTime: ft(4000), createdAt: 4000, cpuMs: 1750, workingSet: 329_633_792 })
  })

  it("names the two processes the kernel leaves unnamed as CIM does; the idle process's zero time is unknown", () => {
    const { buf, length, base } = fixture(PROCS)
    const rows = parseProcessInformation(buf, length, base)!
    expect(rows.slice(0, 2).map((r) => [r.name, r.createdAt])).toEqual([['System Idle Process', null], ['System', 1000]])
  })

  it('reads names through their pointers, wherever the buffer lives', () => {
    const { buf, length, base } = fixture(PROCS, 0x1f4_ca73_6040n)
    expect(parseProcessInformation(buf, length, base)!.map((r) => r.name)).toContain('Hormesis Workspace.exe')
  })

  it('a broken buffer is null (unknown), never a partial table', () => {
    const shorten = fixture(PROCS)
    expect(parseProcessInformation(shorten.buf, 3 * 256 + 100, shorten.base)).toBeNull() // the 4th entry runs past the end

    const wild = fixture(PROCS)
    wild.buf.writeBigUInt64LE(wild.base + 10_000_000n, 2 * 256 + SPI.imageNameBuffer) // a name outside the buffer
    expect(parseProcessInformation(wild.buf, wild.length, wild.base)).toBeNull()

    const below = fixture(PROCS)
    below.buf.writeBigUInt64LE(below.base - 8n, 2 * 256 + SPI.imageNameBuffer) // a name before it
    expect(parseProcessInformation(below.buf, below.length, below.base)).toBeNull()

    const loop = fixture(PROCS)
    loop.buf.writeUInt32LE(16, 256 + SPI.nextEntryOffset) // a next offset that cannot hold an entry
    expect(parseProcessInformation(loop.buf, loop.length, loop.base)).toBeNull()

    expect(parseProcessInformation(Buffer.alloc(100), 100, 0n)).toBeNull()
  })

  it('filetimeToEpochMs: 100 ns ticks since 1601 to epoch ms; zero is unknown', () => {
    expect(filetimeToEpochMs(ft(1_791_755_391_604))).toBe(1_791_755_391_604)
    expect(filetimeToEpochMs(0n)).toBeNull()
  })

  it('cutStaleParents: a parent pid now owned by a process born after the child is cut; unknown times keep the link', () => {
    const rows = cutStaleParents([
      { pid: 24084, ppid: 12448, createdAt: 3000 },
      { pid: 700, ppid: 24084, createdAt: 2500 },
      { pid: 701, ppid: 24084, createdAt: null },
      { pid: 702, ppid: 24084, createdAt: 3500 },
    ])
    expect(rows.map((r) => r.ppid)).toEqual([12448, 0, 24084, 24084])
  })
})

describe('createNtSnapshotter: command lines read once per process instance (fake NtApi)', () => {
  const api = (procs: FixtureProc[], opts: { needed?: number; status?: number } = {}) => {
    const calls = { query: [] as number[], detail: [] as number[] }
    const unreadable = new Set<number>()
    const a: NtApi & { procs: FixtureProc[]; unreadable: Set<number>; calls: typeof calls } = {
      procs,
      unreadable,
      calls,
      querySystem(buf) {
        calls.query.push(buf.length)
        const f = fixture(a.procs, 0n)
        if (opts.status) return { status: opts.status, needed: 0 }
        if (buf.length < (opts.needed ?? 0) || buf.length < f.length) return { status: STATUS_INFO_LENGTH_MISMATCH | 0, needed: Math.max(opts.needed ?? 0, f.length) }
        f.buf.copy(buf, 0, 0, f.length)
        return { status: 0, needed: f.length }
      },
      address: () => 0n,
      detail(pid) {
        calls.detail.push(pid)
        if (unreadable.has(pid)) return null
        return { commandLine: `cmd of ${pid}`, executablePath: `C:\\bin\\${pid}.exe` }
      },
    }
    return a
  }

  it('fills command line and exe path, and asks only for (pid, creation time) pairs not seen before', () => {
    const a = api(PROCS)
    const s = createNtSnapshotter(a, () => 100_000)
    const first = s.snapshot()
    expect(first.cmdlineMisses).toBe(PROCS.length)
    expect(a.calls.detail).toEqual([12448, 24084, 25820, 700]) // pids 0 and 4 are never opened
    expect(first.rows.find((r) => r.pid === 25820)).toMatchObject({ commandLine: 'cmd of 25820', executablePath: 'C:\\bin\\25820.exe', createdAt: 4000 })
    expect(first.rows.find((r) => r.pid === 4)).toMatchObject({ commandLine: null, executablePath: null })
    expect(first.rows.find((r) => r.pid === 700)?.ppid).toBe(0) // the stale-parent cut runs here too

    const second = s.snapshot()
    expect(second.cmdlineMisses).toBe(0)
    expect(a.calls.detail).toHaveLength(4)

    // The same pid reused by a new process is a new instance: read again.
    a.procs = PROCS.map((p) => (p.pid === 25820 ? { ...p, created: 9000 } : p))
    expect(s.snapshot().cmdlineMisses).toBe(1)
    expect(a.calls.detail.slice(4)).toEqual([25820])
  })

  it('an unreadable process is cached once it is old; a young one is asked again (it may be mid-creation)', () => {
    const t = 100_000
    const young = { pid: 31000, ppid: 25820, name: 'node.exe', created: t - DETAIL_RETRY_YOUNGER_MS + 1000 }
    const a = api([...PROCS, young])
    a.unreadable.add(700).add(31000)
    const s = createNtSnapshotter(a, () => t)
    expect(s.snapshot().rows.find((r) => r.pid === 31000)?.commandLine).toBeNull()
    a.unreadable.delete(31000)
    const next = s.snapshot()
    expect(next.rows.find((r) => r.pid === 31000)?.commandLine).toBe('cmd of 31000')
    expect(a.calls.detail.filter((p) => p === 700)).toHaveLength(1) // old and unreadable: asked once
  })

  it('forgets processes that are gone', () => {
    const a = api(PROCS)
    const s = createNtSnapshotter(a, () => 100_000)
    s.snapshot()
    a.procs = PROCS.filter((p) => p.pid !== 24084)
    s.snapshot()
    a.procs = PROCS
    expect(s.snapshot().cmdlineMisses).toBe(1)
  })

  it('grows its buffer when the kernel says it is too small', () => {
    const a = api(PROCS, { needed: 3 << 20 })
    const s = createNtSnapshotter(a, () => 100_000)
    expect(s.snapshot().rows).toHaveLength(PROCS.length)
    expect(a.calls.query[0]).toBe(1 << 20)
    expect(a.calls.query[1]).toBeGreaterThanOrEqual(3 << 20)
    s.snapshot()
    expect(a.calls.query.at(-1)).toBe(a.calls.query[1]) // reused, never shrunk
  })

  it('a failing NTSTATUS throws (a failed read upstream)', () => {
    const s = createNtSnapshotter(api(PROCS, { status: 0xC0000022 | 0 }))
    expect(() => s.snapshot()).toThrow('status 0xc0000022')
  })
})

it('closes a reused process handle without attaching its command line to the older snapshot row', () => {
  const close = vi.fn()
  const command = vi.fn(() => 1)
  const functions: Record<string, (...args: unknown[]) => unknown> = {
    OpenProcess: () => 123,
    CloseHandle: close,
    GetProcessTimes: (_handle, created) => { (created as Buffer).writeBigInt64LE(ft(4001)); return true },
    NtQueryInformationProcess: command,
    NtQuerySystemInformation: vi.fn(),
    QueryFullProcessImageNameW: vi.fn(),
  }
  const api = bindKoffi({
    address: () => 0n,
    load: () => ({ func: (signature) => functions[signature.match(/(\w+)\(/)![1]] }),
  })
  expect(api.detail(25820, ft(4000))).toBeNull()
  expect(close).toHaveBeenCalledWith(123)
  expect(command).not.toHaveBeenCalled()
})

// The real calls, on this machine (perf plan B1 tests). koffi loads from node_modules here, as in the worker.
describe.runIf(process.platform === 'win32' && process.arch === 'x64')('Windows: the real NtQuerySystemInformation read', () => {
  const snapshotter = () => createNtSnapshotter(bindKoffi(createRequire(import.meta.url)('koffi')))

  it('lists this process with its real parent and creation time', () => {
    const { rows } = snapshotter().snapshot()
    const self = rows.find((r) => r.pid === process.pid)!
    expect(self.ppid).toBe(process.ppid)
    const bornAbout = Date.now() - process.uptime() * 1000
    expect(Math.abs(self.createdAt! - bornAbout)).toBeLessThan(5_000)
    expect(self.name.toLowerCase()).toMatch(/\.exe$/)
    // The kernel names the real file; process.execPath may go through a link (nvm-windows makes one of nodejs).
    expect(self.executablePath?.toLowerCase()).toBe(realpathSync.native(process.execPath).toLowerCase())
    expect(rows.length).toBeGreaterThan(20)
  })

  it('reads a command line longer than 512 characters in full', async () => {
    const marker = `hw-native-table-marker-${process.pid}-${'x'.repeat(700)}`
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', marker], { stdio: 'ignore', windowsHide: true, env: hermeticEnv(process.env) })
    try {
      await new Promise((r) => setTimeout(r, 300))
      const row = snapshotter().snapshot().rows.find((r) => r.pid === child.pid)!
      expect(row.ppid).toBe(process.pid)
      expect(row.commandLine).toContain(marker)
      expect(row.commandLine!.length).toBeGreaterThan(512)
    } finally {
      child.kill()
    }
  })

  it('a warm read takes well under 200 ms', () => {
    const s = snapshotter()
    s.snapshot()
    const t = performance.now()
    s.snapshot()
    expect(performance.now() - t).toBeLessThan(200)
  })
})
