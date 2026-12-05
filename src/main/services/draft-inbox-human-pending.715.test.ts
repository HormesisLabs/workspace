import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

// 715 (founder, 26 Nov: a Codex chip read "1 message waiting · delivers in 4:59 — Deliver now" over "waiting for the
// submitted human prompt to start", and stayed that way). The serial hold behind the human's prompt never ends by the
// idle countdown, yet the chip showed one: describe() read `paused` from the screen hold only. A countdown is shown
// only if it actually runs (brief, Required 3).

afterEach(() => { vi.useRealTimers() })

function port(pending: () => boolean, deliver = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))) {
  return {
    exists: () => true, quickHold: () => ({ hold: false }), deliver,
    idleRedeliverMs: () => 5 * 60_000,
    quiet: () => ({ lastKeyAt: 0, lastHoverAt: Date.now(), lastOutputAt: 0 }),
    serial: { enabled: () => true, humanPending: pending, save: async () => {}, remove: async () => {} },
  } as any
}

it('behind the human\'s submitted prompt: no countdown on the chip, and the hold says it is paused', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const inbox = new DraftInbox(port(() => true), () => Date.now())
  try {
    const brief = inbox.submit('codex', 'agent brief'); brief.delivery.catch(() => {})
    await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: 'waiting for the submitted human prompt to start' })
    const [item] = inbox.waiting('codex')
    expect(item).toMatchObject({ reason: 'waiting for the submitted human prompt to start', paused: true })
    expect(item.redeliverAt).toBeUndefined()
    expect(inbox.snapshot().codex.redeliverAt).toBeUndefined()
  } finally { inbox.dispose() }
})

it('control: once the prompt has started (no latch), a plain touched-composer hold shows its countdown as before', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const p = port(() => false)
  p.quickHold = () => ({ hold: true, reason: 'someone has used this pane' })
  const inbox = new DraftInbox(p, () => Date.now())
  try {
    const brief = inbox.submit('codex', 'agent brief'); brief.delivery.catch(() => {})
    await brief.decided
    expect(inbox.waiting('codex')[0].redeliverAt).toEqual(expect.any(Number))
  } finally { inbox.dispose() }
})
