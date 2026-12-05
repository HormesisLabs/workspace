import type { IpcMain } from 'electron'
import { BrowserWindow } from 'electron'
import { ACCOUNTS_CHANGED_EVENT, AUTO_SWITCH_IPC, DEFAULT_CLAUDE_ACCOUNT_ID, type AutoSwitchSettings } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { pushToast } from '../toast'
import { readConversationTail, resolveConversationPath } from '../conversation-tail'
import { accountStore } from './profiles'
import { signInProblem, setNewAgentRouter } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { quotaInputs } from './chips-host'
import { accountQuotaReadings } from './chips'
import { liveAccountGroups, sameAccountLive } from './account-groups-host'
import { capacityForProfile } from './capacity-host'
import { AutoSwitchController, resendWhenSafe, type QuotaView } from './autoswitch'
import { moveAgentToAccount } from './switch-host'
import { noteLimitStop } from './limit-stops'

/** Wires automatic moves to the live app. Everything here is inert while the
 *  founder has not enabled it (see AutoSwitchController). */

const logger = getLogger('accounts')

const REASON_TEXT = { 'auto-limit': 'limit hit', 'auto-threshold': 'near limit' } as const
const WINDOW_TEXT = { five_hour: '5-hour limit', seven_day: 'weekly limit' } as const

let controller: AutoSwitchController | null = null
export function autoSwitch(): AutoSwitchController {
  if (controller) return controller
  // Quota comes from the RAW per-account readings, the same ones the chips
  // show — never from the chips snapshot. The chips ask which account is the
  // default, the default asks this router, so a router reading the chips was
  // a cycle: installed founder.147 overflowed the stack on every `GET
  // /api/accounts`, chip poll and evaluation once auto-switch was enabled.
  let readingsCache: { at: number; quota: Map<string, QuotaView> } | null = null
  const quotaMap = () => {
    if (readingsCache && Date.now() - readingsCache.at < 1000) return readingsCache.quota
    const quota = new Map<string, QuotaView>()
    for (const [id, r] of accountQuotaReadings(quotaInputs())) {
      if (!r.freshest || r.freshest.stale) continue
      const live = r.freshest.windows.filter((w) => !w.expired)
      if (!live.length) continue
      const top = live.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a))
      quota.set(id, { usedMax: top.usedPercent, observedAt: r.freshest.observedAt, window: top.kind })
    }
    // One account on two directories = one quota: every member reads the group's freshest reading.
    const groups = liveAccountGroups()
    for (const [canonical, members] of groups.members) {
      if (members.length < 2) continue
      let best: QuotaView | null = null
      for (const m of members) { const q = quota.get(m); if (q && (!best || q.observedAt > best.observedAt)) best = q }
      for (const m of members) { if (best) quota.set(m, best); else quota.delete(m) }
      void canonical
    }
    readingsCache = { at: Date.now(), quota }
    return quota
  }
  controller = new AutoSwitchController({
    settings: () => accountStore().autoSwitch(),
    profiles: () => accountStore().snapshot().profiles,
    usable: (p) => !signInProblem(p) && !loginExpiredProblem(p),
    quota: (id) => quotaMap().get(id) ?? null,
    sameAccount: (a, b) => sameAccountLive(a, b),
    wallAt: (id) => capacityForProfile(id)?.wallAt ?? null,
    onLimitStop: (id, at) => noteLimitStop(id, at),
    panes: () => tabStore.listActiveAgentPanes().filter((p) => p.kind === 'claude').map((p) => {
      const snap = ptyManager.getMoveSnapshot(p.sessionId)
      // 688: the transcript's usage-limit stop (Health's read, `limit-stop-host` → `setCapacityStop`) is what makes a pane movable.
      const stop = snap?.capacityStop?.kind === 'usage' ? snap.capacityStop.at : undefined
      return { paneId: p.paneId, sessionId: p.sessionId, title: p.displayName, accountProfileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, state: snap?.state ?? 'gone', draft: snap?.draft ?? true, ...(stop !== undefined ? { limitStopAt: stop } : {}) }
    }),
    move: async (paneId, toId, reason) => {
      // 724b r3: Undo is the human's click on the toast; the automatic moves are Workspace's.
      const r = await moveAgentToAccount({ paneId, account: toId, reason, ...(reason === 'undo' ? { human: true } : {}) })
      // 686b r3 (the agent's r2 #2): the code and the cooldown's deadline reach the scheduler.
      return r.ok ? { ok: true } : { ok: false, error: r.error, code: r.code, ...(r.retryAfter !== undefined ? { retryAfter: r.retryAfter } : {}) }
    },
    resend: async (paneId) => {
      // The move relaunched the pane: always read its CURRENT leaf/session.
      const leaf = () => tabStore.findPaneById(paneId)?.leaf
      const sent = await resendWhenSafe({
        snapshot: () => { const l = leaf(); return l ? ptyManager.getMoveSnapshot(l.sessionId) : null },
        transcriptTail: async () => {
          const l = leaf()
          if (!l?.claudeSessionId) return null
          const path = await resolveConversationPath({ sessionId: l.claudeSessionId, cwd: l.cwd })
          return path ? (await readConversationTail(path)).lines : null
        },
        type: async (text) => { const l = leaf(); if (l) await ptyManager.typeSubmit(l.sessionId, text) },
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      })
      if (sent) logger.info(`auto-switch: re-sent the limit-failed prompt in pane ${paneId}`)
      return sent
    },
    notify: (n) => {
      if (n.kind === 'moved') {
        pushToast({
          severity: 'info',
          title: `⇄ ${n.count} agent${n.count === 1 ? '' : 's'} moved ${n.fromLabel} → ${n.toLabel}`,
          detail: n.window ? WINDOW_TEXT[n.window] : REASON_TEXT[n.reason],
          ttlMs: 15_000,
          actions: [{ label: 'Undo', action: `accounts-auto-undo:${n.batchId}` }],
        })
      } else {
        pushToast({ severity: 'warn', title: `⊘ ${n.fromLabel}: ${REASON_TEXT[n.reason]}`, detail: 'No account in the group has known headroom; nothing moved.', ttlMs: 0 })
      }
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT)
    },
    now: () => Date.now(),
  })
  setNewAgentRouter((defaultId) => controller!.routeNewAgent(defaultId))
  return controller
}

let readingsTimer: ReturnType<typeof setTimeout> | null = null
/** A plan reading was stored: evaluate soon (debounced; no polling timer). */
export function scheduleAutoSwitchEvaluation(delayMs = 2000): void {
  if (!accountStore().autoSwitch().enabled || readingsTimer) return
  readingsTimer = setTimeout(() => {
    readingsTimer = null
    void autoSwitch().onReadings().catch((err) => logger.warn(`auto-switch evaluation failed: ${err}`))
  }, delayMs)
  readingsTimer.unref?.()
}

/** What agents may see (read-only). */
export function autoSwitchPublic(): AutoSwitchSettings {
  return accountStore().autoSwitch()
}

export function registerAutoSwitchHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  // Start the router so new agents honour the setting from boot.
  autoSwitch()
  ipc.handle(AUTO_SWITCH_IPC.get, () => accountStore().autoSwitch())
  ipc.handle(AUTO_SWITCH_IPC.set, (_e, input: { enabled?: unknown; profileIds?: unknown; thresholdPercent?: unknown; acceptPolicy?: unknown; routeNewAgentsByHeadroom?: unknown; placement?: unknown; allAccounts?: unknown } | null) => {
    try {
      const settings = accountStore().setAutoSwitch({
        ...(typeof input?.enabled === 'boolean' ? { enabled: input.enabled } : {}),
        ...(typeof input?.routeNewAgentsByHeadroom === 'boolean' ? { routeNewAgentsByHeadroom: input.routeNewAgentsByHeadroom } : {}),
        ...(Array.isArray(input?.profileIds) ? { profileIds: input!.profileIds as string[] } : {}),
        // 652: the Settings box "All signed-in accounts" (only this IPC, the human's, sets it).
        ...(typeof input?.allAccounts === 'boolean' ? { allAccounts: input.allAccounts } : {}),
        ...(typeof input?.thresholdPercent === 'number' ? { thresholdPercent: input.thresholdPercent } : {}),
        ...(input?.acceptPolicy === true ? { acceptPolicy: true } : {}),
        // 511 S4: the Settings switch for spreading new workers (validated, and gated on the notice, by setAutoSwitch).
        ...(input?.placement !== undefined ? { placement: input.placement as AutoSwitchSettings['placement'] } : {}),
      })
      logger.info(`auto-switch settings: enabled=${settings.enabled} group=${settings.allAccounts ? 'all' : settings.profileIds.length} threshold=${settings.thresholdPercent} placement=${settings.placement ?? 'default'}`)
      scheduleAutoSwitchEvaluation()
      return { ok: true, settings }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), settings: accountStore().autoSwitch() }
    }
  })
}
