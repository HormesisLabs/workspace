import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { AgentAllowRules } from './agent-allow-rules-store'
import { tabStore } from './tab-store'
import { getLogger } from './logger'

/** 441 r2: the one "Allow for this agent" store (userData/agent-allow-rules.json) and its renderer IPC. */
let store: AgentAllowRules | null = null

/** The 306 secret store's directory: no rule may touch it. */
export function allowRulesSecretDir(): string | null {
  try { return join(app.getPath('userData'), 'secrets') } catch { return null }
}

export function allowRules(): AgentAllowRules {
  return store ??= new AgentAllowRules({
    file: join(app.getPath('userData'), 'agent-allow-rules.json'),
    now: () => Date.now(),
    id: () => randomUUID(),
    secretDir: allowRulesSecretDir(),
    paneExists: (paneId) => tabStore.paneKnown(paneId),
    changed: (paneId) => {
      for (const w of BrowserWindow.getAllWindows()) { try { w.webContents.send(IPC.AGENT_ALLOW_UPDATED, { paneId }) } catch { /* window closing */ } }
    },
  })
}

/** list(paneId) → the pane's rules and its latest receipts; remove(ruleId). Renderer-only: the human's own list. */
export function registerAgentAllowIpc(): void {
  ipcMain.handle(IPC.AGENT_ALLOW_LIST, (_e, paneId: unknown) => {
    if (typeof paneId !== 'string' || !paneId) return { rules: [], receipts: [] }
    try { return { rules: allowRules().list(paneId), receipts: allowRules().receipts(paneId) } } catch { return { rules: [], receipts: [] } }
  })
  ipcMain.handle(IPC.AGENT_ALLOW_REMOVE, (_e, ruleId: unknown) => {
    if (typeof ruleId !== 'string' || !ruleId) return { ok: false }
    const ok = allowRules().remove(ruleId)
    getLogger('approvals').info('allow-for-agent rule removed', { ruleId, ok })
    return { ok }
  })
}
