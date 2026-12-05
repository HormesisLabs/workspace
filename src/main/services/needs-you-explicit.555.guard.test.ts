import { describe, expect, it, vi } from 'vitest'
/**
 * 555 guard (brief item 3): quieting the noise never loses an explicit ask. A judge card, and an escalation with a
 * declared founder-only need (secret, real-world, publish = sign-off, payment, legal), are asks, are admitted, skip a
 * worker's owner, and reach the founder in every mode (normal, Focus, off-hours): never the board, a digest or mute.
 * And the 555 quieting rule stays narrow: a usage limit is never an ask (a). Class (c) (peer-addressed waits) was dropped
 * by the lead's ruling (31 Oct); its founder-ask probes are `turn-end-founder-ask.555.guard.test.ts`.
 */
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
import { classifyNeedsYou, declaredFounderOnly, type EscalationNeed } from '../../shared/needs-you-class'
import { classifyToast } from './attention-policy-host'
import { ATTENTION_DEFAULTS, decideAttention } from '../../shared/attention-policy'

const escalation = (need: EscalationNeed) => ({ severity: 'warn' as const, title: 'Needs you', detail: 'Paste the key', ttlMs: 0,
  agentNotice: { kind: 'question' as const, paneId: 'p', sessionId: 's', incidentId: `inc-${need}`, sourceEvent: 'tasks-escalate', needsYou: { ask: 'escalation' as const, need },
    humanRequest: { basis: 'explicit-escalation' as const, reason: 'only you can' } } })
const judge = { severity: 'warn' as const, title: 'needs a decision: ship it?', ttlMs: 0, judge: { cardId: 'c', version: 1, choices: ['Yes', 'No'] },
  agentNotice: { kind: 'question' as const, paneId: 'p', sessionId: 's', incidentId: 'judge:c', sourceEvent: 'judge-card' } }
const at = (h: number) => { const d = new Date(2026, 9, 31, h, 30); return { now: d.getTime(), local: d } }
const reaches = (p: Parameters<typeof classifyToast>[0]) => {
  const item = classifyToast(p)
  expect(item.humanAction, 'admitted as a human action').toBeDefined()
  for (const [policy, when] of [[ATTENTION_DEFAULTS, at(14)], [{ ...ATTENTION_DEFAULTS, mode: 'focus' as const }, at(14)], [ATTENTION_DEFAULTS, at(23)]] as const) {
    expect(['now', 'next-sitting']).toContain(decideAttention(item, policy, when.now, when.local).channel)
  }
}

describe('555 guard: nothing explicit is lost', () => {
  for (const need of ['secret', 'real-world', 'publish', 'payment', 'legal'] as const) {
    it(`an escalation declaring need: ${need} is an ask, skips any owner, and reaches him in every mode`, () => {
      const p = escalation(need)
      expect(classifyNeedsYou(p.agentNotice)).toMatchObject({ ask: true, kind: 'escalation', need })
      expect(declaredFounderOnly(p.agentNotice)).not.toBeNull()
      reaches(p)
    })
  }
  it('a judge card is an ask and reaches him in every mode', () => {
    expect(classifyNeedsYou(judge.agentNotice, { judge: true })).toMatchObject({ ask: true, kind: 'judge' })
    reaches(judge)
  })
  it('(a) stays narrow: a limit-stop record is never an ask; the account notice is admitted', () => {
    const rec = { kind: 'routine' as const, sourceEvent: 'limit-stop', needsYou: { nonAsk: 'status' as const } }
    expect(classifyNeedsYou(rec)?.ask).toBe(false)
    reaches({ severity: 'warn', title: 'fixtureInbox: 3 agents stopped at the usage limit', ttlMs: 0, attentionClass: 'capacity', capacityStop: true })
  })
})
