import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, type ContextUpdate } from './context-delivery'
import { deliverPublished, sweepUpdates, UNDELIVERED_AFTER_MS, updateMessage, type DeliveryInteraction, type UpdateDeliveryDeps } from './update-delivery'

/**
 * 434 (founder, through the BirdBite BigLead, 15 Oct): Quill X. published two `workspace.memory` updates (e9cf7d67,
 * b50af507) to the Codex reviewer the agent; both sat `available` for 14 h and nobody was told. The context inbox was
 * pull-only, and Workspace's own instructions told every lead to send context changes to established agents that way.
 * Now an update an agent publishes to a pane is delivered there like a message, marked delivered only on a receipt the
 * model saw, and told to its publisher and the recipient's lead when it has not landed after 20 minutes.
 */
const dir = mkdtempSync(join(tmpdir(), 'hw-434a-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0
const freshStore = () => new ContextDeliveryStore(join(dir, `updates-${++n}.json`))

const QUILL = 'sess-quill', lena = { paneId: 'pane-lena', sessionId: 'sess-lena', title: 'Lena X.' }, LEAD = { paneId: 'pane-big', sessionId: 'sess-big' }
const publish = (s: ContextDeliveryStore, extra: Record<string, string> = {}) => s.request({ action: 'publishUpdate', params: {
  recipientId: 'pane:pane-lena', requestKey: 'T-76YCV9:vendor-fix', version: '1', author: 'Quill X.', content: 'The vendor fix is in r2: re-review items 3 and 5.', ...extra } }) as Promise<ContextUpdate>

function harness(s: ContextDeliveryStore, opts: { interactions?: Map<string, DeliveryInteraction>; now?: () => number; lead?: boolean } = {}) {
  const interactions = opts.interactions ?? new Map<string, DeliveryInteraction>()
  const sent: Array<{ paneId: string; prompt: string }> = []
  const told: Array<[string, string]> = []
  let next = 0
  const deps: UpdateDeliveryDeps = {
    resolvePane: (id) => (id === 'pane:pane-lena' || id === 'pane-lena' || id === 'sess-lena' ? lena : null),
    send: async (input) => { sent.push(input); const id = `int-${++next}`; interactions.set(id, { id, status: 'pending' }); return { interactionId: id } },
    interaction: async (id) => interactions.get(id),
    annotate: (id, note) => s.annotate(id, note),
    claimDelivery: (id, token, by) => s.claimDelivery(id, token, by),
    claimResend: (id, dead, token) => s.claimResend(id, dead, token), // 509
    settleClaim: (id, token, interactionId) => s.settleClaim(id, token, interactionId),
    claimNotice: (id, at) => s.claimNotice(id, at),
    markDelivered: (id, at) => s.markDelivered(id, at),
    listAvailable: () => s.listAvailable(),
    leadOf: (paneId) => (paneId === lena.paneId && opts.lead !== false ? LEAD : undefined),
    tell: async (session, text) => { told.push([session, text]) },
    now: opts.now ?? (() => Date.now()),
  }
  return { deps, sent, told, interactions }
}

describe('434 A · the store keeps the delivery bookkeeping (main-only)', () => {
  it('annotate and markDelivered change one record; readUpdates and acknowledge work as before', async () => {
    const s = freshStore()
    const u = await publish(s)
    await s.annotate(u.id, { publishedBy: QUILL, deliveryInteractionId: 'int-1' })
    expect((await s.listAvailable()).map(x => [x.id, x.publishedBy, x.deliveryInteractionId])).toEqual([[u.id, QUILL, 'int-1']])
    const d = await s.markDelivered(u.id, u.availableAt + 5)
    expect(d).toMatchObject({ status: 'delivered', deliveredAt: u.availableAt + 5 })
    expect(await s.listAvailable()).toEqual([])
    expect((await s.markDelivered(u.id))?.deliveredAt).toBe(u.availableAt + 5) // already delivered: unchanged
    const read = await s.request({ action: 'readUpdates', params: { recipientId: 'pane:pane-lena' } }) as ContextUpdate[]
    expect(read.map(x => x.id)).toEqual([u.id])
    const ack = await s.request({ action: 'acknowledgeUpdate', params: { recipientId: 'pane:pane-lena', updateId: u.id, version: '1' } }) as ContextUpdate
    expect(ack.status).toBe('acknowledged')
  })

  it('an unknown id changes nothing; a malformed bookkeeping field makes the file invalid (fail closed)', async () => {
    const s = freshStore()
    const u = await publish(s)
    expect(await s.annotate('nope', { publishedBy: QUILL })).toBeUndefined()
    const file = join(dir, `updates-${n}.json`)
    const data = JSON.parse(readFileSync(file, 'utf8'))
    data.updates[0].undeliveredToldAt = 'yesterday'
    writeFileSync(file, JSON.stringify(data))
    await expect(new ContextDeliveryStore(file).listAvailable()).rejects.toThrow('Invalid context delivery store')
    expect(u.status).toBe('available')
  })

  it('publishUpdate itself still writes no bookkeeping: an update is only "available" until Workspace delivers it', async () => {
    const u = await publish(freshStore())
    expect(u).toMatchObject({ status: 'available' })
    expect(u.publishedBy).toBeUndefined(); expect(u.deliveryInteractionId).toBeUndefined()
  })
})

describe('434 A1 · a published update to a pane is delivered there like a message', () => {
  it('sends the update itself, as the publisher, and records who published it and the interaction', async () => {
    const s = freshStore()
    const h = harness(s)
    const u = await publish(s)
    expect(await deliverPublished(u, QUILL, h.deps)).toBe('sent')
    expect(h.sent).toEqual([{ paneId: 'pane-lena', prompt: updateMessage(u) }])
    expect(h.sent[0].prompt).toContain('The vendor fix is in r2: re-review items 3 and 5.')
    expect(h.sent[0].prompt).toContain(`updateId: "${u.id}"`)
    expect((await s.listAvailable())[0]).toMatchObject({ publishedBy: QUILL, deliveryInteractionId: 'int-1', status: 'available' })
  })

  it('wakes once: the same requestKey published again is not sent twice', async () => {
    const s = freshStore()
    const h = harness(s)
    await deliverPublished(await publish(s), QUILL, h.deps)
    const again = await publish(s) // idempotent publish returns the stored record, now annotated
    expect(await deliverPublished(again, QUILL, h.deps)).toBe('already')
    expect(h.sent).toHaveLength(1)
  })

  it('a recipientId that names no live pane is left in the inbox as before (no send)', async () => {
    const s = freshStore()
    const h = harness(s)
    const u = await publish(s, { recipientId: 'role:reviewer' })
    expect(await deliverPublished(u, QUILL, h.deps)).toBe('not-a-pane')
    expect(h.sent).toEqual([])
  })

  it('an update to its own publisher is not sent to itself', async () => {
    const s = freshStore()
    const h = harness(s)
    expect(await deliverPublished(await publish(s), lena.sessionId, h.deps)).toBe('self')
    expect(h.sent).toEqual([])
  })

  it('a failed send is logged, not thrown, and the update stays available for the sweep to report', async () => {
    const s = freshStore()
    const h = harness(s)
    h.deps.send = async () => { throw new Error('agent-exited') }
    const u = await publish(s)
    expect(await deliverPublished(u, QUILL, h.deps)).toBe('failed')
    expect((await s.listAvailable())[0]).toMatchObject({ id: u.id, publishedBy: QUILL, status: 'available' })
  })
})

describe('434 A2 · the sweep: delivered on a receipt the model saw; told once when it has not landed', () => {
  it('a Claude hook receipt or a transcript receipt marks the update delivered', async () => {
    for (const confirmation of ['hook', 'transcript']) {
      const s = freshStore()
      const h = harness(s)
      const u = await publish(s)
      await deliverPublished(u, QUILL, h.deps)
      h.interactions.set('int-1', { id: 'int-1', status: 'delivered', confirmation })
      expect((await sweepUpdates(h.deps)).delivered).toEqual([u.id])
      expect(await s.listAvailable()).toEqual([])
    }
  })

  it('PM ruling: a Codex delivery with no transcript receipt ("unconfirmed") does NOT count as delivered', async () => {
    const s = freshStore()
    const h = harness(s)
    await deliverPublished(await publish(s), QUILL, h.deps)
    h.interactions.set('int-1', { id: 'int-1', status: 'delivered', confirmation: 'unconfirmed' })
    expect((await sweepUpdates(h.deps)).delivered).toEqual([])
    expect(await s.listAvailable()).toHaveLength(1)
  })

  it('the 14 h case: still undelivered after 20 minutes, the publisher and the recipient\'s lead are told, once', async () => {
    const s = freshStore()
    let now = Date.now()
    const h = harness(s, { now: () => now })
    const u = await publish(s)
    await deliverPublished(u, QUILL, h.deps) // parked: the Codex pane never took it
    now = u.availableAt + UNDELIVERED_AFTER_MS - 1000
    expect((await sweepUpdates(h.deps)).told).toEqual([]) // not yet
    now = u.availableAt + UNDELIVERED_AFTER_MS + 1000
    expect((await sweepUpdates(h.deps)).told).toEqual([u.id])
    expect(h.told.map(([session]) => session)).toEqual([QUILL, LEAD.sessionId])
    expect(h.told[0][1]).toMatch(/Your context update "T-76YCV9:vendor-fix" \(from Quill X\.\) to Lena X\. has not reached it after 20 min/)
    expect(h.told[1][1]).toMatch(/an agent you lead, has not reached it/)
    now += 60 * 60_000
    expect((await sweepUpdates(h.deps)).told).toEqual([]) // once
    expect(h.told).toHaveLength(2)
  })

  it('the lead is not told twice when it is the publisher itself, nor when the recipient has no lead', async () => {
    const s = freshStore()
    let now = Date.now()
    const h = harness(s, { now: () => now })
    const u = await publish(s)
    await deliverPublished(u, LEAD.sessionId, h.deps)
    now = u.availableAt + UNDELIVERED_AFTER_MS + 1
    await sweepUpdates(h.deps)
    expect(h.told.map(([session]) => session)).toEqual([LEAD.sessionId])
    const s2 = freshStore()
    const h2 = harness(s2, { now: () => now, lead: false })
    const u2 = await publish(s2)
    await deliverPublished(u2, QUILL, h2.deps)
    now = u2.availableAt + UNDELIVERED_AFTER_MS + 1
    await sweepUpdates(h2.deps)
    expect(h2.told.map(([session]) => session)).toEqual([QUILL])
  })

  it('updates Workspace was never asked to deliver (its own producers, no publisher) are never reported', async () => {
    const s = freshStore()
    let now = Date.now()
    const h = harness(s, { now: () => now })
    const u = await publish(s, { author: 'workspace:questions', requestKey: 'q:1' })
    now = u.availableAt + 10 * UNDELIVERED_AFTER_MS
    expect(await sweepUpdates(h.deps)).toEqual({ delivered: [], told: [], resent: [] })
    expect(h.told).toEqual([])
  })
})
