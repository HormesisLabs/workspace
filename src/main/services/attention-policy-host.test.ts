import { describe, it, expect, vi } from 'vitest'
import { ATTENTION_DEFAULTS, decideAttention, type AttentionPolicy } from '../../shared/attention-policy'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./settings', () => ({ getAttentionPolicySync: () => ({}), setAttentionPolicy: async () => ({}) }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { AttentionPolicyHost, classifyToast } from './attention-policy-host'

/** The choke point: every producer's toast is classified and routed; digest buffers; rules from the buttons. */

const NOW = new Date(2026, 8, 18, 12, 0).getTime()
function host(policy: Partial<AttentionPolicy> = {}) {
  let p: AttentionPolicy = { ...ATTENTION_DEFAULTS, offHours: { enabled: false, start: '22:00', end: '08:00' }, ...policy }
  const audit: string[] = []
  const digests: unknown[] = []
  let now = NOW
  const h = new AttentionPolicyHost({ policy: () => p, save: async (patch) => { p = { ...p, ...patch } }, audit: (l) => { audit.push(l) }, now: () => now, emitDigest: (c) => { digests.push(c) } })
  return { h, audit, digests, policy: () => p, setNow: (t: number) => { now = t } }
}

describe('classifyToast: every producer lands in a class', () => {
  it('permission, judge, escalation, question, failure, lane, health, release, parked, routine', () => {
    const c = (p: Parameters<typeof classifyToast>[0]) => classifyToast(p).class
    expect(c({ severity: 'warn', title: 'x', agentNotice: { kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'r' } } })).toBe('permission')
    expect(c({ severity: 'warn', title: 'x', judge: { cardId: 'c', thumbnail: null, choices: [], version: 1 } as never, agentNotice: { kind: 'question', humanRequest: { basis: 'explicit-escalation', reason: 'q' } } })).toBe('judge')
    expect(c({ severity: 'warn', title: 'Needs you · BirdBite', agentNotice: { kind: 'question', humanRequest: { basis: 'explicit-escalation', reason: 'r' } } })).toBe('escalation')
    expect(c({ severity: 'warn', title: 'Claude asked you something', agentNotice: { kind: 'question' } })).toBe('question')
    expect(c({ severity: 'error', title: 'x', agentNotice: { kind: 'failure' } })).toBe('failure')
    expect(classifyToast({ severity: 'warn', title: 'Needs you · Lane 158/x failed 3 rounds', agentNotice: { kind: 'question', incidentId: 'lane:158/x:escalated', humanRequest: { basis: 'explicit-escalation', reason: 'r' } } })).toMatchObject({ class: 'escalation', source: { laneId: '158/x' } })
    expect(classifyToast({ severity: 'info', title: 'Lane', agentNotice: { kind: 'routine', incidentId: 'lane:158/x:stalled' } })).toMatchObject({ class: 'lane', source: { laneId: '158/x' } })
    expect(c({ severity: 'info', title: 'Lane', detail: 'l', attentionClass: 'lane' })).toBe('lane')
    expect(classifyToast({ severity: 'error', title: 'Workspace Health: 9 GB free' })).toMatchObject({ class: 'health', red: true })
    expect(classifyToast({ severity: 'info', title: 'Hormesis Workspace v1.66 ready', attentionClass: 'release' })).toMatchObject({ class: 'release', published: true })
    expect(classifyToast({ severity: 'info', title: 'Update available — v1.67', attentionClass: 'release' }).published).toBe(false)
    expect(classifyToast({ severity: 'info', title: 'Copied' })).toMatchObject({ class: 'routine', local: true })
    expect(classifyToast({ severity: 'info', title: 'Lane', attentionClass: 'lane' }).local).toBeFalsy()
    expect(c({ severity: 'info', title: 'Claude done', agentNotice: { kind: 'routine' } })).toBe('routine')
  })
})

describe('capacity class (PLAN-CAPACITY-ALERTS §4): notices go to the digest, never the deck; the one wall card waits for the next sitting, or now under 30 min', () => {
  it('a level/rotation ticker line is digest; the wall card (judge + capacity) is next-sitting; red = now', () => {
    const notice = classifyToast({ severity: 'warn', title: 'Capacity: Default Claude tight', attentionClass: 'capacity' })
    expect(notice).toMatchObject({ class: 'capacity', red: false, decision: false })
    expect(decideAttention(notice, { ...ATTENTION_DEFAULTS, offHours: { enabled: false, start: '22:00', end: '08:00' } }, 0).channel).toBe('digest')
    const card = classifyToast({ severity: 'warn', title: 'needs a decision: wall', attentionClass: 'capacity', judge: { cardId: 'c', version: 1, choices: ['Let the running lanes finish', 'Pause now'] } })
    expect(card).toMatchObject({ class: 'capacity', decision: true })
    expect(decideAttention(card, { ...ATTENTION_DEFAULTS, offHours: { enabled: false, start: '22:00', end: '08:00' } }, 0).channel).toBe('next-sitting')
    const soon = classifyToast({ severity: 'error', title: 'needs a decision: wall', attentionClass: 'capacity', judge: { cardId: 'c', version: 1, choices: ['a', 'b'] } })
    expect(decideAttention(soon, { ...ATTENTION_DEFAULTS, offHours: { enabled: false, start: '22:00', end: '08:00' } }, 0).channel).toBe('next-sitting')
  })
  it('the digest counts capacity notices on their own line', () => {
    const h = host()
    h.h.apply({ severity: 'warn', title: 'Capacity: Default Claude watch', attentionClass: 'capacity' })
    h.h.apply({ severity: 'info', title: 'Capacity: Isaac A. rotated · context 1.3M → fresh', attentionClass: 'capacity' })
    expect(h.h.digestCard(NOW)?.detail).toContain('Capacity: 2 notices (levels, rotations)')
  })
})

describe('AttentionPolicyHost.apply', () => {
  it('now → emitted with why + route buttons; next-sitting → no native; board → quiet; digest → held; mute → dropped and counted', () => {
    const { h, audit } = host({ rules: [{ id: 'm', match: { class: 'routine', projectId: 'hw' }, channel: 'mute', createdAt: 1, hits: 0 }] })
    const src = { domainId: 'hw' }
    const q = h.apply({ severity: 'warn', title: 'PM asked you something', detail: 'Ship tonight?', ttlMs: 0, agentNotice: { kind: 'question', paneId: 'p-pm', humanRequest: { basis: 'direct-user', reason: 'interactive ask' } }, source: src })
    expect(q.decision.channel).toBe('now')
    expect(q.payload).toMatchObject({ ttlMs: 0, attention: { class: 'question', channel: 'now', rule: 'human:interactive-question' } })
    // 341 (4): never "why: …" in the detail (it became a Needs-you title); the reason is attention.why.
    expect(q.payload!.detail).toBe('Ship tonight?')
    expect(q.payload!.attention!.why).toMatch(/human:interactive-question/)
    expect(q.payload!.actions!.map((a) => a.action)).toEqual(['attention:rule:question:digest:hw:-:always', 'attention:rule:question:board:-:p-pm:always', 'attention:rule:question:mute:hw:-:today'])
    const j = h.apply({ severity: 'warn', title: 'Judge', judge: { cardId: 'c' } as never, source: src })
    expect(j.decision.channel).toBe('next-sitting'); expect(j.payload).toMatchObject({ nativeFallback: false })
    const l = h.apply({ severity: 'info', title: 'Lane', attentionClass: 'lane', source: src })
    expect(l.decision.channel).toBe('board'); expect(l.payload).toMatchObject({ quiet: true, nativeFallback: false })
    const r = h.apply({ severity: 'info', title: 'Update available — v1.67', attentionClass: 'release', source: src })
    expect(r.decision.channel).toBe('digest'); expect(r.payload).toBeNull()
    const ui = h.apply({ severity: 'info', title: 'Copied', source: src })
    expect(ui.decision.rule).toBe('ui-confirmation'); expect(ui.payload).toMatchObject({ title: 'Copied' }); expect(ui.payload!.actions).toBeUndefined()
    const m = h.apply({ severity: 'info', title: 'Claude done', agentNotice: { kind: 'routine', paneId: 'p-x' }, source: src })
    expect(m.decision).toMatchObject({ channel: 'mute', rule: 'm' }); expect(m.payload).toBeNull()
    expect(h.stats()).toMatchObject({ digestPending: 1, muted: 1, channels: { now: 1, 'next-sitting': 1, board: 1, digest: 1, mute: 1 } })
    expect(audit).toHaveLength(5); expect(JSON.parse(audit[4])).toMatchObject({ class: 'routine', channel: 'mute', rule: 'm' })
    expect(h.policy().rules[0].hits).toBe(1)
  })

  it('s0 recipient routing and the policy compose on one why line; an existing why is not doubled', () => {
    const { h } = host()
    const out = h.apply({ severity: 'warn', title: 'x', detail: 'q · why: Elena H. is not a lead: its question goes to BIG LEAD', ttlMs: 0, quiet: true, attention: { to: 'lead', rule: 'worker-question-to-lead', why: 'Elena H. is not a lead: its question goes to BIG LEAD', lead: 'BIG LEAD' }, agentNotice: { kind: 'question', paneId: 'p-w' } })
    expect(out.payload!.attention).toMatchObject({ to: 'lead', lead: 'BIG LEAD', class: 'question', channel: 'board', rule: 'worker-question-to-lead · default:question' })
    expect(out.payload!.detail!.match(/why:/g)).toHaveLength(1)
    expect(out.payload!.quiet).toBe(true) // s0's quiet is kept
  })

  it('the digest: one card at a configured time, once; nothing when empty; mute count included', () => {
    const { h, digests, setNow } = host({ digestTimes: ['13:00'], rules: [{ id: 'm', match: { class: 'routine' }, channel: 'mute', createdAt: 1, hits: 0 }] })
    h.apply({ severity: 'info', title: 'Update available — v1.67', attentionClass: 'release' })
    h.apply({ severity: 'warn', title: 'Workspace Health: scratch' }) // amber → digest; red (error) would be now
    h.apply({ severity: 'info', title: 'Claude done', agentNotice: { kind: 'routine' } })
    setNow(new Date(2026, 8, 18, 12, 59).getTime()); h.tick()
    expect(digests).toEqual([])
    setNow(new Date(2026, 8, 18, 13, 0).getTime()); h.tick(); h.tick()
    expect(digests).toHaveLength(1)
    expect(digests[0]).toMatchObject({ ttlMs: 0, title: 'Digest 13:00 · 2 items', attention: { rule: 'digest' } })
    expect((digests[0] as { detail: string }).detail).toBe('Shipped: Update available — v1.67 · Health: 1 notice · Muted: 1')
    setNow(new Date(2026, 8, 19, 13, 0).getTime()); h.tick()
    expect(digests).toHaveLength(1) // empty → no card
  })

  it('rules from the buttons and the API: added, described, removed; junk refused', async () => {
    const { h } = host()
    const r = await h.addRule({ class: 'lane', channel: 'digest', projectId: 'hw', for: '2h' }, 'human:toast')
    expect(r.ok).toBe(true)
    expect(h.policy().rules).toHaveLength(1)
    expect(h.apply({ severity: 'info', title: 'Lane', attentionClass: 'lane', source: { domainId: 'hw' } }).decision).toMatchObject({ channel: 'digest', rule: h.policy().rules[0].id })
    expect(await h.addRule({ class: 'x' }, 'human')).toMatchObject({ ok: false })
    expect(await h.removeRule(h.policy().rules[0].id)).toBe(true)
    expect(await h.removeRule('nope')).toBe(false)
  })
})

it('460: native authority survives; a permission-shaped observation has no licence to interrupt', () => {
  const { h } = host()
  expect(h.apply({ title: 'unconfirmed', severity: 'warn', attentionClass: 'permission', agentNotice: { kind: 'permission', sourceEvent: 'observer' } }).decision.channel).toBe('board')
  const live = h.apply({ title: 'approve exact native prompt', severity: 'warn', agentNotice: { kind: 'permission', sessionId: 's', incidentId: 'call:native', sourceEvent: 'claude-hook:PermissionRequest', humanRequest: { basis: 'native-permission', reason: 'native prompt' } } })
  expect(live.decision.channel).toBe('now')
  expect(live.payload?.attention).toMatchObject({ admission: 'human:native-permission' })
})
it('460: a digest preference retains the live action and its admission reason', () => {
  const { h } = host({ rules: [{ id: 'digest-questions', match: { class: 'question' }, channel: 'digest', createdAt: 1, hits: 0 }] })
  const result = h.apply({ title: 'Pick a branch', severity: 'warn', attentionKey: 'exact-prompt', agentNotice: { kind: 'question', sessionId: 's', sourceEvent: 'codex-input', humanRequest: { basis: 'direct-user', reason: 'native input' } } })
  expect(result.payload).toMatchObject({ attentionKey: 'exact-prompt', attention: { channel: 'next-sitting', admission: 'human:interactive-question' } })
  expect(h.stats().digestPending).toBe(0)
})

it('460: local confirmations never send OS interruptions; unowned warnings are board status', () => {
  const { h } = host()
  expect(h.apply({ title: 'Copied', severity: 'info' }).payload).toMatchObject({ nativeFallback: false })
  expect(h.apply({ title: 'Background status', severity: 'warn' }).decision.channel).toBe('board')
})

it('460 r4: human:founder-directed-question admits a real lead ask above a wait closer', () => {
  const { h } = host()
  const n = { kind: 'question' as const, humanRequest: { basis: 'founder-route' as const, reason: 'your lead asked you a question' }, turnWait: { kind: 'go-ahead', stated: true, asksNothing: false, rule: 'park' } }
  const admitted = h.apply({ title: 'Which version should ship? Waiting for you.', severity: 'warn', agentNotice: n as never })
  expect(admitted.decision.channel).toBe('now')
  expect(admitted.payload?.attention?.admission).toBe('human:founder-directed-question')
  expect(classifyToast({ title: 'Waiting for you', severity: 'warn', agentNotice: { ...n, turnWait: { ...n.turnWait, asksNothing: true } } as never }).humanAction).toBeUndefined()
  expect(classifyToast({ title: 'Refused', severity: 'warn', agentNotice: { ...n, turnWait: { ...n.turnWait, rule: 'permission-denied' } } as never }).humanAction).toBeUndefined()
})

// Reviewer: an automatic budget sweep is not a confirmation of a human click.
it.each(['focus', 'off-hours'] as const)('516 review: automatic sweep respects %s', async (mode) => {
  const { sweepNotice } = await import('../../shared/pane-archive')
  const h = host({ mode: mode === 'focus' ? 'focus' : 'normal', offHours: { enabled: true, start: '22:00', end: '08:00' } })
  h.setNow(new Date(2026, 9, 28, mode === 'off-hours' ? 23 : 12, 0).getTime())
  const result = h.h.apply(sweepNotice(['A', 'B'], 'review'))
  expect(result.decision.rule).not.toBe('ui-confirmation')
  expect(result.decision.channel).not.toBe('now')
})
