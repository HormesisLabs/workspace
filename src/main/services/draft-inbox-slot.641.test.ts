import { expect, it, vi } from 'vitest'
import { DraftInbox, QUEUED_FOR_SLOT, type HookRoute } from './draft-inbox'

it.each([false, true])('641, 689 r3: slot-parked input at a live pane whose wake hook never arrived is never typed on its own; draft=%s', async draft => {
  let held = true
  let route: HookRoute | null = null
  const deliver = vi.fn(async (_id: string, _text: string, _guard: any) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true,
    quickHold: () => held ? { hold: true, paused: true, reason: QUEUED_FOR_SLOT } : draft ? { hold: true, draft: true, reason: 'human draft' } : { hold: false },
    hookRoute: () => route, deliver,
    // What r2's 641 gate read (idle, positively empty composer). r3 has no such gate; kept so this runs unchanged on r2.
    slotMayType: () => !held && !draft,
  } as any)
  try {
    const brief = inbox.submit('pane', 'parked brief')
    await brief.decided
    held = false; route = 'resumeNoHook'
    inbox.rearm('pane')
    for (let i = 0; i < 20; i++) await Promise.resolve()
    // the agent's r2 review: 641's fallback typed and submitted it here with humanRequested false. It waits for the agent's
    // hook (or the human's click), off the slot reason, with its sender still waiting.
    expect(deliver).not.toHaveBeenCalled()
    expect(inbox.waiting('pane')).toEqual([expect.objectContaining({ text: 'parked brief', viaHook: true })])
    expect(inbox.waiting('pane')[0].reason).not.toBe(QUEUED_FOR_SLOT)
  } finally { inbox.dispose() }
})

it.each(['old receipt', 'different text', 'receipt after completion'])('641: %s cannot release an unobserved Codex brief', async why => {
  const { codexPromptHash } = await import('./codex-delivery-evidence')
  const deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, save: async () => {}, remove: async () => {} },
  }, () => 1000)
  try {
    inbox.restoreSerial('codex', { id: 'old', text: 'earlier brief', createdAt: 100, dispatchedAt: 200 })
    const next = inbox.submit('codex', 'next brief'); await next.decided
    await inbox.completeSerialTurn('codex', undefined, 500, [{
      at: why === 'old receipt' ? 199 : why === 'receipt after completion' ? 501 : 300,
      hash: codexPromptHash(why === 'different text' ? 'someone else' : 'earlier brief'),
    }])
    expect(deliver).not.toHaveBeenCalled()
    await inbox.completeSerialTurn('codex', undefined, 500, [{ at: 300, hash: codexPromptHash('earlier brief') }])
    await next.delivery
    expect(deliver).toHaveBeenCalledTimes(1)
    // Reobserving the same completion cannot retire the newer claim.
    await inbox.completeSerialTurn('codex', undefined, 500, [{ at: 300, hash: codexPromptHash('next brief') }])
    const third = inbox.submit('codex', 'third brief'); await third.decided
    expect(deliver).toHaveBeenCalledTimes(1)
  } finally { inbox.dispose() }
})

it('641: admission removes the stale slot reason even while readiness is still awaiting', async () => {
  let held = true
  let finish!: () => void
  const inbox = new DraftInbox({ exists: () => true,
    quickHold: () => held ? { hold: true, paused: true, reason: QUEUED_FOR_SLOT } : { hold: false },
    deliver: async () => { await new Promise<void>(r => { finish = r }); return { typed: true, submitted: true, method: 'raw' } },
  })
  try {
    const brief = inbox.submit('p', 'first'); await brief.decided
    const second = inbox.submit('p', 'second'); await second.decided
    held = false; inbox.rearm('p')
    expect(inbox.waiting('p').every(i => i.reason !== QUEUED_FOR_SLOT && !i.paused)).toBe(true)
    finish(); await brief.delivery
    finish(); await second.delivery
  } finally { inbox.dispose() }
})
