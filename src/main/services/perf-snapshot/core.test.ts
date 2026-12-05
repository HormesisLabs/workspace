import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gunzipSync } from 'zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import type { PerfSnapshotStatus } from '../../../shared/perf-snapshot'
import { PerfSnapshotService, snapshotStamp, type PerfSnapshotDeps, type PerfTraceConfig } from './core'

/**
 * 487: the founder's "Save performance snapshot". One capture at a time; 30 s of samples plus a trace saved into
 * <userData>/logs/performance-snapshots/<stamp>/; every failure visible in the status; tracing never left on.
 */

let clock: number
let root: string
let published: PerfSnapshotStatus[]

function deps(over: Partial<PerfSnapshotDeps> = {}): PerfSnapshotDeps & { traceConfigs: PerfTraceConfig[]; stops: Array<string | undefined> } {
  const traceConfigs: PerfTraceConfig[] = []
  const stops: Array<string | undefined> = []
  let cpuSeconds = 100
  return {
    traceConfigs,
    stops,
    enabled: () => true,
    logsDir: () => join(root, 'logs'),
    startTrace: async (config) => { traceConfigs.push(config) },
    stopTrace: async (file) => {
      stops.push(file)
      const out = file ?? join(root, `discarded-${stops.length}.json`)
      writeFileSync(out, JSON.stringify({ traceEvents: [{ name: 'RunTask', ph: 'X', ts: 1, dur: 2 }] }))
      return out
    },
    traceBufferPercent: async () => 0.25,
    // The renderer burns half a core: 0.5 CPU-seconds per wall second.
    processes: () => [{ pid: 7, type: 'Tab', cpuPercent: 50, cpuSeconds: (cpuSeconds += 0.5), idleWakeups: 3, workingSetKB: 2_000_000, peakWorkingSetKB: 2_100_000 }],
    main: () => ({ rssKB: 300_000, heapUsedKB: 90_000, heapTotalKB: 120_000, externalKB: 4_000 }),
    renderers: async () => [{ webContentsId: 1, pid: 7, replyMs: 4, report: { heapUsedKB: 150_000, heapTotalKB: 200_000, heapLimitKB: 4_000_000, mallocedKB: 1, blinkAllocatedKB: 2, blinkTotalKB: 3, cpuPercent: 50, domNodes: 27_000, terminals: 4, canvases: 8, iframes: 0 } }],
    context: () => ({ fleet: { liveTerminals: 21 } }),
    publish: (status) => { published.push(status) },
    now: () => clock,
    sleep: async (ms) => { clock += ms },
    ...over,
  }
}

const settled = async (svc: PerfSnapshotService) => {
  await vi.waitFor(() => expect(['done', 'failed']).toContain(svc.status().phase))
  return svc.status()
}
const snapshotJson = (dir: string) => JSON.parse(readFileSync(join(dir, 'snapshot.json'), 'utf8'))

beforeEach(() => {
  clock = new Date(2026, 9, 24, 20, 31, 5).getTime()
  root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-perf-snapshot-')))
  published = []
})

describe('PerfSnapshotService', () => {
  it('a public build refuses and never starts a trace', async () => {
    const d = deps({ enabled: () => false })
    const svc = new PerfSnapshotService(d)
    const r = await svc.start()
    expect(r).toMatchObject({ ok: false, reason: 'founder-only' })
    expect(d.traceConfigs).toEqual([])
    expect(svc.status().phase).toBe('idle')
    expect(existsSync(join(root, 'logs'))).toBe(false)
  })

  it('records 31 samples over 30 s, saves a gzipped trace and snapshot.json under logs/performance-snapshots', async () => {
    const d = deps()
    const svc = new PerfSnapshotService(d)
    const r = await svc.start()
    expect(r.ok).toBe(true)
    const done = await settled(svc)
    expect(done).toMatchObject({ phase: 'done', error: null, files: ['snapshot.json', 'trace.json.gz'], elapsedMs: 30_000 })
    expect(done.dir).toBe(join(root, 'logs', 'performance-snapshots', '2026-10-24-203105'))
    expect(readdirSync(done.dir!).sort()).toEqual(['snapshot.json', 'trace.json.gz'])
    expect(JSON.parse(gunzipSync(readFileSync(join(done.dir!, 'trace.json.gz'))).toString()).traceEvents).toHaveLength(1)
    expect(d.stops).toEqual([join(done.dir!, 'trace.json')])

    expect(d.traceConfigs).toHaveLength(1)
    expect(d.traceConfigs[0].included_categories).toContain('disabled-by-default-v8.cpu_profiler')
    expect(d.traceConfigs[0].excluded_categories).toContain('disabled-by-default-devtools.screenshot')
    expect(d.traceConfigs[0].recording_mode).toBe('record-until-full')

    const meta = snapshotJson(done.dir!)
    expect(meta.samples).toHaveLength(31)
    expect(meta.samples[30].t).toBe(30_000)
    expect(meta.trace).toMatchObject({ file: 'trace.json.gz', error: null, bufferPercentAtStop: 0.25 })
    expect(meta.summary.processes[0]).toMatchObject({ pid: 7, type: 'Tab', cpuPercent: 50, cpuSource: 'cumulative' })
    expect(meta.summary.renderers[0]).toMatchObject({ answered: 31, late: 0, domNodesEnd: 27_000, heapUsedEndKB: 150_000 })
    expect(meta.context).toEqual({ fleet: { liveTerminals: 21 } })
    expect(meta.errors).toEqual([])

    // Progress is visible: recording with a rising clock, then saving, then done.
    const phases = published.map((s) => s.phase).filter((p, i, a) => p !== a[i - 1])
    expect(phases).toEqual(['recording', 'saving', 'done'])
    const elapsed = published.filter((s) => s.phase === 'recording').map((s) => s.elapsedMs)
    expect(elapsed).toContain(12_000)
    expect([...elapsed].sort((a, b) => a - b)).toEqual(elapsed)
  })

  it('a second click while recording or saving is refused as busy; only one trace ever starts', async () => {
    let releaseStop!: () => void
    const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
    const base = deps()
    const d = deps({ stopTrace: async (file) => { await stopGate; return base.stopTrace(file) } })
    const svc = new PerfSnapshotService(d)
    const [a, b] = await Promise.all([svc.start(), svc.start()])
    expect(a.ok).toBe(true)
    expect(b).toMatchObject({ ok: false, reason: 'busy' })
    await vi.waitFor(() => expect(svc.status().phase).toBe('saving'))
    expect(await svc.start()).toMatchObject({ ok: false, reason: 'busy', status: { phase: 'saving' } })
    expect(d.traceConfigs).toHaveLength(1)
    releaseStop()
    expect((await settled(svc)).phase).toBe('done')
    // Finished: the next click records a new snapshot in its own folder.
    clock += 1
    expect((await svc.start()).ok).toBe(true)
    const second = await settled(svc)
    expect(second.dir).toMatch(/2026-10-24-203135$/)
    expect(d.traceConfigs).toHaveLength(2)
  })

  it('a trace that will not start fails visibly, writes nothing, and the next click can try again', async () => {
    let fail = true
    const d = deps()
    const svc = new PerfSnapshotService({ ...d, startTrace: async (c) => { if (fail) throw new Error('tracing already in progress'); await d.startTrace(c) } })
    const r = await svc.start()
    expect(r).toMatchObject({ ok: false, reason: 'error', status: { phase: 'failed', dir: null } })
    expect(svc.status().error).toMatch(/Couldn’t start the trace: tracing already in progress/)
    expect(existsSync(join(root, 'logs'))).toBe(false)
    fail = false
    expect((await svc.start()).ok).toBe(true)
    expect((await settled(svc)).phase).toBe('done')
  })

  it('a trace that fails to save keeps the samples and says so', async () => {
    const svc = new PerfSnapshotService(deps({ stopTrace: async () => { throw new Error('disk full') } }))
    await svc.start()
    const s = await settled(svc)
    expect(s).toMatchObject({ phase: 'failed', files: ['snapshot.json'] })
    expect(s.error).toBe('The trace wasn’t saved (disk full); CPU and memory samples were.')
    const meta = snapshotJson(s.dir!)
    expect(meta.trace).toMatchObject({ file: null, error: 'disk full' })
    expect(meta.samples).toHaveLength(31)
  })

  it('keeps the raw trace when compression fails', async () => {
    const svc = new PerfSnapshotService(deps({ gzip: async () => { throw new Error('zlib') } }))
    await svc.start()
    const s = await settled(svc)
    expect(s).toMatchObject({ phase: 'done', files: ['snapshot.json', 'trace.json'] })
    expect(readdirSync(s.dir!).sort()).toEqual(['snapshot.json', 'trace.json'])
    expect(snapshotJson(s.dir!).errors).toEqual(['gzip: zlib'])
  })

  it('a sample source that throws is recorded, not fatal', async () => {
    let n = 0
    const d = deps()
    const svc = new PerfSnapshotService({ ...d, processes: () => { if (++n === 4) throw new Error('metrics busy'); return d.processes() }, renderers: async () => { throw new Error('window gone') } })
    await svc.start()
    const s = await settled(svc)
    expect(s.phase).toBe('done')
    const meta = snapshotJson(s.dir!)
    expect(meta.samples).toHaveLength(31)
    expect(meta.errors).toContain('process metrics: metrics busy')
    expect(meta.errors).toContain('renderer heap: window gone')
    expect(meta.errors.length).toBeLessThanOrEqual(20)
  })

  it('records the main thread’s event-loop delay when a tick fires late', async () => {
    let tick = 0
    const svc = new PerfSnapshotService(deps({ sleep: async (ms) => { clock += ms + (++tick === 5 ? 700 : 0) } }))
    await svc.start()
    const meta = snapshotJson((await settled(svc)).dir!)
    expect(meta.summary.mainLagMsMax).toBe(700)
  })

  it('stops tracing when the snapshot folder cannot be made', async () => {
    writeFileSync(join(root, 'logs'), 'a file where the logs folder should be')
    const d = deps()
    const svc = new PerfSnapshotService(d)
    const r = await svc.start()
    expect(r).toMatchObject({ ok: false, reason: 'error' })
    expect(svc.status().error).toMatch(/^Couldn’t create the snapshot folder/)
    expect(d.stops).toEqual([undefined])
    expect(existsSync(join(root, 'discarded-1.json'))).toBe(false)
  })

  it('stops tracing when anything after the start throws', async () => {
    const d = deps()
    const svc = new PerfSnapshotService({ ...d, sleep: async () => { throw new Error('timer torn down') } })
    await svc.start()
    const s = await settled(svc)
    expect(s).toMatchObject({ phase: 'failed', error: 'The snapshot failed: timer torn down' })
    expect(d.stops).toEqual([undefined])
  })

  it('names folders by local time, sortable and safe in a path', () => {
    expect(snapshotStamp(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe('2026-01-02-030405')
  })

  // 553: the founder's trace showed 1,703 compositor layers and could not say whose: the census rides in snapshot.json.
  it('553: the layer census lands in snapshot.json, taken after the trace stopped', async () => {
    const census = { layers: 3, drawsContent: 2, inspected: 3, byReason: [{ reason: 'Overlap', layers: 2 }], byOwner: [{ owner: 'div.row', reasons: ['Overlap'], layers: 2, area: 40 }] }
    let stoppedBeforeCensus = false
    const d = deps({ layers: async () => { stoppedBeforeCensus = d.stops.length === 1; return census } })
    const svc = new PerfSnapshotService(d)
    await svc.start()
    const done = await settled(svc)
    expect(done.phase).toBe('done')
    expect(stoppedBeforeCensus, 'the census never runs while the trace records').toBe(true)
    expect(snapshotJson(done.dir!).layers).toEqual(census)
  })

  it('553: a census that fails is a note; the snapshot is still saved without it', async () => {
    const d = deps({ layers: async () => { throw new Error('debugger detached') } })
    const svc = new PerfSnapshotService(d)
    await svc.start()
    const done = await settled(svc)
    expect(done.phase).toBe('done')
    const meta = snapshotJson(done.dir!)
    expect(meta.layers).toBeNull()
    expect(meta.errors).toEqual(['layers: debugger detached'])
  })
})
