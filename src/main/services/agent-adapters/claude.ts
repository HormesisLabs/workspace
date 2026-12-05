import type { AgentAdapter, AgentSession } from './types'
import { win32ClaudeCodeCommand } from '../win-process-table'
import {
  listClaudeSessions,
  resolveSessionIdForPid,
} from '../claude-discovery'
import {
  resolveConversationPath as resolveClaudeConvoPath,
  readConversation as readClaudeConvo,
} from '../conversation-tail'

/**
 * Claude Code adapter. Wraps the existing claude-specific services so
 * the rest of the workspace can stop importing them directly.
 *
 * Process match regex matches both:
 *   - the standalone `claude` CLI (`/usr/local/bin/claude --resume X`)
 *   - the embedded `claude` shipped with Claude Desktop
 *     (`.../claude.app/Contents/MacOS/claude ...`)
 * but excludes Claude Desktop's electron helpers and grep itself
 * (those filters happen in the caller before the regex is applied).
 */
export const claudeAdapter: AgentAdapter = {
  name: 'claude',
  displayName: 'Claude',
  binary: 'claude',

  matchProcess(command: string): boolean {
    return (
      /(?:^|\/)claude(?:\s|$)/.test(command) ||
      /claude-code(?:\/|\s)/.test(command) ||
      /\/claude\.app\/Contents\/MacOS\/claude(?:\s|$)/.test(command) ||
      // 549 (#99): Windows spells it `"C:\Users\<u>\.local\bin\claude.exe" --resume X` or node + @anthropic-ai\claude-code.
      win32ClaudeCodeCommand(command)
    )
  },

  spawnCommand({ resumeSessionId }: { cwd: string; resumeSessionId?: string | null }): string {
    return resumeSessionId ? `claude --resume ${resumeSessionId}` : 'claude --continue'
  },

  async resolveSessionForPid(pid: number, cwd: string | null): Promise<string | null> {
    // No mtime fallback. The agents pill now buckets workspace vs
    // external via process ancestry (`workspaceOwned` in the result),
    // so we no longer need this function to produce an id-for-dedup
    // for cases where lsof can't see an open `.jsonl`. Returning null
    // truthfully — rather than guessing the most-recent .jsonl — also
    // prevents UI confusion where multiple panes in the same cwd would
    // all show the same "current conversation" badge.
    return resolveSessionIdForPid(pid, cwd)
  },

  async listSessions(opts?: { limit?: number }): Promise<AgentSession[]> {
    const sessions = await listClaudeSessions(opts)
    // listClaudeSessions returns ClaudeSession which is shape-compatible
    // with AgentSession; cast for clarity rather than re-map.
    return sessions as AgentSession[]
  },

  async readConversation(sessionId: string): Promise<string | null> {
    const path = await resolveClaudeConvoPath({ sessionId })
    if (!path) return null
    const tail = await readClaudeConvo(path)
    if (!tail) return null
    return tail.lines.join('\n')
  },

  async resolveConversationPath(sessionId: string, cwd?: string): Promise<string | null> {
    return resolveClaudeConvoPath({ sessionId, cwd })
  },
}
