import { join } from 'path'
import type { AccountProfile } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { accountStore } from './profiles'
import { PermissionSync, type MergeResult } from './permission-sync'

/** 207: the app's permission sync — the default config's `permissions.allow`
 *  into every account profile (see permission-sync.ts). */

const logger = getLogger('accounts')

let sync: PermissionSync | null = null

function logResult(r: MergeResult): void {
  if (r.status === 'updated') logger.info(`permission sync: ${r.added.length} allow rule(s) added to ${r.dir}`)
  else if (r.status === 'skipped') logger.warn(`permission sync: ${r.dir} left alone (${r.reason})`)
}

function permissionSync(): PermissionSync {
  if (!sync) {
    const store = accountStore()
    sync = new PermissionSync({
      sourcePath: () => join(store.defaultClaudeDir(), 'settings.json'),
      profileDirs: () => store.snapshot().profiles.flatMap((p) => (p.configDir ? [p.configDir] : [])),
      onResult: logResult,
    })
  }
  return sync
}

/** Boot: sync every profile now, then on every change of the source. */
export function startPermissionSync(): boolean {
  const started = permissionSync().start()
  if (!started) logger.info('permission sync off (secondary instance or E2E)')
  return started
}

export function stopPermissionSync(): void {
  sync?.stop()
}

/** A profile just created, imported or re-provisioned. The default profile IS the source. */
export function syncProfilePermissions(profile: AccountProfile): MergeResult | null {
  return profile.configDir ? permissionSync().syncProfile(profile.configDir) : null
}

/** Tests only. */
export function setPermissionSyncForTests(next: PermissionSync | null): void {
  sync?.stop()
  sync = next
}
