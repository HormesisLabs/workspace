import { describe, expect, it } from 'vitest'
import { judgeOptionPictures, normalizeJudgeRequest, pickLetter, validateJudgeDecision, type JudgeCard } from './judge'

/**
 * 359 (founder, 7 Oct: "agent decides are confusing a lot of times. They'll show me 5 images and ask option a b c, hard to
 * track which is which"): a pick option names the picture that IS it, and a card whose options and pictures are not tied
 * together is refused.
 */

const img = (n: number, label?: string) => ({ kind: 'image', path: `/r/shot-${n}.png`, ...(label ? { label } : {}) })
const post = (artifacts: unknown[], choices: unknown) => normalizeJudgeRequest({ title: 'Home layout', artifacts, choices })

describe('359: pick options bound to their pictures', () => {
  it('REFUSES 2+ options over 2+ images when the options do not say which picture is which (the founder\'s card)', () => {
    const r = post([img(1), img(2), img(3), img(4), img(5)], { pick: ['A', 'B', 'C'] })
    expect(r.ok).toBe(false)
    const error = !r.ok ? r.error : ''
    expect(error).toMatch(/5 pictures and 3 options/)
    expect(error).toMatch(/"A", "B", "C" do not say which picture/)
    expect(error).toMatch(/Bind every option to its picture: choices: \{ pick: \[\{ label: "A", artifact: 0 \}/)
    expect(error).toMatch(/artifact: null/)
    expect(error).toMatch(/not "Option A"/)
    // the array forms are held to the same rule
    expect(post([img(1), img(2)], ['A', 'B']).ok).toBe(false)
    expect(post([img(1), img(2)], ['reject', { pick: { options: ['A', 'B'] } }]).ok).toBe(false)
    // one option left unbound is enough to refuse, and is named
    const partly = post([img(1), img(2)], { pick: [{ label: 'Two columns', artifact: 0 }, 'Dense grid'] })
    expect(!partly.ok && partly.error).toMatch(/"Dense grid" does not say which picture is it/)
  })

  it('binds by index: the labels stay plain strings, pickInfo carries each option\'s picture and note', () => {
    const r = post([img(1), img(2), img(3, 'today')], { pick: [{ label: 'Two columns', artifact: 1, note: 'roomier' }, { label: 'Dense grid', artifact: 0 }] })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.choices).toEqual({ approve: false, reject: false, pick: ['Two columns', 'Dense grid'], pickInfo: { 'Two columns': { artifact: 1, note: 'roomier' }, 'Dense grid': { artifact: 0 } } })
    expect(r.value.artifacts).toHaveLength(3)
  })

  it('binds an inline picture: appended to the artifacts (labelled like its option), and counted in the 12 cap', () => {
    const r = post([{ kind: 'markdown', text: 'why' }], { pick: [{ label: 'Light', artifact: { kind: 'image', path: '/r/l.png' } }, { label: 'Dark', artifact: { path: '/r/d.png' } }] })
    expect(r.ok && r.value.artifacts).toEqual([{ kind: 'markdown', text: 'why', label: undefined }, { kind: 'image', path: '/r/l.png', label: 'Light' }, { kind: 'image', path: '/r/d.png', label: 'Dark' }])
    expect(r.ok && r.value.choices.pickInfo).toEqual({ Light: { artifact: 1 }, Dark: { artifact: 2 } })
    const full = post(Array.from({ length: 11 }, (_, i) => ({ kind: 'file', path: `/r/f${i}.txt` })), { pick: [{ label: 'A1', artifact: { path: '/r/a.png' } }, { label: 'B1', artifact: { path: '/r/b.png' } }] })
    expect(!full.ok && full.error).toMatch(/at most 12 artifacts, counting the options' inline pictures/)
    expect(post([img(1)], { pick: [{ label: 'X', artifact: { kind: 'file', path: '/r/x.txt' } }, 'Y'] })).toMatchObject({ ok: false, error: expect.stringContaining('"X": its artifact must be an image') })
  })

  it('a plain label binds by itself to the one image labelled like it; images no option takes are Context', () => {
    const r = post([img(1, 'Two columns'), img(2, 'dense  GRID'), img(3, 'Today')], { pick: ['Two columns', 'Dense grid'] })
    expect(r.ok && r.value.choices.pickInfo).toEqual({ 'Two columns': { artifact: 0 }, 'Dense grid': { artifact: 1 } })
    // two images labelled like one option: ambiguous, so it does not bind, and the card is refused
    expect(post([img(1, 'A'), img(2, 'A')], { pick: ['A', 'B'] }).ok).toBe(false)
  })

  it('validates every reference: a missing index, a non-image, two options on one picture, a bad index', () => {
    expect(post([img(1), img(2)], { pick: [{ label: 'A1', artifact: 0 }, { label: 'B1', artifact: 2 }] })).toMatchObject({ ok: false, error: 'pick option "B1": artifact 2 does not exist (this card has 2 artifacts, numbered from 0)' })
    expect(post([img(1), { kind: 'file', path: '/r/x.txt' }], { pick: [{ label: 'A1', artifact: 0 }, { label: 'B1', artifact: 1 }] })).toMatchObject({ ok: false, error: expect.stringContaining('artifact 1 is a file, not an image') })
    expect(post([img(1), img(2)], { pick: [{ label: 'A1', artifact: 0 }, { label: 'B1', artifact: 0 }] })).toMatchObject({ ok: false, error: expect.stringContaining('both name artifact 0') })
    expect(post([img(1), img(2)], { pick: [{ label: 'A1', artifact: -1 }, { label: 'B1', artifact: 1.5 }] })).toMatchObject({ ok: false, error: expect.stringContaining("artifact must be an artifact's index") })
    expect(post([img(1)], { pick: [{ artifact: 0 }, 'B'] })).toMatchObject({ ok: false, error: expect.stringContaining('needs a label') })
    expect(post([img(1)], { pick: [{ label: 'A', artifact: 0 }, { label: 'A' }] })).toMatchObject({ ok: false, error: 'pick option "A" is given twice' })
  })

  it('artifact: null says on purpose that an option has no picture (the card is accepted)', () => {
    const r = post([img(1), img(2)], { pick: [{ label: 'Two columns', artifact: 0 }, { label: 'Dense grid', artifact: 1 }, { label: 'Keep today\'s', artifact: null }] })
    expect(r.ok && r.value.choices.pickInfo).toEqual({ 'Two columns': { artifact: 0 }, 'Dense grid': { artifact: 1 } })
  })

  it('at most 4 options when they show pictures; recommended marks the default pick (one only, never disabled)', () => {
    const five = post([1, 2, 3, 4, 5].map(n => img(n)), { pick: [1, 2, 3, 4, 5].map(n => ({ label: `L${n}`, artifact: n - 1 })) })
    expect(!five.ok && five.error).toMatch(/at most 4 options .* this one has 5/)
    const r = post([img(1), img(2)], { pick: [{ label: 'Two columns', artifact: 0 }, { label: 'Dense grid', artifact: 1, recommended: true }] })
    expect(r.ok && r.value.choices.defaultPick).toBe('Dense grid')
    expect(post([img(1), img(2)], { pick: [{ label: 'A1', artifact: 0, recommended: true }, { label: 'B1', artifact: 1, recommended: true }] })).toMatchObject({ ok: false, error: expect.stringContaining('only one option can be recommended') })
    expect(post([img(1), img(2)], { defaultPick: 'A1', pick: [{ label: 'A1', artifact: 0 }, { label: 'B1', artifact: 1, recommended: true }] })).toMatchObject({ ok: false, error: expect.stringContaining('differ') })
    expect(post([img(1), img(2)], { disabled: { B1: 'no' }, pick: [{ label: 'A1', artifact: 0 }, { label: 'B1', artifact: 1, recommended: true }] })).toMatchObject({ ok: false, error: expect.stringContaining('is disabled') })
  })

  it('accepts option objects in the array form too', () => {
    const r = post([img(1), img(2)], ['reject', { label: 'Two columns', artifact: 0 }, { pick: [{ label: 'Dense grid', artifact: 1 }] }])
    expect(r.ok && r.value.choices).toMatchObject({ approve: false, reject: true, pick: ['Two columns', 'Dense grid'], pickInfo: { 'Two columns': { artifact: 0 }, 'Dense grid': { artifact: 1 } } })
  })

  it('OLD string picks still work where there are no pictures to tell apart (no pickInfo, unchanged shape)', () => {
    expect(post([img(1)], { pick: ['A', 'B'] })).toMatchObject({ ok: true, value: { choices: { approve: false, reject: false, pick: ['A', 'B'] } } })
    const one = post([img(1)], { pick: ['A', 'B'] })
    expect(one.ok && 'pickInfo' in one.value.choices).toBe(false)
    expect(post([{ kind: 'markdown', text: 'x' }], ['Ship', 'Hold']).ok).toBe(true)
    // a before/after pair with picks is not a pile of loose pictures: unchanged
    expect(post([{ kind: 'pair', before: '/b.png', after: '/a.png', beforeLabel: 'Ship', afterLabel: 'Hold' }], { pick: ['Ship', 'Hold'] }).ok).toBe(true)
    // one picture, many options (e.g. "which colour for this?"): nothing to confuse, accepted
    expect(post([img(1)], { pick: ['Gold', 'Blue', 'Green'] }).ok).toBe(true)
  })
})

const card = (over: Partial<JudgeCard>): JudgeCard => ({
  id: 'c', key: null, version: 1, supersedes: null, supersededBy: null, title: 't', question: 'q', artifacts: [],
  choices: { approve: false, reject: false, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: '2026-10-07T00:00:00Z',
  provenance: { paneId: null, sessionId: null, tabId: null, agentName: null, provider: null, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const snap = (n: number, label?: string) => ({ kind: 'image' as const, source: `/r/${n}.png`, snapshot: `/ud/${n}.png`, label })

describe('359: judgeOptionPictures (what the card renders)', () => {
  it('options in pick order with their letters and pictures; every other artifact is Context', () => {
    const c = card({ artifacts: [snap(1, 'today'), snap(2), snap(3)], choices: { approve: false, reject: false, pick: ['Two columns', 'Dense grid', 'Keep'], pickInfo: { 'Two columns': { artifact: 2, note: 'roomier' }, 'Dense grid': { artifact: 1 } } } })
    expect(judgeOptionPictures(c)).toEqual({
      options: [{ label: 'Two columns', letter: 'A', artifact: 2, note: 'roomier' }, { label: 'Dense grid', letter: 'B', artifact: 1 }, { label: 'Keep', letter: 'C', artifact: null }],
      context: [0],
    })
  })
  it('null for a card with no option pictures (every card before 359), so it renders as before', () => {
    expect(judgeOptionPictures(card({ artifacts: [snap(1)], choices: { approve: false, reject: false, pick: ['A', 'B'] } }))).toBeNull()
    expect(judgeOptionPictures(card({ artifacts: [snap(1)], choices: { approve: false, reject: false, pick: ['A', 'B'], pickInfo: { A: { note: 'n' } } } }))).toBeNull()
  })
  it('the decision is still the plain label', () => {
    const c = card({ artifacts: [snap(1), snap(2)], choices: { approve: false, reject: false, pick: ['Two columns', 'Dense grid'], pickInfo: { 'Two columns': { artifact: 0 }, 'Dense grid': { artifact: 1 } } } })
    expect(validateJudgeDecision(c, { choice: 'pick', pick: 'Dense grid' })).toEqual({ ok: true, decision: { choice: 'pick', pick: 'Dense grid', comment: undefined } })
  })
  it('letters run A, B, C, D', () => {
    expect([0, 1, 2, 3].map(pickLetter)).toEqual(['A', 'B', 'C', 'D'])
  })
})
