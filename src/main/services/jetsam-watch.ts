/**
 * 642: the newest Jetsam report macOS wrote, for the memory admission gate (shared/memory-admission.ts).
 *
 * macOS writes `JetsamEvent-<local date-time>.ips` to /Library/Logs/DiagnosticReports when it kills processes for
 * memory (14 Nov: five between 10:55 and 11:24Z, then the kernel panic). The file lands a minute or two after the
 * event (JetsamEvent-2026-11-14-130402.ips was written at 13:06 local), and is first written under a leading dot
 * (`.JetsamEvent-…ips`), so both spellings count and the time is the file's own modification time: when we could
 * first know.
 *
 * Read once per governor sample (30 s): one readdir of a ~80-entry folder, and one stat per Jetsam file not seen
 * before (a file's time is cached by name; a dot file, still being written, is read again each time). Unreadable folder
 * (another OS, no permission): `latest()` throws, the governor records the failed read and keeps the newest time it
 * already saw; nothing is guessed.
 */
import { readdir, stat } from 'fs/promises'
import path from 'path'

export const DIAGNOSTIC_REPORTS_DIR = '/Library/Logs/DiagnosticReports'
export const JETSAM_REPORT = /^\.?JetsamEvent-.*\.ips$/

export interface JetsamWatch {
  /** The newest Jetsam report's time (ms), or null when there is none. Throws when the folder cannot be read. */
  latest(): Promise<number | null>
}

export function createJetsamWatch(dir = DIAGNOSTIC_REPORTS_DIR, fs: { readdir: typeof readdir; stat: typeof stat } = { readdir, stat }): JetsamWatch {
  const seen = new Map<string, number>()
  return {
    async latest() {
      const names = (await fs.readdir(dir)).filter((n) => JETSAM_REPORT.test(n))
      const present = new Set(names)
      for (const name of [...seen.keys()]) if (!present.has(name)) seen.delete(name)
      let newest: number | null = null
      for (const name of names) {
        let at = seen.get(name)
        // A dot file is still being written: its time moves, so it is read every time until it is renamed.
        if (at === undefined || name.startsWith('.')) {
          // 681 r3: any stat failure fails the whole read, a vanished one too (a dot file renamed mid-scan is the
          // newest report under another name), so a newer report we could not time never lets the gate reopen early;
          // the next sample lists the folder again.
          at = (await fs.stat(path.join(dir, name))).mtimeMs
          seen.set(name, at)
        }
        if (newest === null || at > newest) newest = at
      }
      return newest
    },
  }
}
