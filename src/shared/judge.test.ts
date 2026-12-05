import { describe, expect, it } from 'vitest'
import { isLocalUrl, judgeChoiceLabels, judgeGateStatus, normalizeJudgeRequest, pairSideFor, validateJudgeDecision, type JudgeCard } from './judge'

describe('normalizeJudgeRequest', () => {
  it('needs a title and at least one artifact', () => {
    expect(normalizeJudgeRequest({})).toMatchObject({ ok: false })
    expect(normalizeJudgeRequest({ title: 'x', choices: { approve: true, reject: true } })).toMatchObject({ ok: false, error: expect.stringContaining('artifact') })
  })
  it('defaults question to title; choices are REQUIRED (GUIDELINES §33: no choice = a notice, not a card)', () => {
    const none = normalizeJudgeRequest({ title: 'Export menu', artifacts: [{ kind: 'image', path: '/a/b.png' }] })
    expect(none.ok).toBe(false); expect(!none.ok && none.error).toMatch(/choices: required/)
    const r = normalizeJudgeRequest({ title: 'Export menu', artifacts: [{ kind: 'image', path: '/a/b.png' }], choices: { approve: true, reject: true } })
    expect(r.ok && r.value.question).toBe('Export menu')
    expect(r.ok && r.value.choices).toEqual({ approve: true, reject: true, pick: [] })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'image', path: '/a.png' }], choices: { approve: false, reject: false } }).ok).toBe(false)
  })
  it('infers artifact kinds from the shape', () => {
    const r = normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/b.png', after: '/a.png' }, { path: '/doc.md' }, { path: '/x.pdf' }, { url: 'http://localhost:3000/x' }], choices: { approve: true, reject: true } })
    expect(r.ok && r.value.artifacts.map(a => a.kind)).toEqual(['pair', 'markdown', 'file', 'url'])
  })
  it('accepts inline markdown ({kind:"markdown", text}); refuses empty text or text over the cap', () => {
    const r = normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: '# hi', label: 'The request' }], choices: { approve: true, reject: true } })
    expect(r.ok && r.value.artifacts).toEqual([{ kind: 'markdown', text: '# hi', label: 'The request' }])
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: '  ' }], choices: { approve: true, reject: true } })).toMatchObject({ ok: false, error: expect.stringContaining('path or text') })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: 'x'.repeat(16_001) }], choices: { approve: true, reject: true } })).toMatchObject({ ok: false, error: expect.stringContaining('too long') })
  })
  it('refuses a non-image image, a remote url and a lone pick option', () => {
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'image', path: '/a.pdf' }], choices: { approve: true, reject: true } })).toMatchObject({ ok: false })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'url', url: 'https://example.com' }], choices: { approve: true, reject: true } })).toMatchObject({ ok: false, error: expect.stringContaining('local') })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ path: '/a.png' }], choices: { pick: ['A'] } })).toMatchObject({ ok: false })
  })
  it('accepts the array form of choices', () => {
    const r = normalizeJudgeRequest({ title: 't', artifacts: [{ path: '/a.png' }], choices: ['reject', { pick: ['A', 'B'] }] })
    expect(r.ok && r.value.choices).toEqual({ approve: false, reject: true, pick: ['A', 'B'] })
  })
  it('normalises expiresAt to ISO and refuses garbage', () => {
    const r = normalizeJudgeRequest({ title: 't', artifacts: [{ path: '/a.png' }], expiresAt: '2026-09-15T12:00:00Z', choices: { approve: true, reject: true } })
    expect(r.ok && r.value.expiresAt).toBe('2026-09-15T12:00:00.000Z')
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ path: '/a.png' }], expiresAt: 'soon', choices: { approve: true, reject: true } })).toMatchObject({ ok: false })
  })
})

describe('P-V5: a pair of two documents', () => {
  const ok = { approve: true, reject: true }
  it('accepts two documents (md/markdown/txt) with side labels and choice links; two images still work', () => {
    const r = normalizeJudgeRequest({ title: 'Send?', artifacts: [{ kind: 'pair', before: '/t/ticket.txt', after: '/t/draft.md', beforeLabel: 'Ticket', afterLabel: 'Draft reply', afterChoice: 'approve' }], choices: ok })
    expect(r.ok && r.value.artifacts).toEqual([{ kind: 'pair', before: '/t/ticket.txt', after: '/t/draft.md', beforeLabel: 'Ticket', afterLabel: 'Draft reply', afterChoice: 'approve' }])
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/a.MARKDOWN', after: '/b.md' }], choices: ok }).ok).toBe(true)
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/b.png', after: '/a.png' }], choices: ok }).ok).toBe(true)
  })
  it('founder, on the 214 card: "some image as well" — an image next to a document is accepted; other files are refused', () => {
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/ticket.png', after: '/draft.md' }], choices: ok }).ok).toBe(true)
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/b.pdf', after: '/a.md' }], choices: ok })).toMatchObject({ ok: false, error: expect.stringContaining('an image') })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/b.pdf', after: '/a.pdf' }], choices: ok })).toMatchObject({ ok: false })
  })
  it('a choice link must name a choice the card offers', () => {
    const pick = { approve: false, reject: false, pick: ['Release', 'Hold'] }
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/r.md', after: '/h.md', beforeChoice: 'Release' }], choices: pick }).ok).toBe(true)
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ before: '/r.md', after: '/h.md', beforeChoice: 'approve' }], choices: pick })).toMatchObject({ ok: false, error: expect.stringContaining('not a choice') })
  })
  it('pairSideFor: an explicit link wins; else a side labelled as the pick option; approve never links by label', () => {
    const choices = { pick: ['Release', 'Hold'] }
    expect(pairSideFor({ beforeLabel: 'Release', afterLabel: 'Hold' }, 'Hold', choices)).toBe('after')
    expect(pairSideFor({ beforeLabel: 'Release', afterLabel: 'Hold' }, 'Release', choices)).toBe('before')
    expect(pairSideFor({ beforeLabel: 'Hold', afterLabel: 'x', afterChoice: 'Hold' }, 'Hold', choices)).toBe('after')
    expect(pairSideFor({ beforeLabel: 'Ticket', afterLabel: 'Draft', afterChoice: 'approve' }, 'approve', { pick: [] })).toBe('after')
    expect(pairSideFor({ beforeLabel: 'Ticket', afterLabel: 'approve' }, 'approve', { pick: [] })).toBeNull()
    expect(pairSideFor({ beforeLabel: 'Ticket', afterLabel: 'Draft' }, 'reject', { pick: [] })).toBeNull()
  })
})

describe('isLocalUrl', () => {
  it.each(['http://localhost:5173/', 'http://127.0.0.1:7020/x', 'http://[::1]/', 'file:///tmp/a.html', 'http://app.localhost/'])('%s is local', (u) => expect(isLocalUrl(u)).toBe(true))
  it.each(['https://birdbite.app', 'http://10.0.0.5/', 'javascript:alert(1)', 'not a url'])('%s is not', (u) => expect(isLocalUrl(u)).toBe(false))
})

describe('decision and gate helpers', () => {
  const base: JudgeCard = {
    id: 'c', key: null, version: 1, supersedes: null, supersededBy: null, title: 't', question: 'q', artifacts: [],
    choices: { approve: true, reject: true, pick: ['A', 'B'] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: 't',
    provenance: { paneId: null, sessionId: null, tabId: null, agentName: null, provider: null, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
    state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [],
  }
  it('labels choices in decision order', () => {
    expect(judgeChoiceLabels(base.choices)).toEqual(['Approve', 'Reject', 'A', 'B'])
  })
  it('158: disabled picks carry a reason and cannot be decided; the default pick must be an enabled option; the accounts artifact is bounded', () => {
    const v = normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'accounts', to: { id: 'a', label: 'A', email: 'a@x', weekLeftPercent: 195.4, resetsAt: 5, agents: 2.7, signedInJustNow: true }, from: null, fact: 'f' }], choices: { approve: false, reject: false, pick: ['Use A', 'Go back to B'], disabled: { 'Go back to B': 'B has 0 % left' }, defaultPick: 'Use A' } })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.value.choices).toEqual({ approve: false, reject: false, pick: ['Use A', 'Go back to B'], disabled: { 'Go back to B': 'B has 0 % left' }, defaultPick: 'Use A' })
    expect(v.value.artifacts[0]).toEqual({ kind: 'accounts', from: null, to: { id: 'a', label: 'A', email: 'a@x', plan: null, weekLeftPercent: 100, resetsAt: 5, stale: false, agents: 2, signedInJustNow: true, signedInNowhere: false }, fact: 'f', label: undefined })
    const card: JudgeCard = { ...base, choices: v.value.choices }
    expect(validateJudgeDecision(card, { choice: 'pick', pick: 'Go back to B' })).toMatchObject({ ok: false, error: /cannot be picked: B has 0 % left/ })
    expect(validateJudgeDecision(card, { choice: 'pick', pick: 'Use A' }).ok).toBe(true)
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: 'x' }], choices: { pick: ['A', 'B'], disabled: { C: 'why' } } })).toMatchObject({ ok: false, error: /disabled names "C"/ })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: 'x' }], choices: { approve: false, reject: false, pick: ['A', 'B'], disabled: { A: 'a', B: 'b' } } })).toMatchObject({ ok: false, error: /every pick option is disabled/ })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'markdown', text: 'x' }], choices: { pick: ['A', 'B'], disabled: { A: 'a' }, defaultPick: 'A' } })).toMatchObject({ ok: false, error: /defaultPick "A" is disabled/ })
    expect(normalizeJudgeRequest({ title: 't', artifacts: [{ kind: 'accounts', to: { id: 'a' }, fact: 'f' }], choices: { approve: true, reject: true } })).toMatchObject({ ok: false, error: /accounts artifact needs `to`/ })
  })
  it('a pick counts as approved for gates; any newer version voids the gate (R4)', () => {
    expect(judgeGateStatus({ state: 'picked', supersededBy: null })).toBe('approved')
    expect(judgeGateStatus({ state: 'superseded', supersededBy: 'v2' })).toBe('superseded')
    expect(judgeGateStatus({ state: 'pending', supersededBy: null })).toBe('pending')
    expect(judgeGateStatus({ state: 'approved', supersededBy: 'v2' })).toBe('superseded')
  })
  it('validates against the card', () => {
    expect(validateJudgeDecision(base, { choice: 'pick', pick: 'A' })).toMatchObject({ ok: true, decision: { choice: 'pick', pick: 'A' } })
    expect(validateJudgeDecision({ ...base, state: 'expired' }, { choice: 'approve' })).toMatchObject({ ok: false })
    expect(validateJudgeDecision(base, { choice: 'maybe' })).toMatchObject({ ok: false })
  })
})

describe('pick choices in every documented form (judge-pick, founder A/B render)', () => {
  const req = (choices: unknown) => normalizeJudgeRequest({ title: 'A/B render', artifacts: [{ path: '/a.png' }], choices })
  it('accepts [{ pick: { options } }] — the form Ben G. posted — as a pick-only card', () => {
    expect(req([{ pick: { options: ['A', 'B'] } }])).toMatchObject({ ok: true, value: { choices: { approve: false, reject: false, pick: ['A', 'B'] } } })
  })
  it('accepts the shorthand ["A","B"] as a pick, and mixes with approve / reject', () => {
    expect(req(['A', 'B'])).toMatchObject({ ok: true, value: { choices: { approve: false, reject: false, pick: ['A', 'B'] } } })
    expect(req(['reject', 'A', 'B'])).toMatchObject({ ok: true, value: { choices: { approve: false, reject: true, pick: ['A', 'B'] } } })
  })
  it('accepts pick: { options } in the object form — pick-only unless approve / reject are asked for (234)', () => {
    expect(req({ pick: { options: ['A', 'B'] } })).toMatchObject({ ok: true, value: { choices: { approve: false, reject: false, pick: ['A', 'B'] } } })
    expect(req({ pick: ['A', 'B'], approve: true })).toMatchObject({ ok: true, value: { choices: { approve: true, reject: false, pick: ['A', 'B'] } } })
    expect(req({ approve: false, reject: false, pick: ['A', 'B'] })).toMatchObject({ ok: true, value: { choices: { approve: false, reject: false, pick: ['A', 'B'] } } })
  })
  it('still refuses junk with a message that names the accepted forms', () => {
    const bad = req([{ nope: 1 }])
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.error).toMatch(/unknown choice.*\{ pick: \["A","B"\] \}/)
    expect(req({ pick: 'A' })).toMatchObject({ ok: false, error: 'pick must be ["A","B"], [{ label: "A", artifact: 0 }, …] or { options: ["A","B"] }' })
    expect(req(['A'])).toMatchObject({ ok: false, error: 'pick needs at least two options' })
    expect(req([{ pick: { options: ['A', 'A'] } }])).toMatchObject({ ok: false })
  })
})
