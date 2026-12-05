import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { FOUNDER_BROADCAST_IPC, type BroadcastResult, type BroadcastSend } from '../../shared/founder-broadcast'
import { getSqlite } from './database'
import { BroadcastInputError, FounderBroadcasts } from './founder-broadcast'
import { isLeadPane } from './lead-ownership'
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { redactSecrets } from './secrets/redactor'
import { getLogger } from './logger'

let service: FounderBroadcasts | undefined
function broadcasts(): FounderBroadcasts {
  return service ??= new FounderBroadcasts(getSqlite(), {
    leads: () => {
      const rows = tabStore.listActiveAgentPanes()
      const projects = new Map((getSqlite().prepare('SELECT id,name FROM domains').all() as { id: string; name: string }[]).map(p => [p.id, p.name]))
      return rows.filter(r => isLeadPane(r.paneId, rows)).map(r => ({ paneId: r.paneId, sessionId: r.sessionId,
        name: r.displayName || r.title || r.tabTitle, project: projects.get(r.domainId ?? '') ?? 'Project removed' }))
        .sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name))
    },
    queue: (id, text) => ptyManager.queueFounderInput(id, text),
    retry: id => ptyManager.retryFounderInput(id),
    reason: (id, item) => ptyManager.getInboxItems(id).find(i => i.id === item)?.reason,
    report: error => getLogger('founder-broadcast').error(redactSecrets(String(error))),
  })
}

/** Same top-frame boundary as secret decisions. Component iframes, webviews and external callers cannot send. */
export function founderFrame(e: IpcMainInvokeEvent): boolean {
  try {
    const win = BrowserWindow.fromWebContents(e.sender)
    return !!win && win.webContents === e.sender && !!e.senderFrame && e.senderFrame === e.sender.mainFrame
  } catch { return false }
}
export function registerFounderBroadcastIpc(): void {
  const handle = (channel: string, run: (p: any) => BroadcastResult) => {
    ipcMain.handle(channel, (e, p) => {
      if (!founderFrame(e)) return { ok: false, error: 'Only you can send messages from the app.' }
      try { return run(p) } catch (e) {
        return { ok: false, error: redactSecrets(e instanceof Error ? e.message : String(e)),
          retrySame: channel === FOUNDER_BROADCAST_IPC.send && !(e instanceof BroadcastInputError) }
      }
    })
  }
  handle(FOUNDER_BROADCAST_IPC.list, () => ({ ok: true, snapshot: broadcasts().snapshot() }))
  handle(FOUNDER_BROADCAST_IPC.send, (p: BroadcastSend) => {
    // Do not spread caller fields into an inbox. Sender identity and delivery policy are chosen in main.
    return { ok: true, snapshot: broadcasts().send({ id: p?.id, paneIds: p?.paneIds, text: typeof p?.text === 'string' ? redactSecrets(p.text) : p?.text }) }
  })
  handle(FOUNDER_BROADCAST_IPC.retry, p => {
    if (typeof p?.id !== 'string' || typeof p?.paneId !== 'string') throw new Error('Choose a waiting message to retry.')
    return { ok: true, snapshot: broadcasts().retry(p.id, p.paneId) }
  })
}
