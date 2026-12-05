import { app, BrowserWindow, contentTracing, ipcMain, shell, webContents } from 'electron'
import { cpus, freemem, loadavg, totalmem } from 'os'
import { join } from 'path'
import { FEATURES } from '../../../shared/feature-flags'
import { PERF_SNAPSHOT_IPC, PERF_SNAPSHOT_SAMPLE, PERF_SNAPSHOT_SAMPLE_REPLY, PERF_SNAPSHOT_STATUS_EVENT } from '../../../shared/perf-snapshot'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { PerfSnapshotService } from './core'
import { RendererHeapSampler } from './renderer-sampler'
import { takeLayerCensus } from './layer-census'

const logger = getLogger('perf-snapshot')
const kb = (bytes: number) => Math.round(bytes / 1024)
const windows = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !w.webContents.isDestroyed())

const sampler = new RendererHeapSampler(() => windows().map((w) => ({
  id: w.webContents.id,
  pid: w.webContents.getOSProcessId(),
  send: (id: number) => w.webContents.send(PERF_SNAPSHOT_SAMPLE, { id }),
})))

/** Counts only (no names, paths or titles): how big the fleet and the window were while the snapshot ran. */
function context(): Record<string, unknown> {
  const sessions = ptyManager.listSessions()
  const byKind: Record<string, number> = {}
  for (const s of sessions) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1
  return {
    app: { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, arch: process.arch },
    features: FEATURES,
    host: { cpus: cpus().length, loadavg: loadavg(), totalMemKB: kb(totalmem()), freeMemKB: kb(freemem()) },
    fleet: {
      liveTerminals: sessions.length,
      liveTerminalsByKind: byKind,
      panes: tabStore.listAllPaneIds().length,
      liveAgentPanes: tabStore.listActiveAgentPanes().length,
      archivedPanes: tabStore.listArchivedPanes().length,
    },
    windows: windows().length,
    webContents: webContents.getAllWebContents().length,
  }
}

let service: PerfSnapshotService | undefined
export function perfSnapshots(): PerfSnapshotService {
  return service ??= new PerfSnapshotService({
    enabled: () => FEATURES.founderTools,
    // The brief's place: <userData>/logs. A test or replay instance already keeps its main.log there (index.ts).
    logsDir: () => join(app.getPath('userData'), 'logs'),
    startTrace: async (config) => { await contentTracing.startRecording(config) },
    stopTrace: (file) => contentTracing.stopRecording(file),
    traceBufferPercent: async () => (await contentTracing.getTraceBufferUsage()).percentage,
    processes: () => app.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      ...(m.serviceName || m.name ? { name: m.serviceName || m.name } : {}),
      cpuPercent: m.cpu.percentCPUUsage,
      ...(m.cpu.cumulativeCPUUsage !== undefined ? { cpuSeconds: m.cpu.cumulativeCPUUsage } : {}),
      idleWakeups: m.cpu.idleWakeupsPerSecond,
      workingSetKB: m.memory.workingSetSize,
      peakWorkingSetKB: m.memory.peakWorkingSetSize,
      ...(m.memory.privateBytes !== undefined ? { privateKB: m.memory.privateBytes } : {}),
    })),
    main: () => {
      const mem = process.memoryUsage()
      return { rssKB: kb(mem.rss), heapUsedKB: kb(mem.heapUsed), heapTotalKB: kb(mem.heapTotal), externalKB: kb(mem.external) }
    },
    renderers: (timeoutMs) => sampler.sample(timeoutMs),
    context,
    // 553: the main window's compositor layers (read-only CDP; skipped if a debugger is already attached).
    layers: async () => { const w = windows()[0]; return w ? takeLayerCensus(w.webContents.debugger) : null },
    publish: (status) => { for (const w of windows()) w.webContents.send(PERF_SNAPSHOT_STATUS_EVENT, status) },
    log: (line) => logger.info(line),
  })
}

export function registerPerfSnapshotIpc(): void {
  ipcMain.on(PERF_SNAPSHOT_SAMPLE_REPLY, (event, payload: unknown) => sampler.reply(event.sender.id, payload))
  ipcMain.handle(PERF_SNAPSHOT_IPC, async (_event, request: { action?: string } | undefined) => {
    const action = request?.action
    if (action === 'status') return perfSnapshots().status()
    // Only the founder's click reaches here (preload `perfSnapshot.start`); a public build refuses in the service.
    if (action === 'start') return perfSnapshots().start()
    if (action === 'reveal') {
      // Only a folder this service wrote; a public build never has one (start refuses there).
      const { dir, files } = perfSnapshots().status()
      if (!dir) return { ok: false }
      shell.showItemInFolder(files.length ? join(dir, files[0]) : dir)
      return { ok: true }
    }
    throw new Error('Unknown performance snapshot action')
  })
}
