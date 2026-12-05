import { mkdtemp } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import type { InboxDeliveryResult } from './draft-inbox'

const h = vi.hoisted(() => ({ store: undefined as import('./agent-interactions').InteractionStore | undefined, parked: false,
  delivery: Promise.resolve({ typed: true, submitted: true, method: 'raw' } as InboxDeliveryResult),
  onUndeliverable: undefined as ((reason: string) => Promise<void>) | undefined,
  noticeSessions: [] as string[],
}))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('./agent-interactions', async original => ({ ...await original<object>(), interactions: () => h.store! }))
vi.mock('./agent-roles', () => ({ roles: () => ({ list: () => [] }) }))
vi.mock('./delegation-close-host', () => ({ delegationCloses: () => undefined }))
vi.mock('./brief-not-received', () => ({ raiseBriefNotReceived: vi.fn() }))
vi.mock('./delivery-plumbing', () => ({ tellSender: vi.fn(async () => 'nobody') }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => null, watchAgentTranscript: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (pane: string) => pane === 'lead-pane' ? { leaf: { sessionId: 'restored-lead' } } : undefined,
  listActiveAgentPanes: () => [{ sessionId: 'lead', paneId: 'lead-pane', title: 'Lead' }, { sessionId: 'worker', paneId: 'worker-pane', title: 'Worker' }],
} }))
vi.mock('./pty-manager', () => ({ sanitizePasteBody: (s: string) => s, ptyManager: {
  getAssignedClaudeSessionId: () => null, getSession: () => ({}),
  queueInput: (session: string, _text: string, meta: { onUndeliverable?: (reason: string) => Promise<void> }) => {
    if (session === 'restored-lead') { h.noticeSessions.push(session); return { delivery: Promise.resolve({ typed: false, submitted: false, method: 'hook' }) } }
    h.onUndeliverable = meta.onUndeliverable
    return { itemId: 'inbox', decided: Promise.resolve({ parked: h.parked, waiting: h.parked ? 1 : 0, reason: 'draft' }), delivery: h.delivery }
  },
} }))
import { InteractionStore } from './agent-interactions'
import { deliverQueueInput } from './queue-input-deliver'
import { startInteractionRecovery, stopInteractionRecovery } from './interaction-startup'

let path: string
beforeEach(async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-lifecycle-')))
  path = join(dir, 'history.json'); h.store = new InteractionStore(path)
  h.parked = false; h.onUndeliverable = undefined; h.noticeSessions = []
  h.delivery = Promise.resolve({ typed: true, submitted: true, method: 'raw' })
})
afterEach(() => stopInteractionRecovery())
const send = () => deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 'worker', prompt: 'keep full original', kind: 'message' })

it.each(['pane closed', 'pane archived', 'agent killed', 'the app quit before this message could be delivered'])('persists a parked %s failure and retries its notice after restoring the sender', async reason => {
  h.parked = true
  let reject!: (error: Error) => void
  h.delivery = new Promise((_resolve, r) => { reject = r })
  await send()
  await h.onUndeliverable!(reason)
  reject(new Error(reason))
  await h.store!.settled()
  const restart = new InteractionStore(path)
  expect(await restart.notices()).toHaveLength(1)
  h.store = restart
  await startInteractionRecovery(Date.now() + 1)
  await vi.waitFor(() => expect(h.noticeSessions).toEqual(['restored-lead']))
  await vi.waitFor(async () => expect((await restart.notices())[0].senderDeliveredAt).not.toBeNull())
  expect((await restart.notices())[0].item.text).toBe('keep full original')
  expect((await restart.stats()).unresolvedNotices).toBe(1)
})
it('settles a parked message at a hook boundary without an expiry notice', async () => {
  h.parked = true
  let deliver!: (result: InboxDeliveryResult) => void
  h.delivery = new Promise(r => { deliver = r })
  await send()
  deliver({ typed: false, submitted: false, method: 'hook' })
  await vi.waitFor(async () => expect((await h.store!.list())[0]).toMatchObject({ status: 'delivered', confirmation: 'hook' }))
  expect(await h.store!.notices()).toEqual([])
})
it('expires typed-but-unsent and crash leftovers with durable full-text notices', async () => {
  h.delivery = Promise.resolve({ typed: true, submitted: false, method: 'raw', interruptedByHuman: true })
  await send()
  expect((await h.store!.list())[0].status).toBe('pending')
  h.store = new InteractionStore(path)
  await startInteractionRecovery(Date.now() + 1)
  expect((await h.store.list())[0]).toMatchObject({ status: 'failed', text: 'keep full original' })
  expect(await h.store.notices()).toHaveLength(1)
})
it('records send errors and their notices in the same transaction', async () => {
  h.delivery = Promise.reject(new Error('agent never became ready')); void h.delivery.catch(() => {})
  await expect(send()).rejects.toThrow('never became ready')
  const restart = new InteractionStore(path)
  expect((await restart.list())[0]).toMatchObject({ status: 'failed' })
  expect(await restart.notices()).toHaveLength(1)
})
