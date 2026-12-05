import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { FounderBroadcasts, type BroadcastTarget } from './founder-broadcast'
import { DraftInbox, type InboxDeliveryResult } from './draft-inbox'

const dbs: Database.Database[] = []
afterEach(() => { for (const db of dbs.splice(0)) db.close() })
function setup() {
  const db = new Database(':memory:'); dbs.push(db)
  let leads: BroadcastTarget[] = [{ paneId: 'p1', sessionId: 's1', name: 'Lead one', project: 'One' }, { paneId: 'p2', sessionId: 's2', name: 'Lead two', project: 'Two' }]
  const finish = new Map<string, (r: InboxDeliveryResult) => void>()
  const queue = vi.fn((sessionId: string) => ({ itemId: `item-${sessionId}`,
    decided: Promise.resolve({ parked: true, waiting: 1, reason: 'Waiting for a hook.' }),
    delivery: new Promise<InboxDeliveryResult>(resolve => finish.set(sessionId, resolve)),
  }))
  const retry = vi.fn()
  const ports = { leads: () => leads, queue, retry, reason: () => undefined }
  const service = new FounderBroadcasts(db, ports)
  return { service, queue, retry, finish, db, ports, setLeads: (value: BroadcastTarget[]) => { leads = value } }
}
const input = { id: 'request-531', text: 'Review the plan', paneIds: ['p1', 'p2', 'p1'] }
describe('531 recipient receipts', () => {
  it('accepts the real DraftInbox hook receipt, which does not press Enter', async () => {
    const t = setup()
    const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), hookRoute: () => 'boundary',
      deliver: async () => { throw new Error('must never type') } })
    const service = new FounderBroadcasts(t.db, { ...t.ports, queue: (id, text) => inbox.submit(id, text, { founder: true, hookOnly: true }) })
    service.send({ ...input, paneIds: ['p1'] })
    await Promise.resolve()
    inbox.takeForHook('s1', 'PostToolUse', 'h1')
    inbox.settleHook('s1', 'h1', true)
    await vi.waitFor(() => expect(service.snapshot().messages[0].receipts[0].status).toBe('delivered'))
    inbox.dispose()
  })
  it('accepts a confirmed Codex submit but not an unconfirmed paste', async () => {
    const t = setup(); t.service.send(input)
    t.finish.get('s1')!({ typed: true, submitted: true, method: 'raw' })
    t.finish.get('s2')!({ typed: true, submitted: false, method: 'raw' })
    await Promise.resolve(); await Promise.resolve()
    expect(t.service.snapshot().messages[0].receipts.map(r => r.status)).toEqual(['delivered', 'uncertain'])
  })
  it('records exactly the chosen leads and waits for a receipt, independently per recipient', async () => {
    const t = setup()
    expect(t.service.send(input).messages[0].receipts.map(r => r.status)).toEqual(['parked', 'parked'])
    expect(t.queue).toHaveBeenCalledTimes(2)
    t.finish.get('s1')!({ typed: false, submitted: true, method: 'hook' })
    await Promise.resolve(); await Promise.resolve()
    expect(t.service.snapshot().messages[0].receipts.map(r => r.status)).toEqual(['delivered', 'parked'])
    t.service.retry(input.id, 'p1')
    expect(t.retry).not.toHaveBeenCalled()
  })
  it('repeated sends and retry clicks never create a second queued item', async () => {
    const t = setup(); t.service.send(input); t.service.send(input)
    t.service.retry(input.id, 'p2'); t.service.retry(input.id, 'p2')
    expect(t.queue).toHaveBeenCalledTimes(2)
    expect(t.retry).toHaveBeenCalledWith('s2')
    expect(() => t.service.send({ ...input, text: 'Changed' })).toThrow('different content')
  })
  it('refuses a stale selection before sending anything', () => {
    const t = setup()
    expect(() => t.service.send({ ...input, paneIds: ['missing', 'p1'] })).toThrow('lead list changed')
    expect(t.queue).not.toHaveBeenCalled()
  })
  it('reports one failed lead while delivering to the others', () => {
    const t = setup(); t.queue.mockImplementationOnce(() => { throw new Error('Lead is unavailable') })
    expect(t.service.send(input).messages[0].receipts.map(r => r.status)).toEqual(['failed', 'parked'])
  })
  it('never redirects a retry to a replacement session or another lead', () => {
    const t = setup(); t.service.send(input)
    t.setLeads([{ paneId: 'p1', sessionId: 'replacement', name: 'Lead one', project: 'One' }])
    expect(() => t.service.retry(input.id, 'p1')).toThrow('session changed')
    expect(t.retry).not.toHaveBeenCalled()
  })
  it('keeps receipts across restart without replaying an uncertain message', () => {
    const t = setup(); t.service.send(input)
    const restarted = new FounderBroadcasts(t.db, t.ports)
    expect(restarted.snapshot().messages[0].receipts.every(r => r.status === 'uncertain')).toBe(true)
    restarted.send(input); restarted.retry(input.id, 'p1')
    expect(t.queue).toHaveBeenCalledTimes(2)
    expect(t.retry).not.toHaveBeenCalled()
  })
})
