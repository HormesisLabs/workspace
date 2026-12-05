import { describe, it, expect, vi } from 'vitest'
import { ATTENTION_DEFAULTS, type AttentionPolicy } from '../../shared/attention-policy'
import { sweepNotice } from '../../shared/pane-archive'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./settings', () => ({ getAttentionPolicySync: () => ({}), setAttentionPolicy: async () => ({}) }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { AttentionPolicyHost, classifyToast } from './attention-policy-host'

/**
 * 516 recheck (Ben, 28 Oct): the budget sweep's "Slept N idle agents" notice took the attention policy's exemption for
 * a confirmation of the human's own click (`local`: info, no agent, no producer stamp, short-lived), so Focus and
 * off-hours never applied to it. It is an automatic act, so it is routed like any other notice: class `routine` (what
 * the classifier already derives for it), admitted by its Undo, a human-only action (`human:undo-automatic`).
 */
const NOON = new Date(2026, 9, 28, 12, 0).getTime()
function host(policy: Partial<AttentionPolicy> = {}) {
  const p: AttentionPolicy = { ...ATTENTION_DEFAULTS, offHours: { enabled: true, start: '22:00', end: '08:00' }, ...policy }
  let now = NOON
  const h = new AttentionPolicyHost({ policy: () => p, save: async () => {}, audit: () => {}, now: () => now, emitDigest: () => {} })
  return { h, setNow: (t: number) => { now = t } }
}
const notice = () => sweepNotice(['Maya Z.', 'Elina Z.'], 'b1')

describe('516: the sweep notice goes through the attention policy', () => {
  it('is not a UI confirmation; its Undo is a human-only action', () => {
    expect(classifyToast(notice())).toMatchObject({ class: 'routine', local: false, humanAction: { rule: 'human:undo-automatic', urgent: true } })
  })

  it('normal mode, daytime: shown now, Undo kept, no OS banner, never quiet', () => {
    const r = host().h.apply(notice())
    expect(r.decision).toMatchObject({ channel: 'now', rule: 'human:undo-automatic' })
    expect(r.payload).toMatchObject({ nativeFallback: false, silent: true, ttlMs: 15_000, title: 'Slept 2 idle agents to make room' })
    expect(r.payload!.quiet).toBeUndefined()
    expect(r.payload!.actions![0]).toEqual({ label: 'Undo', action: 'archive-sweep-undo:b1' })
  })

  it('Focus: it waits for the next sitting', () => {
    expect(host({ mode: 'focus' }).h.apply(notice()).decision).toMatchObject({ channel: 'next-sitting', rule: 'mode:focus' })
  })

  it('off-hours: it waits for the next sitting', () => {
    const t = host(); t.setNow(new Date(2026, 9, 28, 23, 0).getTime())
    expect(t.h.apply(notice()).decision).toMatchObject({ channel: 'next-sitting', rule: 'off-hours' })
  })

  it('the human\'s own rules apply: routine → mute drops it; routine → digest waits for the next sitting (an Undo is never digested)', () => {
    const rule = (channel: 'mute' | 'digest') => [{ id: `r-${channel}`, match: { class: 'routine' as const }, channel, until: null, by: 'human', createdAt: 1, hits: 0 }]
    expect(host({ rules: rule('mute') }).h.apply(notice())).toMatchObject({ payload: null, decision: { channel: 'mute' } })
    expect(host({ rules: rule('digest') }).h.apply(notice()).decision).toMatchObject({ channel: 'next-sitting', rule: 'r-digest' })
  })

  it('control: "Copied" is still the human\'s own click; an Undo button alone admits nothing', () => {
    expect(classifyToast({ severity: 'info', title: 'Copied' })).toMatchObject({ local: true })
    expect(classifyToast({ severity: 'info', title: 'Moved', attentionClass: 'routine', actions: [{ label: 'Undo', action: 'x' }] }).humanAction).toBeUndefined()
  })
})
