import { BrowserWindow, ipcMain } from 'electron'
import { STORAGE_SETTINGS_IPC, type StorageSettingsStatus } from '../../../shared/storage-settings'
import { getScratchGcPrefsSync, setScratchGcPrefs } from '../settings'
import { historyIsScoped } from '../history-scope'
import { scratchGc } from './host'

export function registerStorageSettingsIpc(): void {
  ipcMain.handle(STORAGE_SETTINGS_IPC, async (event, request: { action?: string; enabled?: unknown }) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !BrowserWindow.fromWebContents(event.sender)) throw new Error('Workspace window required')
    if (historyIsScoped()) throw new Error('Storage settings are available in the primary Workspace only')
    if (request?.action === 'setEnabled') {
      if (typeof request.enabled !== 'boolean') throw new Error('enabled must be a boolean')
      await setScratchGcPrefs({ auto: request.enabled, firstRunConfirmedAt: request.enabled ? Date.now() : null })
    } else if (request?.action !== 'status') throw new Error('Unknown storage action')
    const report = scratchGc().report()
    return {
      enabled: getScratchGcPrefsSync().auto, scannedAt: report?.scannedAt ?? null,
      candidateBytes: report && !report.errors.length ? report.deletableBytes : null,
      lastRun: report?.lastRun ?? null,
    } satisfies StorageSettingsStatus
  })
}
