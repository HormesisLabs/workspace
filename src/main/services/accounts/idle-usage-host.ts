import { app, BrowserWindow } from 'electron'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { loadavg } from 'node:os'
import { getLogger } from '../logger'
import { isSecondaryInstance } from '../instance'
import { getClaudePlanUsageSync } from '../settings'
import { getAvailability } from '../agent-adapters'
import { accountStore } from './profiles'
import { claudeJsonFor, identityReader } from './identity-host'
import { accountHistory } from './history-host'
import { invalidateCapacity, setCapacityUsageSource } from './capacity-host'
import { IdleUsagePoller, type UsageAccount } from './idle-usage'
import { readIdleUsage } from './idle-usage-reader'
import { ACCOUNTS_CHANGED_EVENT } from '../../../shared/accounts'

let poller: IdleUsagePoller | null = null
function accounts(): UsageAccount[] {
  if (!getClaudePlanUsageSync()) return []
  return accountStore().snapshot().profiles.flatMap((profile) => {
    const identity = identityReader().read(claudeJsonFor(profile))
    if (identity.state !== 'signed-in' || (profile.fingerprint && profile.fingerprint !== identity.fp)) return []
    return [{ id: profile.id, fingerprint: identity.fp, configDir: profile.configDir }]
  })
}

/** Primary app only; opening Accounts and querying capacity reuse this same rate-limited poller. */
export function startIdleUsage(): void {
  if (poller || isSecondaryInstance()) return
  const cwd = join(app.getPath('userData'), 'idle-usage')
  poller = new IdleUsagePoller({
    accounts,
    read: async (account, signal) => {
      const started = performance.now(), load = loadavg()[0]
      const phases: Array<{ phase: string; ms: number }> = []
      let outcome = 'failed'
      try {
        await mkdir(cwd, { recursive: true })
        const binary = (await getAvailability()).find((a) => a.name === 'claude' && a.available)?.binaryPath
        if (!binary) throw new Error('CLI unavailable')
        if (signal.aborted) throw new Error('aborted')
        const result = await readIdleUsage(account, signal, cwd, binary, (phase) => phases.push({ phase, ms: Math.round(performance.now() - started) }))
        outcome = 'ok'
        return result
      } finally {
        // Fixed phase names and timings only: never output, paths, credentials or provider error text.
        try { getLogger('account-usage').info('read', { profile: account.id, load, ms: Math.round(performance.now() - started), outcome: signal.aborted ? 'aborted' : outcome, phases: [...phases] }) } catch { /* diagnostics only */ }
      }
    },
    record: (account, sample) => accountHistory().observe(account.id, { ...sample, source: 'idle-poll' }),
    changed: () => {
      invalidateCapacity()
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT)
    },
  })
  const active = poller
  setCapacityUsageSource({
    request: () => active.request(),
    status: (ids) => accounts().filter((a) => ids.includes(a.id)).map((a) => active.status(a))
      .reduce<ReturnType<IdleUsagePoller['status']>>((latest, value) => value && (!latest || value.attemptedAt > latest.attemptedAt) ? value : latest, null),
  })
  active.start()
  app.once('before-quit', () => { active.stop(); poller = null; setCapacityUsageSource(null) })
}
