import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ existing: false, take: vi.fn(), give: vi.fn(), queued: vi.fn(), delivery: Promise.resolve({ withdrawn: false }), paneId: 'worker' as string | null }))
vi.mock('./heavy-slots', () => ({
  heavyCaller: () => ({ owner: { paneId: f.paneId, role: 'worker' }, founder: false }),
  heavySlots: () => ({ current: () => ({ granted: f.existing ? [{ id: 'ticket', owner: { paneId: 'worker' } }] : [], queue: [] }),
    take: (...args: unknown[]) => { f.take(...args); return { ticket: { id: 'ticket' } } }, status: () => ({ state: 'queued', ticket: { id: 'ticket' } }), give: f.give }),
  ticketView: () => ({ ticket: 'ticket', state: 'queued' }),
}))
vi.mock('./pty-manager', () => ({ ptyManager: { queueInput: (...args: unknown[]) => { f.queued(...args); return { delivery: f.delivery } } } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {} }) }))
import { answerHeavyQuestion } from './heavy-question-host'
beforeEach(() => { vi.clearAllMocks(); f.existing = false; f.paneId = 'worker'; f.delivery = Promise.resolve({ withdrawn: false }) })
const ask = (failed = vi.fn(), current = () => true) => answerHeavyQuestion('May I take the HEAVY slot for vitest?', 'worker-session', current, failed)
it('the broker owns admission and only the worker gets the ticket reply', async () => {
  expect(await ask()).toBe(true)
  expect(f.take).toHaveBeenCalledOnce()
  expect(f.queued.mock.calls[0][0]).toBe('worker-session')
  expect(f.queued.mock.calls[0][1]).toContain('workspace.heavy.wait')
  expect(f.queued.mock.calls[0][1]).toContain('permissions and project holds still apply')
})
it('reuses an existing owned ticket', async () => { f.existing = true; await ask(); expect(f.take).not.toHaveBeenCalled() })
it('releases a new ticket if its answer is withdrawn as stale', async () => {
  f.delivery = Promise.resolve({ withdrawn: true }); await ask(); await f.delivery
  expect(f.give).toHaveBeenCalledWith('ticket')
})
it('failed delivery releases only its new ticket and restores the visible owner path', async () => {
  f.delivery = Promise.reject(new Error('gone'))
  const failed = vi.fn(); await ask(failed); await Promise.resolve()
  expect(f.give).toHaveBeenCalledWith('ticket'); expect(failed).toHaveBeenCalledOnce()
})
it('unknown owner or stale request acquires nothing', async () => {
  expect(await ask(vi.fn(), () => false)).toBe(false)
  f.paneId = null; expect(await ask()).toBe(false)
  expect(f.take).not.toHaveBeenCalled()
})
