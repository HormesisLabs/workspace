import { beforeEach, describe, expect, it } from 'vitest'
import { isStale, notificationCenter, pickBarNotification, NOTIFICATION_STALE_AFTER_MS, type WorkspaceNotification } from './notificationCenter'

/**
 * 222 r2 F1 (Verifier G): StatusBar's 10 s tick runs expireStale, and isStale was age only, so an escalation left the
 * bell at createdAt + 2 h with no act from him — the overnight case — and resolve(id) could then no longer close its
 * Home row (it returned early: the id was not pending). An explicit escalation stays until he acts.
 */

const T0 = 1_000_000
const H2 = NOTIFICATION_STALE_AFTER_MS
const escalation = (id: string, over: Partial<WorkspaceNotification> = {}): WorkspaceNotification => ({
  id, severity: 'warn', title: 'BirdBite needs you', createdAt: T0, pending: true, attentionKey: `escalation:${id}`,
  intendedResponder: { kind: 'human', reason: 'decision' },
  agentNotice: { kind: 'question', incidentId: `escalation:${id}`, humanRequest: { basis: 'explicit-escalation', reason: 'decision' } },
  ...over,
} as WorkspaceNotification)
const routine = (id: string): WorkspaceNotification => ({ id, severity: 'info', title: 'Build finished', createdAt: T0, pending: true } as WorkspaceNotification)

beforeEach(() => notificationCenter.reset())

describe('F1: an escalation never expires on its own', () => {
  it('isStale: an escalation is never stale; anything else is at 2 h', () => {
    expect(isStale(escalation('e'), T0 + 10 * H2)).toBe(false)
    expect(isStale(routine('r'), T0 + H2)).toBe(true)
  })
  it('the 10 s sweep at + 2 h (and overnight) keeps it in the bell and on the bar; an ordinary item goes', () => {
    notificationCenter.record(escalation('e'))
    notificationCenter.record(routine('r'))
    notificationCenter.expireStale(T0 + H2)
    notificationCenter.expireStale(T0 + 5 * H2)
    const s = notificationCenter.getState()
    expect(s.pending.map(n => n.id)).toEqual(['e'])
    expect(pickBarNotification(s, T0 + 5 * H2)?.id).toBe('e')
  })
  it('clearing it later closes the bell item and its Home row', () => {
    notificationCenter.record(escalation('e'))
    notificationCenter.expireStale(T0 + 5 * H2)
    notificationCenter.resolve('e')
    const s = notificationCenter.getState()
    expect(s.pending).toHaveLength(0)
    expect(s.history?.find(n => n.id === 'e')).toMatchObject({ pending: false })
  })
  it('resolve(id) closes an item only history still holds (its Home row)', () => {
    notificationCenter.record({ ...routine('r'), intendedResponder: { kind: 'human', reason: 'q' } } as WorkspaceNotification)
    notificationCenter.expireStale(T0 + H2) // gone from the bell, still a Home row
    expect(notificationCenter.getState().pending).toHaveLength(0)
    expect(notificationCenter.getState().history?.find(n => n.id === 'r')?.pending).toBe(true)
    notificationCenter.resolve('r')
    expect(notificationCenter.getState().history?.find(n => n.id === 'r')?.pending).toBe(false)
  })
  it('resolveWhere (his tab on screen) closes the Home row too', () => {
    notificationCenter.record(routine('r'))
    notificationCenter.resolveWhere(n => n.id === 'r')
    expect(notificationCenter.getState().history?.find(n => n.id === 'r')?.pending).toBe(false)
  })
})
