import { expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'

it('holds the second Codex brief until the first brief turn completes, including Deliver now', async () => {
  let now = 150
  const saved = new Map<string, any>()
  const deliver = vi.fn(async (_session: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, save: async (_id: string, item: any) => { saved.set(item.id, item) }, remove: async (id: string) => { saved.delete(id) } },
  } as any, () => now)
  try {
    const first = inbox.submit('codex', 'Q1'); await first.delivery
    const second = inbox.submit('codex', 'Q2'); await second.decided
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(inbox.waiting('codex')[0]).toMatchObject({ paused: true, reason: 'waiting for the previous Codex brief to finish' })
    inbox.deliverNow('codex'); await Promise.resolve()
    expect(deliver).toHaveBeenCalledTimes(1)
    // Completion of T1 (already busy before Q1 was typed) is not Q1's completed turn.
    await (inbox as any).completeSerialTurn?.('codex', 100, 180)
    expect(deliver).toHaveBeenCalledTimes(1)
    now = 260
    await (inbox as any).completeSerialTurn?.('codex', 201, 250)
    await second.delivery
    expect(deliver.mock.calls.map(c => c[1])).toEqual(['Q1', 'Q2'])
  } finally { inbox.dispose() }
})

it('persists a held Codex brief through quit without claiming it failed or typing it', async () => {
  const saved = new Map<string, any>(), failed = vi.fn(async () => {})
  const deliver = vi.fn(async (_session: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const port: any = { exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, save: async (_id: string, item: any) => { saved.set(item.id, { ...item }) }, remove: async (id: string) => { saved.delete(id) } } }
  const inbox = new DraftInbox(port, () => 150)
  try {
    await inbox.submit('codex', 'Q1').delivery
    await inbox.submit('codex', 'Q2', { onUndeliverable: failed }).decided
    await inbox.failAll('quit')
    expect(failed).not.toHaveBeenCalled()
    expect([...saved.values()].map(i => i.text)).toEqual(['Q1', 'Q2'])
    expect(saved.size).toBe(2)
    const restarted = new DraftInbox(port, () => 260)
    try {
      for (const row of saved.values()) (restarted as any).restoreSerial?.('codex', row)
      expect(deliver).toHaveBeenCalledTimes(1)
      await (restarted as any).completeSerialTurn?.('codex', 201, 250)
      for (let i = 0; i < 20; i++) await Promise.resolve()
      expect(deliver.mock.calls.map(c => c[1])).toEqual(['Q1', 'Q2'])
    } finally { restarted.dispose() }
  } finally { inbox.dispose() }
})

it('startup recovery precedes new submissions and restores older held briefs ahead of them', async () => {
  let ready!: () => void
  const recovery = new Promise<void>(resolve => { ready = resolve })
  const deliver = vi.fn(async (_session: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  const inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver,
    serial: { enabled: () => true, ready: () => recovery, save: async () => {}, remove: async () => {} },
  }, () => 300)
  try {
    const fresh = inbox.submit('codex', 'new arriving brief')
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(deliver).not.toHaveBeenCalled()
    const old = inbox.restoreSerial('codex', { id: 'old', createdAt: 100, text: 'older held brief' })!
    ready(); for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(deliver.mock.calls.map(c => c[1])).toEqual(['older held brief'])
    await old.delivery
    await inbox.completeSerialTurn('codex', 301, 350); await fresh.delivery
    expect(deliver.mock.calls.map(c => c[1])).toEqual(['older held brief', 'new arriving brief'])
  } finally { inbox.dispose() }
})
