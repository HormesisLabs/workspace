import type { WinProcess } from './win-process-table'

/**
 * The Windows process table read in-process (perf plan B1, §01 Option A): one `NtQuerySystemInformation(
 * SystemProcessInformation)` gives pid, ppid, name, creation time, CPU time and working set for every process in
 * ~10 ms, where PowerShell + CIM took 1.2–2.6 s. Command line and exe path cost one `OpenProcess` each, so they are read
 * only for (pid, creation time) pairs not seen before: a process's command line never changes.
 *
 * This module runs inside the worker (`win-native-table.worker.ts`) and in tests; it never imports Electron or the app
 * log. The walk over the kernel's buffer is pure (`parseProcessInformation`), so a fixture covers it on every OS.
 */

/** x64 offsets in SYSTEM_PROCESS_INFORMATION, checked against Get-Process and CIM on Windows 11 (§01). Stable since
 *  Vista; .NET's Process.GetProcesses reads the same struct. ARM64 shares the LP64 layout (not verified). */
export const SPI = {
  nextEntryOffset: 0,
  createTime: 32,
  userTime: 40,
  kernelTime: 48,
  imageNameLength: 56,
  imageNameBuffer: 64,
  uniqueProcessId: 80,
  inheritedFromUniqueProcessId: 88,
  workingSetSize: 144,
  /** The last field read ends here: an entry shorter than this is a broken buffer. */
  minEntry: 152,
} as const

export const STATUS_INFO_LENGTH_MISMATCH = 0xC0000004
const SYSTEM_PROCESS_INFORMATION = 5
const PROCESS_COMMAND_LINE_INFORMATION = 60
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
/** FILETIME of the Unix epoch (100 ns ticks since 1601). */
const EPOCH_FILETIME = 116444736000000000n

/** A FILETIME (100 ns since 1601) as epoch ms; 0 (the idle process) is unknown. */
export function filetimeToEpochMs(ft: bigint): number | null {
  return ft > EPOCH_FILETIME ? Number((ft - EPOCH_FILETIME) / 10000n) : null
}

/** A row before its command line is known: what NtQSI alone says. `createTime` is the raw FILETIME, the cache key. */
export interface SpiRow {
  pid: number
  ppid: number
  name: string
  createTime: bigint
  createdAt: number | null
  cpuMs: number
  workingSet: number
}

/** Names the kernel leaves empty. CIM's names, so both sources agree. */
const UNNAMED: Record<number, string> = { 0: 'System Idle Process', 4: 'System' }

/**
 * Pure: walk `length` bytes of a SystemProcessInformation answer. `base` is the buffer's address, because each entry's
 * ImageName points into the same buffer. Every offset is bounds-checked: an entry that runs past the end, a next
 * offset that does not move forward, or a name outside the buffer makes the whole answer null (unknown), never a
 * partial table.
 */
export function parseProcessInformation(buf: Buffer, length: number, base: bigint): SpiRow[] | null {
  const end = Math.min(length, buf.length)
  const rows: SpiRow[] = []
  let off = 0
  for (;;) {
    if (off + SPI.minEntry > end) return null
    const pid = Number(buf.readBigUInt64LE(off + SPI.uniqueProcessId))
    const nameBytes = buf.readUInt16LE(off + SPI.imageNameLength)
    let name = ''
    if (nameBytes > 0) {
      const at = buf.readBigUInt64LE(off + SPI.imageNameBuffer) - base
      if (at < 0n || at + BigInt(nameBytes) > BigInt(end) || nameBytes % 2 !== 0) return null
      name = buf.toString('utf16le', Number(at), Number(at) + nameBytes)
    }
    const createTime = buf.readBigInt64LE(off + SPI.createTime)
    rows.push({
      pid,
      ppid: Number(buf.readBigUInt64LE(off + SPI.inheritedFromUniqueProcessId)),
      name: name || UNNAMED[pid] || '',
      createTime,
      createdAt: filetimeToEpochMs(createTime),
      cpuMs: Number((buf.readBigInt64LE(off + SPI.userTime) + buf.readBigInt64LE(off + SPI.kernelTime)) / 10000n),
      workingSet: Number(buf.readBigUInt64LE(off + SPI.workingSetSize)),
    })
    const next = buf.readUInt32LE(off + SPI.nextEntryOffset)
    if (next === 0) break
    if (next < SPI.minEntry) return null
    off += next
  }
  return rows.length > 0 ? rows : null
}

/**
 * Cut a parent link whose pid now names a process born AFTER the child (see `WinProcess.ppid`): Windows never
 * reparents an orphan. Kept when either creation time is unknown. Shared by both sources. Mutates and returns `rows`.
 */
export function cutStaleParents<T extends { pid: number; ppid: number; createdAt: number | null }>(rows: T[]): T[] {
  const born = new Map(rows.map((r) => [r.pid, r.createdAt]))
  for (const r of rows) {
    if (r.pid === r.ppid) continue
    const parentBorn = born.get(r.ppid)
    if (parentBorn != null && r.createdAt != null && parentBorn > r.createdAt) r.ppid = 0
  }
  return rows
}

/** The command line and exe path of one process instance; null = may not be read (system, protected, other user). */
export interface ProcessDetail { commandLine: string | null; executablePath: string | null }

export interface NativeSnapshot {
  rows: WinProcess[]
  /** Processes whose command line was read this time (not cached): the cost driver after the first read. */
  cmdlineMisses: number
}

/** The four calls the snapshot needs. Real ones come from koffi (`bindKoffi`); tests may pass fakes. */
export interface NtApi {
  /** NtQuerySystemInformation(SystemProcessInformation) into `buf`; returns the NTSTATUS and the length it needs. */
  querySystem(buf: Buffer): { status: number; needed: number }
  address(buf: Buffer): bigint
  /** Command line and exe path of `pid`, or null when it cannot be opened. Closes its handle itself. */
  detail(pid: number, createTime: bigint): ProcessDetail | null
}

/** A process that could not be read is cached only once it is this old: one caught mid-creation may answer next time. */
export const DETAIL_RETRY_YOUNGER_MS = 5_000
/** First size of the reusable NtQSI buffer; it grows on STATUS_INFO_LENGTH_MISMATCH and never shrinks. */
const INITIAL_BUFFER = 1 << 20

/**
 * A snapshotter holding the NtQSI buffer and the detail cache between reads. `snapshot()` throws on an NTSTATUS
 * failure or an unparseable buffer: the main side turns any throw into a failed read (null).
 */
export function createNtSnapshotter(api: NtApi, now: () => number = () => Date.now()) {
  let buf = Buffer.alloc(INITIAL_BUFFER)
  const details = new Map<string, ProcessDetail>()
  return {
    snapshot(): NativeSnapshot {
      let answer = api.querySystem(buf)
      // The table grows between the size answer and the next call: retry with headroom, a bounded number of times.
      for (let i = 0; answer.status >>> 0 === STATUS_INFO_LENGTH_MISMATCH && i < 4; i++) {
        buf = Buffer.alloc(Math.max(buf.length * 2, answer.needed + (256 << 10)))
        answer = api.querySystem(buf)
      }
      if (answer.status >>> 0 !== 0) throw new Error(`NtQuerySystemInformation: status 0x${(answer.status >>> 0).toString(16)}`)
      const spi = parseProcessInformation(buf, answer.needed, api.address(buf))
      if (!spi) throw new Error('NtQuerySystemInformation: unparseable buffer')
      const t = now()
      const seen = new Set<string>()
      let cmdlineMisses = 0
      const rows: WinProcess[] = spi.map((r) => {
        const key = `${r.pid}:${r.createTime}`
        seen.add(key)
        let d = details.get(key)
        if (!d) {
          cmdlineMisses++
          // The idle and System processes have no user-mode command line; skip the open.
          const read = r.pid <= 4 ? null : api.detail(r.pid, r.createTime)
          d = read ?? { commandLine: null, executablePath: null }
          if (read?.commandLine || r.createdAt == null || t - r.createdAt >= DETAIL_RETRY_YOUNGER_MS) details.set(key, d)
        }
        return { pid: r.pid, ppid: r.ppid, name: r.name, commandLine: d.commandLine, executablePath: d.executablePath, createdAt: r.createdAt, workingSet: r.workingSet, cpuMs: r.cpuMs }
      })
      for (const key of details.keys()) if (!seen.has(key)) details.delete(key)
      return { rows: cutStaleParents(rows), cmdlineMisses }
    },
  }
}

/** The minimal koffi surface used here (the package's own types are not imported, so this file loads anywhere). */
interface Koffi {
  load(path: string): { func(signature: string): (...args: unknown[]) => unknown }
  address(value: unknown): bigint
}

/**
 * The real calls through koffi. Command line: NtQueryInformationProcess(ProcessCommandLineInformation) writes a
 * UNICODE_STRING header whose buffer points into the same output buffer. Exe path: QueryFullProcessImageNameW.
 * Every handle is closed in `finally`.
 */
export function bindKoffi(koffi: Koffi): NtApi {
  const ntdll = koffi.load('ntdll.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const NtQuerySystemInformation = ntdll.func('int32 __stdcall NtQuerySystemInformation(int32 cls, void *buf, uint32 len, _Out_ uint32 *ret)')
  const NtQueryInformationProcess = ntdll.func('int32 __stdcall NtQueryInformationProcess(void *handle, int32 cls, void *buf, uint32 len, _Out_ uint32 *ret)')
  const OpenProcess = kernel32.func('void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)')
  const GetProcessTimes = kernel32.func('bool __stdcall GetProcessTimes(void *handle, void *created, void *exit, void *kernel, void *user)')
  const times = Array.from({ length: 4 }, () => Buffer.alloc(8))
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *handle)')
  const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void *handle, uint32 flags, void *buf, _Inout_ uint32 *size)')
  let cmdBuf = Buffer.alloc(8 << 10)
  const exeBuf = Buffer.alloc(32 << 10) // 32 KB: 16 K UTF-16 units, the longest NT path
  const commandLine = (handle: unknown): string | null => {
    for (let i = 0; i < 3; i++) {
      const ret = [0]
      const status = (NtQueryInformationProcess(handle, PROCESS_COMMAND_LINE_INFORMATION, cmdBuf, cmdBuf.length, ret) as number) >>> 0
      if (status === STATUS_INFO_LENGTH_MISMATCH || status === 0x80000005 /* BUFFER_OVERFLOW */) {
        cmdBuf = Buffer.alloc(Math.max(cmdBuf.length * 2, ret[0] + 64))
        continue
      }
      if (status !== 0) return null
      const bytes = cmdBuf.readUInt16LE(0)
      if (bytes === 0) return null
      const at = cmdBuf.readBigUInt64LE(8) - koffi.address(cmdBuf)
      if (at < 16n || at + BigInt(bytes) > BigInt(Math.min(ret[0], cmdBuf.length))) return null
      return cmdBuf.toString('utf16le', Number(at), Number(at) + bytes)
    }
    return null
  }
  const executablePath = (handle: unknown): string | null => {
    const size = [exeBuf.length / 2]
    if (!QueryFullProcessImageNameW(handle, 0, exeBuf, size)) return null
    return size[0] > 0 ? exeBuf.toString('utf16le', 0, size[0] * 2) : null
  }
  return {
    querySystem(buf) {
      const ret = [0]
      const status = NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buf, buf.length, ret) as number
      return { status, needed: ret[0] }
    },
    address: (buf) => koffi.address(buf),
    detail(pid, createTime) {
      const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
      if (!handle) return null
      try {
        // A PID may have changed hands since the table was captured. The handle's
        // FILETIME must match before its arguments can identify the snapshotted row.
        if (!GetProcessTimes(handle, ...times) || times[0].readBigInt64LE() !== createTime) return null
        return { commandLine: commandLine(handle), executablePath: executablePath(handle) }
      } finally {
        CloseHandle(handle)
      }
    },
  }
}
