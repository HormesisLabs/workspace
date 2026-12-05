import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ARCHIVE_RETENTION_MS, CONTEXT_CAPACITY, ContextDeliveryStore, type ContextUpdate } from './context-delivery'

/**
 * 509 item 9 (27 Oct, the agent): every workspace.memory publishUpdate was refused FLEET-WIDE, "Context delivery capacity
 * reached": a hard cap of 5000 records that counted ACKNOWLEDGED ones (3908 of the 5000; 3336 acknowledged more than a
 * day ago; 1338 of them the question router's closed questions). BirdBite lost worker reports to it. Now acknowledged
 * records older than ARCHIVE_RETENTION_MS move to an append-only archive beside the store in bounded batches, off the
 * hot path; at the cap the oldest acknowledged go first; only a store genuinely full of open records answers "full,
 * retry" (never a plain refusal); nothing is ever deleted, and the archive is still read where a reader needs it.
 */
const dir = mkdtempSync(join(tmpdir(), 'hw509-ctx-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0
const NOW = 1_793_080_000_000
const DAY = 86_400_000

function seeded(open: number, acked: number, opts: { ackedAgo?: number; author?: string } = {}) {
  const sub = join(dir, `s${++n}`)
  const file = join(sub, 'context-updates.json')
  const updates: ContextUpdate[] = []
  for (let i = 0; i < acked; i++) {
    const at = NOW - (opts.ackedAgo ?? 3 * DAY) - i * 1000
    updates.push({ id: `ack-${i}`, recipientId: `pane:p${i % 7}`, requestKey: `k-ack-${i}`, version: '1', content: `acked ${i}`, author: opts.author ?? 'Lena T.', status: 'acknowledged', availableAt: at - 2000, deliveredAt: at - 1000, acknowledgedAt: at })
  }
  for (let i = 0; i < open; i++) updates.push({ id: `open-${i}`, recipientId: `pane:p${i % 7}`, requestKey: `k-open-${i}`, version: '1', content: `open ${i}`, author: 'Lena T.', status: i % 3 ? 'available' : 'delivered', availableAt: NOW - i * 1000, ...(i % 3 ? {} : { deliveredAt: NOW - i * 1000 + 1 }) })
  require('node:fs').mkdirSync(sub, { recursive: true })
  writeFileSync(file, JSON.stringify({ schema: 1, updates }))
  return { store: new ContextDeliveryStore(file), file, archive: join(sub, 'context-updates-archive.jsonl') }
}
const live = (file: string) => (JSON.parse(readFileSync(file, 'utf8')).updates as ContextUpdate[])
const archived = (path: string) => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ContextUpdate] } catch { return [] } }) : []
const publish = (s: ContextDeliveryStore, key: string, recipientId = 'pane:biglead') => s.request({ action: 'publishUpdate', params: { recipientId, requestKey: key, version: '1', author: 'BirdBite worker', content: `report ${key}` } }) as Promise<ContextUpdate>

describe('509 item 9 · the context inbox never refuses for its history', () => {
  it('the 27 Oct store (5000 records, 3908 acknowledged): a publish succeeds and nothing is lost', async () => {
    const s = seeded(1092, 3908)
    expect(CONTEXT_CAPACITY).toBe(5000)
    const u = await publish(s.store, 'worker-report-1')
    expect(u).toMatchObject({ status: 'available', requestKey: 'worker-report-1' })
    const l = live(s.file), a = archived(s.archive)
    expect(l.length + a.length).toBe(5001)
    expect(new Set([...l, ...a].map((x) => x.id)).size).toBe(5001)
    expect(a.every((x) => x.status === 'acknowledged')).toBe(true)
    expect(l.filter((x) => x.status !== 'acknowledged')).toHaveLength(1093) // every open record stays live
  })

  it('off the hot path: acknowledged records older than the retention move in bounded batches; young or open ones stay', async () => {
    const s = seeded(10, 1200)
    const young = seeded(10, 50, { ackedAgo: ARCHIVE_RETENTION_MS / 2 })
    const first = await s.store.archiveSettled(NOW)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(1200) // one bounded batch
    let total = first
    for (let i = 0; i < 10; i++) total += await s.store.archiveSettled(NOW)
    expect(total).toBe(1200)
    expect(live(s.file)).toHaveLength(10)
    expect(archived(s.archive)).toHaveLength(1200)
    expect(await young.store.archiveSettled(NOW)).toBe(0)
    expect(live(young.file)).toHaveLength(60)
  })

  it('a store genuinely full of OPEN records answers full-and-retry, never a plain refusal, and loses nothing', async () => {
    const s = seeded(5000, 0)
    const err = await publish(s.store, 'one-more').then(() => null, (e: unknown) => e as Error & { code?: string; retry?: boolean })
    expect(err).toMatchObject({ code: 'context-full', retry: true })
    expect(err?.message).toMatch(/retry/i)
    expect(err?.message).not.toMatch(/capacity reached; no records were deleted/)
    expect(live(s.file)).toHaveLength(5000)
  })

  it('the archive is still read: listUpdates pages it when asked; a repeated publish or an acknowledge of an archived record finds it', async () => {
    const s = seeded(2, 30)
    await s.store.archiveSettled(NOW)
    const plain = await s.store.request({ action: 'listUpdates', params: { recipientId: 'pane:p0' } }) as ContextUpdate[]
    expect(plain.every((x) => !x.id.startsWith('ack-'))).toBe(true)
    const all = await s.store.request({ action: 'listUpdates', params: { recipientId: 'pane:p0', includeArchived: true, limit: 100 } }) as ContextUpdate[]
    expect(all.filter((x) => x.id.startsWith('ack-')).length).toBeGreaterThan(0)
    const again = await s.store.request({ action: 'publishUpdate', params: { recipientId: 'pane:p0', requestKey: 'k-ack-0', version: '1', author: 'Lena T.', content: 'acked 0' } }) as ContextUpdate
    expect(again).toMatchObject({ id: 'ack-0', status: 'acknowledged' })
    expect(live(s.file).some((x) => x.requestKey === 'k-ack-0')).toBe(false)
    expect(await s.store.request({ action: 'acknowledgeUpdate', params: { recipientId: 'pane:p0', updateId: 'ack-0', version: '1' } })).toMatchObject({ id: 'ack-0', status: 'acknowledged' })
  })

  it('the question router (4): its closed questions are archived like any acknowledged record, and recovery still reads them', async () => {
    const s = seeded(0, 40, { author: 'workspace:question-router' })
    await s.store.archiveSettled(NOW)
    expect(live(s.file)).toHaveLength(0)
    expect((await s.store.listByAuthor('workspace:question-router')).map((x) => x.id).sort()).toHaveLength(40)
  })
})

// r3 (review FAIL r2, the reviewer's probe and the regression it asked for): an append that stopped mid-record leaves a
// torn tail; the next append must not glue a record onto it, and a live record goes only once its archived line reads back.
describe('509 item 9 r3 · an interrupted archive append never loses a record', () => {
  it('review: a torn archive tail cannot swallow the next archived record after restart', async () => {
    const s = seeded(0, 1)
    writeFileSync(s.archive, '{"id":"ack-0","content":"partial')
    expect(await s.store.archiveSettled(NOW)).toBe(1)
    expect(live(s.file)).toEqual([])
    const restarted = new ContextDeliveryStore(s.file)
    const recovered = await restarted.listByAuthor('Lena T.')
    expect(recovered.map(x => x.id)).toContain('ack-0')
    expect(readFileSync(s.archive, 'utf8')).toContain('{"id":"ack-0","content":"partial\n') // the torn bytes stay, on their own line
  })

  it('a failed append keeps every record live; the retry archives them; after a restart a repeated publish is the same update', async () => {
    const s = seeded(1, 3)
    writeFileSync(s.archive, '')
    require('node:fs').chmodSync(s.archive, 0o444) // the append fails (a full disk, a crash before the bytes land)
    await expect(s.store.archiveSettled(NOW)).rejects.toThrow()
    expect(live(s.file)).toHaveLength(4)
    require('node:fs').chmodSync(s.archive, 0o644)
    expect(await s.store.archiveSettled(NOW)).toBe(3)
    expect(live(s.file)).toHaveLength(1)
    const restarted = new ContextDeliveryStore(s.file)
    expect((await restarted.listByAuthor('Lena T.')).map((x) => x.id).sort()).toEqual(['ack-0', 'ack-1', 'ack-2', 'open-0'])
    const again = await restarted.request({ action: 'publishUpdate', params: { recipientId: 'pane:p1', requestKey: 'k-ack-1', version: '1', author: 'Lena T.', content: 'acked 1' } }) as ContextUpdate
    expect(again).toMatchObject({ id: 'ack-1', status: 'acknowledged' })
    expect(live(s.file).some((x) => x.requestKey === 'k-ack-1')).toBe(false)
  })

  it('Lena T.: an append that landed but whose live rewrite did not (a crash between), then retry, then restart: readable once, never duplicated', async () => {
    const s = seeded(0, 2)
    const before = live(s.file)
    // The crash: both lines reached the archive, the live store was never rewritten (it still holds both).
    writeFileSync(s.archive, before.map((u) => JSON.stringify(u)).join('\n') + '\n')
    const retry = new ContextDeliveryStore(s.file)
    expect(await retry.archiveSettled(NOW)).toBe(2)
    expect(live(s.file)).toEqual([])
    expect(archived(s.archive).map((x) => x.id).sort()).toEqual(['ack-0', 'ack-1']) // no duplicate line
    const restarted = new ContextDeliveryStore(s.file)
    expect((await restarted.listByAuthor('Lena T.')).map((x) => x.id).sort()).toEqual(['ack-0', 'ack-1'])
    // And the torn-tail case retried after a restart: the fragment stays alone, the record once.
    const t = seeded(0, 1)
    writeFileSync(t.archive, JSON.stringify(live(t.file)[0]).slice(0, 25))
    expect(await new ContextDeliveryStore(t.file).archiveSettled(NOW)).toBe(1)
    expect(await new ContextDeliveryStore(t.file).archiveSettled(NOW)).toBe(0)
    expect(archived(t.archive).filter((x) => x.id === 'ack-0')).toHaveLength(1)
  })
})
