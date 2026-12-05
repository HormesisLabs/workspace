import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { forgetLearnedNotAsk, learnedRules } from './needs-you-reroute'

/** 489 s2 (c): Settings → Notifications lists the founder's learned "Not a question" rules and undoes one. */
export function registerNeedsYouLearnedIpc(): void {
  ipcMain.handle(IPC.NEEDS_YOU_LEARNED_LIST, () => learnedRules())
  ipcMain.handle(IPC.NEEDS_YOU_LEARNED_FORGET, async (_event, rule: { agent?: unknown; kind?: unknown }) =>
    typeof rule?.agent === 'string' && typeof rule?.kind === 'string' ? { ok: await forgetLearnedNotAsk(rule.agent, rule.kind) } : { ok: false })
}
