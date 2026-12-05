import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const config = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => config.root } }))
afterEach(async () => { if (config.root) await rm(config.root, { recursive: true, force: true }); vi.resetModules() })
it('routes agent update requests separately from memory roles and persists delivery acknowledgement', async () => {
  config.root = await mkdtemp(join(tmpdir(), 'context-routing-'))
  const { memoryRequest } = await import('./index')
  const update = await memoryRequest({ action: 'publishUpdate', params: { recipientId: 'role:queue-lead', requestKey: 'workspace-v2', version: '2', author: 'coordinator', content: 'Use the new independent verification step.' } })
  expect(update.status).toBe('available')
  expect((await memoryRequest({ action: 'list' })).roles).toEqual([])
  expect((await memoryRequest({ action: 'readUpdates', params: { recipientId: 'role:queue-lead' } }))[0].status).toBe('delivered')
  await memoryRequest({ action: 'acknowledgeUpdate', params: { recipientId: 'role:queue-lead', updateId: update.id, version: '2' } })
  vi.resetModules()
  const reopened = await import('./index')
  expect(await reopened.memoryRequest({ action: 'readUpdates', params: { recipientId: 'role:queue-lead' } })).toEqual([])
})
