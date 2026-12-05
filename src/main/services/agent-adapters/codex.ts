import type { AgentAdapter, AgentSession } from './types'
import { buildCodexCommand, buildCodexResumeCommand } from '../../../shared/codex'
import { listCodexSessions, resolveCodexRolloutPath } from '../codex-discovery'
import { readFile } from 'fs/promises'
import { getLogger } from '../logger'

/**
 * OpenAI Codex CLI adapter.
 *
 * Codex records each interactive session as a "rollout" file at
 * `~/.codex/sessions/YYYY/MM/DD/rollout-<ISO-ts>-<uuid>.jsonl` (verified on
 * codex-cli 0.144.5) — the heavy lifting (nested-layout listing, uuid→path
 * resolution, session-meta parsing) lives in ../codex-discovery, shared with
 * tab-store's post-spawn session detection.
 *
 * Resume is the `codex resume <id>` SUBCOMMAND — the old `--resume` flag no
 * longer exists in current builds.
 *
 * If the directory shape changes between Codex versions, the methods here
 * gracefully return empty/null. The PTY spawn always works.
 */

const logger = getLogger('agent-adapter:codex')

export const codexAdapter: AgentAdapter = {
  name: 'codex',
  displayName: 'Codex',
  binary: 'codex',

  matchProcess(command: string): boolean {
    // Match `codex` invoked as a CLI binary, but NOT incidental mentions
    // (e.g. `vim /home/me/codex`). Match argv[0] specifically: take the first
    // token (respecting a quoted path with spaces — "C:\Program Files\codex.exe"),
    // strip its directory with either separator, then compare the basename.
    //
    // The previous /(?:^|\/)codex(?:\s|$)/ had two holes: it never matched on
    // Windows (backslash separators, and `.exe` isn't \s|$ — so external Codex
    // processes were invisible in the agents pill there), while `vim /path/codex`
    // DID match — the exact incidental mention it claimed to exclude.
    const m = command.match(/^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/)
    if (!m) return false
    const argv0 = m[1] ?? m[2] ?? m[3] ?? ''
    const base = argv0.split(/[/\\]/).pop() ?? ''
    return /^codex(\.exe|\.cmd|\.bat)?$/i.test(base)
  },

  spawnCommand({ resumeSessionId }: { cwd: string; resumeSessionId?: string | null }): string {
    return resumeSessionId ? buildCodexResumeCommand(resumeSessionId) : buildCodexCommand()
  },

  // Codex doesn't expose a clear way to identify which session a running
  // process is on (no lsof-visible handle with a stable schema). Panes HW
  // owns get their id from tab-store's rollout-file detection instead.
  async resolveSessionForPid(): Promise<string | null> {
    return null
  },

  async listSessions(opts?: { limit?: number }): Promise<AgentSession[]> {
    return listCodexSessions({ limit: opts?.limit })
  },

  async readConversation(sessionId: string): Promise<string | null> {
    const path = resolveCodexRolloutPath(undefined, sessionId)
    if (!path) return null
    try {
      return await readFile(path, 'utf8')
    } catch (err) {
      logger.debug(`readFile failed for ${path}: ${err}`)
      return null
    }
  },

  async resolveConversationPath(sessionId: string): Promise<string | null> {
    return resolveCodexRolloutPath(undefined, sessionId)
  },
}
