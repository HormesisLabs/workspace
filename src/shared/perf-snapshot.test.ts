import { describe, expect, it } from 'vitest'
import { PERF_SNAPSHOT_CATEGORIES, PERF_SNAPSHOT_EXCLUDED, summarizePerfSamples, type PerfSample } from './perf-snapshot'

const sample = (t: number, over: { cpuSeconds?: number; cpuPercent?: number; ws?: number; heap?: number | null; lag?: number } = {}): PerfSample => ({
  t,
  processes: [{ pid: 7, type: 'Tab', cpuPercent: over.cpuPercent ?? 0, ...(over.cpuSeconds !== undefined ? { cpuSeconds: over.cpuSeconds } : {}), idleWakeups: 0, workingSetKB: over.ws ?? 1000, peakWorkingSetKB: 2000 }],
  main: { lagMs: over.lag ?? 0, rssKB: 1, heapUsedKB: 1, heapTotalKB: 1, externalKB: 1 },
  renderers: [over.heap === null
    ? { webContentsId: 1, pid: 7, replyMs: null, report: null }
    : { webContentsId: 1, pid: 7, replyMs: 5, report: { heapUsedKB: over.heap ?? 100, heapTotalKB: 1, heapLimitKB: 1, mallocedKB: 1, blinkAllocatedKB: 1, blinkTotalKB: 1, cpuPercent: 0, domNodes: 10, terminals: 0, canvases: 0, iframes: 0 } }],
})

describe('performance snapshot (487)', () => {
  it('never records screenshots, painted content, layers, net logs or memory dumps', () => {
    const banned = /screenshot|picture|layers|skia|memory-infra|netlog|invalidationTracking|cc\.debug/
    expect(PERF_SNAPSHOT_CATEGORIES.filter((c) => banned.test(c) || c.includes('*'))).toEqual([])
    for (const c of ['disabled-by-default-devtools.screenshot', 'disabled-by-default-devtools.timeline.picture', 'disabled-by-default-devtools.timeline.layers']) {
      expect(PERF_SNAPSHOT_EXCLUDED).toContain(c)
    }
    // What makes it useful: the sampling profiler and the timeline.
    expect(PERF_SNAPSHOT_CATEGORIES).toEqual(expect.arrayContaining(['devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.gc']))
  })

  it('CPU is CPU-seconds over wall seconds, as % of one core', () => {
    const s = summarizePerfSamples([sample(0, { cpuSeconds: 10, ws: 1000 }), sample(15_000, { cpuSeconds: 17.5, ws: 3000 }), sample(30_000, { cpuSeconds: 25, ws: 2000 })])
    expect(s.wallMs).toBe(30_000)
    expect(s.processes).toEqual([{ pid: 7, type: 'Tab', samples: 3, cpuPercent: 50, cpuSource: 'cumulative', workingSetStartKB: 1000, workingSetEndKB: 2000, workingSetMaxKB: 3000 }])
  })

  it('without CPU-seconds it averages Electron’s figure, skipping the first call’s 0', () => {
    const s = summarizePerfSamples([sample(0, { cpuPercent: 0 }), sample(1000, { cpuPercent: 40 }), sample(2000, { cpuPercent: 60 })])
    expect(s.processes[0]).toMatchObject({ cpuPercent: 50, cpuSource: 'mean' })
  })

  it('per window: heap start/end/max, late replies, and the main thread’s worst lag', () => {
    const s = summarizePerfSamples([sample(0, { heap: 100 }), sample(1000, { heap: null, lag: 250 }), sample(2000, { heap: 300 }), sample(3000, { heap: 200 })])
    expect(s.renderers).toEqual([{ webContentsId: 1, pid: 7, answered: 3, late: 1, heapUsedStartKB: 100, heapUsedEndKB: 200, heapUsedMaxKB: 300, domNodesStart: 10, domNodesEnd: 10, replyMsMax: 5 }])
    expect(s.mainLagMsMax).toBe(250)
  })

  it('an empty recording summarises to nothing rather than throwing', () => {
    expect(summarizePerfSamples([])).toEqual({ wallMs: 0, processes: [], renderers: [], mainLagMsMax: 0 })
  })
})
