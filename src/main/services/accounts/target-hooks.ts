import type { AccountProfile } from '../../../shared/accounts'

export interface TargetHooksDeps {
  paths(configDir: string): { mcpJson: string; settings: string }
  /** Does this settings.json hold Workspace's whole hook set? (`settingsHooksCurrent`) */
  current(settingsPath: string): boolean
  install(paths: { mcpJson: string; settings: string }): Promise<{ hooks: { status: string; message?: string }; nodeMissing?: boolean }>
  log(line: string): void
}

/**
 * 578: before an agent is restarted into an account's folder, that folder holds Workspace's whole hook set. Claude reads
 * hooks when it starts, so an agent started without its wake hook stays deaf until a restart. Answers null when the move
 * may go on, else why not.
 *  - A folder already whole costs one small file read and writes nothing, the usual case.
 *  - A batch of moves into one folder shares one repair.
 *  - No Node: no folder can run hooks and the agent has none where it is, so refusing would only strand it.
 *  - The default account has no folder of its own to provision: its setup is the boot install.
 */
export function targetHooksEnsurer(deps: TargetHooksDeps): (profile: Pick<AccountProfile, 'id' | 'label' | 'configDir'>) => Promise<string | null> {
  const repairing = new Map<string, Promise<string | null>>()
  const repair = async (profile: Pick<AccountProfile, 'id' | 'label'>, paths: { mcpJson: string; settings: string }): Promise<string | null> => {
    try {
      const r = await deps.install(paths)
      if (r.nodeMissing) {
        deps.log(`[hooks] ${profile.id}: no Node.js, so its hooks cannot be written; the move goes on`)
        return null
      }
      if (deps.current(paths.settings)) {
        deps.log(`[hooks] ${profile.id}: the hook set was incomplete and is repaired before the move`)
        return null
      }
      return `Workspace's hooks could not be installed for "${profile.label}" (${r.hooks.message ?? `the install answered ${r.hooks.status}`})`
    } catch (err) {
      return `Workspace's hooks could not be installed for "${profile.label}" (${err instanceof Error ? err.message : String(err)})`
    }
  }
  return (profile) => {
    if (!profile.configDir) return Promise.resolve(null)
    const paths = deps.paths(profile.configDir)
    if (deps.current(paths.settings)) return Promise.resolve(null)
    const running = repairing.get(paths.settings)
    if (running) return running
    const run = repair(profile, paths).finally(() => repairing.delete(paths.settings))
    repairing.set(paths.settings, run)
    return run
  }
}
