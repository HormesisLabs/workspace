/**
 * 509 item 7: a resumed Claude whose own wake hook never started within RESUME_HOOK_WAIT_MS, with no screen of Claude's
 * up to explain it (pty-manager `setResumeNoHookListener`, once per resume). It cannot take messages: they wait for its
 * next turn or the human's Deliver now. Before 509 that was one log line and a Health row, so a pane could stay deaf
 * for half an hour with nobody told.
 *
 * Here: (1) the pane's ACCOUNT folder is checked for Workspace's hooks, the one cause Workspace can repair (a folder
 * provisioned before the hooks, or edited since); any of the set missing (578: the whole set, `settingsHooksCurrent`) →
 * reinstalled the way provisioning does (`installIntoClaude` with that folder's paths, only-if-missing). Claude reads
 * hooks at start, so a reinstall needs the pane restarted. `present` does not clear the pane: 578's hooks were all there
 * and fired, and the poll was refused (pty-manager `decideArrival`; its log line says why).
 * (2) Its lead is told, once, in one plumbing line (`tellSender`), never a founder toast: what it means, what was done.
 * Pure orchestration over `ResumeHookDeps`; the live wiring is `startResumeHookCheck`.
 */
import { join } from 'path'

export interface ResumeNoHook { id: string; accountProfileId: string | null; resumedForMs: number }
export interface ResumeHookDeps {
  pane(sessionId: string): { paneId: string; name: string } | null
  /** The pane's account folder (its CLAUDE_CONFIG_DIR), or null for the default `~/.claude`. */
  configDir(accountProfileId: string | null): string | null
  /** The files Workspace's install writes for that folder. */
  paths(configDir: string | null): { mcpJson: string; settings: string }
  hooksInstalled(settingsPath: string): boolean
  install(paths: { mcpJson: string; settings: string }): Promise<{ hooks: { status: string; message?: string } }>
  leadOf(paneId: string): { sessionId: string } | undefined
  tell(sessionId: string, text: string): Promise<unknown>
  log(line: string): void
}

export type HookState = 'present' | 'reinstalled' | 'missing'

export function resumeNoHookNote(p: { name: string; paneId: string; seconds: number; folder: string; hooks: HookState; why?: string }): string {
  const head = `${p.name} (pane ${p.paneId}) was resumed ${p.seconds} s ago and its wake hook never started, so it cannot take messages yet: they wait for its next turn, or the human's Deliver now types them once it is idle at its prompt.`
  if (p.hooks === 'present') return `${head} Workspace's hooks are installed in its account folder (${p.folder}); a screen of Claude's that Workspace does not know may be up in that pane.`
  if (p.hooks === 'reinstalled') return `${head} Workspace's hooks were missing from its account folder (${p.folder}) and are reinstalled now; Claude reads them when it starts, so the pane hears messages after a restart.`
  return `${head} Workspace's hooks are missing from its account folder (${p.folder}) and could not be reinstalled${p.why ? ` (${p.why})` : ''}.`
}

export async function checkResumeNoHook(e: ResumeNoHook, deps: ResumeHookDeps): Promise<{ hooks: HookState; told: boolean }> {
  const dir = deps.configDir(e.accountProfileId)
  const paths = deps.paths(dir)
  let hooks: HookState = 'present'
  let why: string | undefined
  if (!deps.hooksInstalled(paths.settings)) {
    try {
      const r = await deps.install(paths)
      hooks = deps.hooksInstalled(paths.settings) ? 'reinstalled' : 'missing'
      if (hooks === 'missing') why = r.hooks.message ?? `install answered ${r.hooks.status}`
    } catch (err) { hooks = 'missing'; why = err instanceof Error ? err.message : String(err) }
  }
  const folder = dir ?? '~/.claude'
  deps.log(`[resume-no-hook] ${e.id}: no wake hook ${Math.round(e.resumedForMs / 1000)} s after its resume; hooks in ${folder}: ${hooks}${why ? ` (${why})` : ''}`)
  const pane = deps.pane(e.id)
  const lead = pane ? deps.leadOf(pane.paneId) : undefined
  if (!pane || !lead || lead.sessionId === e.id) return { hooks, told: false }
  await deps.tell(lead.sessionId, resumeNoHookNote({ name: pane.name, paneId: pane.paneId, seconds: Math.round(e.resumedForMs / 1000), folder, hooks, why })).catch(() => undefined)
  return { hooks, told: true }
}

export const profilePaths = (configDir: string | null, defaults: { mcpJson: string; settings: string }) =>
  configDir ? { mcpJson: join(configDir, '.claude.json'), settings: join(configDir, 'settings.json') } : defaults
