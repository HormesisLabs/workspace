import type { PerfRendererReport, PerfRendererSample } from '../../../shared/perf-snapshot'

/** A window to ask: its webContents id, its renderer pid and how to send it a request id. */
export interface SampleTarget {
  id: number
  pid: number
  send: (requestId: number) => void
}

const REPORT_FIELDS: readonly (keyof PerfRendererReport)[] = [
  'heapUsedKB', 'heapTotalKB', 'heapLimitKB', 'mallocedKB', 'blinkAllocatedKB', 'blinkTotalKB',
  'cpuPercent', 'domNodes', 'terminals', 'canvases', 'iframes',
]

/** A renderer's reply is data from another process: keep only known numeric fields, as finite non-negative numbers. */
export function parseRendererReport(value: unknown): PerfRendererReport | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const out = {} as PerfRendererReport
  for (const key of REPORT_FIELDS) {
    const n = Number(raw[key])
    out[key] = Number.isFinite(n) && n >= 0 ? n : 0
  }
  return out
}

/**
 * Asks every window's preload for its heap and DOM counts and pairs each reply with its request.
 * A reply only counts from the webContents the request went to; a window that does not answer within the
 * timeout is recorded as late (replyMs null), which is itself evidence of a busy renderer main thread.
 */
export class RendererHeapSampler {
  private nextId = 1
  private readonly pending = new Map<number, { webContentsId: number; finish: (report: PerfRendererReport | null) => void }>()

  constructor(private readonly targets: () => SampleTarget[], private readonly now: () => number = Date.now) {}

  sample(timeoutMs: number): Promise<PerfRendererSample[]> {
    return Promise.all(this.targets().map((target) => new Promise<PerfRendererSample>((resolve) => {
      const id = this.nextId++
      const sentAt = this.now()
      let settled = false
      const finish = (report: PerfRendererReport | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.pending.delete(id)
        resolve({ webContentsId: target.id, pid: target.pid, replyMs: report ? this.now() - sentAt : null, report })
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      this.pending.set(id, { webContentsId: target.id, finish })
      try { target.send(id) } catch { finish(null) }
    })))
  }

  reply(senderId: number, payload: unknown): void {
    const p = payload as { id?: unknown; report?: unknown } | null
    const entry = p && typeof p.id === 'number' ? this.pending.get(p.id) : undefined
    if (!entry || entry.webContentsId !== senderId) return
    const report = parseRendererReport(p!.report)
    if (report) entry.finish(report)
  }

  pendingCount(): number {
    return this.pending.size
  }
}
