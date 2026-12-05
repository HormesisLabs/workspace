import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, PAGE_CHARS, PAGE_LIMIT, type ContextUpdate } from './context-delivery'
import { settleDelivery, type DeliveryInteraction, type UpdateDeliveryDeps } from './update-delivery'

/** Delivery can be acknowledged as soon as it lands. Reading a page marks only that page delivered. */
const dir = mkdtempSync(join(tmpdir(), 'hw-434a2-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let n = 0
const store = () => new ContextDeliveryStore(join(dir, `inbox-${++n}.json`))
const R = 'b61eb000-f24d-4a39-a6f0-26bf0460ee77' // her real recipientId: a PTY session id
const publish = (s: ContextDeliveryStore, key: string, content = `facts ${key}`, recipientId = R) =>
  s.request({ action: 'publishUpdate', params: { recipientId, requestKey: key, version: '1', content, author: 'Ben J. — Reviewer' } }) as Promise<ContextUpdate>

describe('434a2 (1): an update Workspace delivered can be acknowledged at once', () => {
  async function delivered(confirmation: string | undefined, status = 'delivered') {
    const s = store()
    const u = await publish(s, 'review-verdict')
    expect(await s.claimDelivery(u.id, 'claim:1', 'pty-ben')).toBe(true)
    await s.settleClaim(u.id, 'claim:1', 'i-1')
    const receipts = new Map<string, DeliveryInteraction>([['i-1', { id: 'i-1', status, confirmation }]])
    const deps: Pick<UpdateDeliveryDeps, 'listAvailable' | 'interaction' | 'markDelivered' | 'now'> = {
      listAvailable: () => s.listAvailable(), interaction: async id => receipts.get(id), markDelivered: (id, at) => s.markDelivered(id, at), now: () => Date.now(),
    }
    const ack = () => s.request({ action: 'acknowledgeUpdate', params: { recipientId: R, updateId: u.id, version: '1' } }) as Promise<ContextUpdate>
    return { s, u, deps, ack }
  }
  it('her case: a hook receipt, then acknowledgeUpdate straight away, without the sweep and without a read', async () => {
    const { u, deps, ack } = await delivered('hook')
    await expect(ack()).rejects.toThrow('Cannot acknowledge an unread update') // the base's answer before the settle
    expect(await settleDelivery(u.id, deps)).toBe(true)
    expect(await ack()).toMatchObject({ id: u.id, status: 'acknowledged' })
  })
  it('a transcript receipt too; an unconfirmed one, a failed one or a bare claim leaves the store\'s refusal', async () => {
    const t = await delivered('transcript')
    expect(await settleDelivery(t.u.id, t.deps)).toBe(true)
    expect((await t.ack()).status).toBe('acknowledged')
    for (const [confirmation, status] of [['unconfirmed', 'delivered'], [undefined, 'pending'], ['hook', 'failed']] as const) {
      const x = await delivered(confirmation, status)
      expect(await settleDelivery(x.u.id, x.deps)).toBe(false)
      await expect(x.ack()).rejects.toThrow('Cannot acknowledge an unread update')
    }
    const c = await delivered('hook')
    await c.s.annotate(c.u.id, { deliveryInteractionId: 'claim:2' })
    expect(await settleDelivery(c.u.id, c.deps)).toBe(false)
  })
  it('an unknown or already-delivered update settles nothing and the acknowledge answers as before', async () => {
    const { s, u, deps, ack } = await delivered('hook')
    expect(await settleDelivery('no-such-update', deps)).toBe(false)
    await s.markDelivered(u.id, Date.now())
    expect(await settleDelivery(u.id, deps)).toBe(false)
    expect((await ack()).status).toBe('acknowledged')
  })
})

describe('434a2 (2): readUpdates and listUpdates return one page, newest first', () => {
  afterEach(() => { vi.restoreAllMocks() })
  /** `clock`: each publish its own millisecond, all in ONE millisecond, or groups of `group` per millisecond (r2, the agent:
   *  the router writes several records per close in one millisecond; the r1 fixture waited 1 ms per publish and hid that). */
  async function backlog(count: number, size = 600, clock: 'distinct' | 'same' | number = 'distinct') {
    const s = store()
    const ids: string[] = []
    let t = 1_792_000_000_000
    const now = vi.spyOn(Date, 'now')
    for (let i = 0; i < count; i++) {
      now.mockReturnValue(clock === 'same' ? t : clock === 'distinct' ? t + i : t + Math.floor(i / clock))
      ids.push((await publish(s, `k${String(i).padStart(3, '0')}`, `${i} `.padEnd(size, 'x'))).id)
    }
    now.mockRestore()
    return { s, ids }
  }
  const req = (s: ContextDeliveryStore, action: 'readUpdates' | 'listUpdates', params: Record<string, unknown> = {}) => s.request({ action, params: { recipientId: R, ...params } }) as Promise<ContextUpdate[]>
  const read = (s: ContextDeliveryStore, params: Record<string, unknown> = {}) => req(s, 'readUpdates', params)
  /** Every page, following the documented cursor (beforeId = the last id returned), until an empty page. */
  async function walk(s: ContextDeliveryStore, action: 'readUpdates' | 'listUpdates', params: Record<string, unknown> = {}) {
    const pages: ContextUpdate[][] = []
    let beforeId: string | undefined
    for (let guard = 0; guard < 200; guard++) {
      const page = await req(s, action, { ...params, ...(beforeId ? { beforeId } : {}) })
      if (!page.length) break
      pages.push(page)
      beforeId = page.at(-1)!.id
    }
    return pages
  }
  const complete = (pages: ContextUpdate[][], ids: string[]) => {
    const seen = pages.flat()
    expect(seen.map(u => u.id).sort(), 'a record was skipped or repeated').toEqual([...ids].sort())
    for (let i = 1; i < seen.length; i++) expect(seen[i].availableAt).toBeLessThanOrEqual(seen[i - 1].availableAt)
  }

  it('her backlog (97 unread, ~600 characters each): one read returns the 20 newest and marks only those delivered', async () => {
    const { s, ids } = await backlog(97)
    const page = await read(s)
    expect(page).toHaveLength(PAGE_LIMIT)
    expect(page.map(u => u.id)).toEqual(ids.slice(-PAGE_LIMIT).reverse())
    expect(page.reduce((c, u) => c + u.content.length, 0)).toBeLessThanOrEqual(PAGE_CHARS)
    // The rest stay unread (the store's own list, not a paged request).
    expect((await s.listAvailable()).map(u => u.id).sort()).toEqual(ids.slice(0, 97 - PAGE_LIMIT).sort())
  })
  it('beforeId walks back page by page to the oldest, in order, nothing skipped or repeated; limit sets the page size', async () => {
    const { s, ids } = await backlog(45, 100)
    const pages = await walk(s, 'readUpdates', { limit: 15 })
    expect(pages.map(p => p.length)).toEqual([15, 15, 15])
    expect(pages.flat().map(u => u.id)).toEqual([...ids].reverse())
  })
  it('r2: a page boundary inside a same-millisecond group loses nothing (row limit), for both reads', async () => {
    for (const action of ['readUpdates', 'listUpdates'] as const) {
      const same = await backlog(7, 50, 'same')
      complete(await walk(same.s, action, { limit: 2 }), same.ids)
      const groups = await backlog(23, 50, 4) // groups of 4 per millisecond, pages of 3: every boundary splits a group
      complete(await walk(groups.s, action, { limit: 3 }), groups.ids)
    }
  })
  it('r2: ... and when the character budget splits the group', async () => {
    const { s, ids } = await backlog(5, 12_000, 'same')
    const pages = await walk(s, 'readUpdates')
    expect(pages.map(p => p.length)).toEqual([1, 1, 1, 1, 1])
    complete(pages, ids)
  })
  it('r2: the cursor still works when the record it names was acknowledged in between', async () => {
    const { s, ids } = await backlog(6, 50, 'same')
    const first = await read(s, { limit: 2 })
    for (const u of first) await s.request({ action: 'acknowledgeUpdate', params: { recipientId: R, updateId: u.id, version: '1' } })
    const rest = await walk(s, 'readUpdates', { limit: 2, beforeId: first.at(-1)!.id })
    complete([first, ...rest], ids)
  })
  it('a character budget: large updates make a shorter page, but never an empty one', async () => {
    const { s } = await backlog(30, 1400)
    const page = await read(s)
    expect(page.length).toBe(Math.floor(PAGE_CHARS / 1400))
    const big = store()
    await publish(big, 'huge', 'y'.repeat(23_000))
    expect(await read(big)).toHaveLength(1)
  })
  it('listUpdates is paged the same way and changes nothing; bad page parameters are refused', async () => {
    const { s, ids } = await backlog(25, 50)
    const list = await s.request({ action: 'listUpdates', params: { recipientId: R } }) as ContextUpdate[]
    expect(list.map(u => u.id)).toEqual(ids.slice(-PAGE_LIMIT).reverse())
    expect(list.every(u => u.status === 'available')).toBe(true)
    for (const limit of [0, 101, 2.5, '10']) await expect(read(s, { limit })).rejects.toThrow('limit must be a whole number from 1 to 100')
    // r2: a time is not a cursor (it cannot tell same-millisecond records apart); an unknown or foreign id is refused.
    await expect(read(s, { before: list.at(-1)!.availableAt })).rejects.toThrow('before is not a cursor: pass beforeId')
    await expect(read(s, { beforeId: 'no-such-update' })).rejects.toThrow('beforeId must be the id of an update of this recipient')
    const other = await publish(s, 'elsewhere', 'x', 'pane:someone-else')
    await expect(read(s, { beforeId: other.id })).rejects.toThrow('beforeId must be the id of an update of this recipient')
  })
  it('the store file keeps every update: paging deletes nothing', async () => {
    const { s } = await backlog(40, 20)
    await read(s)
    const file = (s as unknown as { file: string }).file
    expect(JSON.parse(readFileSync(file, 'utf8')).updates).toHaveLength(40)
  })
})

describe('434a2 · wiring', () => {
  it('the API route settles the update before the store answers an acknowledge, and the docs describe the page', () => {
    const api = readFileSync(join(__dirname, '../api-server.ts'), 'utf8')
    const route = api.slice(api.indexOf("app.post('/api/memory'"), api.indexOf("app.get('/api/graph/templates'"))
    expect(route).toMatch(/await settleBeforeAcknowledge\(req\.body\)[\s\S]*memoryRequest\(req\.body\)/)
    const root = join(__dirname, '../../../..')
    expect(readFileSync(join(root, 'mcp-server/server.ts'), 'utf8')).toContain('(paged newest first: limit?, beforeId? = last id returned)')
    expect(readFileSync(join(root, 'resources/skill/SKILL.md'), 'utf8')).toContain('delivered to your pane can be acknowledged at once, without a read.')
  })
})
