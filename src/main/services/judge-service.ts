import { BrowserWindow, app } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import type { OpenSize } from '../../shared/surfaces'
import { JUDGE_DISMISS_GONE_ACTION,
  JUDGE_ORIGIN_FALLBACK,
  judgeNoticeChoices,
  judgeGateStatus,
  judgeAttentionKey,
  judgeIncidentId,
  judgeWithdrawnReason,
  judgeThumbnail as sharedJudgeThumbnail,
  normalizeJudgeRequest,
  type JudgeCard,
  type JudgeDecision,
} from '../../shared/judge'
import {
  ackJudgeCard,
  createJudgeCard,
  decideJudgeCard,
  orphanJudgeCard,
  expireDueJudgeCards,
  expireIfDue,
  getJudgeCard,
  JudgeArtifactError,
  JudgeSupersedeError,
  listJudgeCards,
  markJudgeDelivery,
  markJudgeViewed,
  setJudgeHolder,
  undeliveredJudgeCards,
  withdrawJudgeCards,
  type ListJudgeFilter,
} from './judge-store'
import { callerProvenance, callerScope, type AgentCaller } from './agent-provenance'
import { deliverJudgeReply, replyPaneOf, type ReplyPort } from './judge-reply'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { pushToast, resolveJudgeNotice } from './toast'
import { registerToastActionPrefix } from './toast-actions'
import { syncJudgeSurface } from './surface-service'
import { onNotAQuestion } from './needs-you-reroute'
import { JUDGE_NOT_ASK_KIND } from '../../shared/needs-you-class'

/**
 * Judge cards, wired to the live workspace: provenance from the calling
 * pane, the Needs-you notification, the decision → reply path, expiry and
 * the renderer broadcast. The store (judge-store) and the delivery rule
 * (judge-reply) stay pure; this is the only module that touches Electron.
 */

const logger = getLogger('judge')
const userData = () => app.getPath('userData')
const processStartedAt = Date.now()
const nowIso = () => new Date().toISOString()

function broadcast(card: JudgeCard): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.JUDGE_UPDATED, { card })
  }
  // A judge card is an interactive surface on the agent's card too.
  syncJudgeSurface(card)
}

/**
 * 341 r3 (the agent, r2 verdict): "Not a question" on a decision card retires it, not just its notice: the card is
 * withdrawn (expired, its notice cleared, any `await` released with this reason). 489 (the agent, 25 Oct): that card
 * only. A card is an explicit ask, so the click learns nothing and a later card from the same agent asks as usual; the
 * 341 r3 "withdrawn as soon as it is posted" hid BirdBite's blocking release card 8 h 42 m after a click on two stale picks.
 */
export const NOT_A_QUESTION_WITHDRAW_REASON = 'the founder marked this card "Not a question": decide it yourself, or ask your lead'
onNotAQuestion((rule) => {
  if (rule.kindKey !== JUDGE_NOT_ASK_KIND || !rule.attentionKey) return
  const ids = listJudgeCards(userData, {}).filter((c) => c.state === 'pending' && judgeAttentionKey(c) === rule.attentionKey).map((c) => c.id)
  if (ids.length) withdrawJudge(ids, NOT_A_QUESTION_WITHDRAW_REASON)
})

/** Thumbnail for the Needs-you card: the first image (or the AFTER of a pair, or a video's poster; 563: never a video). */
export function judgeThumbnail(card: JudgeCard): string | undefined {
  return sharedJudgeThumbnail(card)
}


function notifyNeedsYou(card: JudgeCard, note?: string): void {
  const p = card.provenance
  const tabDomainId = p.tabId ? tabStore.getTabDomainId(p.tabId) ?? undefined : undefined
  const source = p.tabId && tabDomainId ? { domainId: tabDomainId, tabId: p.tabId } : { domainId: p.projectId ?? JUDGE_ORIGIN_FALLBACK }
  pushToast({
    severity: 'warn',
    // §16.4 Decision headline: the presentation layer prefixes the agent.
    title: `needs a decision: ${card.question}`,
    detail: `${card.title} · v${card.version} · ${judgeNoticeChoices(card).join(' · ')}${card.blocking ? ' · the agent is blocked on this' : ''}${note ? ` · ${note}` : ''}`,
    ttlMs: 0,
    agentNotice: {
      kind: 'question',
      incidentId: judgeIncidentId(card.id),
      // 341: a judge card is one of the four declared asks (it was logged as `unspecified-agent-event`).
      sourceEvent: 'judge-card',
      paneId: p.paneId ?? undefined,
      sessionId: p.sessionId ?? undefined,
      runId: p.runId ?? undefined,
      nodeId: p.nodeId ?? undefined,
      humanRequest: { basis: 'explicit-escalation', reason: card.question },
    },
    judge: { cardId: card.id, thumbnail: judgeThumbnail(card), choices: judgeNoticeChoices(card), version: card.version },
    actions: [{ label: 'Judge…', action: `judge:open:${card.id}`, accent: true }],
    source,
    // 170 hotfix: a producer may route the notice — `digest` = an amber health item (rolled up), `now` = red (interrupts).
    // Without the hint the notice is an escalation (now), which is what put 11 cards in front of the founder at once.
    ...(card.attention ? { attentionClass: 'capacity' as const, severity: card.attention === 'now' ? 'error' as const : 'warn' as const } : {}),
  })
}

/** 389: a card held for a lead is the founder's again: his notice is posted again. 713: no card is held any more (a
 *  decision card never leaves him); this brings back one an earlier build had moved. */
export function releaseJudge(id: string, why: string): JudgeCard | null {
  const card = setJudgeHolder(userData, id, null, nowIso(), why.slice(0, 300))
  if (!card) return null
  broadcast(card)
  notifyNeedsYou(card, why.slice(0, 200))
  logger.info('judge-returned-to-founder', { id, why: why.slice(0, 200) })
  return card
}

/** Who may withdraw a card (review r2, required): the pane that posted it, that pane's lead, or a human (no pane).
 *  Any other agent gets a refusal — a card id is on the board and in every inbox line, and another lane's
 *  founder gate is not this agent's to retract. Pure over the card's provenance and the caller. */
export function mayWithdrawJudge(card: JudgeCard, caller: { paneId: string | null; leadOf: (paneId: string) => string | null }): { ok: true } | { ok: false; error: string } {
  if (caller.paneId === null) return { ok: true }
  if (card.orphaned) return { ok: false, error: 'its agent is gone: only the human can dismiss this card' }
  const owner = card.provenance.paneId
  if (!owner) return { ok: false, error: 'this card was posted by Workspace itself; only the human can withdraw it' }
  if (owner === caller.paneId) return { ok: true }
  if (caller.leadOf(owner) === caller.paneId) return { ok: true }
  return { ok: false, error: `this card was posted by ${card.provenance.agentName ?? owner}; only that pane, its lead, or the human can withdraw it` }
}

/** 713: a permission card whose pane went: it stays in his Needs you, undecidable, until he dismisses it. */
export function orphanJudge(id: string, reason: string): void {
  const card = orphanJudgeCard(userData, id, nowIso(), reason)
  if (!card) return
  broadcast(card)
  wake(card.id)
  logger.info('judge-orphaned', { id, reason: reason.slice(0, 200) })
}

/** 713: what is KNOWN about a pane. A tab store that has not loaded its tabs, or cannot be read, is `unknown`: before
 *  hydration every pane would look closed, and nothing about it is evidence. */
function paneState(paneId: string): 'present' | 'gone' | 'unknown' {
  try {
    if (tabStore.isHydrated?.() === false) return 'unknown'
    const found = tabStore.findPaneById(paneId)
    return !found || found.leaf.archived ? 'gone' : 'present'
  } catch { return 'unknown' }
}

/** 713: a permission card is settled by anything but the founder only while its pane is confirmed present: unknown waits
 *  for the next look, gone is orphaned. */
function paneHolds(card: JudgeCard): boolean {
  return card.answerChannel === 'permission-hook' && !!card.provenance.paneId && paneState(card.provenance.paneId) !== 'present'
}

/** 713: every pending permission card whose pane is gone is orphaned AT ONCE, whatever time it has left (its prompt died
 *  with the pane). Run at the archive/close event itself (a quick wake would erase the evidence), and before anything
 *  that could show, decide, withdraw or expire a card. */
export function orphanCardsWithoutPane(): void {
  for (const c of listJudgeCards(userData, { state: ['pending'] })) {
    if (c.answerChannel !== 'permission-hook' || c.orphaned || !c.provenance.paneId) continue
    if (paneState(c.provenance.paneId) === 'gone') orphanJudge(c.id, 'its agent\'s pane is gone')
  }
}

/** 713: prompts that ended while their pane could not be checked: card id → why. Tried again every tick. */
const endedUnchecked = new Map<string, string>()

/** 713: the approval episode's withdrawal (its prompt ended while the pane was there). Never takes an orphaned record:
 *  an episode can end after its pane was closed and reopened. */
export function withdrawPromptCard(id: string, reason: string): void {
  const card = getJudge(id)
  if (!card || card.state !== 'pending' || card.orphaned) { endedUnchecked.delete(id); return }
  if (paneHolds(card)) { endedUnchecked.set(id, reason); return }
  endedUnchecked.delete(id)
  withdrawJudge([id], reason)
}

/** 713: the founder's Dismiss on an orphaned card: the only thing that removes it. */
registerToastActionPrefix(JUDGE_DISMISS_GONE_ACTION, (action) => {
  const id = action.slice(JUDGE_DISMISS_GONE_ACTION.length)
  if (!getJudgeCard(userData, id)?.orphaned) return { ok: false, reason: 'that card is not waiting to be dismissed' }
  return withdrawJudge([id], 'dismissed by the founder: its agent is gone').length > 0
})

/** Withdraw pending cards (170 hotfix): expired now, notice cleared, any `await` released. */
export function withdrawJudge(ids: string[], reason: string): JudgeCard[] {
  const cards = withdrawJudgeCards(userData, ids, nowIso(), reason)
  for (const c of cards) { resolveJudgeNotice(c); broadcast(c); wake(c.id) }
  if (cards.length) logger.info('judge-withdrawn', { ids: cards.map((c) => c.id), reason })
  return cards
}

/**
 * §14: put the pending decisions in front of the human — the deck when several wait, the card when one
 * does. Brings the window forward. `cardId` names where the deck starts (it must exist); `projectId`
 * narrows the deck. Returns how many cards the scope holds.
 */
export function openJudgeDeck(scope: { cardId?: string | null; projectId?: string | null; size?: OpenSize }): { ok: true; pending: number; opened: boolean } | { ok: false; error: string; status: number } {
  if (scope.cardId && !getJudge(scope.cardId)) return { ok: false, error: `no judge card ${scope.cardId}`, status: 404 }
  const pending = listJudge({ projectId: scope.projectId ?? undefined, state: ['pending'] }).length
  if (!pending && !scope.cardId) return { ok: true, pending: 0, opened: false }
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
  if (!win) return { ok: false, error: 'no workspace window', status: 409 }
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  // P-V5: `size` travels only when large, so the default open keeps its exact payload.
  win.webContents.send(IPC.JUDGE_OPEN, { cardId: scope.cardId ?? null, projectId: scope.projectId ?? null, ...(scope.size === 'large' ? { size: 'large' } : {}) })
  logger.info('judge-open', { cardId: scope.cardId ?? null, projectId: scope.projectId ?? null, pending, size: scope.size ?? 'default' })
  return { ok: true, pending, opened: true }
}

export type PostJudgeResult = { ok: true; card: JudgeCard; superseded: string[] } | { ok: false; error: string; status: number }

export type JudgeCaller = AgentCaller

/** `opts` is Workspace-internal (never from a request body): 193's permission cards set `answerChannel`. */
export async function postJudgeCard(raw: unknown, caller: JudgeCaller, opts: { answerChannel?: 'permission-hook' } = {}): Promise<PostJudgeResult> {
  const v = normalizeJudgeRequest(raw)
  if (!v.ok) return { ok: false, error: v.error, status: 400 }
  // 226: only Workspace's own permission path shows a command as a card's body — an agent cannot dress a card up as one.
  if (v.value.artifacts.some(a => a.kind === 'command') && opts.answerChannel !== 'permission-hook') return { ok: false, error: 'a command artifact is Workspace-only (command approvals come from the permission hook)', status: 400 }
  const provenance = await callerProvenance(caller)
  let created
  try {
    created = createJudgeCard(userData, { ...v.value, provenance, scope: callerScope(provenance.projectId, provenance.cwd, userData(), caller.principal), now: nowIso(), ...(opts.answerChannel ? { answerChannel: opts.answerChannel } : {}) })
  } catch (err) {
    if (err instanceof JudgeArtifactError || err instanceof JudgeSupersedeError) return { ok: false, error: err.message, status: 400 }
    throw err
  }
  const { card, superseded } = created
  for (const old of superseded) {
    resolveJudgeNotice(old)
    broadcast(old)
    // An agent blocked in `await` on the old version leaves now (R5).
    wake(old.id)
  }
  notifyNeedsYou(card)
  broadcast(card)
  // A card posted by a lane agent is linked to its lane (lead-events §3): the decision advances the lane.
  {
    const laneRef = raw && typeof raw === 'object' && typeof (raw as { lane?: unknown }).lane === 'string' ? (raw as { lane: string }).lane : null
    void import('./lanes/host').then(({ lanes }) => lanes().judgePosted({ id: card.id, title: card.title, paneId: provenance.paneId, lane: laneRef })).catch(err => logger.warn('lane link failed', err))
  }
  logger.info('judge-posted', { id: card.id, key: card.key, version: card.version, paneId: provenance.paneId, projectId: provenance.projectId, artifacts: card.artifacts.length })
  return { ok: true, card, superseded: superseded.map(c => c.id) }
}

export function getJudge(id: string): JudgeCard | null {
  orphanCardsWithoutPane()
  const card = expireIfDue(userData, getJudgeCard(userData, id), nowIso(), paneHolds)
  if (card?.state === 'expired' && card.audit.at(-1)?.event === 'expired') onExpired([card])
  return card
}

export function listJudge(filter: ListJudgeFilter = {}): JudgeCard[] {
  orphanCardsWithoutPane()
  onExpired(expireDueJudgeCards(userData, nowIso(), paneHolds))
  return listJudgeCards(userData, filter)
}

export function judgeGate(card: JudgeCard) {
  return {
    cardId: card.id, key: card.key, version: card.version, status: judgeGateStatus(card),
    state: card.state, decision: card.decision, supersededBy: card.supersededBy, expiresAt: card.expiresAt,
    delivery: card.delivery.state,
    // 489 (b): a withdrawn card was never decided; the poster reads why, not a bare `expired`.
    ...(judgeWithdrawnReason(card) ? { withdrawn: judgeWithdrawnReason(card) } : {}),
  }
}

// ── Decision → reply ──────────────────────────────────────────────────────

const waiters = new Map<string, Set<() => void>>()
function wake(id: string): void {
  const set = waiters.get(id)
  if (!set) return
  waiters.delete(id)
  for (const fn of set) fn()
}

/** Cards with an inbox item outstanding in this process (R1: one submit per
 *  card at a time). */
const inflight = new Set<string>()

const replyPort: ReplyPort = {
  paneFor: (paneId) => replyPaneOf(paneId, tabStore),
  queue: (sessionId, text, meta) => ptyManager.queueInput(sessionId, text, meta),
  mark: (id, state, detail) => {
    const c = markJudgeDelivery(userData, id, state, nowIso(), detail)
    if (c) broadcast(c)
  },
  inflight,
}

export type DecideJudgeResult = { ok: true; card: JudgeCard } | { ok: false; error: string; status: number }

/** Store first, then tell the agent. The HTTP/IPC reply never waits on the
 *  pane: a decision is final the moment it's written. */
export async function decideJudge(id: string, input: { choice?: unknown; pick?: unknown; comment?: unknown }, source: JudgeDecision['source']): Promise<DecideJudgeResult> {
  // 713: a viewer opened before the pane went must not decide a dead prompt: checked here, at the one decision entry.
  orphanCardsWithoutPane()
  const open = getJudgeCard(userData, id)
  if (open?.state === 'pending' && !open.orphaned && paneHolds(open)) return { ok: false, error: 'Workspace cannot check the agent\'s pane right now: try again in a moment', status: 409 }
  const r = decideJudgeCard(userData, id, input, source, nowIso())
  if (!r.ok) return { ok: false, error: r.error, status: r.card ? 409 : 404 }
  resolveJudgeNotice(r.card)
  broadcast(r.card)
  wake(id)
  logger.info('judge-decided', { id, choice: r.card.decision?.choice, pick: r.card.decision?.pick, paneId: r.card.provenance.paneId })
  void deliverJudgeReply(r.card, replyPort).catch(err => logger.warn('judge reply failed', err))
  if (r.card.answerChannel === 'permission-hook') {
    const { state, decision } = r.card
    void import('./permission-approvals-host').then(({ approvals }) => approvals().cardDecided(r.card.id, state, decision?.comment, { pick: decision?.pick ?? null, source: decision?.source })).catch(err => logger.warn('approval relay failed', err))
  }
  {
    const d = r.card.decision
    const choice = d ? (d.choice === 'pick' ? `picked ${d.pick}` : d.choice === 'answer' ? 'answered in text' : d.choice) : 'decided'
    void import('./lanes/host').then(({ lanes }) => lanes().judgeDecided({ id: r.card.id, title: r.card.title, choice, comment: d?.comment ?? null })).catch(err => logger.warn('lane judge outcome failed', err))
  }
  return { ok: true, card: r.card }
}

export function ackJudge(id: string): { ok: true; card: JudgeCard } | { ok: false; error: string } {
  const r = ackJudgeCard(userData, id, nowIso())
  if (r.ok) broadcast(r.card)
  return r
}

export function viewJudge(id: string): JudgeCard | null {
  const before = getJudgeCard(userData, id)
  const c = markJudgeViewed(userData, id, nowIso())
  if (c && !before?.viewedAt) broadcast(c)
  return c
}

/** Long-poll: resolves when the card leaves `pending`, or on timeout with the
 *  card as it stands. */
export function awaitJudge(id: string, timeoutMs: number): Promise<JudgeCard | null> {
  const card = getJudgeCard(userData, id)
  if (!card || card.state !== 'pending') return Promise.resolve(card)
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(getJudgeCard(userData, id)) }
    const timer = setTimeout(() => { waiters.get(id)?.delete(done); done() }, timeoutMs)
    const set = waiters.get(id) ?? new Set()
    set.add(done)
    waiters.set(id, set)
  })
}

// ── Expiry and retries ────────────────────────────────────────────────────

let timer: NodeJS.Timeout | null = null
const TICK_MS = 15_000

function onExpired(cards: JudgeCard[]): void {
  for (const c of cards) {
    resolveJudgeNotice(c)
    broadcast(c)
    wake(c.id)
    logger.info('judge-expired', { id: c.id, paneId: c.provenance.paneId })
    void deliverJudgeReply(c, replyPort).catch(() => {})
  }
}

/** Every tick: flip overdue cards, and give closed cards whose line never
 *  reached the inbox another try — `none` (crash between decide and the
 *  first attempt), `parked` (pane was gone) and `inbox` with nothing in
 *  flight (the app restarted and the in-memory inbox is empty). A card that
 *  IS in flight is left to the inbox; nothing is submitted twice. */
async function tick(): Promise<void> {
  orphanCardsWithoutPane()
  // Permission hooks belong to the old process. Wait for the resumed pane's
  // live prompt detector before withdrawing its persisted approval card.
  for (const c of listJudgeCards(userData, { state: ['pending'] })) {
    if (c.orphaned || c.answerChannel !== 'permission-hook' || Date.parse(c.createdAt) >= processStartedAt || !c.provenance.paneId) continue
    let sessionId: string | undefined
    try { sessionId = paneHolds(c) ? undefined : tabStore.findPaneById(c.provenance.paneId)?.leaf.sessionId } catch { /* unknown: keep the card */ }
    if (sessionId && ptyManager.restoredApprovalPromptGone(sessionId)) withdrawJudge([c.id], 'interrupted by the relaunch')
  }
  for (const [id, reason] of [...endedUnchecked]) withdrawPromptCard(id, reason)
  onExpired(expireDueJudgeCards(userData, nowIso(), paneHolds))
  for (const c of undeliveredJudgeCards(userData)) {
    if (!c.provenance.paneId || inflight.has(c.id)) continue
    await deliverJudgeReply(c, replyPort).catch(() => {})
  }
}

export function startJudgeService(): void {
  if (timer) return
  // 713: recovery. Not left to the first tick: a pane reopened before it would hide that the card's pane was gone.
  try { orphanCardsWithoutPane() } catch (err) { logger.warn('judge recovery check failed', err) }
  // 713: from the first moment: the archived-asks pass that shares this event starts later.
  tabStore.setPromptGoneListener?.(orphanCardsWithoutPane)
  timer = setInterval(() => { void tick() }, TICK_MS)
  timer.unref?.()
}

export function stopJudgeService(): void {
  if (timer) clearInterval(timer)
  timer = null
  tabStore.setPromptGoneListener?.(null)
}
