import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
const f = vi.hoisted(() => ({
  statfs: vi.fn(), exec: vi.fn(), scan: vi.fn(), apply: vi.fn(), info: vi.fn(), warn: vi.fn(), auto: true, founder: false,
}))
vi.mock('./settings', () => ({ getScratchGcPrefsSync: () => ({ auto: f.auto }) }))
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? f.founder : Reflect.get(t, k) }) }
})
vi.mock('fs/promises', () => ({ statfs: f.statfs, default: { statfs: f.statfs } }))
vi.mock('child_process', () => ({ execFile: f.exec, default: { execFile: f.exec } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: f.info, warn: f.warn }) }))
vi.mock('./scratch-gc/host', () => ({ scratchGc: () => ({ scan: f.scan, apply: f.apply }) }))
import { startDiskKeeper, stopDiskKeeper } from './disk-keeper-host'
import { GIB, COPY_IDLE_MS } from './disk-keeper'
afterEach(() => { stopDiskKeeper(); vi.useRealTimers(); f.auto = true; f.founder = false; vi.clearAllMocks() })
/** The keeper is one per module and its clock is the real Date.now captured at load, so a thin in one test would hold
 *  the next test's thin for ten minutes: each G1 test gets its own module (the mocks above still apply). */
async function freshKeeper() {
  vi.resetModules()
  return await import('./disk-keeper-host')
}
it.skipIf(process.platform !== 'darwin')('G1 A1: public build, automatic cleanup off (a fresh install), 24 GiB free: zero tmutil calls', async () => {
  vi.useFakeTimers()
  f.auto = false
  f.statfs.mockResolvedValue({ bavail: 24 * GIB, bsize: 1 })
  f.exec.mockImplementation((_command, _args, _options, cb) => cb(null))
  f.scan.mockResolvedValue({ autoEnabled: false, errors: [], candidates: [] })
  const k = await freshKeeper()
  onTestFinished(() => k.stopDiskKeeper())
  k.startDiskKeeper()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(30 * 60000)
  expect(f.statfs).toHaveBeenCalled()
  expect(f.exec).not.toHaveBeenCalled()
  expect(f.apply).not.toHaveBeenCalled()
})
it.skipIf(process.platform !== 'darwin')('G1 A1: the founder build keeps thinning with automatic cleanup off', async () => {
  vi.useFakeTimers()
  f.auto = false; f.founder = true
  f.statfs.mockResolvedValue({ bavail: 24 * GIB, bsize: 1 })
  f.exec.mockImplementation((_command, _args, _options, cb) => cb(null))
  f.scan.mockResolvedValue({ autoEnabled: false, errors: [], candidates: [] })
  const k = await freshKeeper()
  onTestFinished(() => k.stopDiskKeeper())
  k.startDiskKeeper()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.exec).toHaveBeenCalledWith('/usr/bin/tmutil', ['thinlocalsnapshots', '/', String(GIB), '4'], expect.anything(), expect.any(Function))
})
it.skipIf(process.platform !== 'darwin')('623 live wiring: bounded tmutil argv, safe copies only, per-copy df accounting and five-minute timer', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(20_000_000)
  f.statfs.mockResolvedValue({ bavail: 12 * GIB, bsize: 1 })
  f.exec.mockImplementation((_command, _args, _options, cb) => cb(null))
  f.scan.mockResolvedValue({ autoEnabled: true, errors: [], candidates: [
    { path: '/private/tmp/hw-old', kind: 'hw-dir', decision: 'delete', registered: true, mtime: 0 },
    { path: '/private/tmp/claude-501', kind: 'scratchpad', decision: 'delete', registered: true, mtime: 0 },
    { path: '/private/tmp/hw-unknown', kind: 'hw-dir', decision: 'delete', registered: false, mtime: 0 },
  ] })
  f.apply.mockResolvedValue({ deleted: [{ bytes: 999 * GIB }] })
  startDiskKeeper()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.exec).toHaveBeenCalledWith('/usr/bin/tmutil', ['thinlocalsnapshots', '/', String(13 * GIB), '4'], { timeout: 120000, maxBuffer: 65536 }, expect.any(Function))
  expect(f.apply).toHaveBeenCalledExactlyOnceWith({ paths: ['/private/tmp/hw-old'], reason: 'disk-keeper', trigger: 'disk-keeper', minimumIdleMs: COPY_IDLE_MS })
  const log = f.info.mock.calls.map(([line]) => JSON.parse(line))
  expect(log.find(e => e.action === 'copy')).toMatchObject({ before: 12 * GIB, after: 12 * GIB, freed: 0 })
  await vi.advanceTimersByTimeAsync(5 * 60000)
  expect(f.exec).toHaveBeenCalledTimes(1)
  expect(f.scan).toHaveBeenCalledTimes(2)
  stopDiskKeeper()
  await vi.advanceTimersByTimeAsync(5 * 60000)
  expect(f.scan).toHaveBeenCalledTimes(2)
})
