import { describe, expect, it } from 'vitest'
import type { JudgeCard } from '../../shared/judge'
import { workRows, workTaskTitle } from './home-work-model'

/** §14 addendum: Work's Needs-you decisions come from the judge store, one row per pending card, titled by the
 *  card; Working rows are titled by lane or task, not the brief's addressing. */
const card = (id: string, title: string, over: Partial<JudgeCard> = {}, prov: Partial<JudgeCard['provenance']> = {}): JudgeCard => ({
  id, key: id, version: 1, supersedes: null, supersededBy: null, title, question: `${title}?`,
  artifacts: [{ kind: 'pair', label: 'x', before: { source: '/r/b.png', snapshot: `/ud/${id}/b.png` }, after: { source: '/r/a.png', snapshot: `/ud/${id}/a.png` } }],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: `2026-09-17T0${id.slice(-1)}:00:00.000Z`,
  provenance: { paneId: `p-${id}`, sessionId: 's', tabId: 't', agentName: 'Omar A. — Agent', provider: 'claude', group: 'Design', projectId: 'hw', projectName: 'HW', runId: null, nodeId: null, cwd: null, git: null, ...prov },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const base = { runs: [], receipts: [], now: Date.parse('2026-09-17T07:00:00Z') }

describe('Needs-you decisions from the judge store', () => {
  it('one row per pending card (two from the same agent both show), titled by the card, the agent named without "— Agent"', () => {
    const cards = [card('c1', 'Agent card icons at every zoom'), card('c2', 'Cockpit: the map as a control room'), card('c3', 'Ghost selection', {}, { agentName: 'Amira A. — Agent' }), card('c4', 'Old', { state: 'approved' })]
    const { rows } = workRows({ ...base, agents: [], judgeCards: cards })
    const needs = rows.filter(r => r.group === 'Needs you')
    expect(needs.map(r => r.task)).toEqual(['Agent card icons at every zoom', 'Cockpit: the map as a control room', 'Ghost selection'])
    expect(needs.map(r => r.owner?.title)).toEqual(['Omar A.', 'Omar A.', 'Amira A.'])
    expect(needs[0]).toMatchObject({ judgeCardId: 'c1', judgeApprovable: true, judgeThumb: '/ud/c1/a.png', glyph: 'needs-you' })
  })
  it('a judge notice is not a second row when the store is the source; without the store it still is', () => {
    const prompt = { id: 'n1', attentionKey: 'k1', title: 'Omar A. — Agent (Agent · HW) needs a decision: Omar A. — Agent', createdAt: 1, pending: true, intendedResponder: { kind: 'human' as const, basis: 'explicit-escalation' as const, reason: 'x' }, judge: { cardId: 'c1' } }
    expect(workRows({ ...base, agents: [], prompts: [prompt], judgeCards: [card('c1', 'Icons')] }).rows.filter(r => r.group === 'Needs you').map(r => r.task)).toEqual(['Icons'])
    expect(workRows({ ...base, agents: [], prompts: [prompt] }).rows.filter(r => r.group === 'Needs you')).toHaveLength(1)
  })
})

describe('workTaskTitle: lane or task, not the brief', () => {
  it('names the lane (with its BRIEF §) when the brief names one', () => {
    expect(workTaskTitle('Orchestrator → Omar A.: new lane for you, `hr-live-card-icons` — BRIEF §11a (bottom of tmp/x/BRIEF.md). Base cp -c…')).toBe('hr-live-card-icons · §11a')
    expect(workTaskTitle('Next lane: hr-live-surfaces-popover. Reviewer Daniel A.')).toBe('hr-live-surfaces-popover')
  })
  it('otherwise drops the addressing and keeps the first sentence', () => {
    expect(workTaskTitle('Orchestrator → Ben G.: clarification on the zoom rule, from the founder: titles grow as you zoom out')).toBe('Clarification on the zoom rule, from the founder')
    expect(workTaskTitle('BIG LEAD: the founder authorized the paid screen. Ship it behind the flag.')).toBe('The founder authorized the paid screen')
    expect(workTaskTitle('You are Mila Z. — Agent.\nImplement the Work sidebar ordering')).toBe('Implement the Work sidebar ordering')
  })
})
