import { afterEach, expect, it, vi } from 'vitest'
import { defaultChannel } from '../../shared/attention-policy'
import { CodexLeadReview } from './codex-lead-review'
import { AttentionPolicyHost } from './attention-policy-host'
import { ATTENTION_DEFAULTS } from '../../shared/attention-policy'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {} }) }))
vi.mock('./settings', () => ({ getAttentionPolicySync: () => ({}), setAttentionPolicy: async () => ({}) }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
it('460: only actual human decisions interrupt by default', () => {
  for (const cls of ['question', 'parked', 'release', 'capacity', 'failure', 'routine', 'lane'] as const)
    expect(['board', 'digest']).toContain(defaultChannel({ class: cls, source: {}, published: true, red: true }).channel)
  expect(defaultChannel({ class: 'judge', source: {} }).channel).toBe('next-sitting')
  expect(defaultChannel({ class: 'escalation', source: {} }).channel).toBe('board')
})
it('460: Health channel counts expire after 24 hours, including quiet channels', () => {
  let now = 100000000
  const h = new AttentionPolicyHost({ policy: () => ATTENTION_DEFAULTS, now: () => now, audit() {}, save: async () => {}, emitDigest() {} })
  h.apply({ title: 'Lane', severity: 'info', attentionClass: 'lane' })
  expect(h.stats().channels.board).toBe(1)
  now += 86400001
  expect(h.stats().channels.board).toBe(0)
})
it('460: an unanswered Codex lead review never escalates on a clock; explicit handoff still works', async () => {
  vi.useFakeTimers()
  const human = vi.fn(), wake = vi.fn(() => true)
  const review = new CodexLeadReview({
    now: () => Date.now(), windowMin: () => 3, pane: () => ({ sessionId: 'p', leafId: 'p', name: 'Worker', paneTitle: 'Worker', projectName: null }),
    relationship: () => null, owner: async () => ({ paneId: 'l', sessionId: 'l', name: 'Lead' }),
    state: id => id === 'p' ? 'blocked' : 'working', pending: () => true, founderOnly: () => null,
    wakeLead: wake, record() {}, clearRecord() {}, log() {},
  })
  await review.route('p', 'call:1', 'rg test', human)
  await vi.advanceTimersByTimeAsync(31 * 60000)
  expect(human).not.toHaveBeenCalled()
  expect(wake).toHaveBeenCalledTimes(1)
  const ep = review.list()[0]
  expect(review.decide(ep.id, 'l', 'to-human', 'needs a decision').ok).toBe(true)
  expect(human).toHaveBeenCalledTimes(1)
})
