import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import { fsyncDir, fsyncFile } from './durable-fs'

/** Claim the first check BEFORE sending it, so a failed request or restart cannot count twice.
 * No identifier or timestamp is stored. Existing electron-updater installs already have .updaterId;
 * use its presence only (never its contents) to avoid counting upgrades as new installations.
 * Failure to persist fails closed: updating still works, but no first-run count is sent.
 */
export function claimFirstUpdateCheck(userData: string): boolean {
  const marker = join(userData, 'update-first-check')
  try {
    const returning = existsSync(join(userData, '.updaterId'))
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
    fsyncFile(marker)
    fsyncDir(userData)
    return !returning
  } catch { return false }
}
