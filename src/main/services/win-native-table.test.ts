import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNativeTableSource, NATIVE_BACKOFF_MS, NATIVE_FAILURES_ALERT, NATIVE_TIMEOUT_MS, type WorkerLike } from './win-native-table'
import type { NativeTableReply } from './win-native-table.worker'
import type { WinProcess, WinTableSource } from './win-process-table-engine'

const proc = (pid: number): WinProcess => ({ pid, ppid: 1, name: 'x.exe', commandLine: null, executablePath: null, createdAt: 1, workingSet: 1, cpuMs: 1 })
const NATIVE_ROWS = [proc(1), proc(2)]
const PS_ROWS = [proc(9)]

/** A worker the test answers by hand: `answer` replies to the oldest request; nothing answers on its own. */
function fakeWorkers() {
  const made: Array<WorkerLike & { asked: number[]; terminated: boolean; answer(r: (id: number) => NativeTableReply): void; emit(ev: 'error' | 'exit', v: unknown): void }> = []
  const create = (): WorkerLike => {
    const handlers: Record<string, Array<(v: unknown) => void>> = {}
    const w = {
      asked: [] as number[],
      terminated: false,
      postMessage(msg: { id: number }) { w.asked.push(msg.id) },
      on(ev: string, fn: (v: unknown) => void) { (handlers[ev] ??= []).push(fn); return w },
      terminate() { w.terminated = true },
      unref() {},
      answer(r: (id: number) => NativeTableReply) { const id = w.asked.shift()!; for (const fn of handlers.message ?? []) fn(r(id)) },
      emit(ev: 'error' | 'exit', v: unknown) { for (const fn of handlers[ev] ?? []) fn(v) },
    }
    made.push(w as never)
    return w as never
  }
  return { made, create }
}

describe('createNativeTableSource: koffi in a worker, PowerShell behind it (perf plan B1)', () => {
  let t = 0
  const now = () => t
  let psReads = 0
  const fallback: WinTableSource = { name: () => 'powershell', read: async () => { psReads++; return PS_ROWS } }
  beforeEach(() => { vi.useFakeTimers(); t = 0; psReads = 0 })
  afterEach(() => { vi.useRealTimers() })

  const make = (extra: Partial<Parameters<typeof createNativeTableSource>[0]> = {}) => {
    const w = fakeWorkers()
    const lines: string[] = []
    const src = createNativeTableSource({ fallback, available: () => true, createWorker: w.create, now, log: (l) => lines.push(l), ...extra })
    return { w, lines, src }
  }

  it('answers from the worker; one worker serves every read; cmdline misses are counted for the stats line', async () => {
    const { w, src } = make()
    expect(src.name()).toBe('native')
    const a = src.read()
    w.made[0].answer((id) => ({ id, rows: NATIVE_ROWS, cmdlineMisses: 2 }))
    expect(await a).toBe(NATIVE_ROWS)
    const b = src.read()
    w.made[0].answer((id) => ({ id, rows: NATIVE_ROWS, cmdlineMisses: 1 }))
    await b
    expect(w.made).toHaveLength(1)
    expect(src.takeStats!()).toEqual({ cmdlineMisses: 3 })
    expect(src.takeStats!()).toEqual({ cmdlineMisses: 0 })
    expect(psReads).toBe(0)
  })

  it('no answer in 5 s: the worker is terminated, the read fails, and PowerShell serves for the backoff', async () => {
    const { w, lines, src } = make()
    const a = src.read()
    const failed = expect(a).rejects.toThrow(`timed out after ${NATIVE_TIMEOUT_MS} ms`)
    t += NATIVE_TIMEOUT_MS
    await vi.advanceTimersByTimeAsync(NATIVE_TIMEOUT_MS)
    await failed
    expect(w.made[0].terminated).toBe(true)
    expect(lines.at(-1)).toMatch(/failed \(timed out after 5000 ms\); PowerShell serves for 10 min/)
    expect(src.name()).toBe('powershell')
    expect(await src.read()).toBe(PS_ROWS)
    expect(src.health()).toMatchObject({ source: 'powershell', failuresLastHour: 1, reason: expect.stringContaining('timed out') })
    // After the backoff, a NEW worker is tried.
    t += NATIVE_BACKOFF_MS
    expect(src.name()).toBe('native')
    const b = src.read()
    expect(w.made).toHaveLength(2)
    w.made[0].emit('exit', 1) // a late exit from the timed-out worker cannot reject its successor
    w.made[1].answer((id) => ({ id, rows: NATIVE_ROWS, cmdlineMisses: 0 }))
    expect(await b).toBe(NATIVE_ROWS)
  })

  it('an error answer fails that read and backs off the same way', async () => {
    const { w, src } = make()
    const a = src.read()
    w.made[0].answer((id) => ({ id, error: 'NtQuerySystemInformation: status 0xc0000022', fatal: false }))
    await expect(a).rejects.toThrow('0xc0000022')
    expect(src.name()).toBe('powershell')
    expect(w.made[0].terminated).toBe(false) // the worker itself is fine
  })

  it('koffi failing to load is final for this run: PowerShell from then on, no new worker', async () => {
    const { w, lines, src } = make()
    const a = src.read()
    w.made[0].answer((id) => ({ id, error: 'koffi did not load: Cannot find the native Koffi module', fatal: true }))
    await expect(a).rejects.toThrow('koffi did not load')
    expect(lines.at(-1)).toMatch(/off for this run/)
    expect(w.made[0].terminated).toBe(true)
    t += 10 * NATIVE_BACKOFF_MS
    expect(src.name()).toBe('powershell')
    await src.read()
    expect(w.made).toHaveLength(1)
    expect(src.health().reason).toMatch(/koffi did not load/)
  })

  it('a worker that cannot start (its file missing from the package) is final too, and ends the read at once', async () => {
    const { w, src } = make()
    const a = src.read()
    w.made[0].emit('error', new Error("Cannot find module 'win-native-table-worker.js'"))
    await expect(a).rejects.toThrow('Cannot find module')
    expect(src.health()).toMatchObject({ source: 'powershell', reason: expect.stringContaining('worker failed') })
  })

  it('not available (not win32, or no built worker): PowerShell only, never a worker', async () => {
    const { w, src } = make({ available: () => false })
    expect(src.name()).toBe('powershell')
    expect(await src.read()).toBe(PS_ROWS)
    expect(w.made).toHaveLength(0)
  })

  it(`${NATIVE_FAILURES_ALERT} failures inside an hour are reported once, with the last cause`, async () => {
    const { w, lines, src } = make({ backoffMs: 1 })
    for (let i = 0; i < NATIVE_FAILURES_ALERT + 1; i++) {
      t += 60_000
      const r = src.read()
      w.made[0].answer((id) => ({ id, error: `bad ${i}`, fatal: false }))
      await expect(r).rejects.toThrow()
    }
    const alerts = lines.filter((l) => /times in the last hour/.test(l))
    expect(alerts).toEqual([`native process table failed ${NATIVE_FAILURES_ALERT} times in the last hour (last: bad ${NATIVE_FAILURES_ALERT - 1})`])
    expect(src.health().failuresLastHour).toBe(NATIVE_FAILURES_ALERT + 1)
    t += 60 * 60_000
    expect(src.health().failuresLastHour).toBe(0)
  })
})
