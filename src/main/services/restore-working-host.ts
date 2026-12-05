/**
 * 265 r2 — the IO half of restore-working: read each delegate's recent transcript so restore can tell an open
 * delegation from one whose delegate already delivered, gave a verdict, toasted or asked a question.
 * Runs once at boot after the tab store hydrates, before any pane is restored; bounded by the caller's timeout.
 */
import { resolveCodexRolloutPath } from './codex-discovery'
import { readConversationTail, resolveConversationPath } from './conversation-tail'
import { filterOpenDelegations } from './restore-working'
import { tabStore } from './tab-store'

/** Enough for the last turn of a long agent (tool output included); never the whole session. */
export const DELEGATE_TAIL_BYTES = 256 * 1024

export async function delegateTail(paneId: string): Promise<string[] | null> {
  const found = tabStore.findPaneById(paneId)
  if (!found) return null
  const leaf = found.leaf
  const cwd = leaf.cwd ?? tabStore.get(found.tabId)?.cwd
  const path = leaf.paneKind === 'claude' && leaf.claudeSessionId
    ? await resolveConversationPath({ sessionId: leaf.claudeSessionId, cwd }).catch(() => null)
    : leaf.paneKind === 'codex' && leaf.codexSessionId
      ? resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId)
      : null
  if (!path) return null
  return (await readConversationTail(path, DELEGATE_TAIL_BYTES)).lines
}

export function openDelegations(delegatedBy: ReadonlyMap<string, readonly string[]>) {
  return filterOpenDelegations(delegatedBy, delegateTail)
}
