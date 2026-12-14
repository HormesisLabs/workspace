import type { IpcMain } from 'electron'
import { existsSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { ACCOUNTS_DISCOVER_IPC, normalizeAccountLabel, type AccountProfile, type AccountsResult, type DiscoveredAccount } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { accountStore, canonicalDir, type AccountStore } from './profiles'
import { claudeJsonFor, identityReader } from './identity-host'
import { discoverAccounts } from './discover'
import type { ClaudeProcessEnv } from './process-env'
import { readLiveClaudeProcessEnvs } from './proc-environ'
import type { ProvisionReport } from './provision'

/**
 * Auto-discovery + import (accounts-auto slice A), human-only renderer IPC.
 * An agent cannot import an account: that decision is the human's.
 */

const logger = getLogger('accounts')

export interface DiscoverHostDeps {
  store(): AccountStore
  home(): string
  processes(): Promise<ClaudeProcessEnv[]>
  identity(claudeJsonPath: string): ReturnType<ReturnType<typeof identityReader>['read']>
  provision(profile: AccountProfile): Promise<ProvisionReport>
  /** Re-attribute a live pane (by PTY session id) to a profile; true if changed. */
  attribute(sessionId: string, profileId: string): boolean
  /** The Claude conversation id of the pane with this PTY session, if known. */
  paneConversation(sessionId: string): string | null
  /** Does `configDir` hold that conversation's transcript? */
  hasConversation(configDir: string, claudeSessionId: string): boolean
}

export class DiscoverHost {
  constructor(private readonly deps: DiscoverHostDeps) {}

  async discover(): Promise<{ found: DiscoveredAccount[]; processes: ClaudeProcessEnv[] }> {
    const store = this.deps.store()
    const processes = await this.deps.processes()
    const found = discoverAccounts({
      home: this.deps.home(),
      accountsRoot: join(this.deps.home(), '.claude-accounts'),
      profiles: store.snapshot().profiles,
      claudeDirFor: (p) => store.claudeDirFor(p),
      claudeJsonFor: (p) => claudeJsonFor(p),
      identity: (path) => this.deps.identity(path),
      processDirs: processes.map((p) => p.configDir).filter((d): d is string => !!d),
    })
    return { found, processes }
  }

  async importFound(input: { dir?: unknown; label?: unknown }): Promise<AccountsResult & { attributed?: number }> {
    try {
      if (typeof input.dir !== 'string' || !input.dir) throw new Error('choose a found account to add')
      // Only what discovery offers right now can be imported: never an arbitrary path.
      const { found, processes } = await this.discover()
      const want = canonicalDir(input.dir)
      const item = found.find((f) => f.dir === want)
      if (!item) throw new Error('that folder is no longer offered for import (already imported, removed, or not a Claude folder)')
      const store = this.deps.store()
      const taken = new Set(store.snapshot().profiles.map((p) => p.label.toLowerCase()))
      let label = normalizeAccountLabel(input.label) ?? normalizeAccountLabel(item.name) ?? 'Imported account'
      for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${(normalizeAccountLabel(input.label) ?? item.name).slice(0, 36)} ${n}`
      const profile = store.importExisting(label, item.dir)
      const report = await this.deps.provision(profile)
      if (report.errors.length) logger.warn(`imported account ${profile.id} provisioning: ${report.errors.join('; ')}`)
      // Panes whose claude already runs on this folder now say so — but only on
      // EVIDENCE that it is the pane's own conversation: its transcript lives in
      // this folder. A nested claude (run from the pane's Bash tool, a script)
      // inherits the pane's HORMESIS_PANE_ID with a different config dir, and
      // must never re-pin the pane (accounts-discover R2).
      let attributed = 0
      for (const p of processes) {
        if (!p.paneId || !p.configDir || canonicalDir(p.configDir) !== item.dir) continue
        const conversation = this.deps.paneConversation(p.paneId)
        if (!conversation || !this.deps.hasConversation(item.dir, conversation)) continue
        if (this.deps.attribute(p.paneId, profile.id)) attributed++
      }
      logger.info(`imported account ${profile.id} (${item.source}; mcp=${report.mcp} hooks=${report.hooks}; ${attributed} running pane(s) attributed)`)
      return { ok: true, snapshot: store.snapshot(), profile, attributed }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}

export const discoverHost = new DiscoverHost({
  store: accountStore,
  home: () => homedir(),
  processes: () => readLiveClaudeProcessEnvs(),
  identity: (path) => identityReader().read(path),
  provision: async (profile) => {
    const { accountsHost } = await import('./accounts-ipc')
    return accountsHost.provisionOne(profile)
  },
  attribute: (sessionId, profileId) => tabStore.attributeLeafAccount(sessionId, profileId),
  paneConversation: (sessionId) => tabStore.findPaneBySessionId(sessionId)?.leaf.claudeSessionId ?? null,
  hasConversation: (configDir, claudeSessionId) => conversationIn(configDir, claudeSessionId),
})

/** Is `<configDir>/projects/<any>/<id>.jsonl` present? */
export function conversationIn(configDir: string, claudeSessionId: string): boolean {
  if (!/^[0-9a-f-]{36}$/i.test(claudeSessionId)) return false
  const root = join(configDir, 'projects')
  try {
    return readdirSync(root).some((folder) => existsSync(join(root, folder, `${claudeSessionId}.jsonl`)))
  } catch {
    return false
  }
}

export function registerAccountsDiscoverHandlers(ipc: Pick<IpcMain, 'handle'>, host: DiscoverHost = discoverHost): void {
  ipc.handle(ACCOUNTS_DISCOVER_IPC.discover, async () => (await host.discover()).found)
  ipc.handle(ACCOUNTS_DISCOVER_IPC.importFound, (_e, input: { dir?: unknown; label?: unknown } | null) => host.importFound(input ?? {}))
}
