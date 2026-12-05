import { describe, expect, it } from 'vitest'
import { askSource, classifyNeedsYou, reportAsks, type AgentReport, type NeedsYouVerdict } from './needs-you-class'
import type { AgentNotice } from './agent-notification-policy'
import { awaitingToast } from './agent-question'

/**
 * 671 (founder, 20 Nov: "questions that aren't questions"; PM ruling D1, tmp/next191/671-agent-status-standard/AUDIT.md):
 * an ask Workspace INFERRED from an agent's words is calm when the agent's own OSC 7501 report says it is not blocked on a
 * question or a permission: it stays an ask (Needs you, its text, its "Not a question"), but never alerts. Explicit asks,
 * refusals and agents that never reported are untouched.
 */

const lead = (message: string, agentReport?: AgentReport, over: Partial<AgentNotice> = {}): AgentNotice => ({
  sourceEvent: 'claude-hook:stop', kind: 'question', paneId: 'p-lead', sessionId: 's-lead',
  turnWait: awaitingToast(message, 'Claude').wait,
  humanRequest: { basis: 'founder-route', reason: 'a lead question' },
  ...(agentReport ? { agentReport } : {}), ...over,
})
const askOf = (v: NeedsYouVerdict | null) => v?.ask ? v : undefined

// The three false asks of 19-20 Nov, paraphrased (no founder data): each a lead's status report the Stop route read as a
// go-ahead. Chief of Staff and Roboshop reported `done`; PROD Lead's run never reported (its handshake was missed).
const COS = 'One agent investigates; it only reads. It starts when a slot frees up.\n\n- never remove a folder an agent works in;\n- remove rebuildable things first.\n\nBy 14:00 I will give you one page. Nothing gets deleted until you say go.'
const ROBOSHOP = 'The redirect fix passes. Reply `ship redirect fix` and I will ask you once more before the release.\n\n**Choose:**\n- `email B safe` (my recommendation)\n- `email C`: leave it as it is.'
const PROD = 'The restart lost some of my messages to agents. I have re-sent them.\n\n- Re-sent: the credit-note rule.\n\nThe reconnect note for that customer is waiting on you: say yes and I will draft it.'

describe('671: an inferred ask from an agent that reports it is not blocked is calm', () => {
  for (const [who, message] of [['Chief of Staff', COS], ['PM Roboshop', ROBOSHOP], ['PROD Lead', PROD]] as const) {
    it(`${who}'s turn-end report, its agent reporting done: still an ask, calm`, () => {
      const v = askOf(classifyNeedsYou(lead(message, { state: 'done' })))
      expect(v?.rule).toMatch(/^turn-end:(?:go-ahead|question)$/)
      expect(v?.calm).toBe('osc7501:done')
    })
    it(`${who}'s turn-end report from a run that never reported: loud, as before`, () => {
      const v = askOf(classifyNeedsYou(lead(message)))
      expect(v?.rule).toMatch(/^turn-end:/)
      expect(v?.calm).toBeUndefined()
    })
  }

  for (const state of ['idle', 'working', 'done', 'error'] as const) {
    it(`a ${state} report calms a turn-end go-ahead`, () => {
      expect(askOf(classifyNeedsYou(lead(COS, { state })))?.calm).toBe(`osc7501:${state}`)
    })
  }
  it('a kindless blocked (the usage-limit dialog, msg "dialog open") and blocked:auth are not questions: calm', () => {
    expect(askOf(classifyNeedsYou(lead(COS, { state: 'blocked' })))?.calm).toBe('osc7501:blocked')
    expect(askOf(classifyNeedsYou(lead(COS, { state: 'blocked', kind: 'auth' })))?.calm).toBe('osc7501:blocked')
  })
  it('blocked on a question or a permission: the report itself asks, so the ask stays loud', () => {
    for (const kind of ['question', 'permission'] as const) {
      const v = askOf(classifyNeedsYou(lead(ROBOSHOP, { state: 'blocked', kind })))
      expect(v?.ask, kind).toBe(true)
      expect(v?.calm, kind).toBeUndefined()
    }
    expect(reportAsks({ state: 'blocked', kind: 'question' })).toBe(true)
    expect(reportAsks({ state: 'blocked' })).toBe(false)
    expect(reportAsks({ state: 'done' })).toBe(false)
  })
  it('a prose founder route with no turn wait is inferred too: calm', () => {
    const v = askOf(classifyNeedsYou(lead('Shall I merge it?', { state: 'idle' }, { turnWait: undefined })))
    expect(v?.rule).toBe('founder-route')
    expect(v?.calm).toBe('osc7501:idle')
  })
})

describe('671: what a report never calms', () => {
  const done: AgentReport = { state: 'done' }
  it('a refusal turn-end (a refused tool call) stays loud (D1(c))', () => {
    const n = lead(COS, done, { sourceEvent: 'claude-hook:permission-denied', turnWait: { kind: 'refusal', summary: 'refused', rule: 'permission-denied', ask: 'refused', tail: 'refusal:x' } })
    const v = askOf(classifyNeedsYou(n))
    expect(v?.rule).toBe('turn-end:refusal')
    expect(v?.calm).toBeUndefined()
  })
  it('explicit asks: a native permission, AskUserQuestion, request_user_input, a judge card, a declared escalation', () => {
    const explicit: AgentNotice[] = [
      { sourceEvent: 'claude-hook:notification', kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'prompt' }, agentReport: done },
      { sourceEvent: 'claude-hook:notification', kind: 'question', humanRequest: { basis: 'native-permission', reason: 'AskUserQuestion' }, agentReport: done },
      { sourceEvent: 'codex-hook:request_user_input', kind: 'question', humanRequest: { basis: 'direct-user', reason: 'request_user_input' }, agentReport: done },
      { sourceEvent: 'judge-card', kind: 'question', agentReport: done },
      { sourceEvent: 'tasks-escalate', kind: 'question', needsYou: { ask: 'escalation', need: 'decision' }, humanRequest: { basis: 'explicit-escalation', reason: 'x' }, agentReport: done },
      { sourceEvent: 'agent-dialog', kind: 'permission', agentReport: done },
    ]
    for (const n of explicit) {
      const v = askOf(classifyNeedsYou(n))
      expect(v, n.sourceEvent).toBeDefined()
      expect(v?.calm, n.sourceEvent).toBeUndefined()
    }
  })
  it('a learned "Not a question" still removes it: what he taught outranks a report', () => {
    const v = classifyNeedsYou(lead(COS, done), { learned: () => true })
    expect(v).toMatchObject({ ask: false, cls: 'status', rule: 'learned:not-a-question' })
  })
})

describe('671 D3: the source of an ask, in words for its row', () => {
  it('reads the verdict rule', () => {
    expect(askSource(askOf(classifyNeedsYou(lead(COS)))!)).toBe('last-message')
    expect(askSource(askOf(classifyNeedsYou({ sourceEvent: 'claude-hook:notification', kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'p' } }))!)).toBe('prompt')
    expect(askSource(askOf(classifyNeedsYou({ sourceEvent: 'claude-hook:notification', kind: 'question', humanRequest: { basis: 'native-permission', reason: 'q' } }))!)).toBe('prompt')
    expect(askSource(askOf(classifyNeedsYou({ sourceEvent: 'judge-card', kind: 'question' }))!)).toBe('declared')
  })
})
