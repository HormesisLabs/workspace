import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, type ContextUpdate } from './context-delivery'
import { CLAIM_PREFIX, deliverPublished, MAX_RESENDS, RESEND_AFTER_MS, sweepUpdates, UNDELIVERED_AFTER_MS, type DeliveryInteraction, type UpdateDeliveryDeps } from './update-delivery'

/**
 * 509 item 1 (26 Oct 07:20, the agent): a publishUpdate to the agent (2)'s idle Codex pane ('495-top-priority') never
 * landed. Measured in the store: its deliveryInteractionId is a bare `claim:` token: the ONE send went through
 * queueInput while that route answered 500 (the 499 interaction-history cap), and nothing ever sent it again: the sweep
 * "never sends". Twenty more updates from the 24 and 26 Oct outages sit `available` the same way, 13 h+ later.
 * Now the sweep re-sends a dead delivery (a claim with no interaction after RESEND_AFTER_MS, or a `failed` interaction)
 * through queueInput's own route, which types it into an idle Codex pane's empty composer (or parks it, as any message),
 * at most MAX_RESENDS times and only while it is fresh (before the 20-minute notice), claimed atomically.
 */
const dir = mkdtempSync(join(tmpdir(), 'hw-509-upd-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0
const freshStore = () => new ContextDeliveryStore(join(dir, `updates-${++n}.json`))
const ELENA = { paneId: 'pane-elena', sessionId: 'sess-elena', title: 'Elena J. (2)' }
const publish = (s: ContextDeliveryStore) => s.request({ action: 'publishUpdate', params: {
  recipientId: 'pane:pane-elena', requestKey: '495-top-priority', version: '1', author: 'Lena T.', content: '495 is top priority: stills first.' } }) as Promise<ContextUpdate>

function harness(s: ContextDeliveryStore, clock: { t: number }, opts: { failSends?: number } = {}) {
  const interactions = new Map<string, DeliveryInteraction>()
  const sent: Array<{ paneId: string; prompt: string; from?: string }> = []
  let failures = opts.failSends ?? 0, next = 0
  const deps: UpdateDeliveryDeps = {
    resolvePane: (id) => (id === 'pane:pane-elena' ? ELENA : null),
    send: async (input) => {
      sent.push(input)
      if (failures > 0) { failures--; throw new Error('queue-input answered 500: Interaction history capacity reached') }
      const id = `int-${++next}`; interactions.set(id, { id, status: 'pending' }); return { interactionId: id }
    },
    interaction: async (id) => interactions.get(id),
    annotate: (id, note) => s.annotate(id, note),
    claimDelivery: (id, token, by) => s.claimDelivery(id, token, by),
    claimResend: (id, dead, token) => s.claimResend(id, dead, token),
    settleClaim: (id, token, interactionId) => s.settleClaim(id, token, interactionId),
    claimNotice: (id, at) => s.claimNotice(id, at),
    markDelivered: (id, at) => s.markDelivered(id, at),
    listAvailable: () => s.listAvailable(),
    leadOf: () => undefined,
    tell: async () => {},
    now: () => clock.t,
  }
  return { deps, sent, interactions }
}
const record = async (s: ContextDeliveryStore, id: string) => (await s.listAvailable()).find(u => u.id === id)

describe('509 item 1 · a dead delivery is sent again by the sweep', () => {
  it('the 495 case: the one send failed (500), so the sweep sends it again once queueInput works, and the pane gets it', async () => {
    const s = freshStore(), clock = { t: Date.now() }
    const h = harness(s, clock, { failSends: 1 })
    const u = await publish(s)
    expect(await deliverPublished(u, 'sess-lena', h.deps)).toBe('failed')
    expect((await record(s, u.id))?.deliveryInteractionId?.startsWith(CLAIM_PREFIX)).toBe(true)
    clock.t += 30_000 // a send may still be in flight: nothing yet
    await sweepUpdates(h.deps)
    expect(h.sent).toHaveLength(1)
    clock.t += RESEND_AFTER_MS
    await sweepUpdates(h.deps)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1]).toMatchObject({ paneId: ELENA.paneId, from: 'sess-lena' })
    expect(h.sent[1].prompt).toContain('495 is top priority')
    expect((await record(s, u.id))?.deliveryInteractionId).toBe('int-1')
    h.interactions.set('int-1', { id: 'int-1', status: 'delivered', confirmation: 'transcript' })
    clock.t += 60_000
    await sweepUpdates(h.deps)
    expect(await record(s, u.id)).toBeUndefined() // delivered
    expect(h.sent).toHaveLength(2)
  })

  it('a failed interaction (the pane was replaced before delivery) is sent again; a pending or unconfirmed one never is', async () => {
    const s = freshStore(), clock = { t: Date.now() }
    const h = harness(s, clock)
    const a = await publish(s)
    await deliverPublished(a, 'sess-lena', h.deps)
    h.interactions.set('int-1', { id: 'int-1', status: 'delivered', confirmation: 'unconfirmed' }) // typed into Codex, receipt late
    clock.t += RESEND_AFTER_MS + 1
    await sweepUpdates(h.deps)
    expect(h.sent).toHaveLength(1)
    h.interactions.set('int-1', { id: 'int-1', status: 'failed' })
    await sweepUpdates(h.deps)
    expect(h.sent).toHaveLength(2)
  })

  it('at most MAX_RESENDS times, and never after the 20-minute notice (a stale update is the publisher\'s call)', async () => {
    const s = freshStore(), clock = { t: Date.now() }
    const h = harness(s, clock, { failSends: 99 })
    const u = await publish(s)
    await deliverPublished(u, 'sess-lena', h.deps)
    for (let i = 0; i < 12; i++) { clock.t += RESEND_AFTER_MS; await sweepUpdates(h.deps) }
    expect(h.sent).toHaveLength(1 + MAX_RESENDS)
    expect(MAX_RESENDS * RESEND_AFTER_MS).toBeLessThan(UNDELIVERED_AFTER_MS)
    // The outage's leftovers (claims from hours ago) are not replayed into panes when this ships.
    const old = freshStore(), h2 = harness(old, clock, { failSends: 1 })
    const o = await publish(old)
    await deliverPublished(o, 'sess-lena', h2.deps)
    clock.t += 13 * 3_600_000
    await sweepUpdates(h2.deps)
    expect(h2.sent).toHaveLength(1)
  })

  it('two sweeps (or two app processes) racing on one dead delivery send it once', async () => {
    const s = freshStore(), clock = { t: Date.now() }
    const h = harness(s, clock, { failSends: 1 })
    const u = await publish(s)
    await deliverPublished(u, 'sess-lena', h.deps)
    clock.t += RESEND_AFTER_MS
    await Promise.all([sweepUpdates(h.deps), sweepUpdates(h.deps)])
    expect(h.sent).toHaveLength(2)
  })
})
