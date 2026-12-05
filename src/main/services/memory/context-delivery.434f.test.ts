import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, type ContextUpdate } from './context-delivery'

/** 434f: `acknowledgeOwn` on the real store: a producer settles only its own, chosen, not-yet-acknowledged records; the
 *  file stays valid (the store re-reads it), nothing is deleted, and an API caller's reads no longer list them as unread. */
const dir = mkdtempSync(join(tmpdir(), 'hw-434f-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const ROUTER = 'workspace:question-router'

describe('434f: ContextDeliveryStore.acknowledgeOwn', () => {
  it('settles only the chosen records of that author; others, and other authors, are untouched; nothing is deleted', async () => {
    const file = join(dir, 'inbox.json')
    const s = new ContextDeliveryStore(file)
    const pub = (key: string, author = ROUTER, recipientId = 'pane:lead') => s.request({ action: 'publishUpdate', params: { recipientId, requestKey: key, version: '1', content: `c ${key}`, author } }) as Promise<ContextUpdate>
    const a = await pub('question:a'), aClose = await pub('question:a:answered'), open = await pub('question:b')
    const other = await pub('review-note', 'Ben J. — Reviewer')
    // One of them was already read (delivered) by its recipient.
    await s.markDelivered(a.id)
    let seen: ContextUpdate[] = []
    const n = await s.acknowledgeOwn(ROUTER, (owned) => { seen = owned; return [a.id, aClose.id, other.id] })
    expect(n).toBe(2) // the other author's id is never settled, even when named
    expect(seen.every((u) => u.author === ROUTER)).toBe(true)
    const all = await s.listByAuthor(ROUTER)
    expect(Object.fromEntries(all.map((u) => [u.requestKey, u.status]))).toEqual({ 'question:a': 'acknowledged', 'question:a:answered': 'acknowledged', 'question:b': 'available' })
    for (const u of all.filter((x) => x.status === 'acknowledged')) expect(u.acknowledgedAt! >= u.deliveredAt! && u.deliveredAt! >= u.availableAt).toBe(true)
    expect((await s.listByAuthor('Ben J. — Reviewer'))[0].status).not.toBe('acknowledged')
    expect(JSON.parse(readFileSync(file, 'utf8')).updates).toHaveLength(4)
    // The file is still valid (a fresh store reads it) and the recipient's unread read no longer has them.
    const fresh = new ContextDeliveryStore(file)
    const unread = await fresh.request({ action: 'readUpdates', params: { recipientId: 'pane:lead' } }) as ContextUpdate[]
    expect(unread.map((u) => u.requestKey).sort()).toEqual(['question:b', 'review-note'])
    // Already settled: a second call changes nothing and writes nothing.
    expect(await s.acknowledgeOwn(ROUTER, () => [a.id, aClose.id])).toBe(0)
    // r2 (the agent, P2): the selector sees the whole ledger, acknowledged records included, so a close the owner already
    // acknowledged still tells the router its question is closed.
    let ledger: ContextUpdate[] = []
    await s.acknowledgeOwn(ROUTER, (owned) => { ledger = owned; return [] })
    expect(ledger.map((u) => [u.requestKey, u.status])).toEqual([['question:a', 'acknowledged'], ['question:a:answered', 'acknowledged'], ['question:b', 'delivered']]) // question:b: read above, never acknowledged
    void open
  })
})
