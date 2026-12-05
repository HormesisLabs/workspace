import { describe, it, expect } from 'vitest'
import { ATTENTION_DEFAULTS, decideAttention, defaultChannel, inOffHours, matchRule, parseRuleInput, pruneRules, type AttentionItem, type AttentionPolicy, type AttentionRule } from './attention-policy'

/** Attention policy (docs/PLAN-ATTENTION.md): channel per item by rules, mode, off-hours, defaults. */

const NOW = Date.UTC(2026, 8, 18, 12, 0) // local-time tests pass an explicit Date
const day = (h: number, m = 0) => { const d = new Date(2026, 8, 18, h, m); return d }
const item = (over: Partial<AttentionItem> = {}): AttentionItem => ({ class: 'question', source: { projectId: 'hw', paneId: 'p-pm', laneId: null }, humanAction: { rule: over.class === 'permission' ? 'human:native-permission' : 'human:test', urgent: true }, ...over })
const rule = (over: Partial<AttentionRule> & { match: AttentionRule['match'] }): AttentionRule => ({ id: 'r', channel: 'digest', createdAt: NOW - 1000, hits: 0, ...over })
const pol = (over: Partial<AttentionPolicy> = {}): AttentionPolicy => ({ ...ATTENTION_DEFAULTS, offHours: { enabled: false, start: '22:00', end: '08:00' }, ...over })

describe('defaults (the brief)', () => {
  it('permission/escalation/question/health-red/publish → now; judge/parked/failure → next-sitting; release/health-amber → digest; lane/routine → board', () => {
    const d = (i: Partial<AttentionItem>) => defaultChannel(item(i)).channel
    expect([d({ class: 'permission' }), d({ class: 'escalation' }), d({ class: 'question' }), d({ class: 'health', red: true }), d({ class: 'release', published: true })]).toEqual(['now', 'board', 'board', 'digest', 'digest'])
    expect([d({ class: 'judge' }), d({ class: 'parked' }), d({ class: 'failure' })]).toEqual(['next-sitting', 'board', 'digest'])
    expect([d({ class: 'release' }), d({ class: 'health' })]).toEqual(['digest', 'digest'])
    expect([d({ class: 'lane' }), d({ class: 'routine' })]).toEqual(['board', 'board'])
  })
})

describe('rule precedence and expiry', () => {
  it('most specific wins (lane/pane over project over class), then the newest; expired rules never match', () => {
    const rules = [
      rule({ id: 'class', match: { class: 'question' }, channel: 'digest' }),
      rule({ id: 'project', match: { class: 'question', projectId: 'hw' }, channel: 'board' }),
      rule({ id: 'pane', match: { class: 'question', paneId: 'p-pm' }, channel: 'mute' }),
      rule({ id: 'expired', match: { class: 'question', paneId: 'p-pm', projectId: 'hw' }, channel: 'now', until: NOW - 1 }),
    ]
    expect(matchRule(item(), rules, NOW)?.id).toBe('pane')
    expect(matchRule(item({ source: { projectId: 'hw', paneId: 'other' } }), rules, NOW)?.id).toBe('project')
    expect(matchRule(item({ source: { projectId: 'bb', paneId: 'other' } }), rules, NOW)?.id).toBe('class')
    expect(matchRule(item({ class: 'lane' }), rules, NOW)).toBeNull()
    const newer = [rule({ id: 'a', match: { class: 'lane' }, channel: 'digest', createdAt: 1 }), rule({ id: 'b', match: { class: 'lane' }, channel: 'now', createdAt: 2 })]
    expect(matchRule(item({ class: 'lane' }), newer, NOW)?.id).toBe('b')
    expect(pruneRules(rules, NOW).map((r) => r.id)).toEqual(['class', 'project', 'pane'])
  })

  it('a rule sets the channel and the why names it; permissions are never quieter than now', () => {
    const p = pol({ rules: [rule({ id: 'q', match: { class: 'question', projectId: 'hw' }, channel: 'digest', until: NOW + 3_600_000 })] })
    const d = decideAttention(item(), p, NOW, day(12))
    expect(d).toMatchObject({ channel: 'digest', rule: 'q', mode: 'normal', offHours: false })
    expect(d.why).toMatch(/^your rule: questions → digest \(this project until \d\d:\d\d\)/)
    const perm = decideAttention(item({ class: 'permission' }), pol({ rules: [rule({ id: 'p', match: { class: 'permission' }, channel: 'mute' })] }), NOW, day(12))
    expect(perm).toMatchObject({ channel: 'now', rule: 'permission' })
  })
})

describe('modes and off-hours', () => {
  it('focus: only now-class items that are permission/escalation/question interrupt; the rest of now waits for the next sitting', () => {
    const p = pol({ mode: 'focus' })
    expect(decideAttention(item({ class: 'health', red: true, humanAction: undefined }), p, NOW, day(12))).toMatchObject({ channel: 'digest', rule: 'default:health' })
    expect(decideAttention(item({ class: 'escalation' }), p, NOW, day(12)).channel).toBe('now')
    expect(decideAttention(item({ class: 'permission' }), p, NOW, day(12)).channel).toBe('now')
    // An agent stopped on a question is blocked until it is answered; Focus
    // does not make that wait cheaper (founder.178).
    expect(decideAttention(item(), p, NOW, day(12)).channel).toBe('now')
    expect(decideAttention(item({ class: 'lane', humanAction: undefined }), p, NOW, day(12)).channel).toBe('board')
  })

  it('sitting: queued and digest items come now (in-app); board and mute stay', () => {
    const p = pol({ mode: 'sitting' })
    expect(decideAttention(item({ class: 'judge', humanAction: { rule: 'human:judge', urgent: false } }), p, NOW, day(12))).toMatchObject({ channel: 'now', rule: 'mode:sitting(human:judge)' })
    expect(decideAttention(item({ class: 'release', humanAction: undefined }), p, NOW, day(12)).channel).toBe('digest')
    expect(decideAttention(item({ class: 'lane', humanAction: undefined }), p, NOW, day(12)).channel).toBe('board')
    expect(decideAttention(item(), pol({ mode: 'sitting', rules: [rule({ id: 'm', match: { class: 'question' }, channel: 'mute' })] }), NOW, day(12)).channel).toBe('mute')
  })

  it('off-hours (22:00–08:00, crossing midnight): only permission, escalation and question interrupt; the why says so', () => {
    const off = { enabled: true, start: '22:00', end: '08:00' }
    expect(inOffHours(off, day(23))).toBe(true); expect(inOffHours(off, day(3))).toBe(true); expect(inOffHours(off, day(8))).toBe(false); expect(inOffHours(off, day(12))).toBe(false)
    expect(inOffHours({ ...off, enabled: false }, day(23))).toBe(false)
    expect(inOffHours({ enabled: true, start: '09:00', end: '17:00' }, day(12))).toBe(true)
    const p = pol({ offHours: off })
    const h = decideAttention(item({ class: 'health', red: true, humanAction: undefined }), p, NOW, day(23))
    expect(h).toMatchObject({ channel: 'digest', rule: 'default:health', offHours: true })
    expect(h.why).toMatch(/health|Health/)
    expect(decideAttention(item({ class: 'escalation' }), p, NOW, day(23)).channel).toBe('now')
    expect(decideAttention(item({ class: 'permission' }), p, NOW, day(23)).channel).toBe('now')
  })

  /**
   * founder.178. Reclassifying AskUserQuestion from `permission` to `question`
   * was a WORDING fix, and it silently moved DELIVERY too: `question` was in
   * neither HARD_NOW nor OFF_HOURS_PASS, so an agent that stopped on a question
   * at night reached the founder only at his next sitting — and stayed blocked
   * the whole time. These pin the urgency that was there before the rename.
   */
  it('a question still reaches the human at 23:30 and in Focus — but a rule of theirs can still defer it', () => {
    const off = { enabled: true, start: '22:00', end: '08:00' }
    expect(decideAttention(item(), pol({ offHours: off }), NOW, day(23, 30)).channel).toBe('now')
    expect(decideAttention(item(), pol({ mode: 'focus' }), NOW, day(12)).channel).toBe('now')
    expect(decideAttention(item(), pol({ mode: 'focus', offHours: off }), NOW, day(23, 30)).channel).toBe('now')
    // The difference from HARD_NOW, and the reason it is not in HARD_NOW: a
    // permission ignores the human's own rules; a question obeys them.
    const muted = pol({ offHours: off, rules: [rule({ id: 'q-mute', match: { class: 'question' }, channel: 'mute' })] })
    expect(decideAttention(item(), muted, NOW, day(23, 30)).channel).toBe('mute')
    expect(decideAttention(item({ class: 'permission' }), muted, NOW, day(23, 30)).channel).toBe('now')
    const deferred = pol({ rules: [rule({ id: 'q-later', match: { class: 'question' }, channel: 'next-sitting' })] })
    expect(decideAttention(item(), deferred, NOW, day(23, 30)).channel).toBe('next-sitting')
  })
})

describe('rule input', () => {
  it('parses class/channel/scope/for; refuses junk', () => {
    expect(parseRuleInput({ class: 'lane', channel: 'digest', projectId: 'hw', for: '2h' }, NOW, 'human')).toEqual({ match: { class: 'lane', projectId: 'hw' }, channel: 'digest', until: NOW + 2 * 3_600_000, by: 'human' })
    expect(parseRuleInput({ class: 'question', channel: 'mute', paneId: 'p', for: 'today' }, NOW, 'x')!.until).toBeGreaterThan(NOW)
    expect(parseRuleInput({ class: 'question', channel: 'board' }, NOW, 'x')!.until).toBeNull()
    expect(parseRuleInput({ class: 'nope', channel: 'board' }, NOW, 'x')).toBeNull()
    expect(parseRuleInput({ class: 'lane', channel: 'later' }, NOW, 'x')).toBeNull()
    expect(parseRuleInput({ class: 'lane', channel: 'digest', for: 'sometime' }, NOW, 'x')).toBeNull()
  })
})
