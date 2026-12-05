import { roles } from '../agent-roles'
import { app, ipcMain, BrowserWindow, webContents } from 'electron'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'fs'
import { join } from 'path'
import { TRANSCRIPT_ARCHIVE_IPC, type TranscriptArchivePolicy } from '../../../shared/transcript-archive'
import { getTranscriptArchivePolicy, setTranscriptArchivePolicy } from '../settings'
import { hostGovernor } from '../host-governor'
import { tabStore } from '../tab-store'
import { leaves } from '../../../shared/splitTree'
import { accountStore } from '../accounts/profiles'
import { historyIsScoped } from '../history-scope'
import { getLogger } from '../logger'
import { restoreSessionInRootSync } from './core'
import { transcriptRoots } from './roots'
import { TranscriptArchiveWorker } from './worker'

import { founderActiveDays as activeDays } from '../usage-days'
import { protectedSessions } from './protected-sessions'
let watching = false
const logger = getLogger('transcript-archive')
let worker: TranscriptArchiveWorker | undefined
export function transcriptArchiver(): TranscriptArchiveWorker {
  if (worker) return worker
  const file = join(app.getPath('userData'), 'transcript-archive-status.json')
  worker = new TranscriptArchiveWorker({
    roots: transcriptRoots,
    eligible: sessionId => roles().transcriptMayArchive(sessionId),
    activeDays: () => activeDays().days(),
    live: () => new Set([...protectedSessions(tabStore.list()), ...tabStore.listActiveClaudePanes().map(p => p.claudeSessionId).filter((id): id is string => !!id)]),
    pressure: () => { const s = hostGovernor().current(); return !s.sample || s.level !== 'green' || s.memLevel !== 'green' },
    policy: getTranscriptArchivePolicy,
    log: text => logger.info(text),
    save: status => { try { writeFileSync(file + '.tmp', JSON.stringify(status)); renameSync(file + '.tmp', file) } catch (e) { logger.warn(`status persistence: ${String(e)}`) } },
  })
  try { if (existsSync(file)) Object.assign(worker.status, JSON.parse(readFileSync(file, 'utf8')), { running: false }) } catch { /* start with empty statistics */ }
  return worker
}
export function startTranscriptArchive(): void {
  if (historyIsScoped() || process.env.HORMESIS_E2E === '1') return
  if (!watching) {
    watching = true
    const record = () => { try { activeDays().record(Date.now()) } catch (e) { logger.warn(`usage persistence: ${String(e)}`) } }
    const attach = (contents: Electron.WebContents) => {
      contents.on('before-input-event', record)
      contents.on('before-mouse-event', record)
    }
    webContents.getAllWebContents().forEach(attach)
    app.on('web-contents-created', (_event, contents) => attach(contents))
    app.on('browser-window-focus', record)
    if (BrowserWindow.getFocusedWindow()) record()
    app.once('before-quit', () => worker?.stop())
  }
  if (getTranscriptArchivePolicy().enabled) transcriptArchiver().start()
  else worker?.stop()
}
export function registerTranscriptArchiveIpc(): void {
  ipcMain.handle(TRANSCRIPT_ARCHIVE_IPC, async (_event, request: { action: string; policy?: Partial<TranscriptArchivePolicy>; tabId?: string; paneId?: string }) => {
    if (historyIsScoped()) throw new Error('Transcript maintenance is available in the primary Workspace only')
    const service = transcriptArchiver()
    if (request.action === 'status') return { status: { ...service.status, activeDaysRecorded: activeDays().days().length }, policy: getTranscriptArchivePolicy() }
    if (request.action === 'policy') {
      const policy = await setTranscriptArchivePolicy(request.policy ?? {})
      startTranscriptArchive()
      return policy
    }
    if (request.action === 'dryRun') return service.dryRun()
    if (request.action === 'restore') {
      const tab = tabStore.get(String(request.tabId))
      const pane = tab && leaves(tab.tree).find(p => p.id === request.paneId)
      if (!pane?.claudeSessionId || pane.paneKind !== 'claude') throw new Error('This pane has no Claude transcript to restore')
      const root = accountStore().projectsDirFor(pane.accountProfileId)
      if (!root) throw new Error('The pane’s account folder is unavailable')
      const restored = restoreSessionInRootSync(root, pane.claudeSessionId)
      logger.info(`manual restore ${pane.id}: ${restored} files`)
      await service.inventory()
      return { restored }
    }
    throw new Error('Unknown transcript archive action')
  })
}
