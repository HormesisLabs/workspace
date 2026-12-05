/** Live bindings for the F1 ledger host: this instance's userData, transcripts, rollouts and judge cards. */

import { app } from 'electron'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { tabStore } from '../tab-store'
import { listJudgeCards } from '../judge-store'
import { judgeSpansFrom, type LedgerHostDeps } from './run-ledger-host'
import type { AttemptStart } from './attempt-log'

function leafOf(s: AttemptStart) {
  return s.ptySessionId ? tabStore.findPaneBySessionId(s.ptySessionId)?.leaf : undefined
}

export function liveLedgerDeps(): LedgerHostDeps {
  const userData = () => app.getPath('userData')
  return {
    runsDir: () => join(userData(), 'graph-runs'),
    readText: async (p) => {
      try { return await readFile(p, 'utf8') } catch { return null }
    },
    claudePath: async (s) => {
      const sessionId = s.claudeSessionId ?? leafOf(s)?.claudeSessionId
      if (!sessionId) return null
      const { resolveConversationPath } = await import('../conversation-tail')
      return resolveConversationPath({ sessionId, cwd: s.cwd ?? leafOf(s)?.cwd })
    },
    // Codex ids are detected after the pane starts, so they are often missing
    // from the attempt's start record; the pane still knows them.
    codexPath: async (s) => {
      const leaf = leafOf(s)
      const sessionId = s.codexSessionId ?? leaf?.codexSessionId
      if (!sessionId) return null
      const { resolveCodexRolloutPath } = await import('../codex-discovery')
      return resolveCodexRolloutPath(s.codexRolloutPath ?? leaf?.codexRolloutPath, sessionId) ?? null
    },
    judgeForRun: (runId) => judgeSpansFrom(listJudgeCards(userData), runId),
    now: () => Date.now(),
  }
}
