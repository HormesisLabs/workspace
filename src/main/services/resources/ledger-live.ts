import { usagePaneStore } from './usage-pane-store'
import { eq } from 'drizzle-orm'
import { dirname, join } from 'path'
import { getDb, getDbPath, domains } from '../database'
import { dirLedgerFileStore } from './ledger-file-store'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { accountStore } from '../accounts/profiles'
import { ResourceLedgerService, defaultCodexSessionsDir, type ClaudeRoot } from './ledger-host'
import type { LedgerPaneInput, LedgerProjectInput, LedgerTerminalInput } from './ledger'

/**
 * The app's ledger: `ledger-host.ts` wired to the real fleet, projects,
 * account roots and PTYs. Built on first use; one scanner for the process.
 */

let service: ResourceLedgerService | null = null

function claudeRoots(): ClaudeRoot[] {
  const store = accountStore()
  const out: ClaudeRoot[] = []
  for (const p of store.snapshot().profiles) {
    const projectsDir = store.projectsDirFor(p.id)
    if (projectsDir && !out.some((r) => r.projectsDir === projectsDir)) out.push({ accountProfileId: p.id, projectsDir })
  }
  return out
}

function projects(): LedgerProjectInput[] {
  return getDb()
    .select({ id: domains.id, name: domains.name, path: domains.projectPath })
    .from(domains)
    .where(eq(domains.isActive, true))
    .all()
    .map((d) => ({ id: d.id, name: d.name, path: d.path ?? null }))
}

function panes(): LedgerPaneInput[] {
  const activity = ptyManager.getAgentActivity()
  const row = (p: ReturnType<typeof tabStore.listActiveAgentPanes>[number] & { kind: 'claude' | 'codex' }, state: LedgerPaneInput['state']): LedgerPaneInput => ({
    sessionId: p.sessionId,
    paneId: p.paneId,
    kind: p.kind,
    projectId: p.domainId,
    group: p.group,
    displayName: p.displayName,
    role: p.agentIdentity?.role ?? null,
    state,
    conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId)?.toLowerCase() ?? null,
    accountProfileId: p.accountProfileId ?? null,
  })
  return [
    ...tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => row(p, activity.get(p.sessionId)?.state ?? 'gone')),
    ...(tabStore.listArchivedAgentPanes?.() ?? []).filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => row(p, 'archived')),
  ]
}

function terminals(): LedgerTerminalInput[] {
  return ptyManager.listSessions().map((s) => ({ sessionId: s.id, projectId: s.domainId, kind: s.kind }))
}

function ptys(): { live: number; ptmxMax: number | null } | null {
  try {
    const u = ptyManager.getPtyUsage()
    return { live: u.used, ptmxMax: u.max ?? null }
  } catch {
    return null
  }
}

export function resourceLedger(): ResourceLedgerService {
  if (!service) {
    // 523: parses outlive the process, so a start reads only the transcripts that changed.
    const fileStore = dirLedgerFileStore(join(dirname(getDbPath()), 'resource-ledger'))
    void fileStore.prune()
    service = new ResourceLedgerService({
      claudeRoots,
      codexSessionsDir: defaultCodexSessionsDir,
      projects,
      panes,
      terminals,
      ptys,
      fileStore,
      paneStore: usagePaneStore(join(dirname(getDbPath()), 'usage-panes.json')),
    })
  }
  return service
}
