import { statSync } from 'fs'
import type { LeafNode } from '../../shared/splitTree'

/** Transcript paths per session, resolved off the tick (async) and reused: a stat per tick is cheap, a resolve is not. */
const transcriptPaths = new Map<string, string | null>()

/** When this pane's transcript was last written. Null while its path is being resolved, or when it has none: unknown. */
export function transcriptWrittenAt(leaf: Pick<LeafNode, 'sessionId' | 'paneKind' | 'claudeSessionId' | 'codexRolloutPath' | 'cwd'>): number | null {
  const key = `${leaf.sessionId}:${leaf.claudeSessionId ?? ''}:${leaf.codexRolloutPath ?? ''}`
  if (leaf.paneKind === 'codex' && leaf.codexRolloutPath) transcriptPaths.set(key, leaf.codexRolloutPath)
  if (!transcriptPaths.has(key)) {
    transcriptPaths.set(key, null)
    if (leaf.paneKind === 'claude' && leaf.claudeSessionId) {
      void import('./conversation-tail').then(({ resolveConversationPath }) => resolveConversationPath({ sessionId: leaf.claudeSessionId!, cwd: leaf.cwd, ownPane: true }))
        .then((p) => { transcriptPaths.set(key, p) }).catch(() => {})
    }
    if (transcriptPaths.size > 2_000) transcriptPaths.delete(transcriptPaths.keys().next().value!)
  }
  const path = transcriptPaths.get(key)
  if (!path) return null
  try { return statSync(path).mtimeMs } catch { return null }
}
