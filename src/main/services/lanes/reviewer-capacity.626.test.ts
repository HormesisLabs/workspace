import { expect, it, vi } from 'vitest'
import { standingReviewerFor, type ReviewerCandidate, type StandingReviewerPorts } from './standing-reviewer'
import type { LaneRecord } from './schema'
const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
const lane = (id = 'a') => ({ id, project: 'p', base: '/repo', owner: party('author'), reviewer: party('pending') }) as LaneRecord
function rig(blocked = 'archived') {
  const reserved = new Set<string>()
  const candidates: ReviewerCandidate[] = [{ ...party('standing'), kind: 'codex', blocked }, { ...party('alternate'), kind: 'codex' }, { ...party('claude'), kind: 'claude' }]
  const p = { holderOf: () => 'standing', live: party, kindOf: (id: string) => id === 'author' || id === 'claude' ? 'claude' : 'codex',
    codexAvailable: () => true, spawn: vi.fn(async () => null), claim: vi.fn(), brief: vi.fn(),
    candidates: () => candidates, canSpawn: () => false,
    reserve: (id: string) => { if (reserved.has(id)) return false; reserved.add(id); return true },
  } as StandingReviewerPorts
  return { p, candidates }
}
it.each(['archived', 'asleep at live budget', 'account out of credit', 'busy', 'draft', 'dialog'])('skips standing reviewer: %s', async reason => {
  const { p } = rig(reason)
  expect(await standingReviewerFor(lane(), p)).toMatchObject({ ok: true, party: { paneId: 'alternate' } })
})
it('Codex at limit uses independent Claude and records why', async () => {
  const { p, candidates } = rig('Codex limit; resets 1234')
  candidates[1].blocked = 'Codex limit; resets 1234'
  expect(await standingReviewerFor(lane(), p)).toMatchObject({ ok: true, party: { paneId: 'claude' }, waiver: expect.stringContaining('Codex limit; resets 1234') })
})
it('never picks author and reserves one assignment per pane across concurrent lanes', async () => {
  const { p, candidates } = rig()
  candidates.unshift({ ...party('author'), kind: 'codex', blocked: '' })
  const results = await Promise.all([standingReviewerFor(lane('a'), p), standingReviewerFor(lane('b'), p)])
  expect(results.map(r => r.ok && r.party.paneId)).toEqual(['alternate', 'claude'])
})
it('falls back when the preferred provider spawn throws', async () => {
  const { p, candidates } = rig('unavailable')
  candidates[1].blocked = 'unavailable'
  p.canSpawn = kind => kind === 'codex'
  p.spawn = async () => { throw new Error('Codex launch failed') }
  expect(await standingReviewerFor(lane(), p)).toMatchObject({ ok: true, party: { paneId: 'claude' }, waiver: expect.stringContaining('Codex launch failed') })
})
