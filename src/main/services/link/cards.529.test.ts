import { describe, it, expect, vi, afterEach } from 'vitest'
import { ATTENTION_DEFAULTS, type AttentionPolicy, type AttentionRule } from '../../../shared/attention-policy'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('../settings', () => ({ getAttentionPolicySync: () => ({}), setAttentionPolicy: async () => ({}) }))
vi.mock('../toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { AttentionPolicyHost, classifyToast } from '../attention-policy-host'
import { LinkAsks, codeNotice, consentCard, linkedNotice, LINK_ASK_TTL_MS } from './cards'
import type { HumanAsk } from './service'

/**
 * 529 a r5. Rendering the pairing cards on the real app (two secondary instances paired over the local transport)
 * showed none of them: the attention policy classed each as `routine` and put it on the board, so the six-word check
 * never reached the human and pairing expired as a no. These run the cards through the REAL classifier and policy.
 */
const NOON = new Date(2026, 9, 31, 12, 0).getTime()
const NIGHT = new Date(2026, 9, 31, 23, 30).getTime()
function host(policy: Partial<AttentionPolicy> = {}, at = NOON) {
  const p: AttentionPolicy = { ...ATTENTION_DEFAULTS, offHours: { enabled: true, start: '22:00', end: '08:00' }, ...policy }
  return new AttentionPolicyHost({ policy: () => p, save: async () => {}, audit: () => {}, now: () => at, emitDigest: () => {} })
}
const pair: HumanAsk = { kind: 'pair', peerName: 'Windows PC', words: ['amber', 'canyon', 'delta', 'ember', 'falcon', 'harbor'], fingerprint: '3f9a 21c0 77be', role: 'answer', via: 'local' }
const share: HumanAsk = { kind: 'share', peerName: 'Studio Mac', projects: [{ id: 'p1', name: 'Windows build' }] }
const rule = (channel: AttentionRule['channel']): AttentionRule[] => [{ id: `r-${channel}`, match: { class: 'permission' }, channel, until: null, by: 'human', createdAt: 1, hits: 0 }]

describe('529 a r5: the link cards reach the human', () => {
  it.each([['pair', pair], ['share', share]] as const)('the %s consent card is shown now, with only its two buttons', (_k, ask) => {
    const card = consentCard(ask, 'abc')
    expect(classifyToast(card)).toMatchObject({ class: 'permission', local: false, humanAction: { rule: 'human:link-consent', urgent: true } })
    const r = host().apply(card)
    expect(r.decision).toMatchObject({ channel: 'now', rule: 'human:link-consent' })
    expect(r.payload!.quiet).toBeUndefined()
    expect(r.payload!.actions!.map((a) => a.action)).toEqual(['link:yes:abc', 'link:no:abc'])
  })

  it('Focus and off-hours still show a consent card (the human is pairing right now)', () => {
    expect(host({ mode: 'focus' }).apply(consentCard(pair, 'a')).decision).toMatchObject({ channel: 'now' })
    expect(host({}, NIGHT).apply(consentCard(pair, 'a')).decision).toMatchObject({ channel: 'now' })
  })

  it('the code notice is shown now, without an OS banner, for exactly as long as the code works', () => {
    const card = codeNotice('482-8SF-XC4', NOON + 600_000, NOON)
    expect(classifyToast(card).humanAction).toEqual({ rule: 'human:link-code', urgent: true })
    const r = host().apply(card)
    expect(r.decision).toMatchObject({ channel: 'now', rule: 'human:link-code' })
    expect(r.payload).toMatchObject({ ttlMs: 600_000, nativeFallback: false, title: 'Workspace link code: 482-8SF-XC4' })
  })

  it('"Linked" names no tool and is shown as a confirmation', () => {
    const card = linkedNotice('Windows PC')
    expect(`${card.title} ${card.detail}`).not.toMatch(/workspace\.|selectProjects|\(/)
    expect(host().apply(card).decision).toMatchObject({ channel: 'now', rule: 'ui-confirmation' })
  })
})

describe('529 a r5 (lead addition a): nothing else can pass for a link card', () => {
  const yes = { label: 'Words match: link', action: 'link:yes:guess' }
  it('the yes button alone, the stamp alone, or either with an agent behind it admits nothing', () => {
    const base = { severity: 'warn' as const, title: 'Link with "PC"?', ttlMs: 0 }
    expect(classifyToast({ ...base, actions: [yes] }).humanAction).toBeUndefined()
    expect(classifyToast({ ...base, linkHuman: 'consent' }).humanAction).toBeUndefined()
    expect(classifyToast({ ...base, linkHuman: 'consent', actions: [yes], agentNotice: { kind: 'routine', sessionId: 's1' } }).humanAction).toBeUndefined()
    expect(classifyToast({ ...base, linkHuman: 'code', actions: [yes] }).humanAction).toBeUndefined()
    expect(classifyToast({ ...base, linkHuman: 'code', agentNotice: { kind: 'routine', sessionId: 's1' } }).humanAction).toBeUndefined()
    expect(host().apply({ ...base, actions: [yes] }).decision.channel).toBe('board')
  })
})

describe('529 a r5 (lead addition b): an ask is yes only by the human\'s click; otherwise it waits or expires as no', () => {
  afterEach(() => { vi.useRealTimers() })
  const asks = (push: (c: unknown) => void = () => {}) => { let n = 0; return new LinkAsks({ push, newId: () => `id${++n}` }) }

  it('unanswered: no after 10 minutes, and not a moment before', async () => {
    vi.useFakeTimers()
    const a = asks()
    let out: boolean | undefined
    void a.ask(pair).then((v) => { out = v })
    await vi.advanceTimersByTimeAsync(LINK_ASK_TTL_MS - 1)
    expect(out).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toBe(false)
    expect(a.pending()).toBe(0)
  })

  it('the human\'s yes resolves it once; a late or repeated answer changes nothing', async () => {
    vi.useFakeTimers()
    const cards: Array<{ actions?: Array<{ action: string }> }> = []
    const a = asks((c) => cards.push(c as never))
    const p = a.ask(share)
    const id = cards[0].actions![0].action.slice('link:yes:'.length)
    a.answer(id, true)
    a.answer(id, false)
    await expect(p).resolves.toBe(true)
    const q = a.ask(pair)
    await vi.advanceTimersByTimeAsync(LINK_ASK_TTL_MS)
    a.answer('id2', true)
    await expect(q).resolves.toBe(false)
  })

  it('a card the human\'s rule mutes, or that cannot be raised, still expires as no, never yes', async () => {
    vi.useFakeTimers()
    const muted = host({ rules: rule('mute') })
    let applied: unknown = 'unset'
    const a = asks((c) => { applied = muted.apply(c as never).payload })
    const p = a.ask(pair)
    expect(applied).toBeNull()
    const broken = asks(() => { throw new Error('no window') })
    const q = broken.ask(pair)
    await vi.advanceTimersByTimeAsync(LINK_ASK_TTL_MS)
    await expect(p).resolves.toBe(false)
    await expect(q).resolves.toBe(false)
  })

  it('in Focus or off-hours it is shown (never deferred into a silent yes), and a digest rule cannot digest it', () => {
    expect(host({ mode: 'focus' }).apply(consentCard(share, 'x')).decision.channel).toBe('now')
    expect(host({ rules: rule('digest') }).apply(consentCard(share, 'x')).decision.channel).toBe('next-sitting')
  })
})
