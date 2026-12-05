import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { IpcMain } from 'electron'
import { ACCOUNT_CHIPS_IPC, ACCOUNT_DETAILS_IPC, type AccountDetails, DEFAULT_CLAUDE_ACCOUNT_ID, type AccountChipsSnapshot, type AccountsResult } from '../../../shared/accounts'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { claudePlanUsageQuota } from '../agent-activity/claude-plan-usage'
import { getClaudePlanUsageSync } from '../settings'
import { accountStore } from './profiles'
import { accountHistory } from './history-host'
import { buildAccountChips, type QuotaInputs } from './chips'
import { accountUsageStatus, capacityForProfile, capacitySnapshot } from './capacity-host'
import { CAPACITY_STALE_MS } from '../../../shared/capacity-gauge'
import { liveAccountGroups } from './account-groups-host'
import { accountFacts } from './account-facts'
import { claudeJsonFor, effectiveDefaultId, identityReader, storedDefaultId } from './identity-host'

/** Wires the chips builder to the live app. Called by the renderer when its
 *  existing 2 s agent-pane poll reports a change — no timer of its own. */

export function accountChipsSnapshot(): AccountChipsSnapshot {
  const snap = buildChips()
  // Feed today's trend from the readings the chips just showed (provider data only).
  const history = accountHistory()
  for (const chip of snap.chips) {
    if (!chip.quota || chip.quota.stale) continue
    const used = (kind: 'five_hour' | 'seven_day') => chip.quota!.windows.find((w) => w.kind === kind && !w.expired)?.usedPercent ?? null
    const profile = accountStore().get(chip.id)
    const id = profile ? identityReader().read(claudeJsonFor(profile)) : null
    const resets = (kind: 'five_hour' | 'seven_day') => { const r = chip.quota!.windows.find((w) => w.kind === kind && !w.expired)?.resetsAt; return r ? r * 1000 : null }
    history.observe(chip.id, { at: chip.quota.observedAt, fiveHourUsed: used('five_hour'), sevenDayUsed: used('seven_day'), fiveHourResetsAt: resets('five_hour'), sevenDayResetsAt: resets('seven_day'), ...(id?.state === 'signed-in' ? { fp: id.fp } : {}) })
  }
  return snap
}

/** The live inputs behind every per-account reading — the chips and the
 *  auto-switch router both read from here, and neither asks the other. */
export function quotaInputs(): QuotaInputs {
  const store = accountStore()
  const profiles = store.snapshot().profiles
  const groups = liveAccountGroups()
  const reportingProfiles = new Map(profiles.map(p => [
    createHash('sha256').update(resolve(store.claudeDirFor(p))).digest('hex'), p.id,
  ]))
  const states = ptyManager.getAgentStates()
  const panes = tabStore.listActiveAgentPanes()
    .filter((p) => p.kind === 'claude')
    .map((p) => ({ accountProfileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, claudeSessionId: p.claudeSessionId, state: states[p.sessionId] ?? 'gone', accountMovedAt: p.accountMovedAt }))
  return {
    profiles,
    identity: (p) => identityReader().read(claudeJsonFor(p)),
    observe: (p, fp) => store.observeFingerprint(p.id, fp),
    panes,
    quotaFor: (sid) => claudePlanUsageQuota(sid),
    // Recent reads provide headroom. Old used-up windows remain blockers until their own reset;
    // never promote an old positive reading into available capacity.
    quotaForProfile: (p) => {
      const q = idleQuotaForProfile(p)
      if (!q || !q.stale) return q
      const windows = q.windows.filter(w => Math.round(100 - w.usedPercent) <= 0 && !w.expired && w.resetsAt !== null)
      return windows.length ? { ...q, windows } : null
    },
    failedAfter: (p) => {
      const canonical = groups.canonical.get(p.id) ?? p.id
      const status = accountUsageStatus(groups.members.get(canonical) ?? [p.id])
      return status?.error ? status.attemptedAt : null
    },
    profileForQuota: (q) => q.accountKey ? reportingProfiles.get(q.accountKey) ?? null : null,
    planUsageEnabled: getClaudePlanUsageSync(),
  }
}

function idleQuotaForProfile(p: QuotaInputs['profiles'][number]) {
  const id = identityReader().read(claudeJsonFor(p))
  if (id.state !== 'signed-in') return null
  const reading = accountHistory().latest(p.id, id.fp, p.fingerprint === id.fp)
  if (!reading || reading.source !== 'idle-poll') return null
  const now = Date.now()
  const windows = ([['five_hour', reading.fiveHourUsed, reading.fiveHourResetsAt, 300], ['seven_day', reading.sevenDayUsed, reading.sevenDayResetsAt, 10080]] as const)
    .flatMap(([kind, usedPercent, reset, windowMinutes]) => usedPercent === null ? [] : [{ kind, usedPercent, windowMinutes, resetsAt: reset == null ? null : reset / 1000, expired: reset != null && reset <= now }])
  return { observedAt: reading.at, stale: now - reading.at > CAPACITY_STALE_MS || windows.some((w) => w.expired), windows }
}

function buildChips(): AccountChipsSnapshot {
  // The STORED default marks the chip. Where auto-switch would route a new
  // agent is asked separately, after the readings: routing reads the raw
  // readings (accountQuotaReadings), so this cannot come back here (147 cycle).
  const defaultId = storedDefaultId()
  const routed = effectiveDefaultId()
  const snap = buildAccountChips({ ...quotaInputs(),
    quotaForProfile: idleQuotaForProfile,
    defaultId, autoSwitchTarget: routed === defaultId ? null : routed })
  // Capacity rides on the chip from the last computed snapshot (never awaited here); refresh in the background.
  const levels = (() => { try { return levelsProvider?.() ?? [] } catch { return [] } })()
  for (const chip of snap.chips) {
    const c = capacityForProfile(chip.id)
    if (c) chip.capacity = { pctPerHour: c.burn.pctPerHour60, wallAt: c.wallAt, budgetTokens: c.budget.tokens, confidence: c.budget.confidence, text: c.text, fable: c.fable ?? null }
    // statusbar-v2: who the account is, for display only (read from the identity file, never logged or persisted).
    const f = accountFacts(chip.id)
    if (f) { chip.email = f.email; chip.plan = f.plan }
    const lv = levels.find((l) => l.id === chip.id)
    if (lv) chip.capacityLevel = { level: lv.level, why: lv.why, rotated: lv.rotated, paused: lv.paused, laneHold: lv.laneHold, laneCover: lv.laneCover ?? null }
  }
  void capacitySnapshot().catch(() => undefined)
  return snap
}

/** PLAN-CAPACITY-ALERTS: the context-caps host registers its per-account levels here (no static import: chips are loaded by tests that mock settings). */
let levelsProvider: (() => Array<{ id: string; level: 'normal' | 'watch' | 'tight' | 'wall'; why: string; rotated: number; paused: boolean; laneHold: boolean; laneCover?: string | null }>) | null = null
export function setCapacityLevelsProvider(p: typeof levelsProvider): void { levelsProvider = p }

export function registerAccountChipsHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(ACCOUNT_CHIPS_IPC.chips, () => accountChipsSnapshot())
  ipc.handle(ACCOUNT_DETAILS_IPC.details, (_e, input: { id?: unknown } | null): AccountDetails => {
    const id = typeof input?.id === 'string' ? input.id : ''
    const profile = accountStore().get(id)
    const current = profile ? identityReader().read(claudeJsonFor(profile)) : null
    const fp = current?.state === 'signed-in' ? current.fp : null
    return { trend: accountHistory().trend(id, fp, !!fp && profile?.fingerprint === fp), moves: accountHistory().moves(id) }
  })
  ipc.handle(ACCOUNT_CHIPS_IPC.acceptIdentity, (_e, input: { id?: unknown } | null): AccountsResult => {
    const store = accountStore()
    const profile = typeof input?.id === 'string' ? store.get(input.id) : null
    if (!profile) return { ok: false, error: 'account not found' }
    const current = identityReader().read(claudeJsonFor(profile))
    if (current.state !== 'signed-in') return { ok: false, error: 'no account is signed in on this profile' }
    store.acceptFingerprint(profile.id, current.fp)
    return { ok: true, snapshot: store.snapshot() }
  })
}
