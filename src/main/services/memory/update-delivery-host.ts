/**
 * 434: the live wiring of `update-delivery.ts`: Workspace's pane list, the interaction ledger, the context store's
 * main-only bookkeeping, the lead rule and the sender notes. `send` is given per call by the API route (it posts to
 * queueInput's own route as the publisher, so the message is recorded, parked and receipted like any other).
 */
import { tabStore } from '../tab-store'
import { resolveAgentTarget, type TargetPane } from '../agent-target'
import { leadOfPane } from '../lead-ownership'
import { tellSender } from '../delivery-plumbing'
import { interactions } from '../agent-interactions'
import { getLogger } from '../logger'
import { contextUpdateDelivery } from './index'
import { DELIVERY_SWEEP_MS, deliverPublished, settleDelivery, sweepUpdates, type UpdateDeliveryDeps } from './update-delivery'
import type { ContextUpdate } from './context-delivery'

const log = getLogger('context-update')

function panes(): TargetPane[] {
  return [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])]
}

/** `pane:<id>` (the form Workspace's own producers write) or any id of a pane. Live panes only: a wake is for a pane
 *  that exists now (queueInput wakes an archived one itself). */
export function resolveRecipientPane(recipientId: string): { paneId: string; sessionId: string; title: string } | null {
  const id = recipientId.replace(/^pane:/, '').trim()
  if (!id) return null
  const all = panes()
  const hit = resolveAgentTarget(id, all)
  if (!hit) return null
  const row = all.find(p => p.paneId === hit.paneId)
  return { paneId: hit.paneId, sessionId: hit.sessionId, title: (row as { title?: string; displayName?: string } | undefined)?.title ?? (row as { displayName?: string } | undefined)?.displayName ?? 'the agent' }
}

function deps(send: UpdateDeliveryDeps['send']): UpdateDeliveryDeps {
  const store = contextUpdateDelivery()
  return {
    resolvePane: resolveRecipientPane,
    send,
    interaction: async (id) => interactions().get(id),
    annotate: (id, note) => store.annotate(id, note),
    claimDelivery: (id, token, by) => store.claimDelivery(id, token, by),
    claimResend: (id, dead, token) => store.claimResend(id, dead, token),
    settleClaim: (id, token, interactionId) => store.settleClaim(id, token, interactionId),
    claimNotice: (id, at) => store.claimNotice(id, at),
    markDelivered: (id, at) => store.markDelivered(id, at),
    listAvailable: () => store.listAvailable(),
    leadOf: (paneId) => { const l = leadOfPane(paneId); return l ? { sessionId: l.sessionId, paneId: l.paneId } : undefined },
    tell: (sessionId, text) => tellSender({ event: 'context-update-undelivered', senderSessionId: sessionId, text }),
    now: () => Date.now(),
    log: (line) => log.info(line),
  }
}

/** The API route's half: a publishUpdate result from an agent's call. Never throws. */
export async function deliverPublishedUpdate(update: ContextUpdate, publisherSession: string | null, send: UpdateDeliveryDeps['send']): Promise<void> {
  try {
    const r = await deliverPublished(update, publisherSession, deps(send))
    if (r === 'sent' || r === 'failed') log.info(`update ${update.id} (${update.requestKey}) → ${update.recipientId}: ${r}`)
  } catch (err) { log.warn(`update ${update.id} not delivered: ${err instanceof Error ? err.message : String(err)}`) }
}

/** 434a2: the API route's step before an acknowledgeUpdate: settle that update's delivery now, not at the next sweep.
 *  Never throws: on any failure the store answers the acknowledge exactly as before. */
export async function settleBeforeAcknowledge(body: unknown): Promise<void> {
  const b = body as { action?: unknown; params?: { updateId?: unknown } } | undefined
  if (b?.action !== 'acknowledgeUpdate' || typeof b.params?.updateId !== 'string') return
  try {
    if (await settleDelivery(b.params.updateId, deps(async () => ({})))) log.info(`update ${b.params.updateId}: delivered (settled at acknowledge)`)
  } catch (err) { log.warn(`update ${b.params.updateId}: could not settle before acknowledge: ${err instanceof Error ? err.message : String(err)}`) }
}

/** 509: the sweep's resend of a dead delivery, through queueInput's own route (`deliverQueueInput`, the same body as
 *  POST /api/agents/queue-input: recorded, parked or typed, receipted), as the publisher's pane. */
const resend: UpdateDeliveryDeps['send'] = async ({ paneId, prompt, from }) => {
  const { deliverQueueInput } = await import('../queue-input-deliver')
  const target = resolveRecipientPane(`pane:${paneId}`)
  if (!target) throw new Error('no live pane')
  const outcome = await deliverQueueInput({ sourceSessionId: from ?? 'workspace', targetSessionId: target.sessionId, prompt, kind: 'message', noReply: true })
  const interactionId = (outcome.body as { interactionId?: unknown }).interactionId
  return typeof interactionId === 'string' ? { interactionId } : {}
}

let timer: ReturnType<typeof setInterval> | undefined
let sweeping: Promise<void> | null = null
/** One sweep at a time (r2): returns the running one when a sweep is already in flight. */
export function sweepOnce(send: UpdateDeliveryDeps['send'] = resend): Promise<void> {
  if (sweeping) return sweeping
  sweeping = sweepUpdates(deps(send))
    .then(r => { if (r.delivered.length || r.told.length || r.resent.length) log.info(`sweep: delivered ${r.delivered.length}, sent again ${r.resent.length}, told ${r.told.length}`) })
    // 509 item 9: then one bounded batch of day-old acknowledged records to the archive, off every request's path.
    .then(() => contextUpdateDelivery().archiveSettled())
    .then((n) => { if (n) log.info(`archived ${n} acknowledged context update${n === 1 ? '' : 's'}`) })
    .catch((err: unknown) => log.warn(`sweep failed: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => { sweeping = null })
  return sweeping
}
/** The sweep: marks landed updates delivered, sends a dead delivery again (509), tells the ones that did not land
 *  within 20 minutes. */
export function startContextUpdateDelivery(): void {
  if (timer) return
  // r2 (the agent, P2): single-flight: a tick that finds the previous sweep still running does nothing.
  timer = setInterval(() => { void sweepOnce(resend) }, DELIVERY_SWEEP_MS)
  timer.unref?.()
}
export function stopContextUpdateDelivery(): void { if (timer) clearInterval(timer); timer = undefined }
