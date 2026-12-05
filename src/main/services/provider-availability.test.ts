import { describe, expect, it } from 'vitest'
import type { LivenessVerdict, PaneLiveness } from './agent-liveness'
import {
  ACK_ACTIVITY_GRACE_MS,
  ACK_DEADLINE_MS,
  ackStateOf,
  activitySinceDelivery,
  chooseProvider,
  providerAvailability,
  unackedAlert,
  unackedAssignments,
  unackedRecipient,
  type AckCandidate,
  type ProviderPane,
} from './provider-availability'

const NOW = 1_800_000_000_000

const verdict = (liveness: PaneLiveness): LivenessVerdict => ({ liveness, cause: null, detail: liveness })
const pane = (kind: string, liveness: PaneLiveness, i = 0): ProviderPane => ({ sessionId: `${kind}-${liveness}-${i}`, kind, liveness: verdict(liveness) })

const statusOf = (s: ReturnType<typeof providerAvailability>, p: string) => s.find((x) => x.provider === p)!

describe('providerAvailability', () => {
  it("skips a provider whose panes are all stuck or exited — this morning's fleet", () => {
    // 29 Codex panes that look idle but own no session, and live Claude panes.
    const panes = [
      ...Array.from({ length: 29 }, (_, i) => pane('codex', 'stuck', i)),
      ...Array.from({ length: 3 }, (_, i) => pane('claude', 'live', i)),
    ]
    const statuses = providerAvailability(panes, { now: NOW })
    expect(statusOf(statuses, 'codex')).toMatchObject({ available: false, panes: 29, deliverable: 0 })
    expect(statusOf(statuses, 'codex').reason).toContain('29 stuck')
    expect(statusOf(statuses, 'claude')).toMatchObject({ available: true, deliverable: 3 })

    // And a router asked for Codex is told it went elsewhere, and why.
    const route = chooseProvider(statuses, 'codex')
    expect(route.provider).toBe('claude')
    expect(route.reason).toContain('codex skipped')
  })

  it('routes to a provider with even one reachable pane', () => {
    const statuses = providerAvailability([pane('codex', 'stuck'), pane('codex', 'live', 1)], { now: NOW })
    expect(chooseProvider(statuses, 'codex')).toMatchObject({ provider: 'codex' })
  })

  it('answers null — never a dead provider — when nothing can take work', () => {
    const statuses = providerAvailability([pane('codex', 'exited'), pane('claude', 'exited')], { now: NOW })
    const route = chooseProvider(statuses)
    expect(route.provider).toBeNull()
    expect(route.reason).toContain('no provider can take work')
  })

  it('a provider with no panes at all is unavailable, not an error', () => {
    expect(statusOf(providerAvailability([], { now: NOW }), 'codex')).toMatchObject({ available: false, panes: 0 })
  })

  it('an unjudgeable pane still counts as reachable: a ps hiccup must not empty the fleet', () => {
    expect(statusOf(providerAvailability([pane('codex', 'unknown')], { now: NOW }), 'codex').available).toBe(true)
  })

  it('RE-ENABLES a quota-held provider when its window passes, with nobody clearing a flag', () => {
    const panes = [pane('codex', 'live')]
    const quota = { codex: { until: NOW + 30 * 60_000, reason: 'weekly limit reached' } }

    const held = statusOf(providerAvailability(panes, { now: NOW, quota }), 'codex')
    expect(held).toMatchObject({ available: false, retryAt: NOW + 30 * 60_000 })
    expect(held.reason).toContain('weekly limit reached')
    expect(held.reason).toContain('re-enables on its own')
    expect(chooseProvider(providerAvailability(panes, { now: NOW, quota }), 'codex').provider).toBeNull()

    // Same stored window, later clock: available again, untouched.
    const after = statusOf(providerAvailability(panes, { now: NOW + 31 * 60_000, quota }), 'codex')
    expect(after.available).toBe(true)
    expect(after.retryAt).toBeUndefined()
  })

  it('a reset quota window does NOT revive a provider whose panes are all stuck', () => {
    const quota = { codex: { until: NOW - 60_000 } }
    expect(statusOf(providerAvailability([pane('codex', 'stuck')], { now: NOW, quota }), 'codex').available).toBe(false)
  })
})

const assignment = (over: Partial<AckCandidate> = {}): AckCandidate => ({
  id: 'i1',
  at: NOW - 95 * 60_000, // the two reviews that stalled ~95 minutes
  updatedAt: NOW - 95 * 60_000, // Explicit actual delivery; queue age alone was the defect.
  status: 'delivered',
  kind: 'review',
  confirmation: 'unsupported',
  source: { sessionId: 'nora', title: 'Nora D.' },
  target: { sessionId: 'codex-1', title: 'Codex reviewer' },
  ...over,
})

describe('acknowledgement', () => {
  it('a review that reported success with no landing receipt is UNACKED once the deadline passes', () => {
    expect(ackStateOf(assignment(), NOW)).toBe('unacked')
    const [chased] = unackedAssignments([assignment()], NOW)
    expect(chased.waitedMs).toBe(95 * 60_000)
    expect(unackedAlert(chased).detail).toContain('has shown no activity since the review you sent 95 min ago')
  })

  it('a receipt that PROVES it landed is acked', () => {
    expect(ackStateOf(assignment({ confirmation: 'transcript' }), NOW)).toBe('acked')
    expect(ackStateOf(assignment({ confirmation: 'hook' }), NOW)).toBe('acked')
    expect(unackedAssignments([assignment({ confirmation: 'transcript' })], NOW)).toEqual([])
  })

  it('waits out the deadline before alarming', () => {
    expect(ackStateOf(assignment({ updatedAt: NOW - (ACK_DEADLINE_MS - 1_000) }), NOW)).toBe('awaiting')
  })

  it('never chases what is not a routed assignment, already failed, or held by a human', () => {
    expect(ackStateOf(assignment({ kind: 'message' }), NOW)).toBe('n/a')
    expect(ackStateOf(assignment({ kind: 'reply' }), NOW)).toBe('n/a')
    expect(ackStateOf(assignment({ status: 'failed' }), NOW)).toBe('failed')
    expect(ackStateOf(assignment({ confirmation: 'left-in-composer' }), NOW)).toBe('n/a')
  })

  it('chases a delegation as well as a review', () => {
    expect(ackStateOf(assignment({ kind: 'delegation' }), NOW)).toBe('unacked')
  })

  it('lane 201: an acknowledged row is acked; an unacknowledged one is flagged, never re-chased', () => {
    expect(ackStateOf(assignment({ acknowledgement: { state: 'acknowledged', at: NOW } }), NOW)).toBe('acked')
    expect(ackStateOf(assignment({ acknowledgement: { state: 'unacknowledged', at: NOW } }), NOW)).toBe('flagged')
    expect(unackedAssignments([assignment({ acknowledgement: { state: 'unacknowledged', at: NOW } })], NOW)).toEqual([])
  })

  it('lane 201: activity after delivery (past the paste-echo grace) is acknowledgement', () => {
    const at = 1_000_000
    expect(activitySinceDelivery(at, { lastAgentOutputAt: at + ACK_ACTIVITY_GRACE_MS + 1, conversationWrittenAt: 0 })).toMatch(/agent output/)
    expect(activitySinceDelivery(at, { lastAgentOutputAt: 0, conversationWrittenAt: at + 60_000 })).toMatch(/transcript written/)
    expect(activitySinceDelivery(at, { lastAgentOutputAt: at + 2_000, conversationWrittenAt: at - 1 })).toBeNull()
  })

  it('lane 201 / 282: an agent sender is told in its inbox; a paneless sender is recorded only, never a founder toast', () => {
    expect(unackedRecipient(assignment({ source: { sessionId: 'nora', title: 'Nora D.', paneId: 'p-nora' } }))).toBe('sender-agent')
    expect(unackedRecipient(assignment({ source: { sessionId: 'external', title: 'Unidentified caller' } }))).toBe('nobody')
  })
})

it('does not substitute queue age for missing or invalid legacy delivery evidence', () => {
  for (const updatedAt of [undefined, NaN, Infinity, NOW - 96 * 60_000]) {
    expect(ackStateOf(assignment({ updatedAt }), NOW)).toBe('n/a')
    expect(unackedAssignments([assignment({ updatedAt })], NOW)).toEqual([])
  }
  expect(ackStateOf(assignment({ updatedAt: NOW + 60_000 }), NOW)).toBe('awaiting')
  expect(ackStateOf(assignment({ updatedAt: undefined, confirmation: 'transcript' }), NOW)).toBe('acked')
})
