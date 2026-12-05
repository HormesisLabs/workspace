import { BrowserWindow, Notification, app } from 'electron'
import { isSilentMode } from '../silent-mode'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { dirname, join } from 'path'
import { IPC } from '../../../shared/ipc-channels'
import { TYPING_WINDOW_MS, formatHeadline } from '../../../shared/reports'
import { projectName } from '../agent-provenance'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { ReportsService, type ReportCaller, type ReportsPorts, type ReportsState } from './service'

/**
 * Reports wiring (lane 338): `userData/reports.json` (atomic), the renderer
 * push, the typing signal, and the one OS notification (window hidden + bad).
 * The map is not touched: reports have their own channel and store.
 */

const logger = getLogger('reports')

let pathOverride: string | null = null
export function __setReportsPathForTest(p: string | null): void { pathOverride = p; service = null }
const storePath = () => pathOverride ?? join(app.getPath('userData'), 'reports.json')

function load(): ReportsState {
  const p = storePath()
  if (!existsSync(p)) return { reports: {}, rules: {} }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<ReportsState>
    return { reports: raw.reports ?? {}, rules: raw.rules ?? {} }
  } catch (err) {
    logger.warn(`reports.json unreadable, starting empty (kept aside): ${err}`)
    try { renameSync(p, `${p}.corrupt-${Date.now()}`) } catch { /* best effort */ }
    return { reports: {}, rules: {} }
  }
}

function save(s: ReportsState): void {
  const p = storePath()
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(`${p}.tmp`, JSON.stringify(s), 'utf8')
  renameSync(`${p}.tmp`, p)
}

function send(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, payload)
}

const windowHidden = () => {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  return wins.length === 0 || wins.every((w) => !w.isVisible() || w.isMinimized() || !w.isFocused())
}

const osNoticeAt = new Map<string, number>()
const OS_NOTICE_THROTTLE_MS = 20_000

const ports: ReportsPorts = {
  load,
  save,
  typing: () => Date.now() - ptyManager.lastHumanInputAnyAt() < TYPING_WINDOW_MS,
  broadcast: (summary) => send(IPC.REPORTS_UPDATED, { report: summary }),
  broadcastRules: (rules) => send(IPC.REPORTS_RULES_UPDATED, { rules }),
  arrival: (e) => {
    send(IPC.REPORTS_ARRIVAL, e)
    // The only OS notification: bad news while the window is not in front.
    if (e.revision.severity !== 'bad' || !windowHidden() || isSilentMode() || !Notification.isSupported()) return
    const last = osNoticeAt.get(e.reportId) ?? 0
    if (Date.now() - last < OS_NOTICE_THROTTLE_MS) return
    osNoticeAt.set(e.reportId, Date.now())
    try {
      new Notification({ title: `${e.projectName ?? 'Report'} · ${e.revision.title}`, body: `${formatHeadline(e.revision.headline)}${e.revision.line ? ` — ${e.revision.line}` : ''}`.slice(0, 180), silent: true }).show()
    } catch (err) { logger.warn(`report OS notification failed: ${err}`) }
  },
  note: (code, text) => logger.warn(`[${code}] ${text}`),
  now: () => Date.now(),
  newId: () => randomBytes(6).toString('hex'),
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
}

let service: ReportsService | null = null
export function reportsService(): ReportsService { return (service ??= new ReportsService(ports)) }

/**
 * Who is publishing, from main's own records (never from the body):
 * a perma-agent pane → its definition; a graph-run node → the run's graph;
 * any other pane → the pane itself (resume keeps the pane id).
 */
export function resolveReportCaller(paneId: string | null, projectId: string | null): ReportCaller {
  if (!paneId) return { paneId: null, projectId, projectName: projectName(projectId), agentName: null, owner: null }
  const found = tabStore.findPaneById(paneId)
  const tab = found ? tabStore.snapshot().tabs[found.tabId] : undefined
  const paneProject = found ? tabStore.getTabDomainId(found.tabId) ?? projectId : projectId
  const leaf = found?.leaf
  const agentName = leaf?.userTitle ?? leaf?.agentIdentity?.name ?? leaf?.title ?? null
  let owner = `pane:${paneId}`
  if (leaf?.permaAgentId && paneProject) owner = `perma:${paneProject}:${leaf.permaAgentId}`
  else if (tab?.graphRun?.name && paneProject) owner = `graph:${paneProject}:${tab.graphRun.name}`
  return { paneId, projectId: paneProject ?? null, projectName: projectName(paneProject ?? null), agentName, owner }
}
