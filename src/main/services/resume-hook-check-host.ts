/**
 * 509 item 7: the live wiring of `resume-hook-check.ts`: pty-manager's one-per-resume report, the pane's account folder,
 * provisioning's install, the lead rule and the plumbing note. Started and stopped with the liveness wiring.
 */
import { homedir } from 'os'
import { join } from 'path'
import { accountStore } from './accounts/profiles'
import { claudeMcpJsonPath } from './claude-paths'
import { installIntoClaude, settingsHooksCurrent } from './claude-config'
import { tellSender } from './delivery-plumbing'
import { leadOfPane } from './lead-ownership'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { checkResumeNoHook, profilePaths, type ResumeHookDeps } from './resume-hook-check'

const log = getLogger('wake')

const deps: ResumeHookDeps = {
  pane: (sessionId) => {
    const found = tabStore.findPaneBySessionId(sessionId)
    if (!found) return null
    const name = found.leaf.userTitle ?? found.leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(found.tabId) ?? `Session ${sessionId.slice(0, 8)}`
    return { paneId: found.leaf.id, name }
  },
  configDir: (id) => (id ? accountStore().get(id)?.configDir ?? null : null),
  paths: (dir) => profilePaths(dir, { mcpJson: claudeMcpJsonPath(), settings: join(homedir(), '.claude', 'settings.json') }),
  hooksInstalled: (settings) => settingsHooksCurrent(settings),
  install: (paths) => installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths }),
  leadOf: (paneId) => leadOfPane(paneId),
  tell: (sessionId, text) => tellSender({ event: 'resume-no-hook', senderSessionId: sessionId, text }),
  log: (line) => log.info(line),
}

export function startResumeHookCheck(): void {
  ptyManager.setResumeNoHookListener?.((e) => { void checkResumeNoHook(e, deps).catch((err: unknown) => log.warn(`[resume-no-hook] ${e.id}: ${err instanceof Error ? err.message : String(err)}`)) })
}
export function stopResumeHookCheck(): void { ptyManager.setResumeNoHookListener?.(null) }
