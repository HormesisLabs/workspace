import { afterEach, describe, expect, it } from 'vitest'
import { notificationCenter, type WorkspaceNotification } from './notificationCenter'

afterEach(() => notificationCenter.reset())

/** 438: a failing monitor's repeat is an in-place update (main's updateOnly): the row's count and last time follow it. */
describe('438 · a monitor item updated in place', () => {
  it('takes the new agentNotice.monitor (count + last time), keeps the rest of the notice', () => {
    const notice = { kind: 'question', incidentId: 'p:errors|run#1', sourceEvent: 'monitor-fail', monitor: { name: 'errors', failures: 1, lastFailAt: 1000 } }
    notificationCenter.record({ id: 't1', createdAt: Date.now(), severity: 'warn', title: "Roboshop monitor 'errors' failing", ttlMs: 0, attentionKey: 'k-438', pending: true,
      intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'x' }, agentNotice: notice } as unknown as WorkspaceNotification)
    notificationCenter.updateAttention('k-438', { agentNotice: { ...notice, monitor: { name: 'errors', failures: 4, lastFailAt: 4000 } } } as never)
    const item = notificationCenter.getState().pending.find(n => n.attentionKey === 'k-438') as unknown as { title: string; agentNotice: typeof notice }
    expect(item).toBeTruthy()
    expect(item.agentNotice.monitor).toEqual({ name: 'errors', failures: 4, lastFailAt: 4000 })
    expect(item.agentNotice.sourceEvent).toBe('monitor-fail')
    expect(item.title).toBe("Roboshop monitor 'errors' failing")
  })
})
