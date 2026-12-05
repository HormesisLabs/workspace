import { describe, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'
import { RETAINED_RECOVERY_MAX_MS, RetainedInbox, type RetainedHostPorts } from './retained-inbox-host'
import type { SavedRetained } from './retained-inbox-state'
import type { AgentInteraction } from '../../shared/agent-interactions'

vi.mock('./agent-interactions', () => ({ interactions: () => ({}) }))
vi.mock('./agent-auto-reply', () => ({ autoReplies: () => undefined }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => null, watchAgentTranscript: async () => null }))
vi.mock('./pty-manager', () => ({ ptyManager: {}, sanitizePasteBody: (s: string) => s }))
vi.mock('./tab-store', () => ({ tabStore: {} }))

// 532 item 4 (ToneHill lead f7f26988): 7 messages parked at a resumed Claude were failed at the 326 install's quit
// (09:42:57Z, "the app quit before this message could be delivered"), and the pane came back under a new session id.

describe('532 item 4 · at quit, a parked message with a receipt is kept by pane, not failed', () => {
  function inbox(retain?: (s: string, item: any) => Promise<boolean>) {
    return new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason: 'resumed, its wake hook has not started', paused: true }), deliver: vi.fn(), ...(retain ? { retain } : {}) } as any)
  }

  it('RED on 326: kept, settled `retained`, its sender\'s receipt not failed', async () => {
    const kept: any[] = []
    const failed = vi.fn(async () => {})
    const box = inbox(async (session, item) => { kept.push({ session, ...item }); return true })
    const h = box.submit('pty-old', 'from the CoS', { interactionId: 'i-1', source: 'Chief of Staff', onUndeliverable: failed })
    await h.decided
    await box.failAll('the app quit before this message could be delivered; resend it', 1_000)
    await expect(h.delivery).resolves.toMatchObject({ retained: true, typed: false })
    expect(failed).not.toHaveBeenCalled()
    expect(kept).toEqual([expect.objectContaining({ session: 'pty-old', id: h.itemId, text: 'from the CoS', interactionId: 'i-1', source: 'Chief of Staff' })])
  })

  it('not kept: no receipt, hook-only, a stillWanted message, or the journal refused: those fail as before', async () => {
    const box = inbox(async () => { throw new Error('disk full') })
    const failed = vi.fn(async () => {})
    const refused = box.submit('p', 'journal fails', { interactionId: 'i-2', onUndeliverable: failed })
    const noReceipt = box.submit('p', 'no receipt', { onUndeliverable: failed })
    const live = box.submit('p', 'tied to this run', { interactionId: 'i-3', stillWanted: () => true, onUndeliverable: failed })
    for (const h of [refused, noReceipt, live]) { void h.delivery.catch(() => {}); await h.decided }
    await box.failAll('quit', 1_000)
    expect(failed).toHaveBeenCalledTimes(3)
  })
})

describe('532 item 4 · after the restart, a kept message goes to its pane\'s new session', () => {
  const row = (over: Partial<SavedRetained> = {}): SavedRetained => ({ seq: 1, paneId: 'pane-f7f2', sessionId: 'pty-old', retainedAt: 1, item: { id: 'm1', text: 'hi', createdAt: 1, interactionId: 'i-1' }, ...over })
  const pending = { id: 'i-1', status: 'pending' } as AgentInteraction
  function ports(over: Partial<RetainedHostPorts> = {}, rows = [row()]) {
    let t = 0
    const p = {
      list: vi.fn(async (after: number) => rows.filter(r => r.seq > after)),
      remove: vi.fn(async (id: string) => { const i = rows.findIndex(r => r.item.id === id); if (i >= 0) rows.splice(i, 1) }),
      interaction: vi.fn(async () => pending),
      drop: vi.fn(async () => {}),
      paneSession: vi.fn(() => ({ gone: false, sessionId: 'pty-new' })),
      deliver: vi.fn(() => ({ settled: Promise.resolve('settled' as const) })),
      now: () => t,
      ...over,
    }
    return { p, rows, advance: (ms: number) => { t += ms } }
  }

  it('RED on 326: delivered to the pane\'s CURRENT session id, once, and the row is cleared when it settles', async () => {
    const { p, rows } = ports()
    const host = new RetainedInbox(p)
    await host.recover(); await new Promise(r => setTimeout(r, 0))
    expect(p.deliver).toHaveBeenCalledWith(expect.objectContaining({ item: expect.objectContaining({ id: 'm1' }) }), 'pty-new', pending)
    expect(rows).toEqual([])
    await host.recover()
    expect(p.deliver).toHaveBeenCalledTimes(1)
  })

  it('a pane still restoring waits for a later pass; never delivered twice while one is in flight', async () => {
    let session: string | undefined
    let settle!: (v: 'settled') => void
    const { p, rows } = ports({ paneSession: vi.fn(() => ({ gone: false, sessionId: session })), deliver: vi.fn(() => ({ settled: new Promise<'settled'>(r => { settle = r }) })) })
    const host = new RetainedInbox(p)
    await host.recover()
    expect(p.deliver).not.toHaveBeenCalled()
    session = 'pty-new'
    await host.recover()
    await host.recover()
    expect(p.deliver).toHaveBeenCalledTimes(1)
    settle('settled'); await new Promise(r => setTimeout(r, 0))
    expect(rows).toEqual([])
  })

  it('kept again by another quit before it went: the row stays for the next start', async () => {
    const { p, rows } = ports({ deliver: vi.fn(() => ({ settled: Promise.resolve('retained' as const) })) })
    await new RetainedInbox(p).recover()
    expect(rows).toHaveLength(1)
  })

  it('its pane is gone: dropped with a reason (the store files its sender\'s notice), never silence', async () => {
    const { p, rows } = ports({ paneSession: vi.fn(() => ({ gone: true })) })
    await new RetainedInbox(p).recover()
    expect(p.drop).toHaveBeenCalledWith('i-1', 'dropped: Workspace restarted while it waited, and its pane is gone')
    expect(rows).toEqual([])
  })

  it('its pane never comes back within the bound: dropped with that reason', async () => {
    const { p, rows, advance } = ports({ paneSession: vi.fn(() => ({ gone: false })) })
    const host = new RetainedInbox(p)
    await host.recover()
    expect(p.drop).not.toHaveBeenCalled()
    advance(RETAINED_RECOVERY_MAX_MS)
    await host.recover()
    expect(p.drop).toHaveBeenCalledWith('i-1', expect.stringMatching(/^dropped: .*did not come back within 30 min/))
    expect(rows).toEqual([])
  })

  it('withdrawn or settled meanwhile: cleared, never delivered', async () => {
    const { p, rows } = ports({ interaction: vi.fn(async () => ({ id: 'i-1', status: 'withdrawn' }) as AgentInteraction) })
    await new RetainedInbox(p).recover()
    expect(p.deliver).not.toHaveBeenCalled()
    expect(rows).toEqual([])
  })
})
