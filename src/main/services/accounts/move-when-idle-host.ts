import type { IpcMain } from 'electron'
import { app, BrowserWindow } from 'electron'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ACCOUNTS_CHANGED_EVENT, ACCOUNT_SWITCH_IPC, DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type CancelPendingMoveResult, type DroppedMove, type LowQuotaRefusal, type MoveWhenIdleResult, type PendingMove } from '../../../shared/accounts'
import { lowCreditTitle } from '../../../shared/refill-text'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { readSubagentTree } from '../subagent-tree'
import { pushToast, resolveMoveDroppedNotice, resolveMoveDroppedBatchNotice } from '../toast'
import { droppedMoveToast, retryingMoveToast, MOVE_RETRY_ALL_ACTION, type BatchHandle } from './move-notices'
import { moveAnnouncer, openMoveBatch, flushMoveAnnouncements } from './move-announcer-host'
import { registerToastActionPrefix } from '../toast-actions'
import { accountStore } from './profiles'
import { signInProblem } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { moveTargetProblem } from './switch'
import { moveAgentToAccount } from './switch-host'
import { refreshLimitStop } from './limit-stop-refresh'
import { headroomFor } from './account-facts'
import { lowQuotaVerdict } from './account-headroom'
import { sameAccountLive } from './account-groups-host'
import { MoveWhenIdleController, MOVE_WHEN_IDLE_POLL_MS, lowQuotaGated, validSavedMove, type WhenIdlePane } from './move-when-idle'
import { cardReason, ownMoveVerdict, ownMoveWhy, type OwnMoveVerdict } from './own-move'
import { sessionForPaneToken } from '../pane-token'

/**
 * Wires move-when-idle to the live app: the pane menu's "Move when idle", the
 * agents' `workspace.agents.switchAccount({ when: 'idle' })`, the rows' pending
 * chip and the poll that catches the idle boundary.
 *
 * WHO asked decides whether a human is in the loop. Only the renderer's IPC
 * is the human: its request is pending at once. EVERY API/MCP request is an
 * agent's — resolved to its pane by the header when it has one, "unknown"
 * otherwise (a curl with the API key, a Codex MCP whose env dropped the pane
 * id) — and is `awaiting-confirm`: the founder approves it once on a
 * Needs-you card (the judge pattern) before it arms. An agent must never be
 * able to restart another pane, or itself, on its own say-so (review M1,
 * M1b: fail closed). The decision reaches the asking pane as a `[judge]`
 * line when there is one.
 */

const logger = getLogger('accounts')
/** Inbox source of the post-move notice (WS-027: typed only into an untouched composer). */
export const MOVE_NOTICE_SOURCE = 'account-move'
const SUBAGENT_STALE_MS = 10 * 60_000
/** How long the founder has to answer an agent's request. */
export const CONFIRM_TIMEOUT_MS = 24 * 60 * 60_000

function findPane(ref: { paneId?: string; sessionId?: string }): WhenIdlePane | null {
  const found = ref.paneId ? tabStore.findPaneById(ref.paneId) : ref.sessionId ? tabStore.findPaneByAnyId(ref.sessionId) : null
  if (!found || found.leaf.paneKind !== 'claude') return null
  const { leaf } = found
  const live = ptyManager.getMoveSnapshot(leaf.sessionId)
  return {
    paneId: leaf.id,
    sessionId: leaf.sessionId,
    title: leaf.userTitle ?? leaf.agentIdentity?.name ?? leaf.title ?? 'Agent',
    accountProfileId: leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID,
    claudeSessionId: leaf.claudeSessionId,
    dormant: !!leaf.archived || !!leaf.spawnFailed || !live || live.suspended === true,
    ...(!leaf.archived && !leaf.spawnFailed && live?.suspended === true && live.state === 'queued' ? { startsBySelf: true } : {}),
    tabId: found.tabId, projectId: tabStore.getTabDomainId(found.tabId) ?? null,
  }
}

let controller: MoveWhenIdleController | null = null

/** 669: the pending moves on disk (PM ruling 20 Nov: "pending moves survive a restart"). Written whole on every change
 *  (temp + rename, a few hundred bytes a move); read once, after the tabs restore (`restoreMoveWhenIdle`). */
const PENDING_FILE = 'move-when-idle-pending.json'
const pendingPath = (): string => join(app.getPath('userData'), PENDING_FILE)
/** Until the saved moves are read back, nothing is written: a change before that would overwrite them. */
let restoredFromDisk = false

function savePending(list: PendingMove[]): void {
  if (!restoredFromDisk) return
  const path = pendingPath()
  const temp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, moves: list }), { mode: 0o600 })
    renameSync(temp, path)
  } catch (err) {
    try { unlinkSync(temp) } catch { /* our own temporary file */ }
    logger.warn(`move-when-idle: pending moves not saved (${err}); a restart would not restore them`)
  }
}

function readPending(): unknown[] {
  try {
    const saved = JSON.parse(readFileSync(pendingPath(), 'utf8')) as { version?: number; moves?: unknown }
    return saved?.version === 1 && Array.isArray(saved.moves) ? saved.moves : []
  } catch { return [] } // none yet, or unreadable: nothing to restore
}

/** The founder's answer to an agent's request, in the background (the card's own expiry ends it). */
function followCard(ctl: MoveWhenIdleController, paneId: string, cardId: string, decided: Promise<string>): void {
  void decided.then(async (state) => {
    // A newer request for the pane (its card superseded this one) owns the entry now.
    if (ctl.get(paneId)?.cardId !== cardId) return
    if (state === 'approved') await ctl.confirm(paneId)
    else ctl.drop(paneId, state === 'rejected' ? 'the founder declined it' : state === 'answered' ? 'the founder answered in text instead (see the [judge] line)' : `the founder did not answer (${state})`)
  }).catch((err) => logger.warn(`move-when-idle confirm wait failed: ${err}`))
}

/**
 * 669: after the tabs restore (main/index.ts), the moves saved before the restart come back, and every one still
 * awaiting the founder follows its card again (a card decided while Workspace was closed answers at once).
 * Returns how many came back.
 */
export async function restoreMoveWhenIdle(): Promise<number> {
  const ctl = moveWhenIdle()
  const saved = readPending()
  restoredFromDisk = true
  // 669 r2 (the agent's review of 9addbb18 + the agent's ruling): the file is in userData, which any process running as the
  // user can write, so NOTHING in it is consent: not "a human asked", not an approved card, not a < 10 % OK, not a lead's
  // own-move proof. Every saved move still inside its deadline comes back awaiting a FRESH founder card for exactly that
  // pane and destination (the card names both; its key supersedes any older card of the pane), and only that card's
  // approval runs it, inside the saved deadline (`confirm`). An expired one, or one whose pane is gone, does not come back.
  const now = Date.now()
  // the agent (20 Nov): the moves of one batch ("Move all", a filtered move) come back behind ONE fresh card listing every
  // pane and destination; a single move keeps its own card.
  const groups = new Map<string, Array<{ m: PendingMove; pane: WhenIdlePane }>>()
  for (const m of saved) {
    if (!validSavedMove(m)) continue
    if (m.expiresAt <= now) { logger.info(`move-when-idle: the saved move of pane ${m.paneId} → ${m.toId} expired while Workspace was closed; not restored`); continue }
    const pane = findPane({ paneId: m.paneId })
    if (!pane) { logger.info(`move-when-idle: the saved move of pane ${m.paneId} → ${m.toId}: its pane is gone; not restored`); continue }
    const key = m.batchId ? `batch:${m.batchId}` : `pane:${m.paneId}`
    groups.set(key, [...(groups.get(key) ?? []), { m, pane }])
  }
  const rows: unknown[] = []
  for (const members of groups.values()) {
    const why = 'it was waiting when Workspace restarted, and a saved request is not your OK, so it needs your approval again'
    const card = members.length === 1
      ? await postConfirmCard({ asker: { paneId: null, title: 'A move saved before Workspace restarted' }, pane: members[0].pane, toLabel: members[0].m.toLabel, toId: members[0].m.toId, why, asked: 'idle' })
      : await postBatchConfirmCard(members, why)
    if (!card.ok) { logger.warn(`move-when-idle: ${members.length} saved move(s) not restored: ${card.error}`); continue }
    for (const { m } of members) {
      const { confirmLowQuota: _quota, placementWhy: _why, ...row } = m
      rows.push({ ...row, status: 'awaiting-confirm', cardId: card.id })
    }
    cards.set(card.id, card.decided)
  }
  const back = ctl.restore(rows)
  savePending(ctl.list())
  for (const m of back) if (m.cardId && cards.has(m.cardId)) followCard(ctl, m.paneId, m.cardId, cards.get(m.cardId)!)
  cards.clear()
  return back.length
}
const cards = new Map<string, Promise<string>>()

/** Tests: a restart in one process. The old controller is closed (it acts on and saves nothing more), the next one starts
 *  empty until `restoreMoveWhenIdle` reads the file. */
export function __resetMoveWhenIdleForTests(): void {
  controller?.close()
  controller = null
  restoredFromDisk = false
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}
/** 263: one grouped toast per batch of moves; per-agent detail stays in the log and the account history. */
const announcer = moveAnnouncer()
export { openMoveBatch, flushMoveAnnouncements }
let pollTimer: ReturnType<typeof setInterval> | null = null

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(ACCOUNTS_CHANGED_EVENT)
}

/** The poll runs only while something is pending: a busy coordinator is the
 *  one case that needs it, and a snapshot read every 2 s costs nothing. */
function armPoll(pending: PendingMove[]): void {
  const needed = pending.some((m) => m.status === 'pending')
  if (needed && !pollTimer) {
    pollTimer = setInterval(() => { void moveWhenIdle().tick().catch((err) => logger.warn(`move-when-idle tick failed: ${err}`)) }, MOVE_WHEN_IDLE_POLL_MS)
    pollTimer.unref?.()
  } else if (!needed && pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

export function moveWhenIdle(): MoveWhenIdleController {
  if (controller) return controller
  controller = new MoveWhenIdleController({
    findPane,
    resolveAccount: (r) => accountStore().resolve(r),
    targetProblem: (p) => moveTargetProblem(p, (id) => accountStore().claudeSpawnTarget(id), (q) => signInProblem(q) ?? loginExpiredProblem(q)),
    headroom: (id) => headroomFor(id),
    // 685: one account in two folders is "nothing would change" only while the pane's folder sign-in still works.
    sameAccount: (a, b) => sameAccountLive(a, b) && !loginExpiryOf(accountStore().get(a)),
    snapshot: async (pane) => {
      await refreshLimitStop(pane.paneId, pane.sessionId)
      const live = ptyManager.getMoveSnapshot(pane.sessionId)
      if (!live) return null
      let subagentsRunning = false
      if (pane.claudeSessionId) {
        const cwd = tabStore.findPaneById(pane.paneId)?.leaf.cwd ?? ''
        const tree = await readSubagentTree({ sessionId: pane.claudeSessionId, cwd }).catch(() => null)
        const now = Date.now()
        subagentsRunning = !!tree?.subagents.some((s) => s.status === 'running' && now - s.lastActivityMs < SUBAGENT_STALE_MS)
      }
      // 263: what the restart will kill, checked FRESH at this boundary (not the display's throttled cache),
      // so the agent is told only when armed work is still running.
      const armed = await ptyManager.freshMonitoringEvidence(pane.sessionId).catch(() => null)
      return { ...live, subagentsRunning, ...(armed ? { armed } : {}) }
    },
    move: async (pane, toId, requestedBy, confirmLowQuota, model, placementWhy) => {
      // `monitoring` counts as a boundary only because a human asked for (or
      // confirmed) this move and the agent is told to re-arm its monitors.
      // 652: or its own lead asked (card 47ecd39f), with the lead named on the agent (`placementWhy`).
      // 724b r3: the human's own queued move, or an agent's he approved on its card (a carded move runs only once he
      // has); an agent's own move of its worker (652, no card) is not his.
      const human = requestedBy === 'human' || moveWhenIdle().get(pane.paneId)?.cardId !== undefined
      const result = await moveAgentToAccount({ paneId: pane.paneId, account: toId, allowMonitoring: true, reason: 'when-idle', confirmLowQuota, ...(model ? { model } : {}), ...(placementWhy ? { placementWhy } : {}), ...(human ? { human } : {}) })
      // A placement the founder chose (or confirmed): auto-switch leaves it there.
      if (result.ok && result.toId) void import('./autoswitch-host').then((m) => m.autoSwitch().noteHumanMove(result.paneId, result.toId!)).catch(() => undefined)
      return result
    },
    notifyAgent: (paneId, newSessionId, text) => {
      // The relaunched pane's session: the move returns it, else read the leaf.
      const sessionId = newSessionId ?? tabStore.findPaneById(paneId)?.leaf.sessionId
      if (!sessionId) return
      try {
        // Draft-safe inbox: parks until the resumed agent owns its terminal, and
        // never types over anything a human puts in the fresh composer.
        void ptyManager.queueInput(sessionId, text, { source: MOVE_NOTICE_SOURCE }).delivery.catch((err) => logger.warn(`move-when-idle notice not delivered to pane ${paneId}: ${err}`))
      } catch (err) {
        logger.warn(`move-when-idle notice could not be queued for pane ${paneId}: ${err}`)
      }
    },
    // Toast headlines follow GUIDELINES §16.4: ‹Agent› ‹verb›: ‹what›. No arrows.
    // 263: grouped per batch (move-notices MoveAnnouncer); the per-agent line is the log's.
    notify: (n) => {
      // 468 supplies one batch summary with Undo, including asleep panes and per-pane outcomes.
      const announce = !n.batchId?.startsWith('filtered:')
      if (n.kind === 'moved') {
        logger.info(`account move: ${n.pane.title} (${n.pane.paneId}) now on ${n.toLabel}; ${n.told ? `told to re-arm: ${n.armed.join(' | ') || 'asked by the human'}` : 'nothing typed into it'}`)
        if (announce) announcer.add({ kind: 'moved', paneId: n.pane.paneId, title: n.pane.title, toId: n.toId, toLabel: n.toLabel, armed: n.armed.length > 0, requestedBy: n.requestedBy, batchId: n.batchId })
        clearDroppedFor(n.pane.paneId)
      } else if (n.kind === 'expired') {
        if (announce) announcer.add({ kind: 'expired', paneId: n.pane.paneId, title: n.pane.title, toId: n.toId, toLabel: n.toLabel, waitingOn: n.waitingOn, batchId: n.batchId })
      } else if (n.kind === 'retrying') {
        // 720: a try that stopped the agent and failed is said, not only shown on the chip.
        raisedDrops.set(n.pane.paneId, new Set([...(raisedDrops.get(n.pane.paneId) ?? []), n.toId]))
        pushToast(retryingMoveToast(n))
      } else if (n.kind === 'cancelled') {
        if (announce) announcer.add({ kind: 'cancelled', paneId: n.pane.paneId, toId: n.toId, batchId: n.batchId })
      } else if (n.kind === 'dropped') {
        // statusbar-v2: remembered for the Accounts row ("1 failed: … → Retry") until retried or the pane is gone.
        dropped.set(n.pane.paneId, { paneId: n.pane.paneId, title: n.pane.title, fromId: n.pane.accountProfileId ?? null, toId: n.toId, toLabel: n.toLabel, reason: n.reason, at: Date.now() })
        // Workspace's status for the founder, never an agent ask (193): see move-notices.ts.
        raisedDrops.set(n.pane.paneId, new Set([...(raisedDrops.get(n.pane.paneId) ?? []), n.toId]))
        if (announce) announcer.add({ kind: 'dropped', paneId: n.pane.paneId, title: n.pane.title, toId: n.toId, toLabel: n.toLabel, reason: n.reason, notice: droppedMoveToast(n), batchId: n.batchId })
      }
      broadcast()
    },
    publish: (pending) => { armPoll(pending); announcer.settle(pending); broadcast() },
    save: savePending,
    now: () => Date.now(),
    log: (line) => logger.info(line),
  })
  announcer.setPendingSource(() => controller?.list() ?? [])
  return controller
}

export function stopMoveWhenIdle(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

/** The pending move of a pane, for the agent-pane rows. */
export function pendingMoveOf(paneId: string): PendingMove | null {
  return controller?.get(paneId) ?? null
}

export function cancelPendingMove(paneId: string): CancelPendingMoveResult {
  const r = moveWhenIdle().cancel(paneId)
  if (r === 'cancelled') return { ok: true, paneId }
  if (r === 'too-late') return { ok: false, state: 'too-late', error: 'the move is running now (the pane is relaunching on the other account); it completes' }
  return { ok: false, state: 'none', error: 'no pending move for this pane' }
}

/**
 * Queue a move. `caller` is null ONLY for the renderer (the human). Any API
 * caller passes `{ paneId }` — its pane, or `paneId: null` when the request
 * carried no resolvable pane (fail closed: still an agent, still a card).
 */
export async function queueMoveWhenIdle(input: { model?: string; paneId?: string; sessionId?: string; account?: unknown; timeoutHours?: number; caller: AgentMoveCaller | null; confirmLowQuota?: number; notifyAgent?: boolean; batch?: BatchHandle; asked?: 'now' | 'idle' }): Promise<MoveWhenIdleResult> {
  const ctl = moveWhenIdle()
  if (input.paneId) dropped.delete(input.paneId)
  if (!input.caller) {
    // 263: a member of the human's batch ("Move all", "Retry all") keeps the batch id until it completes.
    const batch = input.batch && input.paneId ? input.batch : undefined
    batch?.member(input.paneId!)
    // Only the human's own surfaces (IPC) may confirm a target with < 10 % left; an agent's request never carries it.
    // Only the human may ask for the moved agent to be told regardless (263): an agent's request never wakes another.
    const r = await ctl.queue({ paneId: input.paneId, sessionId: input.sessionId, account: input.account, requestedBy: 'human', ...(input.model ? { model: input.model } : {}), timeoutHours: input.timeoutHours, confirmLowQuota: input.confirmLowQuota, notifyAgent: input.notifyAgent === true, batchId: batch?.id })
    if (!r.ok) batch?.leave(input.paneId!)
    return r
  }
  const pane = findPane({ paneId: input.paneId, sessionId: input.sessionId })
  if (!pane) return { ok: false, error: 'pane not found (pass paneId or sessionId of a Claude pane)' }
  if (typeof input.account !== 'string' || !input.account.trim()) return { ok: false, error: '`account` (id or label) is required' }
  const target = accountStore().resolve(input.account)
  if (!target) return { ok: false, error: `unknown account "${input.account}" (see workspace.accounts.list)` }
  if (target.id === pane.accountProfileId) return { ok: false, error: `this agent already runs on "${target.label}"` }
  const asker = input.caller.paneId ? findPane({ paneId: input.caller.paneId }) : null
  const askerTitle = asker?.title ?? (input.caller.paneId ? `Agent pane ${input.caller.paneId.slice(0, 8)}` : 'An unidentified caller')
  // 652 (card 47ecd39f): a proven lead moving its OWN agent to an account with > 10 % of its week left: no card.
  const own = await ownMoveVerdictFor(input.caller, pane.paneId, target.id)
  if (own.ok) {
    const why = ownMoveWhy(askerTitle, own)
    logger.info(`account move without a card (652): ${askerTitle} (${input.caller.paneId}) moves its own agent ${pane.title} (${pane.paneId}) → ${target.label} when idle; ${own.via}, ${own.weekLeft} % of the week left`)
    const r = await ctl.queue({ paneId: pane.paneId, account: target.id, requestedBy: 'agent', requestedByTitle: askerTitle, timeoutHours: input.timeoutHours, placementWhy: why })
    return r.ok && r.queued ? { ...r, notice: `${r.notice} No founder card: ${why.replace(/^moved here by [^,]+, /, 'you ')}.` } : r
  }
  // Under 10 %: the card names the number, and the founder's approval is the confirmation the gate asks for (only he can).
  const lowQuota = own.why === 'low-quota' ? own.weekLeft : undefined
  const card = await postConfirmCard({ asker: { paneId: input.caller.paneId, title: askerTitle }, pane, toLabel: target.label, toId: target.id, why: cardReason(own, target.label), asked: input.asked ?? 'idle' })
  if (!card.ok) return { ok: false, error: card.error }
  const queued = await ctl.queue({ paneId: pane.paneId, account: target.id, requestedBy: 'agent', requestedByTitle: askerTitle, timeoutHours: input.timeoutHours, awaitConfirm: true, cardId: card.id, ...(lowQuota !== undefined ? { confirmLowQuota: lowQuota } : {}) })
  if (!queued.ok) return queued
  // The founder's answer, in the background; the `[judge]` reply line reaches
  // the asking pane through the judge service when there is one.
  followCard(ctl, pane.paneId, card.id, card.decided)
  return queued.queued
    ? { ...queued, notice: `${input.asked === 'now' ? 'Not moved yet: ' : ''}${queued.notice} The founder has to confirm first (card ${card.id}), because ${cardReason(own, target.label)}: ${input.caller.paneId ? 'you get a [judge] line with the answer' : 'poll workspace.judge.get for the answer'}. Do not ask again; do not request a move from the account-move notice you receive after it.` }
    : queued
}

/** 652: who asks, by Workspace's own records: the pane its header names, and whether its pane token proved it. */
export interface AgentMoveCaller { paneId: string | null; proven?: boolean }

/** 652: the caller by its header's pane, proven only when its pane token names the same pane (pane-token.ts). */
export function provenCaller(callerPaneId: string | null, token: string | undefined): AgentMoveCaller {
  if (!callerPaneId) return { paneId: null, proven: false }
  const tokenSession = sessionForPaneToken(token)
  return { paneId: callerPaneId, proven: !!tokenSession && tabStore.findLeafBySession?.(tokenSession)?.paneId === callerPaneId }
}

/** 652: the facts behind card 47ecd39f, read from Workspace's records (spawn record, delegation ledger, fresh quota). */
export async function ownMoveVerdictFor(caller: AgentMoveCaller, paneId: string, targetId: string): Promise<OwnMoveVerdict> {
  const leaf = tabStore.findPaneById(paneId)?.leaf as { sessionId?: string; spawnedByPaneId?: string } | undefined
  const h = headroomFor(targetId)
  const facts = {
    callerPaneId: caller.paneId, callerProven: caller.proven === true, paneId,
    spawnedByPaneId: leaf?.spawnedByPaneId ?? null,
    delegatedByCaller: false,
    targetWeekLeft: h.stale || h.weekLeftPercent === null ? null : h.weekLeftPercent,
  }
  // The ledger is read only when the spawn record does not already decide it.
  if (caller.paneId && caller.proven && caller.paneId !== paneId && facts.spawnedByPaneId !== caller.paneId) {
    facts.delegatedByCaller = await delegatedTo(caller.paneId, paneId, leaf?.sessionId).catch(() => false)
  }
  return ownMoveVerdict(facts)
}

/** A delivered delegation from `fromPaneId` to the pane, in the interaction ledger (by pane id, or its current session). */
async function delegatedTo(fromPaneId: string, paneId: string, sessionId: string | undefined): Promise<boolean> {
  const { interactions } = await import('../agent-interactions')
  for (const target of [paneId, sessionId].filter((t): t is string => !!t)) {
    const rows = await interactions().list({ target, status: 'delivered', limit: 1000 })
    if (rows.some((i) => i.kind === 'delegation' && i.source.paneId === fromPaneId)) return true
  }
  return false
}

/**
 * 652 (PM ruling 652-now-path-ruling): every agent/API account move, `now` or `idle`, follows one rule. A proven caller
 * moving its OWN agent to an account with a fresh reading above 10 % of its week moves with no card (logged, named on
 * the agent); anything else (a non-owner, an unidentified or unproven caller, the caller itself, a target at or under
 * 10 % or unknown) goes to the founder's card and runs at the agent's next idle moment once he approves. A model change
 * with no account is not an account move and runs as before. The human's own surfaces are IPC and never come here.
 */
export async function requestAgentMove(input: { paneId?: string; sessionId?: string; account?: unknown; model?: unknown; when?: unknown; timeoutHours?: number; caller: AgentMoveCaller }): Promise<MoveWhenIdleResult | Awaited<ReturnType<typeof moveAgentToAccount>>> {
  const ref = { paneId: input.paneId, sessionId: input.sessionId }
  if (input.account === undefined || input.account === null) return moveAgentToAccount({ ...ref, model: input.model })
  if (input.when === 'idle') return queueMoveWhenIdle({ ...ref, account: input.account, timeoutHours: input.timeoutHours, caller: input.caller, asked: 'idle' })
  const pane = findPane(ref)
  const target = typeof input.account === 'string' ? accountStore().resolve(input.account) : null
  // Nothing to decide (no pane, unknown account, already there): the move's own refusal says why.
  if (!pane || !target || target.id === pane.accountProfileId) return moveAgentToAccount({ ...ref, account: input.account, model: input.model })
  const own = await ownMoveVerdictFor(input.caller, pane.paneId, target.id)
  if (own.ok) {
    const asker = input.caller.paneId ? findPane({ paneId: input.caller.paneId }) : null
    const why = ownMoveWhy(asker?.title ?? `Agent pane ${input.caller.paneId!.slice(0, 8)}`, own)
    logger.info(`account move without a card (652): ${asker?.title ?? input.caller.paneId} moves its own agent ${pane.title} (${pane.paneId}) → ${target.label} now; ${own.via}, ${own.weekLeft} % of the week left`)
    return moveAgentToAccount({ ...ref, account: target.id, model: input.model, placementWhy: why })
  }
  if (input.model !== undefined) return { ok: false, error: `not moved: ${cardReason(own, target.label)}, so the founder confirms this move first, and a confirmed move cannot carry a model change. Ask for the account move alone, then change the model.` }
  return queueMoveWhenIdle({ ...ref, account: target.id, timeoutHours: input.timeoutHours, caller: input.caller, asked: 'now' })
}

/** The request as a Needs-you card (judge pattern): one INLINE markdown
 *  artifact with the facts (no file, nothing for the artifact fence to refuse;
 *  review M4), approve/reject, the answer typed back to the asking pane. A
 *  repeat request for the same pane supersedes the earlier card. */
async function postConfirmCard(input: { asker: { paneId: string | null; title: string }; pane: WhenIdlePane; toLabel: string; toId: string; why?: string; asked?: 'now' | 'idle' }): Promise<{ ok: true; id: string; decided: Promise<string> } | { ok: false; error: string }> {
  const { postJudgeCard, awaitJudge } = await import('../judge-service')
  const from = accountStore().get(input.pane.accountProfileId)?.label ?? input.pane.accountProfileId
  const self = input.asker.paneId === input.pane.paneId
  const text = [
    `# ${input.asker.title} asks to move ${self ? 'itself' : input.pane.title} to "${input.toLabel}"`,
    '',
    `- Agent to move: **${input.pane.title}**${self ? ' (the asker itself)' : ''}`,
    `- Asked by: **${input.asker.title}**${input.asker.paneId ? '' : ' (no workspace pane identified the caller)'}`,
    `- From: **${from}**`,
    `- To: **${input.toLabel}** (\`${input.toId}\`)`,
    '- When: at its next idle boundary (at its prompt, nothing unsent, no subagent running; monitors count as idle)',
    ...(input.why ? [`- Why you are asked: ${input.why}${input.asked === 'now' ? ' (asked to move now: it moves once you approve, at its next idle moment)' : ''}`] : []),
    '',
    'The move keeps the conversation and relaunches the same pane on the other account with `claude --resume`. Its background monitors stop with the restart; it is told to re-arm them. The first reply on the new account re-reads the conversation without a prompt cache.',
    '',
    'Approve to queue the move; reject to leave it where it is.',
  ].join('\n')
  const found = input.asker.paneId ? tabStore.findPaneById(input.asker.paneId) : null
  const caller = { paneId: input.asker.paneId, tabId: found?.tabId ?? null, projectId: found ? tabStore.getTabDomainId(found.tabId) ?? null : null, cwd: found?.leaf.cwd ?? null }
  const posted = await postJudgeCard({
    title: `${input.asker.title} needs a decision: move ${self ? 'itself' : input.pane.title} to ${input.toLabel}`,
    question: `${input.asker.title} asks to move ${self ? 'itself' : `"${input.pane.title}"`} from "${from}" to "${input.toLabel}" at its next idle boundary. Approve?`,
    artifacts: [{ kind: 'markdown', text, label: 'The request' }],
    choices: { approve: true, reject: true },
    key: `move-when-idle:${input.pane.paneId}`,
    expiresAt: new Date(Date.now() + CONFIRM_TIMEOUT_MS).toISOString(),
  }, caller)
  if (!posted.ok) return { ok: false, error: `could not post the confirmation card: ${posted.error}` }
  const id = posted.card.id
  const decided = awaitJudge(id, CONFIRM_TIMEOUT_MS + 60_000).then((c) => c?.state ?? 'expired')
  return { ok: true, id, decided }
}

/** 669 r2 (the agent): one card for the moves of one batch restored after a restart, every pane and destination listed;
 *  approving it runs each of them (inside its own deadline), rejecting drops them all. */
async function postBatchConfirmCard(members: ReadonlyArray<{ m: PendingMove; pane: WhenIdlePane }>, why: string): Promise<{ ok: true; id: string; decided: Promise<string> } | { ok: false; error: string }> {
  const { postJudgeCard, awaitJudge } = await import('../judge-service')
  const label = (id: string) => accountStore().get(id)?.label ?? id
  const lines = members.map(({ m, pane }) => `- **${pane.title}**: from **${label(pane.accountProfileId)}** to **${m.toLabel}** (\`${m.toId}\`)`)
  const text = [
    `# ${members.length} account moves saved before Workspace restarted`,
    '',
    ...lines,
    '',
    `- When: each at its agent's next idle boundary (at its prompt, nothing unsent, no subagent running; monitors count as idle)`,
    `- Why you are asked: ${why}`,
    '',
    'Each move keeps the conversation and relaunches the same pane on the other account with `claude --resume`. Approve to queue all of them; reject to leave every one where it is.',
  ].join('\n')
  const posted = await postJudgeCard({
    title: `${members.length} saved account moves need a decision`,
    question: `Move these ${members.length} agents at their next idle boundary? ${members.map(({ m, pane }) => `"${pane.title}" → "${m.toLabel}"`).join('; ')}`,
    artifacts: [{ kind: 'markdown', text, label: 'The moves' }],
    choices: { approve: true, reject: true },
    key: `move-when-idle-batch:${members.map(({ m }) => `${m.paneId}>${m.toId}`).sort().join(',')}`,
    expiresAt: new Date(Date.now() + CONFIRM_TIMEOUT_MS).toISOString(),
  }, { paneId: null, tabId: null, projectId: null, cwd: null })
  if (!posted.ok) return { ok: false, error: `could not post the confirmation card: ${posted.error}` }
  const id = posted.card.id
  return { ok: true, id, decided: awaitJudge(id, CONFIRM_TIMEOUT_MS + 60_000).then((c) => c?.state ?? 'expired') }
}

/** "Retry when idle" on a dropped-move Needs-you item: the same move, queued again by the human. */
export const MOVE_RETRY_ACTION = 'move-when-idle:retry:'
let retryRegistered = false
export function registerMoveRetryAction(): void {
  if (retryRegistered) return
  retryRegistered = true
  registerToastActionPrefix(MOVE_RETRY_ACTION, async (action) => {
    const [paneId, toId] = action.slice(MOVE_RETRY_ACTION.length).split(':')
    if (!paneId || !toId) return
    resolveMoveDroppedNotice(paneId, toId)
    const r = await queueMoveWhenIdle({ paneId, account: toId, caller: null })
    if (!r.ok) pushToast({ severity: 'warn', title: 'Could not queue the move again', detail: r.error, ttlMs: 12_000 })
  })
  // 263: "Retry all when idle" on the grouped notice: every dropped move to that account, as one batch.
  registerToastActionPrefix(MOVE_RETRY_ALL_ACTION, async (action) => {
    const toId = action.slice(MOVE_RETRY_ALL_ACTION.length)
    if (!toId) return
    await retryDroppedMoves(toId)
  })
  // 606: the low-credit question's two answers. The OK carries the number the human saw.
  registerToastActionPrefix(MOVE_RETRY_ALL_ANYWAY_ACTION, async (action) => {
    const rest = action.slice(MOVE_RETRY_ALL_ANYWAY_ACTION.length)
    const cut = rest.lastIndexOf(':')
    const toId = rest.slice(0, cut), percent = Number(rest.slice(cut + 1))
    if (cut <= 0 || !Number.isFinite(percent)) return
    await retryDroppedMoves(toId, { confirmLowQuota: percent })
  })
  registerToastActionPrefix(MOVE_RETRY_ALL_KEEP_ACTION, () => {})
}

/** 606: what a batch to `to` asks the human once: how many of `paneIds` the < 10 % gate holds (asleep ones
 *  skip it) and the gate's answer for `confirm`. Null when nothing is held. A 0 % refusal is never confirmable. */
export type BatchLowQuota = LowQuotaRefusal & { label: string; gated: number; error: string; resetsAt: number | null }
export function batchLowQuota(to: string, paneIds: string[], confirm?: number): BatchLowQuota | null {
  const target = accountStore().resolve(to)
  if (!target) return null
  const gated = paneIds.map((id) => findPane({ paneId: id })).filter((p): p is WhenIdlePane => !!p && p.accountProfileId !== target.id && lowQuotaGated(p)).length
  if (!gated) return null
  const v = lowQuotaVerdict(headroomFor(target.id), target.label, confirm)
  return v.ok ? null : { percentLeft: v.percentLeft, resetsAt: v.resetsAt, label: target.label, gated, error: v.error }
}

/** 606: "Retry all when idle" onto a low account: the human's one OK, and their No. */
export const MOVE_RETRY_ALL_ANYWAY_ACTION = 'move-when-idle:retry-all-anyway:'
export const MOVE_RETRY_ALL_KEEP_ACTION = 'move-when-idle:retry-all-keep:'

/** Queue every dropped move to `toId` again, announced as one batch. Onto an account under the
 *  < 10 % line, nothing is queued until the human confirms the number once (606): a toast asks. */
export async function retryDroppedMoves(toId: string, opts: { confirmLowQuota?: number } = {}): Promise<{ queued: number; failed: number; lowQuota?: BatchLowQuota }> {
  const members = droppedMoves().filter((m) => m.toId === toId)
  const ask = batchLowQuota(toId, members.map((m) => m.paneId), opts.confirmLowQuota)
  if (ask) {
    // Asked once for the whole batch; nothing moves and the dropped-moves notice stays until the answer.
    pushToast(ask.percentLeft === 0
      ? { severity: 'warn', title: `Not moved to ${ask.label}`, detail: ask.error, ttlMs: 12_000 }
      : {
          severity: 'warn', attentionKey: `move-low-credit:${toId}`, ttlMs: 0,
          title: lowCreditTitle(ask.label, ask.percentLeft, ask.resetsAt),
          detail: `${ask.gated} agent${ask.gated === 1 ? '' : 's'} moved there will stall until it refills. Asleep agents move without asking.`,
          actions: [
            { label: `Move all anyway · ${ask.percentLeft} % left`, action: `${MOVE_RETRY_ALL_ANYWAY_ACTION}${toId}:${ask.percentLeft}` },
            { label: 'Keep them where they are', action: `${MOVE_RETRY_ALL_KEEP_ACTION}${toId}` },
          ],
        })
    return { queued: 0, failed: 0, lowQuota: ask }
  }
  resolveMoveDroppedBatchNotice(toId)
  const batch = openMoveBatch(`retry-all:${toId}:${Date.now()}`)
  let queued = 0, failed = 0
  const errors: string[] = []
  try {
    for (const d of members) {
      resolveMoveDroppedNotice(d.paneId, toId)
      const r = await queueMoveWhenIdle({ paneId: d.paneId, account: toId, caller: null, batch, ...(opts.confirmLowQuota !== undefined ? { confirmLowQuota: opts.confirmLowQuota } : {}) })
      if (r.ok) queued++
      else { failed++; errors.push(`${d.title}: ${r.error}`) }
    }
  } finally {
    batch.release()
  }
  if (failed) pushToast({ severity: 'warn', title: `Could not queue ${failed} move${failed === 1 ? '' : 's'} again`, detail: errors.slice(0, 2).join(' · '), ttlMs: 12_000 })
  return { queued, failed }
}

/** statusbar-v2: dropped moves by pane; a queued move for the pane clears its entry. */
const dropped = new Map<string, DroppedMove>()
/** 263: the pane moved after all: its failure notice (and the grouped one, once none of its moves is still failed) is obsolete. */
/** Failure notices raised and not yet resolved, by pane → target ids. Queueing again deletes the `dropped`
 *  entry, but the notice on screen stays until the move lands (or Retry resolves it). */
const raisedDrops = new Map<string, Set<string>>()
function clearDroppedFor(paneId: string): void {
  dropped.delete(paneId)
  const raised = raisedDrops.get(paneId)
  if (!raised) return
  raisedDrops.delete(paneId)
  for (const id of raised) {
    resolveMoveDroppedNotice(paneId, id)
    if (![...raisedDrops.values()].some((s) => s.has(id))) resolveMoveDroppedBatchNotice(id)
  }
}
export function droppedMoves(): DroppedMove[] { return [...dropped.values()].sort((a, b) => b.at - a.at) }

export function registerMoveWhenIdleHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  registerMoveRetryAction()
  // The renderer is the human: its requests need no card.
  ipc.handle(ACCOUNT_SWITCH_IPC.whenIdle, async (_e, input: { paneId?: unknown; account?: unknown; timeoutHours?: unknown; confirmLowQuota?: unknown } | null) => {
    return queueMoveWhenIdle({ paneId: typeof input?.paneId === 'string' ? input.paneId : undefined, account: input?.account, timeoutHours: typeof input?.timeoutHours === 'number' ? input.timeoutHours : undefined, caller: null, confirmLowQuota: typeof input?.confirmLowQuota === 'number' ? input.confirmLowQuota : undefined })
  })
  ipc.handle(ACCOUNT_SWITCH_IPC.cancelPending, (_e, input: { paneId?: unknown } | null) => cancelPendingMove(typeof input?.paneId === 'string' ? input.paneId : ''))
  ipc.handle(ACCOUNT_SWITCH_IPC.pending, () => moveWhenIdle().list())
  ipc.handle(ACCOUNT_SWITCH_IPC.dropped, () => droppedMoves())
}
