import { routingLeadMembership } from '../../shared/lead-membership'
import { judgeAttentionKey } from '../../shared/judge'
import { isSecretAsk } from '../../shared/secrets'
import {
  HELD_ASK_AUTHOR, findHeld, founderSettled, founderSettleDurably, heldAsksRecovered, recoverHeldAsks, sweepArchivedAsks,
  type ArchivedAsksHost, type AskLead, type FounderHeldAsk, type HeldAsk,
} from './archived-asks'
import { getJudge, listJudge, orphanCardsWithoutPane, releaseJudge } from './judge-service'
import { getLogger } from './logger'
import { listContextUpdatesByAuthor, memoryRequest } from './memory'
import { ptyManager } from './pty-manager'
import { getNotificationPrefsSync } from './settings'
import { setGoneAskerPass } from './question-coordinator'
import { tabStore } from './tab-store'
import { founderAsks, pushToast, setFounderAskSettledListener, setFounderDiscardGate, takeAskFromFounder, type ToastPayload } from './toast'

/** 389: the live side of archived-asks.ts (tab store, inbox, toasts, judge cards, and the registered ask sources). */

/**
 * r2: a Needs-you row that is not a toast or a judge card: its own durable record says who holds it (a human-blocked
 * assignment in the obligation ledger, an escalated lane in the lane store). archived-asks-sources.ts implements both;
 * index.ts registers them, so this module (and its tests) does not start their runtimes.
 */
export interface AskSource {
  kind: 'obligation' | 'lane'
  /** The asks of this kind the founder holds now (`ref` identifies the record). */
  asks(): FounderHeldAsk[]
  /** The lead holds it now: the record says so, and the founder's row and count drop it. False when it no longer asks him. */
  take(ask: FounderHeldAsk, lead: AskLead): boolean
  /** It is the founder's again, with the reason on its row. False when the record is no longer held. */
  giveBack(held: HeldAsk, why: string): boolean
  /** Does the record still ask, held by this lead? */
  open(held: HeldAsk): boolean
  markClosed(held: HeldAsk): void
  /** 713: every line of the record's own text, as it is now. */
  evidence?(held: HeldAsk): string[]
  /** Records marked held (and not closed by their lead), by `ref`: one that no lead holds any more is given back. */
  heldRefs(): string[]
}
let sources: AskSource[] = []
export function setAskSources(next: AskSource[]): void { sources = next }
const sourceOf = (kind: string): AskSource | undefined => sources.find((s) => s.kind === kind)

/** The founder's card for an ask that came back from a lead → that ask: his settling it ends it for good. */
const shownToFounder = new Map<string, string>()
function shown(key: string | undefined, a: HeldAsk): boolean {
  if (key === undefined) return false
  listenForSettled()
  shownToFounder.set(key, a.id)
  if (shownToFounder.size > 2000) shownToFounder.delete(shownToFounder.keys().next().value!)
  return true
}

const log = () => getLogger('needs-you')
type Asked = Omit<ToastPayload, 'id' | 'createdAt'>

function paneOf(asker: FounderHeldAsk['asker']) {
  return (asker.sessionId ? tabStore.findPaneBySessionId(asker.sessionId) : null) ?? (asker.paneId ? tabStore.findPaneById(asker.paneId) : null) ?? null
}

/** 282: never nameless: an agent with no name is named by its session. */
const unnamed = (id: string | null | undefined) => id ? `Session ${id.slice(0, 8)}` : 'Unnamed agent'
/** A pane's agent name for an ask source (open, asleep, or gone: then its id). */
export function askerNameOf(paneId: string): string {
  try {
    const leaf = tabStore.findPaneById(paneId)?.leaf
    const name = leaf?.userTitle ?? leaf?.agentIdentity?.name
    if (name) return name.split(' — ')[0]
  } catch { /* named by its id */ }
  return unnamed(paneId)
}

const leadRow = (r: ReturnType<typeof tabStore.listActiveAgentPanes>[number]): AskLead =>
  ({ paneId: r.paneId, sessionId: r.sessionId, name: (r.title || r.displayName || r.tabTitle || 'its lead').split(' — ')[0] })
/** Open and awake: the active list has no archived pane; one restored asleep has no agent to read a line. */
const awake = () => tabStore.listActiveAgentPanes().filter((r) => !r.restoringAsleep)

let againSeq = 0
/** The same ask, shown to the founder again: a fresh incident, so the 24 h repeat window does not fold it away. */
function again(asked: Asked, suffix: string, now: number): Asked {
  const notice = asked.agentNotice
  return { ...asked, ttlMs: 0, quiet: false, detail: [asked.detail, suffix].filter(Boolean).join(' · '),
    ...(notice ? { agentNotice: { ...notice, incidentId: `${notice.incidentId ?? 'ask'}${RETURNED}${now}-${++againSeq}` } } : {}) }
}

export const liveArchivedAsksHost: ArchivedAsksHost = {
  now: () => Date.now(),
  askerState: (asker) => {
    if (!asker.sessionId && !asker.paneId) return 'live'
    try {
      const found = paneOf(asker)
      return !found ? 'closed' : found.leaf.archived ? 'archived' : 'live'
    } catch { return 'live' }
  },
  directUser: (paneId) => {
    try { return getNotificationPrefsSync().agentRelationships?.[`pane:${paneId}`] === 'user' } catch { return true }
  },
  leadFor: (asker, ownerPaneId) => {
    // The owner that held it before him (its window lapsed), when that pane is open, awake and not the asker itself.
    const owner = ownerPaneId && ownerPaneId !== asker.paneId ? awake().find((r) => r.paneId === ownerPaneId) : undefined
    if (owner) return leadRow(owner)
    let projectId = asker.projectId ?? null
    try { const found = paneOf(asker); if (found) projectId = tabStore.getTabDomainId(found.tabId) ?? projectId } catch { /* the card's project */ }
    if (!projectId) return null
    const lead = awake().filter((r) => r.domainId === projectId && routingLeadMembership(r) !== null && r.paneId !== asker.paneId)
      .sort((a, b) => b.lastActivityMs - a.lastActivityMs)[0]
    return lead ? leadRow(lead) : null
  },
  leadLive: (paneId) => {
    const r = awake().find((p) => p.paneId === paneId)
    return r ? leadRow(r) : null
  },
  founderAsks: () => {
    const out: FounderHeldAsk[] = []
    const sourced: FounderHeldAsk[] = []
    for (const s of sources) { try { sourced.push(...s.asks()) } catch { /* unknown: nothing of this kind moves */ } }
    const refs = new Map(sourced.map((a) => [a.ref, a]))
    for (const a of founderAsks()) {
      // The same ask as a source's row (an escalated lane's own notice): the row is the item, its card goes with it.
      // 713: what the notice says is part of the row's ask: it can make the row the founder's.
      const row = a.ref ? refs.get(a.ref) : undefined
      if (row) { row.notices = [...(row.notices ?? []), ...[a.asked, a.payload].filter((x): x is NonNullable<typeof x> => !!x) as unknown as Array<Record<string, unknown>>]; continue }
      const n = a.payload.agentNotice
      out.push({
        key: a.key, kind: a.kind, ...(a.ref ? { ref: a.ref } : {}),
        question: n?.humanRequest?.reason ?? a.asked?.detail ?? a.payload.detail ?? a.payload.title,
        asker: { paneId: n?.paneId, sessionId: a.sessionId, name: a.payload.presentation?.agent.name ?? a.payload.source?.tabName ?? unnamed(a.sessionId), projectId: a.payload.source?.domainId ?? null },
        // 443 r1: a secret card is the founder's alone (only he can enter the value).
        ...(isSecretAsk(n) ? { founderOnly: true } : {}),
        // Its owner sent it up itself (questions.toHuman), a lead re-raised it, or it was given back when its lead left.
        viaLead: (n?.questionCoordinator?.stage === 'handed-to-human' && n.questionCoordinator.handedBy !== 'workspace') || !!n?.incidentId?.startsWith(RE_RAISED) || !!n?.incidentId?.includes(RETURNED),
        ...(n?.questionCoordinator?.stage === 'handed-to-human' && n.questionCoordinator.handedBy === 'workspace' ? { ownerPaneId: n.questionCoordinator.paneId } : {}),
        payload: (a.asked ?? a.payload) as unknown as Record<string, unknown>,
        ...(a.asked ? { shown: a.payload as unknown as Record<string, unknown> } : {}),
      })
    }
    for (const c of listJudge({ state: ['pending'] })) {
      // A permission prompt's card dies with its terminal (judge-service); Workspace's own cards have no agent.
      if (c.heldBy || !c.provenance.paneId || c.answerChannel === 'permission-hook') continue
      out.push({ key: judgeAttentionKey(c), kind: 'judge', ref: c.id, judgeCardId: c.id, question: c.question || c.title, viaLead: c.audit?.some((e) => e.event === 'returned-to-founder'),
        asker: { paneId: c.provenance.paneId, sessionId: c.provenance.sessionId ?? undefined, name: c.provenance.agentName ?? unnamed(c.provenance.sessionId ?? c.provenance.paneId), projectId: c.provenance.projectId } })
    }
    out.push(...sourced)
    return out
  },
  publish: async (leadPaneId, requestKey, content) => {
    await memoryRequest({ action: 'publishUpdate', params: { recipientId: `pane:${leadPaneId}`, requestKey, version: '1', author: HELD_ASK_AUTHOR, content } })
  },
  tell: async (lead, text, onFailed) => {
    const handle = ptyManager.queueInput(lead.sessionId, text, { source: 'needs-you', hookOnly: true }) as { delivery?: Promise<unknown>; decided?: Promise<unknown> } | undefined
    // r2: a returned handle is not a delivery. A refusal (a full inbox) arrives as an already-rejected handle: the ask
    // stays with the founder. A line accepted now and dropped later (its terminal exited or was replaced) brings the
    // ask back to him; the app quitting does not (the record stays the lead's, and is restored at the next start).
    let refused: Error | undefined, accepted = false
    const fail = (e: unknown) => {
      const err = e instanceof Error ? e : new Error(String(e))
      if (!accepted) refused ??= err
      else if (!/the app quit/i.test(err.message)) onFailed?.(err)
    }
    void handle?.delivery?.then?.(undefined, fail)
    void handle?.decided?.then?.(undefined, fail)
    for (let i = 0; i < 4; i++) await Promise.resolve()
    if (refused) throw refused
    accepted = true
  },
  takeFromFounder: (ask, lead) => {
    // 713: a decision card never leaves him.
    if (ask.kind === 'judge') return false
    const source = sourceOf(ask.kind)
    if (!source) return takeAskFromFounder(ask.key)
    if (!source.take(ask, lead)) return false
    // Its own notice, when it raised one (an escalated lane does), leaves with the row.
    for (const t of founderAsks()) if (t.ref && t.ref === ask.ref) takeAskFromFounder(t.key)
    return true
  },
  giveBack: (a, why) => {
    if (a.kind === 'judge') return !!releaseJudge(a.judgeCardId!, why)
    const source = sourceOf(a.kind)
    if (source) return source.giveBack(a, why)
    if (!a.payload) return false
    return shown(pushToast(again(a.payload as unknown as Asked, why, Date.now())), a)
  },
  sourceOpen: (a) => a.kind === 'judge' ? !a.judgeCardId || getJudge(a.judgeCardId)?.state === 'pending' : sourceOf(a.kind)?.open(a) ?? true,
  markClosed: (a) => { sourceOf(a.kind)?.markClosed(a) },
  evidence: (a) => { try { return sourceOf(a.kind)?.evidence?.(a) ?? [] } catch { return [] } },
  raise: (a, lead, reason) => {
    if (a.kind === 'judge') return !!releaseJudge(a.judgeCardId!, `re-raised by ${lead.name}: ${reason}`)
    const source = sourceOf(a.kind)
    if (source) return source.giveBack(a, `re-raised by ${lead.name}: ${reason}`)
    const tab = tabStore.findPaneById(lead.paneId)
    const domainId = (tab ? tabStore.getTabDomainId(tab.tabId) : undefined) ?? a.asker.projectId ?? undefined
    const ask = `${a.asker.name} asked before it ${a.asker.state === 'archived' ? 'was archived' : 'finished'}: "${a.question.replace(/\s+/g, ' ').trim().slice(0, 400)}". ${reason}`
    return shown(pushToast({
      severity: 'warn', title: 'Needs you', detail: ask, ttlMs: 0,
      source: tab && domainId ? { domainId, tabId: tab.tabId } : domainId ? { domainId } : undefined,
      agentNotice: { kind: 'question', incidentId: `${RE_RAISED}${a.id}:${Date.now()}-${++againSeq}`, paneId: lead.paneId, sessionId: lead.sessionId, sourceEvent: 'tasks-escalate',
        needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: ask } },
    }), a)
  },
  answerAsker: (a, text, by) => {
    const sessionId = paneOf(a.asker)?.leaf.sessionId
    if (!sessionId) throw new Error('its pane is gone')
    const handle = ptyManager.queueInput(sessionId, `[answer from ${by}] ${text}`, { source: 'question' })
    void handle.delivery?.catch?.(() => {})
  },
  judgePending: (cardId) => getJudge(cardId)?.state === 'pending',
  records: () => listContextUpdatesByAuthor(HELD_ASK_AUTHOR),
  journal: (line) => log().info(`[archived-ask] ${line}`),
}
const RE_RAISED = 're-raised:'
const RETURNED = '#returned-'

// r2: he answered, marked answered or dismissed an ask that had come back to him: it is settled for good (until then
// it is his across restarts).
let listening = false
function listenForSettled(): void {
  if (listening) return
  listening = true
  setFounderAskSettledListener((key) => {
    const id = shownToFounder.get(key)
    if (!id) return
    shownToFounder.delete(key)
    void founderSettled(id, liveArchivedAsksHost).catch(() => {})
  })
  // N1 r2: his Discard is acknowledged only once the `settled` record is written; a failed write leaves the item open.
  try {
  setFounderDiscardGate((key) => {
    const id = shownToFounder.get(key)
    if (!id) return undefined
    return founderSettleDurably(id, liveArchivedAsksHost).then((ok) => {
      if (!ok) return { ok: false as const, reason: 'it could not be recorded as closed, so it is still open: try again' }
      shownToFounder.delete(key)
      return { ok: true as const }
    })
  })
  } catch { /* a test's toast stand-in: Discard then closes without the durable step */ }
}

export const ARCHIVED_ASKS_SWEEP_MS = 60_000
export const ARCHIVED_ASKS_STARTUP_DELAY_MS = 20_000
let timer: ReturnType<typeof setInterval> | undefined
let soon: ReturnType<typeof setTimeout> | undefined

/** A judge card, lane or assignment marked held with no lead holding it (its record was lost) is the founder's again:
 *  never hidden for good. Only once the held asks are known (restored from the inbox). */
function orphanedHolds(): void {
  if (!heldAsksRecovered()) return
  try {
    for (const c of listJudge({ state: ['pending'] })) if (c.heldBy && !findHeld(c.id)) releaseJudge(c.id, `${c.heldBy.name} no longer holds it`)
  } catch { /* next pass */ }
  for (const s of sources) {
    try {
      for (const ref of s.heldRefs()) {
        if (findHeld(ref)) continue
        const lost = { id: ref, attempt: '', key: ref, kind: s.kind, ref, question: '', asker: { name: '', state: 'closed' as const }, lead: { paneId: '', name: 'its lead' }, at: 0 }
        if (s.giveBack(lost, 'its lead no longer holds it')) liveArchivedAsksHost.journal(`${ref} was marked held but no lead holds it: it is the founder's again`)
      }
    } catch { /* next pass */ }
  }
}

/** One pass now (the timer, the archive hook and start-up all run this). */
export async function archivedAsksPass(label?: string): Promise<void> {
  const r = await sweepArchivedAsks(liveArchivedAsksHost)
  orphanedHolds()
  if (label) liveArchivedAsksHost.journal(r.recovered ? `${label}: ${r.handed} handed to leads, ${r.stays} stay with the founder (no lead), ${r.returned} returned to him`
    : `${label}: nothing moved, the held asks could not be restored yet (retried every minute)`)
}

/** A pane was archived or closed: its asks move now, not at the next timer. */
export function archivedAsksSoon(): void {
  if (soon) return
  soon = setTimeout(() => { soon = undefined; void archivedAsksPass().catch(() => {}) }, 250)
  soon.unref?.()
}

export function startArchivedAsks(): void {
  if (timer) return
  // 713: a permission card is orphaned NOW, not at the deferred pass: a wake within it would let the new session's empty
  // composer expire the card.
  tabStore.setPaneGoneListener(() => {
    try { orphanCardsWithoutPane() } finally { archivedAsksSoon() }
  })
  setGoneAskerPass(() => archivedAsksSoon())
  timer = setInterval(() => { void archivedAsksPass().catch(() => {}) }, ARCHIVED_ASKS_SWEEP_MS)
  timer.unref?.()
  // Upgrade / restart: the asks leads held are restored first, then the rule is applied once to whatever the founder
  // still holds from agents that are archived or gone.
  const boot = setTimeout(() => { void recoverHeldAsks(liveArchivedAsksHost).then(() => archivedAsksPass('start-up pass')).catch(() => {}) }, ARCHIVED_ASKS_STARTUP_DELAY_MS)
  boot.unref?.()
}

export function stopArchivedAsks(): void {
  if (timer) clearInterval(timer)
  timer = undefined
  tabStore.setPaneGoneListener(null)
  setGoneAskerPass(null)
}
