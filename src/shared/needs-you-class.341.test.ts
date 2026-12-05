import { describe, expect, it } from 'vitest'
import { approvalAsk, askText, classifyNeedsYou, needsYouAgentKey, needsYouKindKey, notAQuestionAction, parseNotAQuestion, permaNeedsYou, wouldBeAsk } from './needs-you-class'
import type { AgentNotice } from './agent-notification-policy'

/** 341: one test per declared ask kind and per non-ask class, plus the 299 fallback and the learned rule. */
const q = (n: Partial<AgentNotice>): AgentNotice => ({ kind: 'question', ...n })
const esc = (reason: string, n: Partial<AgentNotice> = {}): AgentNotice => q({ humanRequest: { basis: 'explicit-escalation', reason }, sourceEvent: 'tasks-escalate', paneId: 'p1', ...n })

describe('declared asks reach Needs you', () => {
  it('a real AskUserQuestion (native hook, question) is a question ask', () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'claude-hook:notification', humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } })))
      .toMatchObject({ ask: true, kind: 'question', rule: 'ask-user-question' })
  })
  it("Codex's request_user_input (direct-user) is a question ask", () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'codex-hook:PreToolUse', humanRequest: { basis: 'direct-user', reason: 'x' } }))).toMatchObject({ ask: true, kind: 'question' })
  })
  it('a turn that ended on a question to the human is a question ask', () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'claude-hook:stop', turnWait: { kind: 'go-ahead', rule: 'r', summary: 's', ask: 'Go?', tail: 't' } as AgentNotice['turnWait'] })))
      .toMatchObject({ ask: true, kind: 'question', rule: 'turn-end:go-ahead' })
  })
  it("a worker's question its owner handed over is a question ask", () => {
    expect(classifyNeedsYou(q({ questionCoordinator: { sessionId: 's', paneId: 'p', stage: 'handed-to-human', name: 'Lead' } }))).toMatchObject({ ask: true, rule: 'owner-handover' })
  })
  it('a native permission prompt (Claude or Codex) is a permission ask', () => {
    expect(classifyNeedsYou({ kind: 'permission', sourceEvent: 'codex-hook:PermissionRequest', humanRequest: { basis: 'native-permission', reason: 'x' } })).toMatchObject({ ask: true, kind: 'permission' })
    expect(classifyNeedsYou({ kind: 'permission', sourceEvent: 'claude-hook:notification', humanRequest: { basis: 'native-permission', reason: 'x' } })).toMatchObject({ ask: true, kind: 'permission' })
  })
  it("a Claude dialog only keys in the pane can answer (trust folder) is a permission ask", () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'agent-dialog', humanRequest: { basis: 'explicit-escalation', reason: 'trust' } }))).toMatchObject({ ask: true, kind: 'permission', rule: 'agent-dialog' })
  })
  it('a judge card is a judge ask, by payload, incident or stamp', () => {
    expect(classifyNeedsYou(q({ humanRequest: { basis: 'explicit-escalation', reason: 'Pick one' } }), { judge: true })).toMatchObject({ ask: true, kind: 'judge' })
    expect(classifyNeedsYou(q({ incidentId: 'judge:abc' }))).toMatchObject({ ask: true, kind: 'judge' })
    expect(classifyNeedsYou(q({ sourceEvent: 'judge-card' }))).toMatchObject({ ask: true, kind: 'judge' })
  })
  it('an escalate with a declared need is an escalation ask with that need', () => {
    expect(classifyNeedsYou(esc('Deploy is red', { needsYou: { ask: 'escalation', need: 'real-world' } }))).toMatchObject({ ask: true, kind: 'escalation', need: 'real-world', rule: 'declared:escalation:real-world' })
  })
  it('a lane escalated after three rounds is a declared decision; a Look-at is a review', () => {
    expect(classifyNeedsYou(esc('Lane 3 rounds', { sourceEvent: 'lane-escalated', needsYou: { ask: 'escalation', need: 'decision' } }))).toMatchObject({ ask: true, need: 'decision' })
    expect(classifyNeedsYou(esc('Look at the mockup', { sourceEvent: 'component-for-human' }))).toMatchObject({ ask: true, kind: 'escalation', need: 'review' })
  })
})

describe('the 299 fallback reads an UNDECLARED escalate once', () => {
  it('a founder-only subject without a declaration is not authority', () => {
    expect(classifyNeedsYou(esc('Paste the STRIPE_SECRET_KEY for prod'))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-escalation' })
  })
  it('question prose without a declaration is not authority', () => {
    expect(classifyNeedsYou(esc('Ship v2 tonight or wait for QA?'))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-escalation' })
  })
  it('decision prose without a declaration is not authority', () => {
    expect(classifyNeedsYou(esc('PROD Lead: 3 decisions before the release'))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-escalation' })
    expect(classifyNeedsYou(esc('Release notes', { humanRequest: { basis: 'explicit-escalation', reason: 'Release notes', context: 'Needs your sign-off before 6pm.' } }))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-escalation' })
  })
  it('a status line is not an ask', () => {
    expect(classifyNeedsYou(esc('Lane 331: stable-map design ready'))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-escalation' })
  })
})

describe('everything else gets a non-ask class', () => {
  it("the screenshot's perma sale-watch receipt is health, its daily-report lateness liveness", () => {
    const turn = 'perma:/Users/founder/StarchartAPI::sale-watch:turn', live = 'perma:/Users/founder/StarchartAPI::daily-report:liveness'
    expect(classifyNeedsYou(esc('typed, but the agent read none of it', { sourceEvent: 'perma-agent', incidentId: turn, needsYou: permaNeedsYou(turn) }))).toEqual({ ask: false, cls: 'health', rule: 'declared:health' })
    expect(classifyNeedsYou(esc('Roboshop · raport zilnic is late', { sourceEvent: 'perma-agent', incidentId: live, needsYou: permaNeedsYou(live) }))).toEqual({ ask: false, cls: 'liveness', rule: 'declared:liveness' })
  })
  it('an agent that stopped is liveness (its owner lead), not a question', () => {
    expect(classifyNeedsYou({ kind: 'failure', sourceEvent: 'agent-stopped', humanRequest: { basis: 'explicit-escalation', reason: 'stopped' } })).toMatchObject({ ask: false, cls: 'liveness' })
  })
  it('a routing note declared as such goes nowhere', () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'attention', needsYou: { nonAsk: 'routing' } }))).toMatchObject({ ask: false, cls: 'routing' })
  })
  it('unspecified-agent-event never alerts: a question kind with no stamp and no basis is status', () => {
    expect(classifyNeedsYou(q({}))).toEqual({ ask: false, cls: 'status', rule: 'unspecified-agent-event' })
    expect(classifyNeedsYou({ kind: 'permission' })).toEqual({ ask: false, cls: 'status', rule: 'unspecified-agent-event' })
  })
  it("an agent's own toast that reads like a question is an outcome line", () => {
    expect(classifyNeedsYou(q({ sourceEvent: 'authored-toast' }))).toMatchObject({ ask: false, cls: 'status', rule: 'undeclared-question:authored-toast' })
  })
  it('a Codex turn end is never an ask, even ending on a question; its own prompts still are', () => {
    const wait = { kind: 'question', rule: 'r', summary: 's', ask: 'Proceed?', tail: 't' } as AgentNotice['turnWait']
    expect(classifyNeedsYou(q({ sourceEvent: 'codex-hook:stop', turnWait: wait, humanRequest: { basis: 'founder-route', reason: 'x' } }))).toMatchObject({ ask: false, cls: 'status', rule: 'codex-turn-end' })
    expect(classifyNeedsYou(q({ sourceEvent: 'codex-hook:notification' }))).toMatchObject({ ask: false, rule: 'codex-turn-end' })
    expect(classifyNeedsYou({ kind: 'permission', sourceEvent: 'codex-hook:PermissionRequest', humanRequest: { basis: 'native-permission', reason: 'x' } })).toMatchObject({ ask: true })
  })
  it('routine and failure notices without a human basis are not re-classed (wouldBeAsk is false)', () => {
    expect(wouldBeAsk({ kind: 'routine' })).toBe(false)
    expect(wouldBeAsk({ kind: 'failure' })).toBe(false)
    expect(wouldBeAsk({ kind: 'failure', humanRequest: { basis: 'explicit-escalation', reason: 'x' } })).toBe(true)
  })
})

describe('5: Not a question teaches the classifier for that agent and kind', () => {
  // 489: the ask a rule may demote is an INFERRED one, a turn that ended on a question.
  const ask = q({ sourceEvent: 'claude-hook:stop', paneId: 'mila', turnWait: { kind: 'question', summary: 's', rule: 'r' } as never })
  it('a learned (agent, kind) demotes that agent\'s items of that kind, and nothing else', () => {
    const learned = new Set([`${needsYouAgentKey(ask)}|${needsYouKindKey(ask, 'question')}`])
    const ctx = { learned: (a: string, k: string) => learned.has(`${a}|${k}`) }
    expect(classifyNeedsYou(ask, ctx)).toEqual({ ask: false, cls: 'status', rule: 'learned:not-a-question', learned: { agent: needsYouAgentKey(ask), kind: needsYouKindKey(ask, 'question') } })
    // 489: a question the pane is stopped on (same agent, same kind) is explicit: never demoted.
    expect(classifyNeedsYou({ ...ask, turnWait: undefined, humanRequest: { basis: 'native-permission', reason: 'x' } }, ctx)).toMatchObject({ ask: true, rule: 'ask-user-question' })
    expect(classifyNeedsYou({ ...ask, paneId: 'other' }, ctx)).toMatchObject({ ask: true })
    expect(classifyNeedsYou({ ...ask, kind: 'permission' }, ctx)).toMatchObject({ ask: true, kind: 'permission' })
  })
  it('a perma agent is named by its incident (it has no pane before its first turn)', () => {
    expect(needsYouAgentKey({ incidentId: 'perma:/r::sale-watch:turn', paneId: 'x' })).toBe('perma:/r::sale-watch')
  })
  it('the action round-trips an attention key with colons and quotes', () => {
    const key = JSON.stringify(['pane:a', 'escalation:1'])
    expect(parseNotAQuestion(notAQuestionAction('pane:a', 'question:claude-hook:notification', key))).toEqual({ learn: true, agentKey: 'pane:a', kindKey: 'question:claude-hook:notification', attentionKey: key })
    expect(parseNotAQuestion('needs-you:not-ask:%7Bbad')).toBeNull()
  })
})

describe('4: the title shows the ask, never a routing reason', () => {
  it('strips why: clauses and keeps the question', () => {
    expect(askText('Ship tonight? · why: a question from one of your leads (default)')).toBe('Ship tonight?')
    expect(askText('why: a question from one of your leads (default)', 'Which branch should I merge?')).toBe('Which branch should I merge?')
    expect(askText('why: a question from one of your leads (default)')).toBeUndefined()
  })
})

describe('4 (scope addition): an approval in plain words', () => {
  it.each([
    ['pgrep -fl founder-build', 'run: pgrep -fl founder-build'],
    ['Requested: ps -p 36298,39209 -o pid,etime,args', 'run: ps -p 36298,39209 -o pid,etime,args'],
    ['mcp__hormesis_workspace__workspace_memory', 'use Workspace: memory'],
    ['mcp hormesis-workspace workspace_agents_queueInput', 'use Workspace: agents queueInput'],
    ['mcp__github__create_issue', 'use github: create issue'],
    ['apply_patch *** Begin Patch', 'edit files'],
  ])('%s → %s', (action, plain) => expect(approvalAsk(action)).toBe(plain))
  it('nothing named → undefined', () => { expect(approvalAsk(undefined)).toBeUndefined(); expect(approvalAsk('Requested: ')).toBeUndefined() })
})
