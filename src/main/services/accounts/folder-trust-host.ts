import { app, BrowserWindow, dialog } from 'electron'
import { join } from 'path'
import { realpathSync } from 'fs'
import { claudeMcpJsonPath } from '../claude-paths'
import { codexConfigTargets } from '../codex-config'
import { eq } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { scratchRegistry } from '../scratch-gc/host'
import { founderWorkRoots } from '../work-volume/core'
import { WORKER_TREES_DIR } from '../worker-trees/plan'
import { sealedTreeOf } from '../worker-trees/sweep'
import { installFolderTrustSources, under, type WorkspaceFolder } from './folder-trust'
import { hasFolderTrustConsent } from '../global-config-consent'
import { accountStore } from './profiles'

/** A lane copy: only `laneCopy` sets `laneClass` and `base`; the agent-facing register-scratch route cannot. */
function laneCopyOf(cwd: string): WorkspaceFolder | null {
  for (const r of scratchRegistry().list()) {
    if (!r.laneClass || !r.base) continue
    try {
      const folder = realpathSync(r.path)
      if (under(cwd, folder)) return { folder, source: realpathSync(r.base) }
    } catch { /* gone */ }
  }
  return null
}

/** 545: read fresh at each spawn. A failing source means no trust, never wider trust. */
export function installFolderTrustLive(): void {
  const base = app.getPath('userData')
  installFolderTrustSources({
    projectRoots: () => getDb().select({ path: domains.projectPath }).from(domains).all().map((d) => d.path).filter((p): p is string => !!p),
    projectRootOf: (domainId) => getDb().select({ path: domains.projectPath }).from(domains).where(eq(domains.id, domainId)).get()?.path ?? null,
    humanProjectsFile: () => join(base, 'folder-trust-human-projects.jsonl'),
    claudeConfigFiles: () => [claudeMcpJsonPath(), ...accountStore().snapshot().profiles.flatMap((p) => (p.configDir ? [join(p.configDir, '.claude.json')] : []))],
    codexConfigFile: () => codexConfigTargets().config,
    ledgerFile: () => join(base, 'folder-trust-written.jsonl'),
    madeFolder: (cwd) => sealedTreeOf(base, [join(base, WORKER_TREES_DIR), ...founderWorkRoots()], cwd) ?? laneCopyOf(cwd),
    // R2 (357): an Allow of the current consent list, read at each write. Remove, Not now and an earlier Allow write none.
    consented: hasFolderTrustConsent,
  })
}

/** 577: the human asked for Claude in home, or above it, in a pane with no project folder to use instead. */
export async function askForClaudeFolder(window: BrowserWindow | null): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: 'Choose a folder for Claude',
    message: 'Claude isn’t started in your home folder. Choose the folder to work in.',
    buttonLabel: 'Start Claude here',
    properties: ['openDirectory', 'createDirectory'],
  }
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
  return picked.canceled ? null : picked.filePaths[0] ?? null
}
