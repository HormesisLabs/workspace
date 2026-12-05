import { beforeEach, expect, it, vi } from 'vitest'

// 669c C4 (ToneHill, 20 Nov: "the worker was never told and thought it was still queued"): the production broker tells
// the holder's pane, once, when its slot is taken back: the ticket, the reason and how to bind a run that is still going.
const queued: Array<{ sessionId: string; text: string; meta: unknown }> = []
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  projectNameOfTab: () => null,
  findPaneById: (paneId: string) => (paneId === 'p-render' ? { leaf: { sessionId: 'pty-render' } } : null),
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSession: (id: string) => (id === 'pty-render' ? {} : undefined),
  queueInput: (sessionId: string, text: string, meta: unknown) => { queued.push({ sessionId, text, meta }); return { delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) } },
  releaseHeavyHold: () => true,
} }))

beforeEach(() => { queued.length = 0 })

it('RED on 1f5c26df: a reclaimed render ticket\'s pane gets ONE line naming the ticket, why, and the bind', async () => {
  const { heavySlots, resetHeavySlots } = await import('./heavy-slots')
  resetHeavySlots()
  const broker = heavySlots()
  broker.feedSample([], { availableMem: 32 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 })
  const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: 'p-render' }, pid: 500 })
  for (let i = 0; i < 3; i++) broker.feedSample([], { availableMem: 32 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 })
  await vi.waitFor(() => expect(queued).toHaveLength(1))
  expect(queued[0].sessionId).toBe('pty-render')
  expect(queued[0].text).toContain(t.ticket.id)
  expect(queued[0].text).toMatch(/taken back: no live process observed/)
  expect(queued[0].text).toMatch(/workspace\.heavy\.bind/)
  expect(queued[0].meta).toMatchObject({ source: 'heavy' })
  await new Promise((r) => setTimeout(r, 30))
  expect(queued, 'told once').toHaveLength(1)
})
