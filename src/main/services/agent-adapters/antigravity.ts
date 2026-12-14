import type { AgentAdapter } from './types'
import { buildAntigravityCommand } from '../antigravity'

export const antigravityAdapter: AgentAdapter = {
  name: 'antigravity', displayName: 'Antigravity', binary: 'agy',
  matchProcess(command) {
    if (/(?:^|\s)--type=/.test(command)) return false
    const m = command.match(/^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/)
    return !!m && /^(?:agy|antigravity)(?:\.exe|\.cmd|\.bat)?$/i.test((m[1] ?? m[2] ?? m[3]).split(/[/\\]/).pop() ?? '')
  },
  spawnCommand: ({ resumeSessionId }) => buildAntigravityCommand({ conversationId: resumeSessionId ?? undefined }),
  // No global history browsing: slice 1 binds only fresh conversations owned by its panes.
}
