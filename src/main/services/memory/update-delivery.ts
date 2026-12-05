/**
 * 434 (founder, through the BirdBite BigLead, 15 Oct): a `workspace.memory` `publishUpdate` to an idle pane never
 * reached it. Two updates to a Codex reviewer sat `available` for 14 h and nobody was told: the context inbox is
 * pull-only (`context-delivery.ts`), and Workspace's own instructions told every lead to send context changes to
 * established agents that way.
 *
 * Now an update an AGENT publishes through the API, addressed to a pane, is delivered to that pane like a message:
 *  - wake: one message through `queueInput`'s own route (the draft-safe inbox: a Claude pane by its hooks, a Codex
 *    pane typed under the 278 gates), carrying the update itself, so the recipient needs no pull. The route records
 *    the interaction and its receipt exactly as for any message.
 *  - delivered: the update is marked `delivered` only when that interaction is delivered with a receipt the model saw
 *    (`transcript` or `hook`). PM ruling 15 Oct: a Codex pane counts only when its transcript shows the text; an
 *    `unconfirmed` delivery leaves the update `available`.
 *  - not landed: an update still `available` UNDELIVERED_AFTER_MS after it was published is told once, by a one-line
 *    note, to the pane that published it and to the recipient's lead (when that is another pane). Never the founder.
 *
 * Internal producers (question / permission coordinators, monitors, the graph runner, held asks, Needs-you transfer)
 * publish through `memoryRequest` directly and keep their own delivery; this file never sees them. Pure orchestration:
 * every effect comes in through `UpdateDeliveryDeps`, so the tests drive it without Electron.
 */
import type { ContextUpdate, ContextUpdateDeliveryNote } from './context-delivery'

/** PM ruling (15 Oct): how long an update may wait before its publisher and the recipient's lead are told. */
export const UNDELIVERED_AFTER_MS = 20 * 60_000
/** The sweep's period. */
export const DELIVERY_SWEEP_MS = 60_000
/** Receipts that prove the recipient's MODEL received the text. */
const SEEN = new Set(['transcript', 'hook'])
/** A delivery claimed but not yet recorded as an interaction (or whose send failed). */
export const CLAIM_PREFIX = 'claim:'
/** 509: a claim this old with no interaction is a send that failed (a send waits at most ~60 s for a ready agent). */
export const RESEND_AFTER_MS = 2 * 60_000
/** 509: how many times the sweep sends a dead delivery again, all before the 20-minute notice. */
export const MAX_RESENDS = 3

export interface DeliveryPane { paneId: string; sessionId: string; title: string }
export interface DeliveryInteraction { id: string; status: string; confirmation?: string }
export interface UpdateDeliveryDeps {
  /** The live pane a recipientId names (`pane:<id>`, a pane / session / conversation id), else null. */
  resolvePane(recipientId: string): DeliveryPane | null
  /** Send through queueInput's own route, as the publisher (`from`: the publisher's session, on a resend; the API route
   *  sends as its own caller). Resolves with the interaction id it recorded, if any. */
  send(input: { paneId: string; prompt: string; from?: string }): Promise<{ interactionId?: string }>
  /** A recorded interaction, when the ledger still holds it. */
  interaction(id: string): Promise<DeliveryInteraction | undefined>
  annotate(updateId: string, note: ContextUpdateDeliveryNote): Promise<unknown>
  /** r2: the store's atomic claims (`context-delivery.ts`): one delivery per update, one notice per update. */
  claimDelivery(updateId: string, token: string, publishedBy?: string): Promise<boolean>
  /** 509: take a dead delivery (`dead` still the update's delivery id) over for a resend; counts it. */
  claimResend(updateId: string, dead: string, token: string): Promise<boolean>
  settleClaim(updateId: string, token: string, interactionId: string): Promise<unknown>
  claimNotice(updateId: string, at: number): Promise<boolean>
  markDelivered(updateId: string, at: number): Promise<unknown>
  listAvailable(): Promise<ContextUpdate[]>
  /** The recipient pane's lead (spawn chain, fleet chief, project lead), if any. */
  leadOf(paneId: string): { sessionId: string; paneId: string } | undefined
  /** A one-line plumbing note to a pane, by PTY session (`tellSender`): never a founder toast. */
  tell(sessionId: string, text: string): Promise<unknown>
  now(): number
  log?(line: string): void
}

/** The message the recipient receives: the update itself, and how to acknowledge it. */
export function updateMessage(u: Pick<ContextUpdate, 'id' | 'author' | 'requestKey' | 'version' | 'content' | 'recipientId'>): string {
  return [
    `[context update] from ${u.author} (${u.requestKey}, v${u.version}):`,
    u.content,
    '',
    `Workspace delivered this workspace.memory update to you. Once you have acted on it: workspace.memory({ action: "acknowledgeUpdate", params: { recipientId: ${JSON.stringify(u.recipientId)}, updateId: "${u.id}", version: ${JSON.stringify(u.version)} } }).`,
  ].join('\n')
}

/**
 * A publishUpdate came through the API. `update` is what the store returned (a new record, or the existing one for a
 * repeated requestKey); `publisherSession` is the caller's PTY session (Workspace's caller identity), or null.
 * Wakes the recipient once per update: a record that already has a delivery interaction, or is no longer
 * `available`, is not sent again.
 */
export async function deliverPublished(update: ContextUpdate, publisherSession: string | null, deps: UpdateDeliveryDeps): Promise<'sent' | 'already' | 'not-a-pane' | 'self' | 'failed'> {
  if (update.status !== 'available' || update.deliveryInteractionId) return 'already'
  const pane = deps.resolvePane(update.recipientId)
  if (!pane) return 'not-a-pane'
  if (publisherSession && publisherSession === pane.sessionId) return 'self'
  // r2 (the agent, P1): the ONE delivery of this update is claimed in the store before anything is sent, so a second
  // publish or a retry that arrives while this send is in flight sends nothing. The claim token stands for the
  // delivery until the send records its interaction; a failed send keeps it, and the sweep reports the update.
  const token = `${CLAIM_PREFIX}${update.id}:${deps.now()}`
  if (!await deps.claimDelivery(update.id, token, publisherSession ?? undefined)) return 'already'
  try {
    const { interactionId } = await deps.send({ paneId: pane.paneId, prompt: updateMessage(update) })
    if (interactionId) await deps.settleClaim(update.id, token, interactionId)
    else deps.log?.(`context update ${update.id} to ${pane.title}: no interaction recorded`)
    return 'sent'
  } catch (err) {
    deps.log?.(`context update ${update.id} to ${pane.title} not sent: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}

/** Did Workspace's message for this update reach the recipient's model (a `transcript` or `hook` receipt)? */
async function landed(u: ContextUpdate, deps: Pick<UpdateDeliveryDeps, 'interaction'>): Promise<boolean> {
  if (!u.deliveryInteractionId || u.deliveryInteractionId.startsWith(CLAIM_PREFIX)) return false
  const i = await deps.interaction(u.deliveryInteractionId)
  return i?.status === 'delivered' && !!i.confirmation && SEEN.has(i.confirmation)
}

/**
 * 434a2 (the agent, 15 Oct): settle ONE update's delivery now. The message Workspace delivers ends with the
 * acknowledgeUpdate call to make, but the update became `delivered` only at the next 60 s sweep, so an agent acting on
 * it at once got "Cannot acknowledge an unread update" (the agent's update to the agent: handed over by hook at 14:06:32,
 * acknowledge refused, then a readUpdates to unblock it pulled 97 old updates). The API route runs this before an
 * acknowledgeUpdate. Only a landed message (same receipts as the sweep) marks it; anything else is left to the store's
 * own answer.
 */
export async function settleDelivery(updateId: string, deps: Pick<UpdateDeliveryDeps, 'listAvailable' | 'interaction' | 'markDelivered' | 'now'>): Promise<boolean> {
  const u = (await deps.listAvailable()).find(x => x.id === updateId)
  if (!u || !await landed(u, deps)) return false
  await deps.markDelivered(u.id, deps.now())
  return true
}

/** 509: did this update's delivery die: a claim whose send failed (no interaction after RESEND_AFTER_MS), or an
 *  interaction the ledger records as failed? A pending, parked or unconfirmed one is alive (it may still land; a resend
 *  could type it twice); one the ledger no longer holds is unknown, and left alone for the same reason. */
async function deadDelivery(u: ContextUpdate, deps: Pick<UpdateDeliveryDeps, 'interaction'>, now: number): Promise<boolean> {
  const d = u.deliveryInteractionId
  if (!d) return false
  if (d.startsWith(CLAIM_PREFIX)) {
    const at = Number(d.slice(d.lastIndexOf(':') + 1))
    return Number.isFinite(at) && now - at >= RESEND_AFTER_MS
  }
  return (await deps.interaction(d))?.status === 'failed'
}

/**
 * 509 item 1 (26 Oct, '495-top-priority' to the agent (2)'s idle Codex pane): the one send went through queueInput while
 * that route answered 500 (the 499 cap), and nothing sent it again; the store held twenty more like it 13 h later. A
 * dead delivery of a FRESH update (before its 20-minute notice) is sent again through queueInput's own route, which
 * types it into an idle Codex pane's empty composer (or parks it, as any message), at most MAX_RESENDS times.
 */
async function resendDead(u: ContextUpdate, deps: UpdateDeliveryDeps, now: number): Promise<boolean> {
  if (u.undeliveredToldAt !== undefined || now - u.availableAt >= UNDELIVERED_AFTER_MS || (u.resends ?? 0) >= MAX_RESENDS) return false
  if (!await deadDelivery(u, deps, now)) return false
  const pane = deps.resolvePane(u.recipientId)
  if (!pane) return false
  const token = `${CLAIM_PREFIX}${u.id}:${now}`
  if (!await deps.claimResend(u.id, u.deliveryInteractionId!, token)) return false
  try {
    const { interactionId } = await deps.send({ paneId: pane.paneId, prompt: updateMessage(u), ...(u.publishedBy ? { from: u.publishedBy } : {}) })
    if (interactionId) await deps.settleClaim(u.id, token, interactionId)
    deps.log?.(`context update ${u.id} to ${pane.title}: sent again (${(u.resends ?? 0) + 1} of ${MAX_RESENDS})`)
  } catch (err) {
    deps.log?.(`context update ${u.id} to ${pane.title} not sent again: ${err instanceof Error ? err.message : String(err)}`)
  }
  return true
}

/** One sweep: mark updates whose interaction landed; send a dead delivery again (509); tell the ones still waiting past
 *  the limit, once. */
export async function sweepUpdates(deps: UpdateDeliveryDeps): Promise<{ delivered: string[]; told: string[]; resent: string[] }> {
  const delivered: string[] = [], told: string[] = [], resent: string[] = []
  const now = deps.now()
  for (const u of await deps.listAvailable()) {
    if (await landed(u, deps)) {
      await deps.markDelivered(u.id, now)
      delivered.push(u.id)
      continue
    }
    if (await resendDead(u, deps, now)) { resent.push(u.id); continue }
    // Only what Workspace was asked to deliver (an API publish to a pane) is owed to anyone.
    if (!u.publishedBy && !u.deliveryInteractionId) continue
    if (u.undeliveredToldAt !== undefined || now - u.availableAt < UNDELIVERED_AFTER_MS) continue
    const pane = deps.resolvePane(u.recipientId)
    const name = pane?.title ?? u.recipientId
    const minutes = Math.round((now - u.availableAt) / 60_000)
    const what = `context update "${u.requestKey}" (from ${u.author}) to ${name}`
    const notes: Array<[string, string]> = []
    if (u.publishedBy) notes.push([u.publishedBy, `Your ${what} has not reached it after ${minutes} min${pane ? '' : ': no live pane has that recipientId'}. It is still waiting in its memory inbox; send it with workspace.agents.queueInput if it cannot wait.`])
    const lead = pane ? deps.leadOf(pane.paneId) : undefined
    if (lead && lead.sessionId !== u.publishedBy && lead.sessionId !== pane?.sessionId) notes.push([lead.sessionId, `A ${what}, an agent you lead, has not reached it after ${minutes} min. It is waiting in that agent's memory inbox.`])
    // r2 (the agent, P2): the notice is claimed in the store BEFORE anyone is told: an overlapping sweep (or a second app
    // process) that saw the same snapshot finds it claimed and tells nobody.
    if (!await deps.claimNotice(u.id, now)) continue
    for (const [session, text] of notes) await deps.tell(session, text).catch(() => undefined)
    told.push(u.id)
  }
  return { delivered, told, resent }
}
