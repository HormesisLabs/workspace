import { gitExe } from './win-tool-paths'
import { execFile } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { eq } from 'drizzle-orm'
import type { AgentProvenance, JudgeGit } from '../../shared/judge'
import type { ArtifactScope } from './artifact-snapshot'
import { gitTopLevel, judgeAssetsDir } from './judge-artifact-policy'
import { getDb, domains } from './database'
import { tabStore } from './tab-store'

/**
 * Who posted, from the calling pane — recorded automatically for judge cards
 * and agent surfaces, never parsed from task text. Unknown stays null.
 */

/** The request's caller, as api-server resolves it. Everything else in the
 *  provenance is looked up here. */
export interface AgentCaller {
  paneId: string | null
  tabId: string | null
  projectId: string | null
  cwd: string | null
  /** A card Workspace itself posts (no pane): how it names its author, e.g. "Workspace · accounts". */
  agentName?: string
  /** 520 r2: the pane the PANE TOKEN proves (secrets/caller.ts), the only authority for userData read grants.
   *  `paneId` above is attribution (a header an agent can set); absent here = no grant. */
  principal?: CallerPrincipal | null
}

export interface CallerPrincipal {
  paneId: string | null
  projectId: string | null
}

export function gitFacts(cwd: string | null): Promise<JudgeGit | null> {
  if (!cwd) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(gitExe(), ['-C', cwd, 'status', '--porcelain=v2', '--branch'], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null)
      let branch: string | null = null, head: string | null = null, dirty = false
      for (const line of stdout.split('\n')) {
        if (line.startsWith('# branch.oid ')) head = line.slice(13).trim() === '(initial)' ? null : line.slice(13).trim()
        else if (line.startsWith('# branch.head ')) branch = line.slice(14).trim() === '(detached)' ? null : line.slice(14).trim()
        else if (line && !line.startsWith('#')) dirty = true
      }
      resolve({ branch, head, dirty })
    })
  })
}

export function projectName(projectId: string | null): string | null {
  if (!projectId) return null
  try {
    return getDb().select({ name: domains.name }).from(domains).where(eq(domains.id, projectId)).get()?.name ?? null
  } catch {
    return null
  }
}

function projectPath(projectId: string | null): string | null {
  if (!projectId) return null
  try {
    return getDb().select({ path: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.path ?? null
  } catch {
    return null
  }
}

/** Where a post may read artifacts from (judge R3, surfaces): the project folder, the
 *  pane's cwd and that cwd's git top level. A caller with none of these can
 *  post no files. 520: inside userData only the token-proven pane's REGISTERED worker
 *  tree (its leaf's isolation record; a cwd can point anywhere) and that pane's
 *  project's judge-assets folder, made here so the refusal can name an existing
 *  folder. r2: both come from `principal` alone; none = no userData grant. */
export function callerScope(projectId: string | null, cwd: string | null, userData: string, principal: CallerPrincipal | null = null): ArtifactScope {
  const roots = new Set<string>()
  const pp = projectPath(projectId)
  if (pp) roots.add(pp)
  if (cwd) {
    roots.add(cwd)
    const top = gitTopLevel(cwd, existsSync)
    if (top) roots.add(top)
  }
  const isolation = principal?.paneId ? tabStore.findPaneById(principal.paneId)?.leaf?.isolation : undefined
  const ownTrees = isolation?.mode === 'tree' ? [isolation.tree] : []
  const assets = judgeAssetsDir(userData, principal?.projectId ?? null)
  if (assets) { try { mkdirSync(assets, { recursive: true }) } catch { /* the post still works from the tree */ } }
  return { roots: [...roots], userData, ownTrees, assetDirs: assets ? [assets] : [] }
}

export async function callerProvenance(caller: AgentCaller): Promise<AgentProvenance> {
  const pane = caller.paneId ? tabStore.findPaneById(caller.paneId) : null
  const tab = pane ? tabStore.snapshot().tabs[pane.tabId] : undefined
  const leaf = pane?.leaf
  const live = caller.paneId ? tabStore.listActiveAgentPanes().find(p => p.paneId === caller.paneId) : undefined
  // The pane's own cwd wins over the header: the header is what the MCP
  // server's process reports and an agent can start it anywhere.
  const cwd = live?.cwd ?? leaf?.cwd ?? tab?.cwd ?? caller.cwd ?? null
  return {
    paneId: caller.paneId,
    sessionId: leaf?.sessionId ?? null,
    tabId: caller.tabId ?? pane?.tabId ?? null,
    agentName: caller.agentName ?? live?.displayName ?? leaf?.userTitle ?? leaf?.agentIdentity?.name ?? leaf?.title ?? null,
    provider: live?.kind ?? (leaf?.paneKind === 'claude' || leaf?.paneKind === 'codex' || leaf?.paneKind === 'antigravity' ? leaf.paneKind : null),
    group: tab?.group ?? null,
    projectId: caller.projectId,
    projectName: projectName(caller.projectId),
    runId: tab?.graphRun?.id ?? null,
    nodeId: tab?.graphRun?.nodeId ?? null,
    cwd,
    git: await gitFacts(cwd),
  }
}

