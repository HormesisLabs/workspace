import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { activeMute, classifyTurnQuestion, leadRelayLine, routeAttention, type AttentionAsk } from './attention-routing'

/** Attention routing, standalone slice (tmp/next158/attention-policy: the 06:40 and 07:50 incidents). */

const NOW = 1_800_000_000_000
const lead = { paneId: 'p-lead', sessionId: 's-lead', name: 'BIG LEAD' }
const ask = (over: Partial<AttentionAsk> = {}): AttentionAsk => ({ class: 'question', asker: { paneId: 'p-w', name: 'Elena H.', role: 'worker', projectId: 'birdbite' }, leads: [lead], humanInConversation: false, now: NOW, ...over })

describe('routeAttention', () => {
  it("a worker's question goes to its project's lead, never to the founder; an explicit escalation is human-bound and names the lead for the Send button", () => {
    expect(routeAttention(ask())).toMatchObject({ to: 'lead', lead, rule: 'worker-question-to-lead' })
    expect(routeAttention(ask()).why).toMatch(/Elena H\. is not a lead: its question goes to BIG LEAD/)
    expect(routeAttention(ask({ class: 'escalation' }))).toMatchObject({ to: 'founder', rule: 'escalation' })
    expect(routeAttention(ask({ class: 'escalation' })).why).toMatch(/escalated to you explicitly \(its lead is BIG LEAD: use Send/)
  })

  it("a lead's question reaches the founder — unless the founder was just typing in that pane", () => {
    const l = ask({ asker: { paneId: 'p-pm', name: 'Hormesis Workspace PM', role: 'lead', projectId: 'hw' }, leads: [] })
    expect(routeAttention(l)).toMatchObject({ to: 'founder', rule: 'lead-question' })
    expect(routeAttention({ ...l, class: 'escalation' })).toMatchObject({ to: 'founder', rule: 'lead-escalation' })
    expect(routeAttention({ ...l, humanInConversation: true })).toMatchObject({ to: 'board', rule: 'lead-in-conversation' })
    expect(routeAttention({ ...l, humanInConversation: true }).why).toMatch(/you were just typing in that pane/)
  })

  it('permission prompts and judge cards are always the founder\'s; failures and routine notices are board', () => {
    expect(routeAttention(ask({ class: 'permission' }))).toMatchObject({ to: 'founder', rule: 'permission' })
    expect(routeAttention(ask({ class: 'judge', humanInConversation: true }))).toMatchObject({ to: 'founder', rule: 'judge' })
    expect(routeAttention(ask({ class: 'failure' }))).toMatchObject({ to: 'board' })
    expect(routeAttention(ask({ class: 'routine' }))).toMatchObject({ to: 'board' })
  })

  it('no lead in the project: an escalation still reaches the founder, a question waits on the board', () => {
    expect(routeAttention(ask({ leads: [] }))).toMatchObject({ to: 'board', rule: 'worker-question-no-lead' })
    expect(routeAttention(ask({ leads: [], class: 'escalation' }))).toMatchObject({ to: 'founder', rule: 'escalation' })
    expect(routeAttention(ask({ asker: { ...ask().asker, role: 'unknown' } }))).toMatchObject({ to: 'lead' })
  })

  it('mutes: by class, narrowed by project or pane, until a time; expired ones are ignored', () => {
    const m = { class: 'question' as const, until: NOW + 1, projectId: 'birdbite' }
    expect(routeAttention(ask({ mutes: [m], asker: { ...ask().asker, role: 'lead' } }))).toMatchObject({ to: 'board', rule: 'mute' })
    expect(routeAttention(ask({ mutes: [{ ...m, until: NOW }], asker: { ...ask().asker, role: 'lead' } })).rule).toBe('lead-question')
    expect(routeAttention(ask({ mutes: [{ ...m, projectId: 'other' }], asker: { ...ask().asker, role: 'lead' } })).rule).toBe('lead-question')
    expect(activeMute({ class: 'question', asker: ask().asker, mutes: [{ class: 'question', paneId: 'p-w', until: NOW + 1 }], now: NOW })).not.toBeNull()
    expect(activeMute({ class: 'question', asker: ask().asker, mutes: [{ class: 'question', paneId: 'p-x', until: NOW + 1 }], now: NOW })).toBeNull()
    expect(routeAttention(ask({ class: 'permission', mutes: [{ class: 'permission', until: NOW + 1 }] })).to).toBe('founder') // never muted
  })

  it('the relay line to the lead is ≤ 80 tokens and names the pane', () => {
    const line = leadRelayLine({ askerName: 'Ada J.', className: 'question', summary: 'v41 S1 resume: stop $16.50 covers 47 of 293 cells — raise the stop? '.repeat(6), paneId: 'f7204b7b-7685-4c45-b09d-f933268d5ae4' })
    expect(line.length).toBeLessThanOrEqual(240)
    expect(line).toMatch(/^\[attention\] Ada J\. asks: /); expect(line).toMatch(/answer in its pane \(f7204b7b\)/)
    expect(leadRelayLine({ askerName: 'X', className: 'escalation', summary: '', paneId: null })).toBe('[attention] X escalated: (see its pane) — answer in its pane; escalate to the founder only if you cannot decide.')
  })
})

describe('classifyTurnQuestion: precision on 60 synthetic question-ending turns', () => {
  const set = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'asks-60.json'), 'utf8')) as Array<{ tail: string; label: string }>

  it('every labelled ask is still classified as a question (recall 60/60), and the reason says why', () => {
    expect(set.length).toBe(60)
    const hits = set.filter((s) => classifyTurnQuestion(s.tail).question)
    expect(hits.length).toBe(60)
    expect(classifyTurnQuestion(set[0].tail).reason).toMatch(/turn ended there/)
  })

  it('progress lines, plans, "next I will", status with a stray "?" and failures are not questions (precision)', () => {
    const negatives = [
      'Rebase done. Next: rerun the gate?\n\nRunning it now.',
      'Now running the 1-worker gate on 158; ETA 6 min?',
      'Next I will cut the patch and post the DELIVERED line.',
      'Progress: 47 of 293 cells processed?',
      'Status: stop $16.50 covers 47 of 293 cells — resuming?',
      'The gate failed: 3 tests red in lanes.test.ts. Fixing.',
      'Anything else?',
      'Done. Let me know if you need anything else?',
      '```\nnpm test?\n```',
      'Should I use A or B? I will default to A if you say nothing.',
    ]
    const fired = negatives.filter((n) => classifyTurnQuestion(n).question)
    expect(fired).toEqual([])
    // Precision on the union: 60 true positives, 0 false positives.
    expect(60 / (60 + fired.length)).toBeGreaterThanOrEqual(0.9)
  })

  it('a genuine short ask without a second-person cue still counts (BIG LEAD\'s "Raise it to $12?")', () => {
    expect(classifyTurnQuestion('Raise it to $12?').question).toBe(true)
    expect(classifyTurnQuestion('**Decision:** finish the v41 round (~$2.13 real, stop ~$16.50)?').question).toBe(true)
  })
})
