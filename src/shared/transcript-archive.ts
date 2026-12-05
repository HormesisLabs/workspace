export const TRANSCRIPT_ARCHIVE_IPC = 'transcript-archive:request'
export interface TranscriptArchivePolicy { enabled: boolean; afterHours: number; maximumAfterDays: number; afterActiveDays?: number; usageClock?: 1 }
export const TRANSCRIPT_ARCHIVE_DEFAULTS: TranscriptArchivePolicy = { enabled: true, afterHours: 24, maximumAfterDays: 7, afterActiveDays: 7, usageClock: 1 }
export const TRANSCRIPT_ARCHIVE_ACTIVE_DAYS = [2, 3, 7, 14, 30] as const
export function archivePolicy(value: Partial<TranscriptArchivePolicy> = TRANSCRIPT_ARCHIVE_DEFAULTS): TranscriptArchivePolicy {
  const afterHours = Number.isFinite(value.afterHours) ? Math.max(1, Math.min(8760, Number(value.afterHours))) : 24
  const maximumAfterDays = Number.isFinite(value.maximumAfterDays) ? Math.max(afterHours / 24, Math.min(3650, Number(value.maximumAfterDays))) : Math.max(7, afterHours / 24)
  const afterActiveDays = TRANSCRIPT_ARCHIVE_ACTIVE_DAYS.some(days => days === value.afterActiveDays) ? value.afterActiveDays : 7
  return { enabled: value.enabled === true, afterHours, maximumAfterDays, afterActiveDays, usageClock: 1 }
}
export interface TranscriptArchiveStatus {
  archivedBytes: number; storedBytes: number; savedBytes: number; files: number; failures: number
  activeDaysRecorded?: number
  mergedSplits?: number
  lastRun: number | null; lastError: string | null; running: boolean; paused: boolean
}
export interface TranscriptArchiveCandidate { path: string; sessionId: string; bytes: number; mtimeMs: number; level: 6 | 9; recompress?: boolean; idleActiveDays?: number }
