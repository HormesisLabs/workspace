import { createReadStream, createWriteStream } from 'fs'
import { mkdir, rm, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { createGzip } from 'zlib'
import {
  PERF_SNAPSHOT_CATEGORIES, PERF_SNAPSHOT_EXCLUDED, PERF_SNAPSHOT_IDLE, PERF_SNAPSHOT_MS, PERF_SNAPSHOT_REPLY_TIMEOUT_MS,
  PERF_SNAPSHOT_SAMPLE_MS, PERF_SNAPSHOT_TRACE_BUFFER_KB, summarizePerfSamples,
  type PerfMainSample, type PerfProcessSample, type PerfRendererSample, type PerfSample, type PerfSnapshotStartResult,
  type PerfSnapshotStatus, type PerfLayerCensus,
} from '../../../shared/perf-snapshot'

/** 553: the layer census gets this long once the trace has stopped (it walks every layer over CDP). */
export const PERF_LAYER_CENSUS_TIMEOUT_MS = 20_000

/** The subset of Electron's TraceConfig a snapshot uses. */
export interface PerfTraceConfig {
  included_categories: string[]
  excluded_categories: string[]
  recording_mode: 'record-until-full'
  trace_buffer_size_in_kb: number
}

export interface PerfSnapshotDeps {
  /** FEATURES.founderTools: a public build refuses every start. */
  enabled: () => boolean
  /** `<userData>/logs`; snapshots go in its `performance-snapshots/` folder. */
  logsDir: () => string
  startTrace: (config: PerfTraceConfig) => Promise<void>
  /** Stops the trace and writes it to `file` (a temp file when omitted); resolves with the written path. */
  stopTrace: (file?: string) => Promise<string>
  traceBufferPercent?: () => Promise<number>
  processes: () => PerfProcessSample[]
  main: () => Omit<PerfMainSample, 'lagMs'>
  renderers: (timeoutMs: number) => Promise<PerfRendererSample[]>
  /** App, host and fleet facts recorded once into snapshot.json. */
  context?: () => Record<string, unknown>
  /** 553: the window's compositor layers when the trace has stopped (read-only CDP); null when there is no window. */
  layers?: () => Promise<PerfLayerCensus | null>
  publish: (status: PerfSnapshotStatus) => void
  log?: (line: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  gzip?: (src: string, dest: string) => Promise<void>
  durationMs?: number
  sampleMs?: number
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const pad = (n: number) => String(n).padStart(2, '0')
/** Local time, sortable, safe in a file name: 2026-10-24-203105. */
export function snapshotStamp(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

async function gzipFile(src: string, dest: string): Promise<void> {
  await pipeline(createReadStream(src), createGzip({ level: 6 }), createWriteStream(dest))
}

export class PerfSnapshotService {
  private state: PerfSnapshotStatus = { ...PERF_SNAPSHOT_IDLE }
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly durationMs: number
  private readonly sampleMs: number

  constructor(private readonly deps: PerfSnapshotDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.durationMs = deps.durationMs ?? PERF_SNAPSHOT_MS
    this.sampleMs = deps.sampleMs ?? PERF_SNAPSHOT_SAMPLE_MS
    this.state.durationMs = this.durationMs
  }

  status(): PerfSnapshotStatus {
    return { ...this.state, files: [...this.state.files] }
  }

  /**
   * Starts one capture and resolves once the trace is recording; the 30 s run continues in the background.
   * The phase turns `recording` before the first await, so a second click (or a second window) gets `busy`.
   */
  async start(): Promise<PerfSnapshotStartResult> {
    if (!this.deps.enabled()) {
      return { ok: false, reason: 'founder-only', message: 'Performance snapshots are a founder-build tool.', status: this.status() }
    }
    if (this.state.phase === 'recording' || this.state.phase === 'saving') {
      return { ok: false, reason: 'busy', message: 'A performance snapshot is already being recorded.', status: this.status() }
    }
    const startedAt = this.now()
    this.set({ phase: 'recording', startedAt, finishedAt: null, durationMs: this.durationMs, elapsedMs: 0, dir: null, files: [], error: null })
    try {
      await this.deps.startTrace({
        included_categories: [...PERF_SNAPSHOT_CATEGORIES],
        excluded_categories: [...PERF_SNAPSHOT_EXCLUDED],
        recording_mode: 'record-until-full',
        trace_buffer_size_in_kb: PERF_SNAPSHOT_TRACE_BUFFER_KB,
      })
    } catch (e) {
      return this.refuse(`Couldn’t start the trace: ${message(e)}`)
    }
    let dir: string
    try {
      dir = await this.makeDir(startedAt)
    } catch (e) {
      await this.discardTrace()
      return this.refuse(`Couldn’t create the snapshot folder: ${message(e)}`)
    }
    this.set({ dir })
    this.deps.log?.(`performance snapshot recording ${this.durationMs / 1000} s into ${dir}`)
    void this.capture(dir, startedAt)
    return { ok: true, status: this.status() }
  }

  private refuse(error: string): PerfSnapshotStartResult {
    this.set({ phase: 'failed', finishedAt: this.now(), error })
    this.deps.log?.(`performance snapshot failed: ${error}`)
    return { ok: false, reason: 'error', message: error, status: this.status() }
  }

  private async makeDir(at: number): Promise<string> {
    const parent = join(this.deps.logsDir(), 'performance-snapshots')
    await mkdir(parent, { recursive: true })
    const base = snapshotStamp(at)
    for (let n = 1; ; n++) {
      const dir = join(parent, n === 1 ? base : `${base}-${n}`)
      try {
        await mkdir(dir)
        return dir
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 20) throw e
      }
    }
  }

  /** Stops a trace nobody will read, so Chromium's tracing is never left on. */
  private async discardTrace(): Promise<void> {
    try {
      const file = await this.deps.stopTrace()
      if (file) await unlink(file).catch(() => undefined)
    } catch { /* already stopped */ }
  }

  private async capture(dir: string, startedAt: number): Promise<void> {
    const samples: PerfSample[] = []
    const errors: string[] = []
    const note = (where: string, e: unknown) => { if (errors.length < 20) errors.push(`${where}: ${message(e)}`) }
    let traceOpen = true
    // Ticks count from the moment the trace is recording, so the first sample's lag is not the trace start-up.
    const t0 = this.now()
    try {
      for (let tick = 0; ; tick++) {
        const due = t0 + tick * this.sampleMs
        const wait = due - this.now()
        if (wait > 0) await this.sleep(wait)
        const lagMs = Math.max(0, this.now() - due)
        samples.push(await this.sample(this.now() - t0, lagMs, note))
        this.set({ elapsedMs: Math.min(this.durationMs, this.now() - t0) })
        if ((tick + 1) * this.sampleMs > this.durationMs) break
      }

      this.set({ phase: 'saving', elapsedMs: this.durationMs })
      let bufferPercent: number | null = null
      try { bufferPercent = (await this.deps.traceBufferPercent?.()) ?? null } catch (e) { note('trace buffer', e) }
      const raw = join(dir, 'trace.json')
      const files: string[] = []
      let traceError: string | null = null
      try {
        await this.deps.stopTrace(raw)
        traceOpen = false
        try {
          await (this.deps.gzip ?? gzipFile)(raw, `${raw}.gz`)
          await unlink(raw)
          files.push('trace.json.gz')
        } catch (e) {
          // The raw trace still opens in Perfetto or DevTools; only the compression failed.
          note('gzip', e)
          await rm(`${raw}.gz`, { force: true }).catch(() => undefined)
          files.push('trace.json')
        }
      } catch (e) {
        traceOpen = false
        traceError = message(e)
      }

      // 553: after the trace stopped, so the census's own CDP traffic is not in it. Bounded: a census that hangs is noted
      // and the snapshot is written without it.
      let layers: PerfLayerCensus | null = null
      // Only once the trace really stopped (Codex r1): a stop that failed may leave it recording.
      if (this.deps.layers && !traceError) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          layers = await Promise.race([
            this.deps.layers(),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${PERF_LAYER_CENSUS_TIMEOUT_MS} ms`)), PERF_LAYER_CENSUS_TIMEOUT_MS) }),
          ])
        } catch (e) { note('layers', e) } finally { if (timer) clearTimeout(timer) }
      }
      const finishedAt = this.now()
      const meta = {
        kind: 'hormesis-workspace-performance-snapshot',
        version: 1,
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date(finishedAt).toISOString(),
        durationMs: this.durationMs,
        sampleMs: this.sampleMs,
        trace: {
          file: files[0] ?? null,
          error: traceError,
          categories: PERF_SNAPSHOT_CATEGORIES,
          excluded: PERF_SNAPSHOT_EXCLUDED,
          bufferKB: PERF_SNAPSHOT_TRACE_BUFFER_KB,
          bufferPercentAtStop: bufferPercent,
        },
        context: this.context(note),
        layers,
        summary: summarizePerfSamples(samples),
        samples,
        errors,
      }
      await writeFile(join(dir, 'snapshot.json'), JSON.stringify(meta, null, 1))
      files.unshift('snapshot.json')
      const error = traceError ? `The trace wasn’t saved (${traceError}); CPU and memory samples were.` : null
      this.set({ phase: error ? 'failed' : 'done', finishedAt, files, error })
      this.deps.log?.(`performance snapshot ${error ? 'partly saved' : 'saved'}: ${dir} (${files.join(', ')})${error ? ` — ${error}` : ''}`)
    } catch (e) {
      this.set({ phase: 'failed', finishedAt: this.now(), error: `The snapshot failed: ${message(e)}` })
      this.deps.log?.(`performance snapshot failed: ${message(e)}`)
    } finally {
      if (traceOpen) await this.discardTrace()
    }
  }

  private async sample(t: number, lagMs: number, note: (where: string, e: unknown) => void): Promise<PerfSample> {
    let processes: PerfProcessSample[] = []
    try { processes = this.deps.processes() } catch (e) { note('process metrics', e) }
    let main: PerfMainSample = { lagMs, rssKB: 0, heapUsedKB: 0, heapTotalKB: 0, externalKB: 0 }
    try { main = { ...this.deps.main(), lagMs } } catch (e) { note('main memory', e) }
    let renderers: PerfRendererSample[] = []
    try { renderers = await this.deps.renderers(PERF_SNAPSHOT_REPLY_TIMEOUT_MS) } catch (e) { note('renderer heap', e) }
    return { t, processes, main, renderers }
  }

  private context(note: (where: string, e: unknown) => void): Record<string, unknown> {
    try { return this.deps.context?.() ?? {} } catch (e) { note('context', e); return {} }
  }

  private set(patch: Partial<PerfSnapshotStatus>): void {
    this.state = { ...this.state, ...patch }
    try { this.deps.publish(this.status()) } catch { /* a closed window */ }
  }
}
