import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { contextCaps } from '../context-caps/live'
import { TranscriptScheduleReader } from '../pane-archive-signals'
import { resolveConversationPath } from '../conversation-tail'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { memoryRequest } from '../memory'
import { resolveLead } from './delivery'
import { claimPollingWarning, pollingWarning, POLLING_CONTEXT_THRESHOLD } from './polling-warning'

const reader = new TranscriptScheduleReader()
let running = false, lastTick = 0
/** Piggyback on the deterministic monitor timer, no new agent or full-transcript polling. */
export async function tickPollingWarnings(now = Date.now()): Promise<void> {
  if (running || now - lastTick < 60_000) return
  running = true; lastTick = now
  try {
    const directory = join(app.getPath('userData'), 'monitors'), path = join(directory, 'polling-warnings.json')
    // Unreadable ledger fails closed, never silently resets the throttle.
    let ledger: Record<string, number> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
    const { metrics, panes } = await contextCaps().metrics()
    for (const agent of metrics) {
      if ((agent.contextPerTurn ?? 0) <= POLLING_CONTEXT_THRESHOLD) continue
      if (!claimPollingWarning(ledger, agent.paneId, now)) continue
      const pane = panes.get(agent.paneId)
      if (!pane?.conversationId || !pane.projectId) continue
      const target = await resolveConversationPath({ sessionId: pane.conversationId, cwd: pane.cwd, ownPane: true })
      // 332: on the 331 line a pane's sessionId can be null (a pane queued for a slot, 571): no session, no spawn time.
      const evidence = await reader.evidenceFor(target, now, { polling: true, sinceMs: pane.sessionId ? ptyManager.getSession(pane.sessionId)?.spawnedAt : undefined })
      const text = pollingWarning(agent, evidence, now)
      if (!text) continue
      const active = tabStore.listActiveAgentPanes()
      const creator = tabStore.findPaneById(agent.paneId)?.leaf.spawnedByPaneId
      const owner = creator && active.find((p) => p.paneId === creator && p.domainId === pane.projectId && resolveLead(pane.projectId!, { panes: () => [p], permas: () => [] }))
      const lead = owner ? { kind: 'pane' as const, paneId: owner.paneId, name: owner.displayName }
        : resolveLead(pane.projectId, { panes: () => active, permas: () => [] })
      if (!lead || lead.kind !== 'pane') continue
      const next = claimPollingWarning(ledger, agent.paneId, now)
      if (!next) continue
      mkdirSync(directory, { recursive: true })
      writeFileSync(`${path}.tmp`, JSON.stringify(next)); renameSync(`${path}.tmp`, path); ledger = next
      await memoryRequest({ action: 'publishUpdate', params: { recipientId: `pane:${lead.paneId}`,
        requestKey: `expensive-polling:${agent.paneId}:${now}`, version: '1', author: 'workspace:monitors', content: text } })
    }
  } finally { running = false }
}
