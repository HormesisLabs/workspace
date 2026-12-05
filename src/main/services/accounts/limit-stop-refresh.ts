import { readAgentLastMessage } from '../agent-last-message'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'

/**
 * 720: Health reads a few transcripts a minute, so an agent that has just stopped at its usage limit reads `blocked`
 * for minutes, and a move asked then waited on "the agent is blocked". A move reads that one pane itself. Only a
 * `blocked` pane with no stop on record is read; pty-manager still drops a stop older than the run.
 */
export async function refreshLimitStop(paneId: string, sessionId: string): Promise<void> {
  const live = ptyManager.getMoveSnapshot?.(sessionId)
  if (live?.state !== 'blocked' || live.capacityStop) return
  const leaf = tabStore.findPaneById(paneId)?.leaf
  if (!leaf || leaf.paneKind !== 'claude') return
  const msg = await readAgentLastMessage(leaf, 200).catch(() => null)
  if (!msg?.found || !msg.limitStop || msg.turnEnded !== true || msg.limitStop.at <= (leaf.accountMovedAt ?? 0)) return
  // The pane may have moved or restarted during the read.
  if (tabStore.findPaneById(paneId)?.leaf.sessionId === sessionId) ptyManager.setCapacityStop(sessionId, msg.limitStop)
}
