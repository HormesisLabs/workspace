import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextDeliveryStore, type ContextUpdate } from './context-delivery'

let dir: string, file: string, store: ContextDeliveryStore
const payload = () => ({ recipientId: 'pane:stable-id', requestKey: 'capabilities-v2', version: '2', content: ' New capabilities\nwith exact whitespace. ', author: 'coordinator' })
const recipient = { recipientId: 'pane:stable-id' }
const publish = (overrides = {}) => store.request({ action: 'publishUpdate', params: { ...payload(), ...overrides } }) as Promise<ContextUpdate>
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'context-delivery-'))
  file = join(dir, 'inbox.json')
  store = new ContextDeliveryStore(file)
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('persists available, delivered and acknowledged independently across reopen', async () => {
  const available = await publish()
  const originalFile = await readFile(file, 'utf8')
  expect(available.status).toBe('available')
  expect(available.deliveredAt).toBeUndefined()
  store = new ContextDeliveryStore(file)
  expect(await store.request({ action: 'listUpdates', params: recipient })).toEqual([available])
  expect(await readFile(file, 'utf8')).toBe(originalFile)
  const [delivered] = await store.request({ action: 'readUpdates', params: recipient }) as ContextUpdate[]
  expect(delivered).toEqual({ ...available, status: 'delivered', deliveredAt: expect.any(Number) })
  store = new ContextDeliveryStore(file)
  expect(await store.request({ action: 'readUpdates', params: recipient })).toEqual([delivered])
  const params = { ...recipient, updateId: available.id, version: available.version }
  const acknowledged = await store.request({ action: 'acknowledgeUpdate', params })
  expect(acknowledged).toEqual({ ...delivered, status: 'acknowledged', acknowledgedAt: expect.any(Number) })
  store = new ContextDeliveryStore(file)
  expect(await store.request({ action: 'acknowledgeUpdate', params })).toEqual(acknowledged)
  expect(await store.request({ action: 'readUpdates', params: recipient })).toEqual([])
  expect(await store.request({ action: 'listUpdates', params: recipient })).toEqual([acknowledged])
  expect(await publish()).toEqual(acknowledged)
})

it('deduplicates concurrent retries and rejects conflicting payloads without changing evidence', async () => {
  const [first, retry] = await Promise.all([publish(), publish()])
  expect(retry).toEqual(first)
  const originalFile = await readFile(file, 'utf8')
  for (const change of [{ content: 'changed' }, { version: '3' }, { author: 'another author' }]) {
    await expect(publish(change)).rejects.toThrow('different update payload')
  }
  expect(await readFile(file, 'utf8')).toBe(originalFile)
  expect(await publish({ requestKey: 'next-version', version: '3' })).toMatchObject({ version: '3', status: 'available' })
  expect(await publish({ recipientId: 'other-pane' })).toMatchObject({ recipientId: 'other-pane' })
})

it('rejects unread, wrong recipient and wrong version acknowledgements', async () => {
  const update = await publish()
  const params = { ...recipient, updateId: update.id, version: update.version }
  await expect(store.request({ action: 'acknowledgeUpdate', params })).rejects.toThrow('unread')
  expect(await store.request({ action: 'readUpdates', params: { recipientId: 'other' } })).toEqual([])
  await expect(store.request({ action: 'acknowledgeUpdate', params: { ...params, recipientId: 'other' } })).rejects.toThrow('Unknown update')
  await store.request({ action: 'readUpdates', params: recipient })
  await expect(store.request({ action: 'acknowledgeUpdate', params: { ...params, version: 'wrong' } })).rejects.toThrow('version does not match')
  expect(await store.request({ action: 'listUpdates', params: recipient })).toEqual([expect.objectContaining({ status: 'delivered', content: payload().content })])
})

it('preserves exact published content against request and response mutations', async () => {
  const params = payload()
  const pending = store.request({ action: 'publishUpdate', params })
  params.content = 'mutated while waiting'
  const update = await pending as ContextUpdate
  expect(update.content).toBe(payload().content)
  update.content = 'mutated result'
  const [read] = await store.request({ action: 'readUpdates', params: recipient }) as ContextUpdate[]
  expect(read.content).toBe(payload().content)
  read.content = 'mutated read result'
  store = new ContextDeliveryStore(file)
  expect(await store.request({ action: 'listUpdates', params: recipient })).toEqual([expect.objectContaining({ content: payload().content })])
})

it('validates bounded payloads and leaves corrupt storage untouched', async () => {
  await expect(publish({ content: 'x'.repeat(24001) })).rejects.toThrow('24000')
  await expect(publish({ recipientId: ' ' })).rejects.toThrow('recipientId')
  await writeFile(file, '{broken')
  await expect(publish()).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('{broken')
})

it('rejects malformed identities, duplicate keys and impossible receipt histories without rewriting', async () => {
  const update = await publish()
  const invalidUpdates = [
    ...['id', 'recipientId', 'requestKey', 'version', 'author'].map(field => [{ ...update, [field]: 42 }]),
    [{ ...update, recipientId: ' ' }],
    [update, { ...update, requestKey: 'different' }],
    [update, { ...update, id: 'different' }],
    [{ ...update, availableAt: -1 }],
    [{ ...update, availableAt: 1.5 }],
    [{ ...update, deliveredAt: update.availableAt }],
    [{ ...update, status: 'delivered', deliveredAt: update.availableAt - 1 }],
    [{ ...update, status: 'delivered', deliveredAt: update.availableAt, acknowledgedAt: update.availableAt }],
    [{ ...update, status: 'acknowledged', deliveredAt: update.availableAt + 1, acknowledgedAt: update.availableAt }],
  ]
  for (const updates of invalidUpdates) {
    const bytes = JSON.stringify({ schema: 1, updates })
    await writeFile(file, bytes)
    store = new ContextDeliveryStore(file)
    await expect(store.request({ action: 'readUpdates', params: recipient })).rejects.toThrow('Invalid context delivery store')
    expect(await readFile(file, 'utf8')).toBe(bytes)
  }
})
