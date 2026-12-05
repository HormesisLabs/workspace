import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

// 532 item 7 (ToneHill lead 304f4ffa, 29 Oct): a brief to a Codex still starting failed at 09:53 ("startup banner still
// up", 504); the next message to that pane then waited "for the previous Codex brief to finish" for 4 h: the failed
// brief's claim stayed outstanding, and no turn of its own would ever end it.
afterEach(() => { vi.useRealTimers() })

const notTyped = (message: string) => Object.assign(new Error(message), { neverTyped: true })
function rig(first: () => Promise<any>) {
  const saved = new Map<string, any>()
  const deliver = vi.fn(async (_s: string, text: string) => text === 'Q1' ? first() : { typed: true, submitted: true, method: 'raw' as const })
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, save: async (_id: string, item: any) => { saved.set(item.id, { ...item }) }, remove: async (id: string) => { saved.delete(id) } },
  } as any, () => Date.now())
  return { inbox, deliver, saved }
}

// 722 r2: the refused brief is no longer dropped. It stays first in line and is tried again, so neither it nor the next
// one is lost or parked behind a turn that never started.
it('RED on 326: a brief refused before anything was typed never holds the queue behind a turn that never started', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  let refused = 0
  const r = rig(async () => {
    if (!refused++) throw notTyped('Codex has not finished starting (its startup banner is still up) — input not delivered')
    return { typed: true, submitted: true, method: 'raw' as const }
  })
  try {
    const q1 = r.inbox.submit('codex', 'Q1')
    const q2 = r.inbox.submit('codex', 'Q2')
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(q1.delivery).resolves.toMatchObject({ submitted: true })
    await r.inbox.completeSerialTurn('codex', Date.now() - 100, Date.now())
    await q2.delivery
    expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1', 'Q1', 'Q2'])
    expect([...r.saved.values()].map(i => i.text)).toEqual(['Q2'])
  } finally { r.inbox.dispose() }
})

it('a brief to an agent that is gone fails to its sender, and its journal row goes', async () => {
  const r = rig(async () => { throw Object.assign(notTyped('agent has exited — nothing was typed'), { name: 'AgentExitedError' }) })
  try {
    await expect(r.inbox.submit('codex', 'Q1').delivery).rejects.toThrow(/exited/)
    expect(r.saved.size).toBe(0)
  } finally { r.inbox.dispose() }
})

it('an error that does not prove nothing was typed keeps the fence (never typed over what may be in the composer)', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const r = rig(async () => { throw new Error('the PTY went away mid-write') })
  try {
    await expect(r.inbox.submit('codex', 'Q1').delivery).rejects.toThrow(/mid-write/)
    await r.inbox.submit('codex', 'Q2').decided
    await vi.advanceTimersByTimeAsync(3_000)
    expect(r.deliver.mock.calls.map(c => c[1])).toEqual(['Q1'])
    expect(r.inbox.waiting('codex')[0]?.reason).toBe('waiting for the previous Codex brief to finish')
  } finally { r.inbox.dispose() }
})
