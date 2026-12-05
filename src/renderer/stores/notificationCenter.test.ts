import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  delegatedAudit,
  notificationCenter,
  pickBarNotification,
  isStale,
  NOTIFICATION_STALE_AFTER_MS,
  type WorkspaceNotification,
} from './notificationCenter'

function note(over: Partial<WorkspaceNotification> = {}): WorkspaceNotification {
  return {
    id: 'n1',
    severity: 'info',
    title: 'Build finished',
    createdAt: 1000,
    pending: false,
    ...over,
  }
}

beforeEach(() => notificationCenter.reset())

describe('pickBarNotification', () => {
  it('falls back to the latest notification when nothing is pending', () => {
    const latest = note({ id: 'a' })
    expect(pickBarNotification({ pending: [], latest, expanded: false }, 1000)).toBe(latest)
  })

  it('returns null when there is nothing at all', () => {
    expect(pickBarNotification({ pending: [], latest: null, expanded: false }, 1000)).toBeNull()
  })

  it('prefers a pending notification over a newer transient one', () => {
    const pending = note({ id: 'p', pending: true, createdAt: 10 })
    const latest = note({ id: 'l', createdAt: 9999 })
    expect(pickBarNotification({ pending: [pending], latest, expanded: false }, 10_000)).toBe(pending)
  })

  it('ranks by severity first', () => {
    const info = note({ id: 'i', severity: 'info', pending: true, createdAt: 500 })
    const err = note({ id: 'e', severity: 'error', pending: true, createdAt: 1 })
    const warn = note({ id: 'w', severity: 'warn', pending: true, createdAt: 900 })
    expect(
      pickBarNotification({ pending: [info, err, warn], latest: null, expanded: false }, 1000)?.id,
    ).toBe('e')
  })

  it('breaks severity ties with the newest', () => {
    const older = note({ id: 'old', severity: 'warn', pending: true, createdAt: 1 })
    const newer = note({ id: 'new', severity: 'warn', pending: true, createdAt: 2 })
    expect(
      pickBarNotification({ pending: [older, newer], latest: null, expanded: false }, 1000)?.id,
    ).toBe('new')
  })
})

describe('notificationCenter', () => {
  it('only sticky notifications join the backlog, but every one sets latest', () => {
    notificationCenter.record(note({ id: 'transient' }))
    expect(notificationCenter.getState().pending).toHaveLength(0)
    expect(notificationCenter.getState().latest?.id).toBe('transient')

    notificationCenter.record(note({ id: 'sticky', pending: true }))
    expect(notificationCenter.getState().pending.map((n) => n.id)).toEqual(['sticky'])
    expect(notificationCenter.getState().latest?.id).toBe('sticky')
  })

  it('does not double-count the same id', () => {
    notificationCenter.record(note({ id: 'x', pending: true }))
    notificationCenter.record(note({ id: 'x', pending: true }))
    expect(notificationCenter.getState().pending).toHaveLength(1)
  })

  it('resolve drops it from the backlog for good', () => {
    notificationCenter.record(note({ id: 'x', pending: true }))
    notificationCenter.resolve('x')
    expect(notificationCenter.getState().pending).toHaveLength(0)
    // …but it stays as the last thing that happened.
    expect(notificationCenter.getState().latest?.id).toBe('x')
  })

  it('resolveWhere clears every notification from one tab', () => {
    notificationCenter.record(note({ id: 'a', pending: true, source: { tabId: 't1' } }))
    notificationCenter.record(note({ id: 'b', pending: true, source: { tabId: 't2' } }))
    notificationCenter.record(note({ id: 'c', pending: true, source: { tabId: 't1' } }))
    notificationCenter.resolveWhere((n) => n.source?.tabId === 't1')
    expect(notificationCenter.getState().pending.map((n) => n.id)).toEqual(['b'])
  })

  it('notifies subscribers on change and not on a no-op', () => {
    const cb = vi.fn()
    const unsub = notificationCenter.subscribe(cb)
    notificationCenter.record(note({ id: 'a', pending: true }))
    expect(cb).toHaveBeenCalledTimes(1)
    notificationCenter.resolve('does-not-exist')
    expect(cb).toHaveBeenCalledTimes(1)
    notificationCenter.setExpanded(false) // already false
    expect(cb).toHaveBeenCalledTimes(1)
    notificationCenter.setExpanded(true)
    expect(cb).toHaveBeenCalledTimes(2)
    unsub()
    notificationCenter.resolve('a')
    expect(cb).toHaveBeenCalledTimes(2)
  })
})

describe('staleness', () => {
  const now = 10_000_000_000

  it('knows when a notification has aged out', () => {
    expect(isStale({ createdAt: now - 60_000 }, now)).toBe(false)
    expect(isStale({ createdAt: now - NOTIFICATION_STALE_AFTER_MS - 1 }, now)).toBe(true)
  })

  it('pickBarNotification skips stale entries and falls through', () => {
    const stale = note({ id: 'old', pending: true, createdAt: now - 12 * 3600_000 })
    const fresh = note({ id: 'new', createdAt: now - 1000 })
    // A stale PENDING one must not outrank a fresh transient one.
    expect(
      pickBarNotification({ pending: [stale], latest: fresh, expanded: false }, now)?.id,
    ).toBe('new')
    // …and with nothing fresh at all, the bar shows nothing.
    expect(
      pickBarNotification({ pending: [stale], latest: stale, expanded: false }, now),
    ).toBeNull()
  })

  it('expireStale drops them from the backlog so the bell stops counting', () => {
    notificationCenter.record(note({ id: 'old', pending: true, createdAt: now - 12 * 3600_000 }))
    notificationCenter.record(note({ id: 'new', pending: true, createdAt: now - 1000 }))
    notificationCenter.expireStale(now)
    expect(notificationCenter.getState().pending.map((n) => n.id)).toEqual(['new'])
  })

  it('expireStale is a no-op when nothing has aged out', () => {
    notificationCenter.record(note({ id: 'a', pending: true, createdAt: now - 1000 }))
    const before = notificationCenter.getState()
    notificationCenter.expireStale(now)
    expect(notificationCenter.getState()).toBe(before) // identity: no re-render
  })
})


it('retains quiet activity in history without replacing the user-facing line or bell', () => {
  notificationCenter.reset()
  notificationCenter.record(note({ id: 'lead', pending: true }))
  notificationCenter.record(note({ id: 'worker', pending: false, quiet: true }))
  expect(notificationCenter.getState().latest?.id).toBe('lead')
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['lead'])
  expect(notificationCenter.getState().history?.map(n => n.id)).toEqual(['lead', 'worker'])
})


it('retains unresolved lead/orphan requests separately from human attention, and OFF the human\'s surfaces', () => {
  notificationCenter.reset()
  notificationCenter.record(note({ id: 'mine', title: 'Build finished' }))
  for (const waitingFor of ['lead', 'unknown'] as const) {
    notificationCenter.record(note({ id: waitingFor, title: waitingFor === 'lead' ? 'Waiting for lead' : 'Unresolved request · responder unknown', quiet: true, waitingFor, attentionKey: waitingFor, pending: false }))
  }
  expect(notificationCenter.getState().pending).toEqual([])
  expect(notificationCenter.getState().waiting).toHaveLength(2)
  // These are addressed to someone else. They are retained, and they are not
  // the human's news: `latest` is still the last thing that WAS for them.
  // It used to be whichever delegated notice arrived most recently, which is
  // how a lead's request reached the founder's status bar.
  expect(notificationCenter.getState().latest?.id).toBe('mine')
  notificationCenter.record(note({ id: 'repeat', quiet: true, waitingFor: 'lead', attentionKey: 'lead', pending: false }))
  expect(notificationCenter.getState().waiting).toHaveLength(2)
  notificationCenter.resolveWaiting('lead')
  expect(notificationCenter.getState().waiting?.map(n => n.id)).toEqual(['unknown'])
})

it('routine progress from the same pane does not empty the delegated audit trail', () => {
  notificationCenter.reset()
  // Both carry the pane-wide attention key a notice with no incident id gets.
  notificationCenter.record(note({ id: 'ask', quiet: true, waitingFor: 'lead', attentionKey: 'pane:p1', pending: false, agentNotice: { kind: 'question', paneId: 'p1' } }))
  notificationCenter.record(note({ id: 'done', title: 'Claude done', quiet: true, attentionKey: 'pane:p1', agentNotice: { kind: 'routine', paneId: 'p1' } }))
  expect(notificationCenter.getState().waiting?.map(n => n.id)).toEqual(['ask'])
})

it('a delegated notice never becomes pending, however it arrives', () => {
  notificationCenter.reset()
  // Main marks an unknown-recipient request non-quiet so it cannot be lost.
  // That is a reason to RECORD it, not a reason to put it on the bell.
  notificationCenter.record(note({ id: 'orphan', pending: true, quiet: false, waitingFor: 'unknown', attentionKey: 'orphan' }))
  expect(notificationCenter.getState().pending).toEqual([])
  expect(notificationCenter.getState().latest).toBeNull()
  expect(delegatedAudit(notificationCenter.getState(), 1000)).toMatchObject({ unresolved: 1 })
})


it('expires waiting observations and clears them on explicit notification resolution', () => {
  notificationCenter.reset()
  notificationCenter.record(note({ id: 'old-wait', createdAt: 1, waitingFor: 'lead', attentionKey: 'old', quiet: true, pending: false }))
  notificationCenter.record(note({ id: 'new-wait', createdAt: 100, waitingFor: 'unknown', attentionKey: 'new', pending: true }))
  notificationCenter.expireStale(110, 50)
  expect(notificationCenter.getState().waiting?.map(n => n.id)).toEqual(['new-wait'])
  notificationCenter.resolve('new-wait')
  expect(notificationCenter.getState().waiting).toEqual([])
  expect(notificationCenter.getState().pending).toEqual([])
})


it('explicit request resolution also clears a surfaced unknown alert with that attention key', () => {
  notificationCenter.reset()
  notificationCenter.record(note({ id: 'unknown-card', pending: true, waitingFor: 'unknown', attentionKey: 'request-1' }))
  notificationCenter.resolveWaiting('request-1')
  expect(notificationCenter.getState().pending).toEqual([])
  expect(notificationCenter.getState().waiting).toEqual([])
  expect(notificationCenter.getState().latest).toBeNull()
})


it('generic current activity cannot hide a recorded unresolved human request', () => {
  const request = note({ id: 'human', pending: true, attentionKey: 'call-a', intendedResponder: { kind: 'human', basis: 'native-permission', reason: 'Native request' } })
  notificationCenter.record(request)
  expect(pickBarNotification(notificationCenter.getState(), 1001, undefined, () => true)?.id).toBe('human')
  notificationCenter.resolveWaiting('unrelated-call')
  expect(pickBarNotification(notificationCenter.getState(), 1001)?.id).toBe('human')
  notificationCenter.resolveWaiting('call-a')
  expect(pickBarNotification(notificationCenter.getState(), 1001)).toBeNull()
  expect(notificationCenter.getState().history?.some(n => n.id === 'human')).toBe(true)
})
