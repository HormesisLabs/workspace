import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, type ContextUpdate } from './context-delivery'
import { deliverPublished, sweepUpdates, UNDELIVERED_AFTER_MS, type DeliveryInteraction, type UpdateDeliveryDeps } from './update-delivery'

/**
 * 434a r2: the agent's REJECT (3) on r1 (`tmp/next191/434-delivery-gaps/a/REVIEW-codex-final.md`), his counterexamples as
 * regressions (`reviewer-evidence/ben434.test.ts`), on the real store.
 *  P1: two publishes / retries of one update delivered concurrently enqueued it twice; the second could also replace the
 *      first send's receipt. Now the delivery is claimed in the store before anything is sent.
 *  P2: two overlapping sweeps told the publisher and the lead twice each. Now the notice is claimed before telling (and
 *      the host runs one sweep at a time).
 */
const dir = mkdtempSync(join(tmpdir(), 'hw-434a-r2-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0
async function setup(opts: { slowSend?: boolean; slowTell?: boolean } = {}) {
  const s = new ContextDeliveryStore(join(dir, `inbox-${++n}.json`))
  const publish = () => s.request({ action: 'publishUpdate', params: { recipientId: 'pane:recipient', requestKey: 'retry', version: '1', content: 'new facts', author: 'claimed name' } }) as Promise<ContextUpdate>
  const u = await publish()
  const sent: Array<{ paneId: string; prompt: string }> = [], told: Array<[string, string]> = [], receipts = new Map<string, DeliveryInteraction>()
  const later = () => new Promise<void>(r => setTimeout(r, 15))
  const d: UpdateDeliveryDeps = {
    resolvePane: () => ({ paneId: 'recipient', sessionId: 'pty-recipient', title: 'Recipient' }),
    send: async (x) => { sent.push(x); if (opts.slowSend) await later(); return { interactionId: `i${sent.length}` } },
    interaction: async (id) => receipts.get(id),
    annotate: (id, note) => s.annotate(id, note),
    claimDelivery: (id, token, by) => s.claimDelivery(id, token, by),
    claimResend: (id, dead, token) => s.claimResend(id, dead, token), // 509
    settleClaim: (id, token, interactionId) => s.settleClaim(id, token, interactionId),
    claimNotice: (id, at) => s.claimNotice(id, at),
    markDelivered: (id, at) => s.markDelivered(id, at),
    listAvailable: () => s.listAvailable(),
    leadOf: () => ({ paneId: 'lead', sessionId: 'pty-lead' }),
    tell: async (...x) => { if (opts.slowTell) await later(); told.push(x) },
    now: () => u.availableAt + UNDELIVERED_AFTER_MS + 1,
  }
  return { s, u, d, sent, told, publish, receipts }
}

describe('434a r2 · one delivery per update, one notice per update, whatever overlaps', () => {
  it('P1 (Ben): concurrent retries of one durable publish enqueue once', async () => {
    const h = await setup({ slowSend: true })
    const same = await h.publish()
    const r = await Promise.all([deliverPublished(h.u, 'pty-publisher', h.d), deliverPublished(same, 'pty-publisher', h.d)])
    expect(h.sent, 'one update must enqueue exactly once').toHaveLength(1)
    expect(r.sort()).toEqual(['already', 'sent'])
  })

  it('P1: the first send\'s receipt is pinned; a later delivery attempt can never replace it', async () => {
    const h = await setup()
    await deliverPublished(h.u, 'pty-publisher', h.d)
    const again = (await h.s.listAvailable())[0]
    expect(again.deliveryInteractionId).toBe('i1')
    expect(await deliverPublished({ ...again, deliveryInteractionId: undefined }, 'pty-publisher', h.d)).toBe('already') // a stale snapshot
    expect((await h.s.listAvailable())[0].deliveryInteractionId).toBe('i1')
    expect(await h.s.settleClaim(h.u.id, 'claim:stale', 'i9')).toMatchObject({ deliveryInteractionId: 'i1' })
  })

  it('P2 (Ben): overlapping timer sweeps notify each destination once, even with the first one still telling', async () => {
    const h = await setup({ slowTell: true })
    await deliverPublished(h.u, 'pty-publisher', h.d)
    await Promise.all([sweepUpdates(h.d), sweepUpdates(h.d)])
    expect(h.told.map(x => x[0]), 'publisher and lead each get one notice').toEqual(['pty-publisher', 'pty-lead'])
  })

  it('a failed send keeps its claim: nothing is resent, and the sweep reports the update at 20 minutes', async () => {
    const h = await setup()
    h.d.send = async () => { throw new Error('agent-exited') }
    expect(await deliverPublished(h.u, 'pty-publisher', h.d)).toBe('failed')
    expect(await deliverPublished(h.u, 'pty-publisher', h.d)).toBe('already')
    expect((await sweepUpdates(h.d)).told).toEqual([h.u.id])
    expect(h.told.map(x => x[0])).toEqual(['pty-publisher', 'pty-lead'])
  })

  it('Ben\'s receipt control still holds: unconfirmed stays available, a later transcript receipt delivers it', async () => {
    const h = await setup()
    expect(await deliverPublished(h.u, 'pty-recipient', h.d)).toBe('self')
    await deliverPublished(h.u, 'pty-publisher', h.d)
    h.receipts.set('i1', { id: 'i1', status: 'delivered', confirmation: 'unconfirmed' })
    h.d.now = () => h.u.availableAt + 1
    await sweepUpdates(h.d)
    expect(await h.s.listAvailable()).toHaveLength(1)
    h.receipts.set('i1', { id: 'i1', status: 'delivered', confirmation: 'transcript' })
    await sweepUpdates(h.d)
    expect(await h.s.listAvailable()).toHaveLength(0)
  })
})
