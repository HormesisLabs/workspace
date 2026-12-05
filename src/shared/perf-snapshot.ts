/**
 * 487: the founder's "Save performance snapshot" (Workspace Health panel, founderTools only).
 * One click records 30 s of a Chromium trace plus per-process CPU/memory and renderer heap samples into
 * `<userData>/logs/performance-snapshots/<stamp>/`. Nothing starts one but that click: no timer, no API route,
 * no MCP tool (perf-snapshot.guard.test.ts).
 */

/** invoke { action: 'status' | 'start' | 'reveal' } → PerfSnapshotStatus | PerfSnapshotStartResult | { ok }. */
export const PERF_SNAPSHOT_IPC = 'perf-snapshot:request'
/** main → renderer: the status after every change and once per second while recording. */
export const PERF_SNAPSHOT_STATUS_EVENT = 'perf-snapshot:status'
/** main → renderer { id }: report this window's heap; the preload answers on PERF_SNAPSHOT_SAMPLE_REPLY. */
export const PERF_SNAPSHOT_SAMPLE = 'perf-snapshot:sample'
export const PERF_SNAPSHOT_SAMPLE_REPLY = 'perf-snapshot:sample-reply'

export const PERF_SNAPSHOT_MS = 30_000
export const PERF_SNAPSHOT_SAMPLE_MS = 1_000
/** A window that has not answered a heap sample by then is recorded as late (its main thread was busy). */
export const PERF_SNAPSHOT_REPLY_TIMEOUT_MS = 900
/** Hard cap on Chromium's trace buffer; the recording stops filling, never grows past it. */
export const PERF_SNAPSHOT_TRACE_BUFFER_KB = 96 * 1024

/**
 * What the trace records: the DevTools Performance panel's timeline, the V8 sampling profiler and GC,
 * compositor/GPU frames, IPC and the scheduler. Enough to name what burns CPU while idle.
 */
export const PERF_SNAPSHOT_CATEGORIES: readonly string[] = [
  // Not 'toplevel.flow': cross-thread arrows were 36 % of a 30 s trace's events (487 rig) and attribute no CPU.
  'toplevel',
  'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
  'v8', 'v8.execute', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.gc',
  'blink', 'blink.user_timing', 'cc', 'gpu', 'viz', 'ipc', 'electron', 'renderer.scheduler',
]

/**
 * Never recorded, even if a glob above ever widened: window screenshots, painted content (display lists carry
 * the glyphs a terminal drew, i.e. terminal text), layer snapshots, network logs and full memory dumps (size).
 */
export const PERF_SNAPSHOT_EXCLUDED: readonly string[] = [
  'disabled-by-default-devtools.screenshot',
  'disabled-by-default-devtools.timeline.picture',
  'disabled-by-default-devtools.timeline.layers',
  'disabled-by-default-devtools.timeline.invalidationTracking',
  'disabled-by-default-skia*',
  'disabled-by-default-cc.debug*',
  'disabled-by-default-memory-infra',
  'netlog', 'disabled-by-default-netlog',
]

export type PerfSnapshotPhase = 'idle' | 'recording' | 'saving' | 'done' | 'failed'

export interface PerfSnapshotStatus {
  phase: PerfSnapshotPhase
  startedAt: number | null
  finishedAt: number | null
  durationMs: number
  elapsedMs: number
  /** The snapshot's folder once anything was written (also on a failure that kept the samples). */
  dir: string | null
  /** File names inside `dir`. */
  files: string[]
  error: string | null
}

export type PerfSnapshotStartResult =
  | { ok: true; status: PerfSnapshotStatus }
  | { ok: false; reason: 'founder-only' | 'busy' | 'error'; message: string; status: PerfSnapshotStatus }

export const PERF_SNAPSHOT_IDLE: PerfSnapshotStatus = {
  phase: 'idle', startedAt: null, finishedAt: null, durationMs: PERF_SNAPSHOT_MS, elapsedMs: 0, dir: null, files: [], error: null,
}

/** One process from app.getAppMetrics(); memory in KB as Electron reports it. */
export interface PerfProcessSample {
  pid: number
  type: string
  name?: string
  /** % of one core since the previous getAppMetrics() call (Electron's own figure). */
  cpuPercent: number
  /** CPU seconds since the process started, when Electron reports it. */
  cpuSeconds?: number
  idleWakeups: number
  workingSetKB: number
  peakWorkingSetKB: number
  privateKB?: number
}

export interface PerfMainSample {
  /** How late this sample's timer fired: the main thread's event-loop delay. */
  lagMs: number
  rssKB: number
  heapUsedKB: number
  heapTotalKB: number
  externalKB: number
}

/** What a window's preload reports about itself. Counts only: never a node's text. */
export interface PerfRendererReport {
  heapUsedKB: number
  heapTotalKB: number
  heapLimitKB: number
  mallocedKB: number
  blinkAllocatedKB: number
  blinkTotalKB: number
  cpuPercent: number
  domNodes: number
  terminals: number
  canvases: number
  iframes: number
}

export interface PerfRendererSample {
  webContentsId: number
  pid: number
  /** Round trip from main's request to the reply; null when the window did not answer in time. */
  replyMs: number | null
  report: PerfRendererReport | null
}

export interface PerfSample {
  /** ms since the recording started. */
  t: number
  processes: PerfProcessSample[]
  main: PerfMainSample
  renderers: PerfRendererSample[]
}

export interface PerfProcessSummary {
  pid: number
  type: string
  name?: string
  samples: number
  /** % of one core over the window: CPU-seconds delta / wall seconds when available, else Electron's mean. */
  cpuPercent: number
  cpuSource: 'cumulative' | 'mean'
  workingSetStartKB: number
  workingSetEndKB: number
  workingSetMaxKB: number
}

export interface PerfRendererSummary {
  webContentsId: number
  pid: number
  answered: number
  late: number
  heapUsedStartKB: number | null
  heapUsedEndKB: number | null
  heapUsedMaxKB: number | null
  domNodesStart: number | null
  domNodesEnd: number | null
  replyMsMax: number | null
}

export interface PerfSnapshotSummary {
  wallMs: number
  processes: PerfProcessSummary[]
  renderers: PerfRendererSummary[]
  mainLagMsMax: number
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** Per-process CPU and memory, and per-window heap, over the whole recording. Pure; reads only the samples. */
export function summarizePerfSamples(samples: readonly PerfSample[]): PerfSnapshotSummary {
  const wallMs = samples.length > 1 ? samples[samples.length - 1].t - samples[0].t : 0
  const byPid = new Map<number, Array<{ t: number; p: PerfProcessSample }>>()
  for (const s of samples) for (const p of s.processes) {
    const list = byPid.get(p.pid) ?? []
    list.push({ t: s.t, p })
    byPid.set(p.pid, list)
  }
  const processes = [...byPid.values()].map((list): PerfProcessSummary => {
    const first = list[0], last = list[list.length - 1]
    const seconds = (last.t - first.t) / 1000
    const cumulative = seconds > 0 && first.p.cpuSeconds !== undefined && last.p.cpuSeconds !== undefined
    // Electron's percentCPUUsage of the FIRST call is 0 ("since the last call"), so the mean skips it.
    const means = list.slice(1).map((e) => e.p.cpuPercent)
    const cpuPercent = cumulative
      ? ((last.p.cpuSeconds! - first.p.cpuSeconds!) / seconds) * 100
      : means.length ? means.reduce((a, b) => a + b, 0) / means.length : 0
    return {
      pid: last.p.pid, type: last.p.type, ...(last.p.name ? { name: last.p.name } : {}), samples: list.length,
      cpuPercent: round1(Math.max(0, cpuPercent)), cpuSource: cumulative ? 'cumulative' : 'mean',
      workingSetStartKB: first.p.workingSetKB, workingSetEndKB: last.p.workingSetKB,
      workingSetMaxKB: Math.max(...list.map((e) => e.p.workingSetKB)),
    }
  }).sort((a, b) => b.cpuPercent - a.cpuPercent)

  const byWc = new Map<number, PerfRendererSample[]>()
  for (const s of samples) for (const r of s.renderers) byWc.set(r.webContentsId, [...(byWc.get(r.webContentsId) ?? []), r])
  const renderers: PerfRendererSummary[] = [...byWc.values()].map((list) => {
    const answered = list.filter((r) => r.report)
    const heap = answered.map((r) => r.report!.heapUsedKB)
    const replies = list.map((r) => r.replyMs).filter((n): n is number => n !== null)
    return {
      webContentsId: list[0].webContentsId, pid: list[list.length - 1].pid,
      answered: answered.length, late: list.length - answered.length,
      heapUsedStartKB: heap.length ? heap[0] : null, heapUsedEndKB: heap.length ? heap[heap.length - 1] : null,
      heapUsedMaxKB: heap.length ? Math.max(...heap) : null,
      domNodesStart: answered.length ? answered[0].report!.domNodes : null,
      domNodesEnd: answered.length ? answered[answered.length - 1].report!.domNodes : null,
      replyMsMax: replies.length ? Math.max(...replies) : null,
    }
  })
  return { wallMs, processes, renderers, mainLagMsMax: samples.length ? Math.max(...samples.map((s) => s.main.lagMs)) : 0 }
}

/**
 * 553: the window's compositor layers when the snapshot ends (CDP LayerTree, read-only), counted by owning element and
 * by compositing reason. The founder's 1 Nov trace showed 1,703 layers and 10.8 ms of Layerize per frame, and a trace
 * cannot say whose they are. Only structure is kept: tag, id, class tokens and data-testid of the owning element (never
 * text, never other attributes), reason ids, sizes. Pure: the host feeds it what CDP returned.
 */
export interface PerfLayerInput {
  reasons: string[]
  /** The owning element as DOM.describeNode returned it, or null (a layer with no node: root, viewport, scrollbars). */
  node: { localName?: string; nodeName?: string; attributes?: string[] } | null
  width: number
  height: number
  drawsContent: boolean
  /** 559/553 v2: where the owning element lives (one read-only call per inspected layer), or null without an element. */
  where?: PerfLayerWhere | null
  /** v2 r2: how many layers this one stands for (its stratum's size; 1 when every layer is read). */
  weight?: number
}
/** The owner's nearest container and whether it shows. Never text; a grid tab is counted, its id never written. */
export interface PerfLayerWhere {
  container: 'grid-tab' | 'home-dock' | 'home-agent' | 'xterm' | 'nav/aside' | 'other'
  /** Inside a [data-grid-tab]: its aria-hidden (a tab stacked out of sight) — null outside one. */
  tabHidden: boolean | null
  /** The grid tab's id, used only to count distinct tabs (`tabs`). */
  tabId?: string | null
  inXterm: boolean
  visible: boolean | null
  rects: number
}
export interface PerfLayerCensus {
  layers: number
  drawsContent: number
  /** Layers looked at (the rest were past the time budget). */
  inspected: number
  /** v2 r2 (Codex): above PERF_LAYER_SAMPLE layers, one layer at a seeded random place in each run of `every` layers
   *  (stratified random: no phase can alias a repeating structure), weighted by its run's real size. `layers` and
   *  `drawsContent` are exact (the full list); the histograms are estimates that sum to the layers inspected for. */
  sampling?: { method: 'stratified-random'; every: number; seed: number }
  /** v2: layers by where their owner lives × shown or not × first reason (scaled), top 30; and distinct grid tabs. */
  byContainer?: Array<{ container: string; visible: string; reason: string; layers: number }>
  tabs?: number
  byReason: Array<{ reason: string; layers: number }>
  /** Top 40 owners by layer count, then area. */
  byOwner: Array<{ owner: string; reasons: string[]; layers: number; area: number }>
  error?: string
}
export const PERF_LAYER_TOP = 40
/** v2: above this many layers the census inspects a stratified random sample (one per run of k), so a 15 s budget
 *  never stops it in tree order (1,703 layers × 4 commands × ~4 ms would). 400 named the pattern in 559's probe. */
export const PERF_LAYER_SAMPLE = 400
export const layerSampleEvery = (total: number) => Math.max(1, Math.ceil(total / PERF_LAYER_SAMPLE))
const ATTR_KEEP = new Set(['id', 'class', 'data-testid'])

/** `div#id.class1.class2[data-testid=x]` from tag, a plain id, the first three plain class tokens (utility classes
 *  with brackets, colons, slashes or dots dropped) and a plain data-testid. Nothing else of the element is read. */
export function layerOwnerLabel(node: PerfLayerInput['node']): string {
  if (!node) return '(no element)'
  const attrs = node.attributes ?? []
  const get = (name: string) => { for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i] === name && ATTR_KEEP.has(name)) return attrs[i + 1]; return '' }
  const tag = (node.localName || node.nodeName || '?').toLowerCase()
  // Codex r1: id and data-testid are free text in principle (a path, an e-mail): kept only when they are a plain
  // identifier (letters, digits, - and _), and capped.
  const plain = (v: string) => (/^[A-Za-z][\w-]*$/.test(v) ? v.slice(0, 40) : '')
  const id = plain(get('id'))
  const cls = get('class').split(/\s+/).filter((c) => c && /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 3).map((c) => c.slice(0, 40))
  const testid = plain(get('data-testid'))
  return `${tag}${id ? `#${id}` : ''}${cls.map((c) => `.${c}`).join('')}${testid ? `[data-testid=${testid}]` : ''}`
}

export function summarizeLayers(total: number, inspected: readonly PerfLayerInput[], extra: { drawsContent?: number; sampling?: PerfLayerCensus['sampling'] } = {}): PerfLayerCensus {
  const byReason = new Map<string, number>()
  const byOwner = new Map<string, { owner: string; reasons: Set<string>; layers: number; area: number }>()
  const byContainer = new Map<string, { container: string; visible: string; reason: string; layers: number }>()
  const tabs = new Set<string>()
  for (const l of inspected) {
    const k = Math.max(1, Math.round(l.weight ?? 1))
    for (const r of l.reasons.length ? l.reasons : ['(none)']) byReason.set(r, (byReason.get(r) ?? 0) + k)
    const owner = layerOwnerLabel(l.node)
    const o = byOwner.get(owner) ?? byOwner.set(owner, { owner, reasons: new Set(), layers: 0, area: 0 }).get(owner)!
    o.layers += k
    o.area += Math.max(0, Math.round(l.width * l.height)) * k
    for (const r of l.reasons) o.reasons.add(r)
    if (l.where !== undefined) {
      const w = l.where
      const container = !w ? (l.node ? '(unresolved)' : '(no element)') : w.container === 'grid-tab' ? `grid-tab (${w.tabHidden ? 'hidden tab' : 'shown tab'})${w.inXterm ? ' › xterm' : ''}` : w.container
      const visible = !w ? '-' : w.visible === null ? `rects ${Math.min(w.rects, 2)}${w.rects > 1 ? '+' : ''}` : w.visible ? 'visible' : 'not visible'
      const reason = l.reasons[0] ?? '(none)'
      const key = `${container}|${visible}|${reason}`
      const c = byContainer.get(key) ?? byContainer.set(key, { container, visible, reason, layers: 0 }).get(key)!
      c.layers += k
      if (w?.tabId) tabs.add(w.tabId)
    }
  }
  return {
    layers: total,
    drawsContent: extra.drawsContent ?? inspected.reduce((n, l) => n + (l.drawsContent ? Math.max(1, Math.round(l.weight ?? 1)) : 0), 0),
    inspected: inspected.length,
    ...(extra.sampling ? { sampling: extra.sampling } : {}),
    ...(byContainer.size ? { byContainer: [...byContainer.values()].sort((a, b) => b.layers - a.layers).slice(0, 30), tabs: tabs.size } : {}),
    byReason: [...byReason].map(([reason, layers]) => ({ reason, layers })).sort((a, b) => b.layers - a.layers),
    byOwner: [...byOwner.values()].sort((a, b) => b.layers - a.layers || b.area - a.area).slice(0, PERF_LAYER_TOP)
      .map((o) => ({ owner: o.owner, reasons: [...o.reasons].sort(), layers: o.layers, area: o.area })),
  }
}
