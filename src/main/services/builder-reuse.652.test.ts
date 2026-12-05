import { describe, expect, it } from 'vitest'
import { laneNumbers, spawnKeys, suggestReuse, type ReuseCandidate } from './builder-reuse'

/** 652 item 4: a lead opening a builder for a lane family an asleep or idle builder already worked on is told so. */
const cand = (over: Partial<ReuseCandidate>): ReuseCandidate => ({ paneId: 'p-elena', name: 'Elena A.', projectId: 'hw', state: 'asleep', lead: false, resumeSessionId: '74b39fe5-0000-4000-8000-000000000001', work: ['Elena A. — limit menu', 'auto/644-limit-menu-auto-move-1a2b', '/x/tmp/next191/644-limit-menu-auto-move/BRIEF.md'], lastActivityAt: 100, ...over })

describe('652: laneNumbers / spawnKeys', () => {
  it('reads lane numbers from lane ids, folders and titles, never from shas, times, versions or years', () => {
    expect(laneNumbers('auto/644-limit-menu-auto-move-1a2b')).toEqual(['644'])
    expect(laneNumbers('640/limit-park')).toEqual(['640'])
    expect(laneNumbers('652 builder (r2)')).toEqual(['652'])
    expect(laneNumbers('Amira F. (3) — Warm builders · 6c8236e3 · 08:33 · v0.166.0 · 18 Nov 2026 · #123')).toEqual([])
  })
  it("a new pane's family: its title, role, and the lane folders its brief points to (not every number in the brief)", () => {
    expect(spawnKeys({ title: 'Builder 644 follow-up', role: 'builder', brief: 'Read tmp/next191/640-slot-hygiene/BRIEF.md. Context: 339 fixed 640 and 644 already.' }).sort()).toEqual(['640', '644'])
    expect(spawnKeys({ title: 'Fresh builder', brief: 'Build the new settings page; see 339 notes.' })).toEqual([])
  })
})

describe('652: suggestReuse', () => {
  const spawn = { projectId: 'hw', keys: ['644'], exclude: ['p-new', 'p-lead'] }
  it('an asleep builder of the same project that owned a lane of the family: suggested, with how to resume it', () => {
    const s = suggestReuse(spawn, [cand({})])
    expect(s).toMatchObject({ paneId: 'p-elena', state: 'asleep', lanes: ['644'], resumeSessionId: '74b39fe5-0000-4000-8000-000000000001' })
    expect(s!.why).toBe("Elena A. (asleep) already worked on lane 644: its context is warm. To use it, resume it with workspace.openClaudePane({ resumeSessionId: '74b39fe5-0000-4000-8000-000000000001' }), and close this new pane if it is not needed.")
  })
  it('an idle one can also be briefed; the most recently active match wins', () => {
    const s = suggestReuse(spawn, [cand({}), cand({ paneId: 'p-kip', name: 'Kip C.', state: 'idle', lastActivityAt: 200 })])
    expect(s).toMatchObject({ paneId: 'p-kip', state: 'idle' })
    expect(s!.why).toMatch(/or brief it with workspace\.agents\.queueInput/)
  })
  it.each([
    ['a busy builder', { state: 'busy' as const }],
    ['a lead', { lead: true }],
    ['another project', { projectId: 'roboshop' }],
    ['another lane family', { work: ['auto/611-docs'] }],
    ['the new pane itself', { paneId: 'p-new' }],
  ])('never %s', (_n, over) => {
    expect(suggestReuse(spawn, [cand(over)])).toBeNull()
  })
  it('a spawn that names no lane family gets no suggestion', () => {
    expect(suggestReuse({ ...spawn, keys: [] }, [cand({})])).toBeNull()
  })
})
