import { needsYouDismissAction } from '../../shared/needs-you-class'
import { claudeModelFamily } from '../../shared/agent-model'
import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { LIMIT_STOP_ACTION } from '../../shared/limit-stop'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'
import type { HealthSnapshot } from './workspace-health/invariants'
import { readAgentLastMessage } from './agent-last-message'
import { tabStore } from './tab-store'
import { ptyManager } from './pty-manager'
import { pushToast, resolveAttentionNotice, resolveIncidentNotice } from './toast'
import { registerSenderCheckedToastActionPrefix } from './toast-actions'
import { moveAgentToAccount, liveSwitchDeps } from './accounts/switch-host'
import { switchRefusal } from './accounts/switch'
import { accountStore } from './accounts/profiles'
import { signInProblem } from './accounts/identity-host'
import { loginExpiredProblem } from './accounts/login-health'
import { canonicalAccountOf, sameAccountLive } from './accounts/account-groups-host'
import { headroomFor } from './accounts/account-facts'
import { autoSwitch } from './accounts/autoswitch-host'
import type { ReliefBlocker } from './accounts/autoswitch'
import { resolveConversationPath } from './conversation-tail'
import { noteLimitedModel } from './limited-models'
import { resolveCodexRolloutPath } from './codex-discovery'
import { getLogger } from './logger'
import { CapacityStopTeller, capacityStopNote, type CapacityStopKind } from './capacity-stop-lead'

/**
 * 555 (a) (founder, 31 Oct: "notifications from agents that don't actually need me"): a usage limit is CAPACITY, never a
 * decision. Three agents stopped on one walled account were three "Needs your answer" alerts (escalation:decision) plus
 * the account card. Now:
 * - each stopped pane is a capacity record (attention class `capacity` → the digest) beside Health's red
 *   `usage-limit-stop` finding; it never reaches Needs you;
 * - automatic moves (auto-switch) take a pane off when they can (`AutoSwitchController.reliefBlocker` null: r2, per
 *   pane, exactly the panes `evaluate` moves, never after a failed move, and for at most `RELIEF_GRACE_MS`);
 * - only when they cannot (off, the account outside its group, no group account with room) does the founder get ONE
 *   notice per account (`limit-stop-account:<account>`), naming its stopped agents, with one move for all of them,
 *   updated in place as the set changes and cleared once none is left stopped there.
 */
const shown = new Map<string, { key: string; at: number; sessionId: string; account: string; state: string }>()
/** Account key → the text of its notice on screen (an update re-sends it in place). */
const accountShown = new Map<string, string>()
let lastStopped: Parameters<typeof noticeAccounts>[0] = []
const busy = new Set<string>()
let registered = false
const incident = (pane: string, at: number) => `limit-stop:${pane}:${at}`
const action = (paneId: string, sessionId: string, at: number, target: string) => LIMIT_STOP_ACTION + encodeURIComponent(JSON.stringify({ paneId, sessionId, at, target }))
/** 555: the account notice's one move for all its stopped panes (each runs `recoverLimitStop`). */
export const LIMIT_STOP_ACCOUNT_ACTION = 'limit-stop:account:'
export const limitStopAccountKey = (account: string) => `limit-stop-account:${account}`
const accountAction = (account: string, target: string) => LIMIT_STOP_ACCOUNT_ACTION + encodeURIComponent(JSON.stringify({ account, target }))

type PaneAccount = { key: string; profileId: string | null; label: string }
function paneAccount(p: HealthSnapshot['panes'][number]): PaneAccount {
  if (p.kind !== 'claude') return { key: p.kind, profileId: null, label: 'Codex' }
  const id = tabStore.findPaneById(p.paneId)?.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
  let key = id
  try { key = canonicalAccountOf(id) } catch { /* ungrouped: its own account */ }
  const label = accountStore().snapshot().profiles.find(x => x.id === key)?.label ?? accountStore().snapshot().profiles.find(x => x.id === id)?.label ?? id
  return { key, profileId: id, label }
}
/** 555 r2: a stop automatic moves could relieve but have not after this long is told anyway (they evidently won't). */
export const RELIEF_GRACE_MS = 5 * 60_000
type NoRelief = ReliefBlocker | 'timed-out' | 'unknown'
/** Why automatic moves leave these panes to the founder (in his words), one sentence per reason. */
function noReliefWhy(why: NoRelief, label: string): string {
  switch (why) {
    case 'off': return 'Automatic moves are off.'
    case 'outside-group': return `${label} is not in the automatic-moves group.`
    case 'not-out': return `Automatic moves have not seen ${label} run out.`
    case 'no-room': return 'No account in the automatic-moves group has room.'
    case 'placed': return 'Automatic moves never move an agent you placed there yourself.'
    case 'not-idle': return 'Automatic moves skip an agent with unsent text or one that is still working.'
    case 'move-failed': return 'An automatic move failed.'
    case 'timed-out': return 'Automatic moves made no move in 5 minutes.'
    default: return 'Automatic moves could not be checked.'
  }
}
/** The best other account for a Claude pane on `current` (fresh room ≥ 10 %, or unknown), as offered before 555. */
function bestAlternative(current: string): { id: string; label: string } | undefined {
  return accountStore().snapshot().profiles
    .filter(profile => profile.id !== current && !sameAccountLive(current, profile.id) && !signInProblem(profile) && !loginExpiredProblem(profile))
    .map(profile => ({ profile, headroom: headroomFor(profile.id) }))
    .filter(({ headroom }) => headroom.stale || headroom.weekLeftPercent === null || headroom.weekLeftPercent >= 10)
    .sort((a, b) => (b.headroom.stale ? -1 : b.headroom.weekLeftPercent ?? -1) - (a.headroom.stale ? -1 : a.headroom.weekLeftPercent ?? -1))
    .map(({ profile }) => ({ id: profile.id, label: profile.label }))[0]
}

function canSwitchToOpus(p: HealthSnapshot['panes'][number], stop: { model?: string }): boolean {
  if (p.kind !== 'claude') return true
  const model = p.transcript?.observedModel ?? stop.model ?? tabStore.findPaneById(p.paneId)?.leaf.model
  return claudeModelFamily(model) !== 'opus'
}

/** 555: one notice per account whose stopped panes automatic moves cannot move; cleared when none is left. */
function noticeAccounts(stopped: Array<{ p: HealthSnapshot['panes'][number]; stop: NonNullable<NonNullable<HealthSnapshot['panes'][number]['transcript']>['limitStop']>; acct: PaneAccount }>, now: number): void {
  const byAccount = new Map<string, typeof stopped>()
  const why = new Map<typeof stopped[number], NoRelief>()
  for (const s of stopped) {
    // r2 (Codex REVIEW r1, fix 2): spared only for a pane automatic moves will really move, and not for ever.
    if (s.acct.profileId) {
      let blocker: NoRelief | null = 'unknown'
      try { blocker = autoSwitch().reliefBlocker(s.acct.profileId, s.p.paneId) } catch { /* unknown: tell him */ }
      if (blocker === null && now - s.stop.at < RELIEF_GRACE_MS) continue
      why.set(s, blocker ?? 'timed-out')
    }
    byAccount.set(s.acct.key, [...(byAccount.get(s.acct.key) ?? []), s])
  }
  for (const [account, items] of byAccount) {
    const { acct } = items[0]
    const names = items.map(i => i.p.title)
    const who = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    const actions: Array<{ label: string; action: string; accent?: boolean }> = []
    if (acct.profileId) {
      const alt = bestAlternative(acct.profileId)
      if (alt) actions.push({ label: `Move ${items.length === 1 ? 'it' : `all ${items.length}`} to ${alt.label}`, action: accountAction(account, `account:${alt.id}`), accent: true })
    }
    if (!acct.profileId || items.every(i => i.stop.kind === 'model' && canSwitchToOpus(i.p, i.stop))) actions.push({ label: acct.profileId ? 'Switch to Opus' : 'Reopen with Claude (Opus)', action: accountAction(account, 'opus') })
    const recoveryAvailable = actions.length > 0
    actions.push({ label: 'Dismiss', action: needsYouDismissAction(limitStopAccountKey(account)) })
    const title = `${acct.label}: ${items.length === 1 ? '1 agent' : `${items.length} agents`} stopped at the usage limit`
    const reasons = acct.profileId ? [...new Set(items.map(i => noReliefWhy(why.get(i) ?? 'unknown', acct.label)))].join(' ') : 'Codex has no other account to move to.'
    const detail = `${who}. ${reasons}${recoveryAvailable ? '' : ' No other account has room; they continue when the limit resets.'}`
    const text = `${items.map(i => `${i.p.paneId}:${i.stop.at}`).sort().join(',')}\n${title}\n${detail}\n${actions.map(a => a.action).join(' ')}`
    if (accountShown.get(account) === text) continue
    const emitted = pushToast({ severity: 'warn', title, detail, ttlMs: 0, actions, attentionKey: limitStopAccountKey(account),
      attentionClass: 'capacity', capacityStop: true, ...(accountShown.has(account) ? { updateOnly: true } : {}),
      intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Automatic moves cannot move these agents: choose where they continue' } })
    if (emitted) accountShown.set(account, text)
  }
  for (const account of [...accountShown.keys()]) {
    if (byAccount.has(account)) continue
    accountShown.delete(account)
    resolveAttentionNotice(limitStopAccountKey(account))
  }
}

/** 555: the account notice's move: every pane still stopped on that account, one by one (each re-checked and draft-safe). */
export async function recoverAccountStop(encoded: string, toastId: string, sender: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  let input: { account: string; target: string }
  try { input = JSON.parse(decodeURIComponent(encoded.slice(LIMIT_STOP_ACCOUNT_ACTION.length))) } catch { return { ok: false, reason: 'Invalid recovery action' } }
  if (!input || typeof input.account !== 'string' || typeof input.target !== 'string') return { ok: false, reason: 'Invalid recovery action' }
  const panes = [...shown].filter(([, s]) => s.account === input.account)
  if (!panes.length) return { ok: false, reason: 'No agent is stopped on that account any more' }
  const failed: string[] = []
  for (const [paneId, s] of panes) {
    const r = await recoverLimitStop(action(paneId, s.sessionId, s.at, input.target), toastId, sender)
    if (!r.ok) failed.push(r.reason)
  }
  return failed.length ? { ok: false, reason: `${panes.length - failed.length} of ${panes.length} moved: ${failed[0]}` } : { ok: true }
}
const refusalFor = (sessionId: string, subagents: boolean) => {
  const live = ptyManager.getMoveSnapshot(sessionId)
  // A suspended shell is waiting to resume, not an agent executing a turn.
  return switchRefusal(live?.suspended ? { ...live, state: 'idle' } : live, subagents)
}

/** Health already bounds and caches transcript reads; no second fleet polling loop. */
export function observeLimitStops(snap: HealthSnapshot): void {
  if (!registered) {
    registered = true
    registerSenderCheckedToastActionPrefix(LIMIT_STOP_ACTION, recoverLimitStop)
    // r2 (Codex REVIEW r1): its answer is the real outcome, like the per-pane prefix (toast-actions.ts:27), so a move that
    // is refused or fails shows on the row instead of a silent "done".
    registerSenderCheckedToastActionPrefix(LIMIT_STOP_ACCOUNT_ACTION, recoverAccountStop, { completion: true })
  }
  const live = new Set(snap.panes.map(p => p.paneId))
  for (const [id, prior] of shown) if (!live.has(id) && (!tabStore.findPaneById(id) || tabStore.findPaneById(id)?.leaf.archived)) { noteLimitedModel(id); resolveIncidentNotice(id, incident(id, prior.at)); shown.delete(id) }
  const stopped: Parameters<typeof noticeAccounts>[0] = []
  for (const p of snap.panes) {
    const leaf = tabStore.findPaneById(p.paneId)?.leaf
    const previous = shown.get(p.paneId)
    const observed = p.transcript?.limitStop
    // 640: the stop as evidence for the live-agent budget, whatever the notices below do with it (a dismissal hides a
    // notice, never the stop). An unread transcript changes nothing; pty-manager drops a stop older than the run.
    if (p.transcript) ptyManager.setCapacityStop?.(p.sessionId, observed && !leaf?.archived && observed.at > (leaf?.accountMovedAt ?? 0) ? observed : null)
    const at = observed?.at ?? previous?.at
    const clearedAt = Math.max(leaf?.accountMovedAt ?? 0, leaf?.limitNoticeClearedAt ?? 0)
    const recovered = !leaf || leaf.archived || (previous && previous.state !== 'working' && p.state === 'working' && !p.suspended && (!observed || observed.at <= previous.at)) || (at !== undefined && at <= clearedAt) ||
      (previous && paneAccount(p).key !== previous.account && (!observed || observed.at <= previous.at))
    if (recovered) {
      if (at !== undefined) tabStore.clearLimitNotice?.(p.paneId, at)
      if (previous) { shown.delete(p.paneId); resolveIncidentNotice(p.paneId, incident(p.paneId, previous.at)) }
      if (observed && observed.at !== previous?.at) resolveIncidentNotice(p.paneId, incident(p.paneId, observed.at))
      clearHealth?.(p.paneId)
      // Dismissal hides the notice, not the provider/model capacity evidence.
      noteLimitedModel(p.paneId, leaf && !leaf.archived && p.state !== 'working' && observed && observed.at > (leaf.accountMovedAt ?? 0) ? observed : undefined)
      if (p.transcript) p.transcript = { ...p.transcript, limitStop: undefined }
      continue
    }
    // Unread is not recovery: a pane still on record as stopped stays in its account's notice.
    if (p.transcript === undefined) {
      const prior = shown.get(p.paneId)
      if (prior) { prior.state = p.state; stopped.push({ p, stop: { kind: 'usage', at: prior.at }, acct: { ...paneAccount(p), key: prior.account } }) }
      continue
    }
    const stop = p.transcript?.limitStop
    const prior = shown.get(p.paneId)
    noteLimitedModel(p.paneId, stop)
    if (!stop) {
      if (prior) { tabStore.clearLimitNotice?.(p.paneId, prior.at); shown.delete(p.paneId); resolveIncidentNotice(p.paneId, incident(p.paneId, prior.at)); clearHealth?.(p.paneId) }
      continue
    }
    const acct = paneAccount(p)
    stopped.push({ p, stop, acct })
    const offerOpus = canSwitchToOpus(p, stop)
    const key = `${p.sessionId}:${stop.at}:${offerOpus}`
    if (prior?.key === key) { prior.state = p.state; continue }
    const actions = offerOpus ? [{ label: p.kind === 'claude' ? 'Switch to Opus' : 'Reopen with Opus', action: action(p.paneId, p.sessionId, stop.at, 'opus') }] : []
    if (p.kind === 'claude') {
      const alt = acct.profileId ? bestAlternative(acct.profileId) : undefined
      if (alt) actions.push({ label: `Use ${alt.label}`, action: action(p.paneId, p.sessionId, stop.at, `account:${alt.id}`) })
      actions.push({ label: 'Reopen as Codex', action: action(p.paneId, p.sessionId, stop.at, 'codex') })
    }
    actions.push({ label: 'Dismiss', action: needsYouDismissAction(JSON.stringify([`pane:${p.paneId}`, incident(p.paneId, stop.at)])) })
    // 555 (a): the pane's own record is capacity (the digest, beside Health's finding), never an ask.
    pushToast({ severity: 'warn', title: `${p.title}: ${stop.model ?? 'usage'} limit reached`,
      detail: `Stopped since ${new Date(stop.at).toLocaleString()}.`, ttlMs: 0, actions, attentionClass: 'capacity',
      source: { tabId: p.tabId, paneId: p.paneId, domainId: p.projectId ?? undefined },
      agentNotice: { kind: 'routine', paneId: p.paneId, sessionId: p.sessionId, incidentId: incident(p.paneId, stop.at),
        sourceEvent: 'limit-stop', limitStop: stop, needsYou: { nonAsk: 'status', why: 'a usage limit is capacity (automatic moves, Health), not a decision' } },
    })
    if (prior && prior.at !== stop.at) resolveIncidentNotice(p.paneId, incident(p.paneId, prior.at))
    shown.set(p.paneId, { key, at: stop.at, sessionId: p.sessionId, account: acct.key, state: p.state })
  }
  lastStopped = stopped
  noticeAccounts(stopped, snap.now)
  tellLeadsOfStops(snap)
}

/** 640: each capacity-stopped pane's lead, told once per stop (capacity-stop-lead.ts). */
const teller = new CapacityStopTeller()
const telling = new Set<string>()
function tellLeadsOfStops(snap: HealthSnapshot): void {
  const stops = snap.panes.flatMap((p) => {
    const stop = ptyManager.capacityStopOf?.(p.sessionId, snap.now)
    return stop ? [{ p, stop }] : []
  })
  const due = new Set(teller.due(stops.map(({ p, stop }) => ({ paneId: p.paneId, at: stop.at }))))
  for (const { p, stop } of stops) {
    if (!due.has(p.paneId) || telling.has(p.paneId)) continue
    telling.add(p.paneId)
    void tellLeadOfStop(p, stop)
      .catch((err) => getLogger('limit-stop').warn(`[capacity-stop] telling the lead of ${p.paneId} failed: ${err}`))
      .finally(() => telling.delete(p.paneId))
  }
}

/** Its lead up the spawn chain (lead-ownership), else, for a lead, the project's most recently active other lead. Nobody,
 *  the pane itself or a lead stopped too: nothing is sent (the founder has the account notice, 555). */
async function tellLeadOfStop(p: HealthSnapshot['panes'][number], stop: { kind: CapacityStopKind; at: number }): Promise<void> {
  const { leadOfPane, isLeadPane } = await import('./lead-ownership')
  const rows = tabStore.listActiveAgentPanes()
  const me = rows.find((r) => r.paneId === p.paneId)
  const lead = leadOfPane(p.paneId, rows) ?? (me ? rows
    .filter((r) => r.paneId !== p.paneId && r.domainId === me.domainId && isLeadPane(r.paneId, rows))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
    .map((r) => ({ sessionId: r.sessionId, paneId: r.paneId }))[0] : undefined)
  if (!lead || lead.paneId === p.paneId || ptyManager.capacityStopOf?.(lead.sessionId)) { teller.noteTold(p.paneId, stop.at); return }
  const leaf = tabStore.findPaneById(p.paneId)?.leaf
  const msg = leaf ? await readAgentLastMessage(leaf).catch(() => null) : null
  // Still the same stop after the read: a pane that came back meanwhile is not told.
  if (ptyManager.capacityStopOf?.(p.sessionId)?.at !== stop.at) return
  const note = capacityStopNote({ paneId: p.paneId, name: p.title, kind: stop.kind, account: paneAccount(p).label,
    text: msg?.found && msg.text ? msg.text : null, pending: ptyManager.inboxPending?.(p.sessionId) ?? 0 })
  const handle = ptyManager.queueInput(lead.sessionId, note, { source: 'capacity-stop' })
  await handle.decided
  void handle.delivery.catch(() => {})
  teller.noteTold(p.paneId, stop.at)
  getLogger('limit-stop').info(`[capacity-stop] ${p.paneId} stopped (${stop.kind}) at ${stop.at}: told its lead ${lead.paneId}`)
}

export async function recoverLimitStop(encoded: string, _toastId: string, sender: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  const fail = (reason: string) => ({ ok: false as const, reason })
  const e = sender as IpcMainInvokeEvent
  const win = e?.sender && BrowserWindow.fromWebContents(e.sender)
  if (!win || win.webContents !== e.sender || e.senderFrame !== e.sender.mainFrame) return fail('Only the app window can choose recovery')
  let input: { paneId: string; sessionId: string; at: number; target: string }
  try {
    input = JSON.parse(decodeURIComponent(encoded.slice(LIMIT_STOP_ACTION.length)))
    if (!input || typeof input !== 'object' || typeof input.sessionId !== 'string' || !Number.isFinite(input.at)) return fail('Invalid recovery action')
  } catch { return fail('Invalid recovery action') }
  const { paneId, sessionId, at, target } = input
  if (typeof paneId !== 'string' || typeof target !== 'string' || busy.has(paneId)) return fail('Recovery is already running or the action is invalid')
  busy.add(paneId)
  let restore: ((target: string | null, contextFirst?: boolean) => void) | null = null
  try {
    const found = tabStore.findPaneById(paneId)
    if (!found || found.leaf.sessionId !== sessionId) return fail('The pane changed; refresh its recovery choices')
    const msg = await readAgentLastMessage(found.leaf)
    if (!msg.found || msg.limitStop?.at !== at || tabStore.findPaneById(paneId)?.leaf.sessionId !== sessionId) return fail('This limit stop has cleared or changed')
    if (target === 'opus' && found.leaf.paneKind === 'claude' && claudeModelFamily(msg.observedModel ?? msg.limitStop.model ?? found.leaf.model) === 'opus') return fail('This agent already uses Opus. Choose another account or wait for the limit to reset.')
    const deps = liveSwitchDeps()
    const refusal = refusalFor(sessionId, await deps.subagentsRunning(found.leaf.claudeSessionId ?? '', found.leaf.cwd ?? ''))
    if (refusal) return fail(refusal.message)
    restore = ptyManager.holdInboxForReplacement(sessionId)
    if (!restore) return fail('A message is being delivered; retry when it finishes')
    if (target === 'codex' || (target === 'opus' && found.leaf.paneKind === 'codex')) {
      const path = found.leaf.paneKind === 'codex'
        ? found.leaf.codexSessionId ? resolveCodexRolloutPath(found.leaf.codexRolloutPath, found.leaf.codexSessionId) : null
        : found.leaf.claudeSessionId ? await resolveConversationPath({ sessionId: found.leaf.claudeSessionId, cwd: found.leaf.cwd, ownPane: true }) : null
      if (!path) return fail('Could not locate the conversation to hand over')
      const latest = await readAgentLastMessage(found.leaf)
      if (!latest.found || latest.limitStop?.at !== at || tabStore.findPaneById(paneId)?.leaf.sessionId !== sessionId) return fail('The pane continued while recovery was preparing')
      const changed = refusalFor(sessionId, false)
      if (changed) return fail(changed.message)
      await ptyManager.releaseAndWait(sessionId)
      const provider = target === 'codex' ? 'codex' : 'claude'
      const r = tabStore.reopenLimitWithProvider(found.tabId, paneId, provider)
      if (!r.ok) return fail(r.error)
      ptyManager.queueInput(r.sessionId, `The human reopened this limit-stopped pane with ${provider}. Read the previous conversation at ${JSON.stringify(path)} before continuing. Pending messages follow.`, { source: 'limit-recovery' })
      void import('./agent-graph/runner').then(m => m.remapPaneSession(paneId, r.sessionId)).catch(() => undefined)
      restore(r.sessionId, true); restore = null
    } else {
      if (target !== 'opus' && !target.startsWith('account:')) return fail('Unknown recovery choice')
      const r = await moveAgentToAccount({ paneId, callerHoldsInbox: true, human: true, ...(target === 'opus' ? { model: 'opus' } : { account: target.slice(8) }) })
      if (!r.ok) return fail(r.error)
      const wake = tabStore.revealPane(paneId)
      if (!wake.ok) return fail(wake.error ?? 'The replacement could not start')
      const next = tabStore.findPaneById(paneId)?.leaf.sessionId
      if (!next) return fail('Replacement pane was not found')
      restore(next); restore = null
      if (r.toId) autoSwitch().noteHumanMove(paneId, r.toId)
    }
    dismissLimitNotice(JSON.stringify([`pane:${paneId}`, incident(paneId, at)]))
    return { ok: true }
  } catch (err) { return fail(err instanceof Error ? err.message : String(err)) }
  finally { restore?.(tabStore.findPaneById(paneId)?.leaf.sessionId ?? null); busy.delete(paneId) }
}


let clearHealth: ((paneId: string) => void) | undefined
export function setLimitHealthClearer(fn: (paneId: string) => void): void { clearHealth = fn }

/** Explicit human dismissal hides this incident on every surface, never account routing evidence. */
export function dismissLimitNotice(key: string): boolean {
  const account = key.startsWith('limit-stop-account:') ? key.slice('limit-stop-account:'.length) : undefined
  let pane: string | undefined, at: number | undefined
  try {
    const [owner, event] = JSON.parse(key)
    if (typeof owner === 'string' && typeof event === 'string' && owner.startsWith('pane:') && event.startsWith('limit-stop:')) {
      pane = owner.slice(5); at = Number(event.split(':').at(-1))
    }
  } catch { /* account key */ }
  const matches = [...shown].filter(([id, s]) => account !== undefined ? s.account === account : id === pane && s.at === at)
  if (!matches.length && !pane && account === undefined) return false
  for (const [id, s] of matches) {
    tabStore.clearLimitNotice?.(id, s.at)
    shown.delete(id)
    resolveIncidentNotice(id, incident(id, s.at))
    clearHealth?.(id)
  }
  if (pane && at !== undefined && Number.isFinite(at)) {
    tabStore.clearLimitNotice?.(pane, at)
    resolveIncidentNotice(pane, incident(pane, at))
    if (!shown.has(pane) || shown.get(pane)!.at <= at) clearHealth?.(pane)
  }
  lastStopped = lastStopped.filter(s => shown.get(s.p.paneId)?.at === s.stop.at)
  noticeAccounts(lastStopped, Date.now())
  return true
}


/** Called by tab mutations and the normal agent-state broadcast, without a fleet transcript scan. */
export function reconcileLimitNotices(): void {
  for (const [paneId, s] of [...shown]) {
    const leaf = tabStore.findPaneById(paneId)?.leaf
    const state = leaf ? ptyManager.getMoveSnapshot(leaf.sessionId) : null
    if (!leaf || leaf.archived || (leaf.accountMovedAt ?? 0) >= s.at ||
        (leaf.limitNoticeClearedAt ?? 0) >= s.at || (s.state !== 'working' && state?.state === 'working' && !state.suspended)) {
      dismissLimitNotice(JSON.stringify([`pane:${paneId}`, incident(paneId, s.at)]))
    }
  }
}


export async function clearStaleLimitNoticeLive(paneId: unknown, caller: string | null) {
  const { clearStaleLimitNotice } = await import('./limit-stop-clear')
  const { isLeadPane } = await import('./lead-ownership')
  return clearStaleLimitNotice(paneId, caller, {
    isLead: session => { const p = tabStore.findPaneBySessionId(session); return !!p && isLeadPane(p.leaf.id) },
    pane: id => { const leaf = tabStore.findPaneById(id)?.leaf; return leaf ? { sessionId: leaf.sessionId, accountMovedAt: leaf.accountMovedAt, archived: !!leaf.archived } : null },
    read: async id => { const leaf = tabStore.findPaneById(id)?.leaf; if (!leaf) return { found: false }; const m = await readAgentLastMessage(leaf); return { found: m.found, stopAt: m.found ? m.limitStop?.at : undefined } },
    clear: id => {
      const prior = shown.get(id)
      if (prior) dismissLimitNotice(JSON.stringify([`pane:${id}`, incident(id, prior.at)]))
      clearHealth?.(id)
    },
  })
}
