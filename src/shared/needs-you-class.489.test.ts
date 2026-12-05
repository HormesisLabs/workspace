import { describe, expect, it } from 'vitest'
import type { AgentNotice } from './agent-notification-policy'
import { classifyNeedsYou, judgeNotAsk, needsYouAgentKey, needsYouKindKey, notAQuestionAction, parseNotAQuestion } from './needs-you-class'

/**
 * 489 (25 Oct, release322): one "Not a question" click on two stale design picks taught Workspace that pane 388860c3's
 * judge cards are never asks; 8 h 42 m later its BLOCKING release card was withdrawn at create. A 9 Oct click on BirdBite
 * BigLead's escalation hid its declared release escalation the same way. the agent's ruling (PROPOSAL.md, approved): a
 * learned rule demotes only an INFERRED ask (a turn that ended on what reads as a question, a prose founder route). An
 * explicit ask (a judge card, a declared escalation, a prompt or dialog in the pane, AskUserQuestion, a lead's hand-over)
 * is never demoted, and a click on one closes that item and learns nothing.
 */
const PANE = '388860c3-25f1-4563-8356-ca9794835862'
const always = () => true
const verdict = (n: AgentNotice, ctx: { judge?: boolean } = {}) => classifyNeedsYou(n, { ...ctx, learned: always })
const base = { paneId: PANE, sessionId: 's-birdbite' }

const explicit: Array<[string, AgentNotice, { judge?: boolean }?]> = [
  ['a judge card', { ...base, kind: 'question', incidentId: 'judge:3731db12', sourceEvent: 'judge-card' }, { judge: true }],
  ['a declared tasks.escalate', { ...base, kind: 'question', sourceEvent: 'tasks-escalate', humanRequest: { basis: 'explicit-escalation', reason: 'Approve the chips release' }, needsYou: { ask: 'escalation', need: 'decision' } }],
  ['a lane escalation', { ...base, kind: 'question', incidentId: 'lane:463/r2:escalated', sourceEvent: 'lane-escalated', humanRequest: { basis: 'explicit-escalation', reason: 'three rounds failed' }, needsYou: { ask: 'escalation', need: 'decision' } }],
  ['a secret request', { ...base, kind: 'question', incidentId: 'secret:req-1', sourceEvent: 'secrets-request', humanRequest: { basis: 'explicit-escalation', reason: 'asks for a secret' }, needsYou: { ask: 'escalation', need: 'secret' } }],
  ['a native permission prompt', { ...base, kind: 'permission', sourceEvent: 'codex-hook:PermissionRequest', humanRequest: { basis: 'native-permission', reason: 'run: rm' } }],
  ['a Claude dialog', { ...base, kind: 'permission', sourceEvent: 'agent-dialog' }],
  ['an AskUserQuestion', { ...base, kind: 'question', sourceEvent: 'claude-hook:pretooluse', humanRequest: { basis: 'native-permission', reason: 'AskUserQuestion' } }],
  ['a Codex request_user_input', { ...base, kind: 'question', sourceEvent: 'codex-hook:request_user_input', humanRequest: { basis: 'direct-user', reason: 'request_user_input' } }],
  ["a lead's hand-over", { ...base, kind: 'question', sourceEvent: 'claude-hook:stop', questionCoordinator: { sessionId: 's-lead', paneId: 'p-lead', stage: 'handed-to-human', name: 'BigLead' } }],
]

describe('489 (a): a learned rule never demotes an explicit ask', () => {
  it.each(explicit)('%s from a pane with a learned rule is still an ask', (_label, n, ctx) => {
    const v = verdict(n, ctx)
    expect(v?.ask).toBe(true)
    expect(v?.rule).not.toBe('learned:not-a-question')
  })

  it('today: the BLOCKING release card from 388860c3, whose judge rule was learned 24 Oct 17:03Z, is a judge ask', () => {
    const learned = (agent: string, kind: string) => agent === `pane:${PANE}` && kind === 'judge:judge-card'
    expect(classifyNeedsYou({ ...base, kind: 'question', incidentId: 'judge:3731db12', sourceEvent: 'judge-card' }, { judge: true, learned })).toMatchObject({ ask: true, kind: 'judge' })
  })
})

describe('489 (a): a learned rule still demotes an inferred ask', () => {
  const turnEnd = (rule: string): AgentNotice => ({ ...base, kind: 'question', sourceEvent: 'claude-hook:stop', turnWait: { kind: 'question', summary: 'Which one?', rule } as never })

  it('a turn that ended on a question', () => {
    expect(verdict(turnEnd('asks-reader'))).toMatchObject({ ask: false, cls: 'status', rule: 'learned:not-a-question' })
  })

  it('a refusal turn-end (question:claude-hook:permission-denied, 14 of the 46 rules on disk)', () => {
    expect(verdict({ ...turnEnd('permission-denied'), sourceEvent: 'claude-hook:permission-denied' })).toMatchObject({ ask: false, rule: 'learned:not-a-question' })
  })

  it('a prose founder route', () => {
    expect(verdict({ ...base, kind: 'question', sourceEvent: 'claude-hook:stop', humanRequest: { basis: 'founder-route', reason: 'money' } })).toMatchObject({ ask: false, rule: 'learned:not-a-question' })
  })

  it('names the learned rule it applied (agent × kind), for the audit and the poster', () => {
    const v = verdict(turnEnd('asks-reader'))
    expect(v).toMatchObject({ learned: { agent: `pane:${PANE}`, kind: 'question:claude-hook:stop' } })
  })

  it('without a learned rule the inferred ask stays an ask', () => {
    expect(classifyNeedsYou(turnEnd('asks-reader'), { learned: () => false })?.ask).toBe(true)
  })
})

describe('489 (a): the click on an explicit ask learns nothing', () => {
  it("a judge card's Not a question closes that card only", () => {
    const action = judgeNotAsk({ id: '3731db12', provenance: { paneId: PANE } as never })!.action
    expect(parseNotAQuestion(action)).toMatchObject({ agentKey: `pane:${PANE}`, kindKey: 'judge:judge-card', learn: false })
  })

  it('an explicit action says so; an inferred one learns', () => {
    const n: AgentNotice = { ...base, kind: 'question', sourceEvent: 'tasks-escalate' }
    expect(parseNotAQuestion(notAQuestionAction(needsYouAgentKey(n)!, needsYouKindKey(n, 'escalation'), 'k', { learn: false }))?.learn).toBe(false)
    expect(parseNotAQuestion(notAQuestionAction(needsYouAgentKey(n)!, 'question:claude-hook:stop', 'k'))?.learn).toBe(true)
  })

  it('a button rendered before 489 learns nothing on a judge, escalation or permission kind, and still learns on a question kind', () => {
    const legacy = (k: string) => 'needs-you:not-ask:' + encodeURIComponent(JSON.stringify({ a: `pane:${PANE}`, k, t: 'k' }))
    for (const k of ['judge:judge-card', 'escalation:tasks-escalate', 'permission:codex-hook:PermissionRequest']) expect(parseNotAQuestion(legacy(k))?.learn).toBe(false)
    expect(parseNotAQuestion(legacy('question:claude-hook:stop'))?.learn).toBe(true)
  })
})
