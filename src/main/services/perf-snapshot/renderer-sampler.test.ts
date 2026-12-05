import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRendererReport, RendererHeapSampler, type SampleTarget } from './renderer-sampler'

const report = { heapUsedKB: 150_000, heapTotalKB: 200_000, heapLimitKB: 4_000_000, mallocedKB: 1, blinkAllocatedKB: 2, blinkTotalKB: 3, cpuPercent: 48, domNodes: 27_594, terminals: 3, canvases: 6, iframes: 0 }

let clock = 0
beforeEach(() => { vi.useFakeTimers(); clock = 1_000 })
afterEach(() => { vi.useRealTimers() })

describe('RendererHeapSampler (487)', () => {
  it('pairs each reply with its request and times the round trip', async () => {
    const sent: number[] = []
    const targets: SampleTarget[] = [{ id: 11, pid: 9309, send: (id) => sent.push(id) }]
    const sampler = new RendererHeapSampler(() => targets, () => clock)
    const pending = sampler.sample(900)
    clock += 37
    sampler.reply(11, { id: sent[0], report })
    expect(await pending).toEqual([{ webContentsId: 11, pid: 9309, replyMs: 37, report }])
    expect(sampler.pendingCount()).toBe(0)
  })

  it('records a window that does not answer in time as late, and ignores its reply afterwards', async () => {
    const sent: number[] = []
    const sampler = new RendererHeapSampler(() => [{ id: 11, pid: 9309, send: (id) => sent.push(id) }], () => clock)
    const pending = sampler.sample(900)
    await vi.advanceTimersByTimeAsync(900)
    expect(await pending).toEqual([{ webContentsId: 11, pid: 9309, replyMs: null, report: null }])
    sampler.reply(11, { id: sent[0], report })
    expect(sampler.pendingCount()).toBe(0)
  })

  it('accepts a reply only from the webContents the request went to', async () => {
    const sent: number[] = []
    const sampler = new RendererHeapSampler(() => [{ id: 11, pid: 1, send: (id) => sent.push(id) }], () => clock)
    const pending = sampler.sample(900)
    sampler.reply(12, { id: sent[0], report: { ...report, heapUsedKB: 1 } })
    sampler.reply(11, { id: sent[0] + 99, report })
    expect(sampler.pendingCount()).toBe(1)
    sampler.reply(11, { id: sent[0], report })
    expect((await pending)[0].report?.heapUsedKB).toBe(150_000)
  })

  it('a send that throws (a closing window) is late, not a crash', async () => {
    const sampler = new RendererHeapSampler(() => [{ id: 11, pid: 1, send: () => { throw new Error('destroyed') } }], () => clock)
    expect(await sampler.sample(900)).toEqual([{ webContentsId: 11, pid: 1, replyMs: null, report: null }])
  })

  it('keeps only known numeric fields from a reply', () => {
    expect(parseRendererReport(null)).toBeNull()
    expect(parseRendererReport('x')).toBeNull()
    const parsed = parseRendererReport({ ...report, heapUsedKB: '12', domNodes: -4, canvases: Infinity, text: 'ls -la' })
    expect(parsed).toEqual({ ...report, heapUsedKB: 12, domNodes: 0, canvases: 0 })
    expect(parsed).not.toHaveProperty('text')
  })
})
