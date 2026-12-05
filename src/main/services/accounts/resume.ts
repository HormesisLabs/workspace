import { dirname, join } from 'path'
import { ensureSessionResumableFromCwd, resolveSessionResumableFromCwd } from '../claude-discovery'
import { encodeCwd } from '../conversation-tail'
import { assertPrimaryForGlobalWrite } from '../instance'
import { conversationLastEntryAt, copyConversation } from './switch'

/** Resume a pinned conversation, adopting only from the supplied managed roots.
 * Keep discovery's cwd/provenance barriers; never fall back to a fresh identity after a copy error. */
export function ensureAccountSessionResumable(cwd: string, sessionId: string, projectsDir: string, roots: string[]): boolean {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) return false
  let source: { path: string; at: number } | undefined
  // Compare before adopting: an existing pinned copy may be days behind.
  // Visit the pinned root first so equal timestamps keep its copy.
  for (const root of new Set([projectsDir, ...roots])) {
    const path = resolveSessionResumableFromCwd(cwd, sessionId, root)
    if (!path) continue
    const at = conversationLastEntryAt(path) ?? -Infinity
    if (!source || at > source.at) source = { path, at }
  }
  if (!source) return false
  if (source.path === join(projectsDir, encodeCwd(cwd), `${sessionId}.jsonl`)) return true
  assertPrimaryForGlobalWrite('Adopt a conversation into its pinned account')
  copyConversation(source.path, sessionId, dirname(projectsDir), encodeCwd(cwd), 'adopt')
  return ensureSessionResumableFromCwd(cwd, sessionId, projectsDir)
}
