import { createHash } from 'node:crypto'
import { founderKeeps } from '../../shared/founder-ask'

/**
 * 389 (founder, 9 Oct: "I see needs you from agents that have already been archived"; his pick: hand it to the agent's
 * lead, it reaches him only if the lead re-raises it).
 *
 * When an agent is archived, or its pane is closed, each ask of its that the founder holds LEAVES his Needs you and
 * goes to the agent's lead: an inbox record (the durable half), a line the lead reads at its next boundary, and the
 * lead's own list (`workspace.questions.list`). The lead then
 *   - closes it (`workspace.questions.answer`): the answer is typed into the asking pane when that pane still exists
 *     (a sleeping agent wakes on it); a judge card is answered in text; or
 *   - re-raises it (`workspace.questions.toHuman`): a NEW ask from the lead, naming the original agent and question.
 * Nothing here closes by guessing: only those two acts, or the ask's own source being settled (a decided card, a lane
 * that left `escalated`, an assignment no longer blocked), end a held ask.
 *
 * Never dropped: with no lead (none in the project, the asker is the lead, the lead is asleep or gone), or when the
 * hand-over cannot be recorded or delivered, the ask stays with the founder exactly as before. A lead that goes away
 * while holding asks gives them back to him.
 *
 * Not handed over: an ask its lead SENT to the founder (`workspace.questions.toHuman`, or a re-raise from here: his pick
 * was "it reaches me only if the lead re-raises it"), an ask from a pane he declared his own (direct-user), a
 * permission prompt (it dies with its terminal; toast.ts retires it), and (443 r1, PM) a secret card (`founderOnly`):
 * only he can enter the value, so it stays his until it is set, declined or expired, whatever happens to its asker.
 *
 * An escalation that reached him because its owner's 30-minute window LAPSED (or the asker's pane closed first) was not
 * sent by anyone: it goes back to that owner, and is held with no window.
 *
 * r2 (review 9 Oct). The inbox is an append-only journal of each hand-over ATTEMPT (`needs-you-held:<id>:<attempt>`,
 * then `:withdrawn | :closed | :returned | :re-raised | :settled`): a retry is a new attempt, so the store's immutable
 * keys never block it and an old attempt's marker never ends a later one. An ask that came back to the founder
 * (`returned`, `re-raised`) is still open until he settles it (`settled`): after a restart it is shown to him again.
 *
 * r3: ownership changes only AFTER its record is written. A closure, a re-raise or a return whose record cannot be
 * written does not happen: the lead keeps the ask (and is told to try again), so a restart can never undo something
 * that was acknowledged. Only records whose loss is safe are kept in memory and retried (`withdrawn`, `settled`, a
 * hold closed by its own source): after a crash the earlier, still actionable owner has the ask.
 *
 * 713 (PM, 26 Nov: his decisions silently left his Needs you): only a LEAD-OWNED ask is handed over: a question its
 * worker asked its lead, a lane escalation or a blocked assignment. Every ask of the founder's (shared/founder-ask.ts:
 * any decision card; money, secret, publishing, legal, real-world or review by its need or ANY of its text; anything
 * asked of him directly) stays with him whatever happens to its pane. One an earlier build had already moved comes back
 * to him at the next pass, and its lead cannot close it meanwhile. The 389 text above is read through this rule.
 *
 * Pure over `ArchivedAsksHost`; the live wiring is archived-asks-host.ts.
 */

export type AskKind = 'escalation' | 'question' | 'judge' | 'obligation' | 'lane'
export type AskerState = 'live' | 'archived' | 'closed'
export interface AskLead { paneId: string; sessionId: string; name: string }
/** What the founder would be shown again if the ask comes back (a toast payload; opaque here). */
export type AskPayload = Record<string, unknown>

/** An ask the founder holds now. */
export interface FounderHeldAsk {
  key: string
  kind: AskKind
  /** Its incident id / judge card id / obligation id / lane id, when it has one. */
  ref?: string
  judgeCardId?: string
  question: string
  asker: { paneId?: string; sessionId?: string; name: string; projectId?: string | null }
  /** Its lead SENT it to the founder (questions.toHuman, a re-raise) or it came back from a lead: never handed again. */
  viaLead?: boolean
  /** 443 r1: only the founder can answer it (a secret card: the value goes into his masked dialog): never handed over. */
  founderOnly?: boolean
  /** The owner that held it before the founder did (its window lapsed), or the lead its source names: it goes there
   *  when that pane can take it. */
  ownerPaneId?: string
  payload?: AskPayload
  /** 713: the card as shown, when it differs from `payload` (as asked): both are read for what the ask is about. */
  shown?: AskPayload
  /** 713: a lane's every requirement (`question` shows only the first). */
  evidence?: string[]
  /** 713: notices that are this same ask (an escalated lane's own card): read with it, and they stay or leave with it. */
  notices?: AskPayload[]
}

export interface HeldAsk {
  id: string
  /** This hand-over attempt (a retry is a new one). */
  attempt: string
  key: string
  kind: AskKind
  ref?: string
  judgeCardId?: string
  question: string
  asker: { paneId?: string; sessionId?: string; name: string; projectId?: string | null; state: Exclude<AskerState, 'live'> }
  lead: { paneId: string; name: string }
  payload?: AskPayload
  at: number
}

export interface ArchivedAsksHost {
  now(): number
  /** Unknown must read `live`: an ask is never moved on a guess. */
  askerState(asker: FounderHeldAsk['asker']): AskerState
  directUser(paneId: string): boolean
  /** The asker's lead: a live (not archived) lead of its project that is not the asker itself. */
  leadFor(asker: FounderHeldAsk['asker'], ownerPaneId?: string): AskLead | null
  /** Is this pane open and awake (a lead that can act)? */
  leadLive(paneId: string): AskLead | null
  founderAsks(): FounderHeldAsk[]
  /** Durable record in the lead's pull inbox. Rejects when it cannot be stored. */
  publish(leadPaneId: string, requestKey: string, content: string): Promise<void>
  /**
   * A line the lead reads at its next boundary (never typed into its composer). Throws, or rejects, when the line is
   * refused (a full inbox): the ask then stays with the founder. `onFailed` is called when an accepted line later turns
   * out undeliverable.
   */
  tell(lead: AskLead, text: string, onFailed?: (err: Error) => void): void | Promise<void>
  /** Retire the founder's item. False when he no longer holds it. */
  takeFromFounder(ask: FounderHeldAsk, lead: AskLead): boolean
  /** Show the founder the original ask again. False when it could not be shown. */
  giveBack(held: HeldAsk, why: string): boolean
  /** A new ask from the lead. False when it could not be shown. */
  raise(held: HeldAsk, lead: AskLead, reason: string): boolean
  /** Type the lead's answer into the asking pane (it exists: awake or asleep). */
  answerAsker(held: HeldAsk, text: string, by: string): void
  judgePending(cardId: string): boolean
  /** A judge card, lane or assignment: does its own record still ask, held by this lead? Absent: judge cards only. */
  sourceOpen?(held: HeldAsk): boolean
  /** 713: the full current text of a held ask's own record (every requirement of a lane). */
  evidence?(held: HeldAsk): string[]
  /** The lead closed it: its source record says so (a lane, an assignment). */
  markClosed?(held: HeldAsk, by: string): void
  records(): Promise<Array<{ recipientId: string; requestKey: string; content: string }>>
  journal(line: string): void
}

export const HELD_ASK_AUTHOR = 'workspace:needs-you'
type Mark = 'withdrawn' | 'closed' | 'returned' | 're-raised' | 'settled'
const recordKey = (a: Pick<HeldAsk, 'id' | 'attempt'>, mark?: Mark) => `needs-you-held:${a.id}:${a.attempt}${mark ? `:${mark}` : ''}`
const RECORD = /^needs-you-held:([^:]+):([^:]+)(?::(withdrawn|closed|returned|re-raised|settled))?$/
const idOf = (key: string) => `held-${createHash('sha256').update(key).digest('hex').slice(0, 10)}`
const one = (s: string, n = 600) => s.replace(/\s+/g, ' ').trim().slice(0, n)
const said = (err: unknown) => err instanceof Error ? err.message : String(err)
/** Its own record (judge store, lane store, obligation ledger) is durable and says who holds it; a toast is not. */
const hasSource = (kind: AskKind) => kind === 'judge' || kind === 'obligation' || kind === 'lane'

const held = new Map<string, HeldAsk>()
/** Asks that came back from a lead (toast-backed kinds): the founder's, open until he settles them. */
const founderOwned = new Map<string, { ask: HeldAsk; how: 'returned' | 're-raised'; why: string; shown: boolean }>()
/** Terminal records that could not be written yet: retried at every pass, in order. */
let unwritten: Array<{ leadPaneId: string; key: string; content: string }> = []
const busy = new Set<string>()
/** "Stays with the founder" is journalled once per ask and reason, not at every sweep. */
const stayed = new Map<string, string>()
let attempts = 0
/** A re-raise whose record is being written (or failed to be): the reason is part of the record, so it cannot change. */
const reRaising = new Map<string, string>()
const returning = new Map<string, string>()
let recovered = false
let recovering: Promise<number> | undefined

export function __resetArchivedAsksForTest(): void {
  held.clear(); founderOwned.clear(); unwritten = []; busy.clear(); stayed.clear(); reRaising.clear(); returning.clear(); recovered = false; recovering = undefined
}

function stays(h: ArchivedAsksHost, ask: FounderHeldAsk, why: string): void {
  if (stayed.get(ask.key) === why) return
  stayed.set(ask.key, why)
  if (stayed.size > 2000) stayed.delete(stayed.keys().next().value!)
  h.journal(`${ask.ref ?? ask.key} from ${ask.asker.name} stays with the founder: ${why}`)
}

/** A record whose loss is safe (see the header): written now, or kept and retried. */
async function write(h: ArchivedAsksHost, a: HeldAsk, mark: Mark, body: Record<string, unknown>): Promise<boolean> {
  const rec = { leadPaneId: a.lead.paneId, key: recordKey(a, mark), content: JSON.stringify({ status: mark, id: a.id, attempt: a.attempt, ...body }) }
  try { await h.publish(rec.leadPaneId, rec.key, rec.content); return true } catch (err) {
    unwritten.push(rec)
    h.journal(`${a.id}: its "${mark}" record could not be written (${said(err)}); kept and retried`)
    return false
  }
}
async function flush(h: ArchivedAsksHost): Promise<void> {
  if (!unwritten.length) return
  const rest: typeof unwritten = []
  for (const rec of unwritten) { try { await h.publish(rec.leadPaneId, rec.key, rec.content) } catch { rest.push(rec) } }
  unwritten = rest
}
/** How many terminal records still wait to be written. */
export const unwrittenCount = (): number => unwritten.length

const WHAT: Record<AskKind, string> = { judge: 'decision card', escalation: 'escalation', question: 'question', obligation: 'blocked assignment', lane: 'escalated lane' }
/** 713: whose is a held ask, read from its hand-over record and what its own record says now. */
const heldKeeps = (a: HeldAsk, h: ArchivedAsksHost): string | null => founderKeeps({ kind: a.kind, question: a.question, payloads: [a.payload], evidence: h.evidence?.(a) })
function leadLine(a: HeldAsk): string {
  const gone = a.asker.state === 'archived' ? 'is asleep (archived)' : 'has finished (its pane is closed)'
  const close = `act on it, then close it with workspace.questions.answer({ id: "${a.id}", answer: "<your answer, or what you did>" })`
  return `[needs-you] ${a.asker.name} ${gone} with an open ${WHAT[a.kind]} for the founder. It is yours now (id ${a.id}), and the founder no longer sees it: "${one(a.question)}". ${close[0].toUpperCase()}${close.slice(1)}; if only the founder can decide, re-raise it with workspace.questions.toHuman({ id: "${a.id}", reason: "<why it is his>" }). Nothing else closes it.`
}

/** Hand one founder-held ask to its asker's lead. `handed`, or `stays` (with the founder, as before). */
export async function handOver(ask: FounderHeldAsk, h: ArchivedAsksHost): Promise<'handed' | 'stays' | 'skipped'> {
  if (busy.has(ask.key)) return 'skipped'
  const state = h.askerState(ask.asker)
  if (state === 'live') return 'skipped'
  if (ask.founderOnly) { stays(h, ask, 'only the founder can answer it (a secret)'); return 'stays' }
  if (ask.viaLead || [...founderOwned.values()].some((f) => f.ask.key === ask.key)) { stays(h, ask, 'its lead sent it to him'); return 'stays' }
  if (ask.asker.paneId && h.directUser(ask.asker.paneId)) { stays(h, ask, 'he talks to this agent directly'); return 'stays' }
  const his = founderKeeps({ kind: ask.kind, question: ask.question, payloads: [ask.payload, ask.shown, ...(ask.notices ?? [])], evidence: ask.evidence })
  if (his) { stays(h, ask, his); return 'stays' }
  const lead = h.leadFor(ask.asker, ask.ownerPaneId)
  if (!lead) { stays(h, ask, 'its agent has no lead that is open'); return 'stays' }
  busy.add(ask.key)
  try {
    const at = h.now()
    const entry: HeldAsk = {
      id: idOf(ask.key), attempt: `${at.toString(36)}-${(++attempts).toString(36)}`, key: ask.key, kind: ask.kind, ...(ask.ref ? { ref: ask.ref } : {}), ...(ask.judgeCardId ? { judgeCardId: ask.judgeCardId } : {}),
      question: ask.question, asker: { ...ask.asker, state }, lead: { paneId: lead.paneId, name: lead.name }, ...(ask.payload ? { payload: ask.payload } : {}), at,
    }
    // The durable half first: an ask the lead cannot see is never taken off the founder's desk.
    try { await h.publish(lead.paneId, recordKey(entry), JSON.stringify({ status: 'held', ...entry })) } catch (err) {
      stays(h, ask, `the hand-over to ${lead.name} could not be recorded (${said(err)})`)
      return 'stays'
    }
    // Things moved while the record was written: he answered it, the agent woke, or the lead went away.
    const still = h.askerState(ask.asker) !== 'live' && !!h.leadLive(lead.paneId) && h.founderAsks().some((a) => a.key === ask.key)
    let told = false
    if (still) {
      // A refused line (thrown or rejected) keeps the ask with him; one that fails later brings it back.
      try { await h.tell(lead, leadLine(entry), (err) => { void deliveryFailed(entry, err, h) }); told = true } catch (err) { stays(h, ask, `${lead.name} could not be told (${said(err)})`) }
    }
    if (!still || !told || !h.takeFromFounder(ask, lead)) {
      await write(h, entry, 'withdrawn', {})
      return still && told ? 'skipped' : 'stays'
    }
    held.set(entry.id, entry)
    stayed.delete(ask.key)
    h.journal(`${entry.ref ?? entry.key} from ${entry.asker.name} (${state}) handed to its lead ${lead.name} as ${entry.id}; it left the founder's Needs you`)
    return 'handed'
  } finally { busy.delete(ask.key) }
}

/** The line was accepted and then could not be delivered while its lead is still open: the ask is the founder's again. */
async function deliveryFailed(entry: HeldAsk, err: Error, h: ArchivedAsksHost): Promise<void> {
  const a = held.get(entry.id)
  // Already closed or returned, or its lead is gone (the next pass gives it back and says so).
  if (!a || a.attempt !== entry.attempt || !h.leadLive(a.lead.paneId)) return
  await giveBack(a, `${a.lead.name} could not be told (${said(err)})`, h)
}

/** A lead that is gone (closed or asleep) gives its held asks back to the founder; an ask whose own record is settled
 *  (a decided card, a lane that moved on, an assignment no longer blocked) is closed. */
async function settleHeld(h: ArchivedAsksHost): Promise<number> {
  let returned = 0
  for (const a of [...held.values()]) {
    const open = !hasSource(a.kind) ? true : h.sourceOpen ? h.sourceOpen(a) : a.kind !== 'judge' || !a.judgeCardId || h.judgePending(a.judgeCardId)
    if (!open) {
      held.delete(a.id)
      await write(h, a, 'closed', { by: 'its source was settled' })
      h.journal(`${a.id} closed: its ${WHAT[a.kind]} is no longer open`)
      continue
    }
    // 713: a founder's ask an earlier build moved comes back, whether or not its lead is still open.
    const his = heldKeeps(a, h)
    if (!his && h.leadLive(a.lead.paneId)) continue
    if (await giveBack(a, his ? `back from ${a.lead.name}: ${his}` : `${a.lead.name}, who held it, is no longer open`, h)) returned++
  }
  return returned
}

/** The ask is the founder's again. The record first: until it is written the ask stays its lead's (retried at the next
 *  pass), so a restart never finds an ask that he was shown and the inbox still gives to a lead. Once recorded it is
 *  his; a card that cannot be shown yet is shown at a later pass. */
async function giveBack(a: HeldAsk, reason: string, h: ArchivedAsksHost): Promise<boolean> {
  // The reason is part of the record: a retry writes the first one again (the key is immutable).
  const why = returning.get(a.id) ?? reason
  returning.set(a.id, why)
  if (!await commit(h, a, 'returned', { why })) return false
  returning.delete(a.id)
  if (held.get(a.id) !== a) return false
  held.delete(a.id)
  let shown = false
  try { shown = h.giveBack(a, why) } catch { shown = false }
  if (!hasSource(a.kind)) founderOwned.set(a.id, { ask: a, how: 'returned', why, shown })
  h.journal(`${a.ref ?? a.key} from ${a.asker.name} is the founder's again: ${why}${shown ? '' : ' (it could not be shown yet; retried)'}`)
  return true
}

/** An ownership record that must exist before the change it describes. False (journalled) when it cannot be written:
 *  nothing changes. The same content every time, so a retry meets the same immutable key. */
async function commit(h: ArchivedAsksHost, a: HeldAsk, mark: Mark, body: Record<string, unknown>): Promise<boolean> {
  try { await h.publish(a.lead.paneId, recordKey(a, mark), JSON.stringify({ status: mark, id: a.id, attempt: a.attempt, ...body })); return true } catch (err) {
    h.journal(`${a.id}: NOT ${mark}, its record could not be written (${said(err)}); it is still ${a.lead.name}'s and is retried`)
    return false
  }
}

/** After a restart: an ask that had come back to the founder and that he has not settled is shown to him again. */
function showFounderOwned(h: ArchivedAsksHost): void {
  for (const f of founderOwned.values()) {
    if (f.shown) continue
    const lead = f.how === 're-raised' ? h.leadLive(f.ask.lead.paneId) : null
    try { f.shown = lead ? h.raise(f.ask, lead, f.why) : h.giveBack(f.ask, f.how === 're-raised' ? `re-raised by ${f.ask.lead.name}: ${f.why}` : f.why) } catch { f.shown = false }
    if (f.shown) h.journal(`${f.ask.ref ?? f.ask.key} from ${f.ask.asker.name} is shown to the founder again after the restart (${f.how})`)
  }
}

/** The founder settled an ask that had come back to him (answered, marked answered, dismissed): it is over. */
export async function founderSettled(id: string, h: ArchivedAsksHost): Promise<boolean> {
  const f = founderOwned.get(id)
  if (!f) return false
  founderOwned.delete(id)
  h.journal(`${f.ask.ref ?? f.ask.key} from ${f.ask.asker.name} settled by the founder`)
  await write(h, f.ask, 'settled', {})
  return true
}
/**
 * N1 r2 (review 1): the founder DISCARDS an ask that had come back to him. Its `settled` record first: until it is
 * written the ask stays his and open (a restart would show it again, so the click must not be acknowledged). True when
 * it is settled, or was never his to settle here; false (journalled) when the record could not be written.
 */
export async function founderSettleDurably(id: string, h: ArchivedAsksHost): Promise<boolean> {
  const f = founderOwned.get(id)
  if (!f) return true
  try { await h.publish(f.ask.lead.paneId, recordKey(f.ask, 'settled'), JSON.stringify({ status: 'settled', id: f.ask.id, attempt: f.ask.attempt })) } catch (err) {
    h.journal(`${f.ask.ref ?? f.ask.key} from ${f.ask.asker.name}: NOT settled, its record could not be written (${said(err)}); it stays open with the founder`)
    return false
  }
  if (founderOwned.get(id) === f) founderOwned.delete(id)
  h.journal(`${f.ask.ref ?? f.ask.key} from ${f.ask.asker.name} settled by the founder`)
  return true
}
/** Asks that came back to the founder and are still open (toast-backed kinds). */
export const founderOwnedIds = (): string[] => [...founderOwned.keys()]

let chain: Promise<unknown> = Promise.resolve()
/** One pass: every founder-held ask whose agent is archived or closed goes to its lead; held asks whose lead is gone
 *  come back. Serialized, so the archive hook and the timer never handle one ask twice. Nothing moves until the held
 *  asks have been restored from the inbox (a failed restore is retried here). */
export function sweepArchivedAsks(h: ArchivedAsksHost): Promise<{ handed: number; stays: number; returned: number; recovered: boolean }> {
  const run = async () => {
    if (!recovered) await recoverHeldAsks(h)
    if (!recovered) return { handed: 0, stays: 0, returned: 0, recovered: false }
    await flush(h)
    showFounderOwned(h)
    let handed = 0, kept = 0
    let asks: FounderHeldAsk[] = []
    try { asks = h.founderAsks() } catch { /* unknown: nothing moves */ }
    for (const ask of asks) {
      let r: Awaited<ReturnType<typeof handOver>> = 'skipped'
      try { r = await handOver(ask, h) } catch (err) { h.journal(`${ask.ref ?? ask.key}: hand-over failed, it stays with the founder (${said(err)})`) }
      if (r === 'handed') handed++
      else if (r === 'stays') kept++
    }
    let returned = 0
    try { returned = await settleHeld(h) } catch { /* next pass */ }
    return { handed, stays: kept, returned, recovered: true }
  }
  const next = chain.then(run, run)
  chain = next.catch(() => {})
  return next
}

/** The asks this lead holds, oldest first (its `workspace.questions.list`). */
export function heldFor(leadPaneId: string): Array<{ id: string; kind: AskKind; from: string; askerState: string; question: string; heldSince: number; close: string; reRaise: string }> {
  return [...held.values()].filter((a) => a.lead.paneId === leadPaneId).sort((a, b) => a.at - b.at).map((a) => ({
    id: a.id, kind: a.kind, from: a.asker.name, askerState: a.asker.state, question: a.question, heldSince: a.at,
    close: `workspace.questions.answer({ id: "${a.id}", answer: "…" })`, reRaise: `workspace.questions.toHuman({ id: "${a.id}", reason: "…" })`,
  }))
}
export const heldCount = (leadPaneId: string): number => [...held.values()].filter((a) => a.lead.paneId === leadPaneId).length
/** Have the held asks been restored from the inbox (false: unknown, so nothing is treated as orphaned)? */
export const heldAsksRecovered = (): boolean => recovered

/** By its id, its incident / obligation / lane id, or its judge card id. */
export function findHeld(id: string): HeldAsk | undefined {
  return held.get(id) ?? [...held.values()].find((a) => a.ref === id || a.judgeCardId === id)
}

type Act = { ok: true; id: string } | { ok: false; status: 400 | 403 | 404 | 409 | 503; error: string }
function mine(id: string, callerPaneId: string | null): { ok: true; ask: HeldAsk } | Extract<Act, { ok: false }> {
  const a = findHeld(id)
  if (!a) return { ok: false, status: 404, error: 'unknown or already-closed ask' }
  // Only the lead that holds it: a human outside any pane has the founder's own controls for his asks.
  if (callerPaneId !== a.lead.paneId) return { ok: false, status: 403, error: `that ask was handed to ${a.lead.name}; only they can close or re-raise it` }
  return { ok: true, ask: a }
}

/** The lead closes an ask it holds. `answer` is its answer to the agent, or what it did; it is journalled. Success is
 *  reported only once the closure is recorded: a failed write leaves the ask with the lead, to close again. */
export async function closeHeld(id: string, callerPaneId: string | null, answer: unknown, h: ArchivedAsksHost): Promise<Act> {
  const m = mine(id, callerPaneId)
  if (!m.ok) return m
  const a = m.ask
  if (typeof answer !== 'string' || !answer.trim()) return { ok: false, status: 400, error: 'answer (non-empty string) required: your answer to the agent, or what you did' }
  const text = answer.trim().slice(0, 4000)
  if (heldKeeps(a, h)) return { ok: false, status: 409, error: 'this one is the founder\'s: it goes back to him at the next pass, and only he answers it' }
  if (!await commit(h, a, 'closed', { by: a.lead.name })) return { ok: false, status: 503, error: 'the closure could not be recorded; the ask is still yours: try again' }
  if (held.get(a.id) !== a) return { ok: true, id: a.id }
  held.delete(a.id)
  try { h.markClosed?.(a, a.lead.name) } catch (err) { h.journal(`${a.id}: its ${WHAT[a.kind]} could not be marked closed (${said(err)})`) }
  if (!hasSource(a.kind) && h.askerState(a.asker) !== 'closed') {
    try { h.answerAsker(a, text, a.lead.name) } catch (err) { h.journal(`${a.id}: the answer could not be typed into ${a.asker.name}'s pane (${said(err)}); closed all the same`) }
  }
  h.journal(`${a.ref ?? a.key} from ${a.asker.name} closed by its lead ${a.lead.name} (workspace.questions.answer): ${one(text, 200)}`)
  return { ok: true, id: a.id }
}

/** The lead re-raises an ask it holds: a new ask from the lead reaches the founder; the held one ends. */
export async function reRaiseHeld(id: string, callerPaneId: string | null, reason: unknown, h: ArchivedAsksHost): Promise<Act> {
  const m = mine(id, callerPaneId)
  if (!m.ok) return m
  const a = m.ask
  if (typeof reason !== 'string' || !reason.trim()) return { ok: false, status: 400, error: 'reason (non-empty string) required: say why this one is the founder\'s' }
  const lead = h.leadLive(a.lead.paneId)
  if (!lead) return { ok: false, status: 409, error: 'your pane is not open' }
  const why = reason.trim().slice(0, 500)
  // r3: the record first. A re-raise that cannot be recorded does not happen (the lead keeps the ask and tries again):
  // success is never reported for an ownership change a restart would undo.
  const prior = reRaising.get(a.id)
  if (prior !== undefined && prior !== why) return { ok: false, status: 409, error: 'a re-raise of this ask is already being recorded with another reason; repeat it with the same reason' }
  reRaising.set(a.id, why)
  if (!await commit(h, a, 're-raised', { by: a.lead.name, why })) return { ok: false, status: 503, error: 'the re-raise could not be recorded; the ask is still yours: try again with the same reason' }
  reRaising.delete(a.id)
  if (held.get(a.id) !== a) return { ok: true, id: a.id }
  held.delete(a.id)
  let shown = false
  try { shown = h.raise(a, lead, why) } catch { shown = false }
  // Recorded, so it is his even when his card cannot be shown this instant (muted, no window): shown at a later pass.
  if (!hasSource(a.kind)) founderOwned.set(a.id, { ask: a, how: 're-raised', why, shown })
  else if (!shown) h.journal(`${a.id}: re-raised, but its ${WHAT[a.kind]} could not be marked the founder's yet`)
  h.journal(`${a.ref ?? a.key} from ${a.asker.name} re-raised to the founder by its lead ${a.lead.name}: ${one(why, 200)}`)
  return { ok: true, id: a.id }
}

/**
 * At start: the asks leads held when the app stopped are theirs again, and the asks that had come back to the founder
 * are his again (from the leads' inbox records). A record whose lead is gone is given back to the founder by the next
 * sweep. Returns how many were restored. Only a COMPLETED read counts: a failed one is retried by the next call (every
 * pass makes one), and until then nothing is handed over.
 */
export function recoverHeldAsks(h: ArchivedAsksHost): Promise<number> {
  if (recovered) return Promise.resolve(0)
  return recovering ??= (async () => {
    let records: Awaited<ReturnType<ArchivedAsksHost['records']>>
    try { records = await h.records() } catch (err) { h.journal(`held asks not restored yet: the inbox is unavailable (${said(err)}); retried at the next pass`); return 0 }
    const marks = new Map<string, Map<Mark, string>>()
    for (const r of records) {
      const m = RECORD.exec(r.requestKey)
      if (!m?.[3]) continue
      const of = marks.get(`${m[1]}:${m[2]}`) ?? new Map<Mark, string>()
      of.set(m[3] as Mark, r.content)
      marks.set(`${m[1]}:${m[2]}`, of)
    }
    let n = 0, his = 0
    for (const r of [...records].sort((a, b) => a.requestKey.localeCompare(b.requestKey))) {
      const m = RECORD.exec(r.requestKey)
      if (!m || m[3]) continue
      const of = marks.get(`${m[1]}:${m[2]}`)
      if (of?.has('withdrawn') || of?.has('closed') || of?.has('settled')) continue
      let p: Partial<HeldAsk> & { status?: string }
      try { p = JSON.parse(r.content) } catch { continue }
      if (p.status !== 'held' || typeof p.key !== 'string' || typeof p.question !== 'string' || !p.asker || !p.lead?.paneId) continue
      const kind: AskKind = p.kind === 'judge' || p.kind === 'question' || p.kind === 'obligation' || p.kind === 'lane' ? p.kind : 'escalation'
      const ask: HeldAsk = { id: m[1], attempt: m[2], key: p.key, kind, ...(p.ref ? { ref: p.ref } : {}), ...(p.judgeCardId ? { judgeCardId: p.judgeCardId } : {}),
        question: p.question, asker: { ...p.asker, state: p.asker.state === 'archived' ? 'archived' : 'closed' }, lead: { paneId: p.lead.paneId, name: p.lead.name ?? 'its lead' },
        ...(p.payload ? { payload: p.payload } : {}), at: Number(p.at) || h.now() }
      // 570: 327 persisted capacity stops as asks. Health rebuilds current stops from live evidence;
      // replaying the old ask would resurrect a moved/recovered pane and bypass Dismiss.
      const legacyNotice = p.payload?.agentNotice as { sourceEvent?: string } | undefined
      if (legacyNotice?.sourceEvent === 'limit-stop') {
        await write(h, ask, 'closed', { by: 'limit notices migrated to live Health evidence' })
        continue
      }
      const back = of?.has('re-raised') ? 're-raised' as const : of?.has('returned') ? 'returned' as const : undefined
      if (back) {
        // The founder's, not settled. A judge card, lane or assignment shows from its own record; a toast is gone.
        if (hasSource(kind) || founderOwned.has(ask.id) || held.has(ask.id)) continue
        let why = ''
        try { why = String((JSON.parse(of!.get(back)!) as { why?: unknown }).why ?? '') } catch { /* no reason kept */ }
        founderOwned.set(ask.id, { ask, how: back, why: why || `${ask.lead.name} gave it back`, shown: false })
        his++
        continue
      }
      // A later attempt for the same ask replaces an earlier live one (there should be only one).
      const prev = held.get(ask.id)
      if (prev && prev.at > ask.at) continue
      founderOwned.delete(ask.id)
      if (!prev) n++
      held.set(ask.id, ask)
    }
    recovered = true
    if (n || his) h.journal(`start-up: ${n} ask${n === 1 ? '' : 's'} held by leads restored from their inboxes; ${his} that had come back to the founder ${his === 1 ? 'is' : 'are'} his again`)
    return n
  })().finally(() => { recovering = undefined })
}
