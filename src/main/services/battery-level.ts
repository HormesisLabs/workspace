import { execFile } from 'node:child_process'
import type { BatteryLevel } from './keep-awake'

/**
 * The battery's level, for keep-awake's floor (428c). Electron tells only whether the Mac is on battery, not how full
 * it is, so this asks `pmset -g batt`, which only reads. Anything it cannot read is unknown (null): a Mac without a
 * battery, a pmset that fails or answers in another shape.
 */

/** " -InternalBattery-0 (id=…)\t100%; discharging; 2:19 remaining present: true" → { percent: 100, charging: false }.
 *  "charging", "charged" and "finishing charge" are charging; "discharging" and "AC attached; not charging" are not. */
export function parsePmsetBatt(text: string): BatteryLevel | null {
  const m = /InternalBattery[^\n]*?\t\s*(\d{1,3})%;\s*([^;\n]*)/.exec(text)
  if (!m) return null
  const percent = Number(m[1])
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  const status = m[2].trim().toLowerCase()
  const charging = status === 'charging' || status === 'charged' || status === 'finishing charge'
  return { percent, charging }
}

const PMSET = '/usr/bin/pmset'
const READ_TIMEOUT_MS = 2_000

/** Never rejects: a failure is unknown. */
export function readBatteryLevel(): Promise<BatteryLevel | null> {
  return new Promise((resolve) => {
    try {
      execFile(PMSET, ['-g', 'batt'], { timeout: READ_TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
        resolve(err ? null : parsePmsetBatt(String(stdout)))
      })
    } catch {
      resolve(null)
    }
  })
}
