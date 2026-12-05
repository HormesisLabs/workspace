import { describe, expect, it } from 'vitest'
import { parkedDelivery, parkedResponse } from './queue-input-confirm'

/**
 * 366: leads read a `parked` queueInput result as "not delivered" and routed around it (built-in subagents, resends).
 * The answer now says plainly that the message WILL be delivered, on which events, and points at agents.inbox by paneId.
 */
describe('366 · a parked result promises delivery and says when', () => {
  it('a Claude agent: next tool call, turn end, wake hook, or the chip; machine-readable too', () => {
    const r = parkedResponse('int-1', 'item-1', { reason: 'someone has used this pane', waiting: 1 }, { queuePosition: 1, parkedSince: 1000 }, { kind: 'claude', paneId: 'leaf-7' })
    expect(r).toMatchObject({ ok: false, parked: true, willDeliver: true, deliverOn: ['next-tool', 'turn-end', 'wake', 'click'], confirmation: 'parked' })
    const w = String(r.warning)
    expect(w).toMatch(/^Not typed yet: someone has used this pane\. It WILL be delivered, labelled from you, with nothing typed: at the agent's next tool call or when its current turn ends; if the agent is idle, its wake hook hands it over/)
    expect(w).toMatch(/deliver it at once from the "message waiting" chip/)
    expect(w).toMatch(/workspace\.agents\.inbox\(\{ paneId: 'leaf-7' \}\) shows where it stands\./)
    expect(w).toMatch(/Do not resend it or send it another way/)
  })

  it('a Claude agent with a draft or "Keep parked" still gets it at its next step (hooks take every waiting message)', () => {
    expect(parkedDelivery({ kind: 'claude' }, { draft: true }).deliverOn).toEqual(['next-tool', 'turn-end', 'wake', 'draft-cleared', 'click'])
    const kept = parkedDelivery({ kind: 'claude' }, { kept: true })
    expect(kept.deliverOn).toEqual(['next-tool', 'turn-end', 'wake', 'click'])
    expect(kept.text).toMatch(/^It WILL be delivered/)
  })

  it('a Codex or shell pane (no hook delivery): the countdown or the click, said as a promise', () => {
    const r = parkedResponse('i', 'x', { waiting: 2 }, { queuePosition: 2, redeliverAt: 301_000 }, { kind: 'codex', paneId: 'leaf-c' })
    expect(r.deliverOn).toEqual(['countdown', 'click'])
    expect(String(r.warning)).toMatch(/It WILL be delivered: it is typed at 1970-01-01T00:05:01\.000Z \(redeliverAt\) unless the human touches the pane again, or when the human clicks the "message waiting" chip\./)
    expect(String(r.warning)).not.toMatch(/tool call|wake hook/)
    const kept = parkedDelivery({ kind: 'codex' }, { kept: true })
    expect(kept).toMatchObject({ deliverOn: ['click'] })
    expect(kept.text).toMatch(/Keep parked/)
  })
})

it('641: Codex turn-end and slot admission are automatic delivery events in both API answers', async () => {
  const { CODEX_WORKING_HOLD, QUEUED_FOR_SLOT } = await import('./draft-inbox')
  for (const [reason, event] of [[CODEX_WORKING_HOLD, 'turn-end'], [QUEUED_FOR_SLOT, 'agent-start']]) {
    const target = { kind: 'codex', paneId: 'c' }
    expect(parkedDelivery(target, { reason }).deliverOn).toContain(event)
    expect(parkedResponse('i', 'x', { waiting: 1, reason }, undefined, target).deliverOn).toContain(event)
    expect(parkedDelivery(target, { reason, kept: true }).deliverOn).toEqual(['click'])
    expect(parkedDelivery(target, { reason, draft: true }).deliverOn).toEqual(['draft-cleared', 'click'])
  }
})
