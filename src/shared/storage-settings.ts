export const STORAGE_SETTINGS_IPC = 'workspace:storage-settings'
export interface StorageSettingsStatus {
  enabled: boolean
  scannedAt: number | null
  candidateBytes: number | null
  lastRun: { at: number; freedBytes: number; deltaBytes: number | null; deleted: number } | null
}
