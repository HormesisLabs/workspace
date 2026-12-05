import { expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  now: 10_000_000, items: [] as any[], output: 0,
  finish: vi.fn(async (_id: string, _status: string) => {}),
  mark: vi.fn(async (_id: string, _ack: { state: string }) => {}),
  queueInput: vi.fn((_sessionId: string, _text: string, _meta?: unknown) => ({ itemId: 'i', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true }) })),
  notify: vi.fn(),
}))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [],
  getAssignedClaudeSessionId: () => null,
  agentLivenessFacts: async () => ({ kind: 'claude', startedAt: 0, lastAgentOutputAt: h.output, deferred: false, agentProcessAlive: true }),
  queueInput: h.queueInput,
} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => h.items, finish: h.finish, markAcknowledgement: h.mark }) }))
vi.mock('./toast', () => ({ pushToast: h.notify }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: vi.fn() }))
vi.mock('./agent-runtime-capability', async original => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { agentLivenessHost } from './agent-liveness-wiring'
import { ACK_DEADLINE_MS } from './provider-availability'
it('actual ledger-to-host wiring gives long-parked delivery its full acknowledgement window, and never fails it', async () => {
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => h.now)
  try {
    h.mark.mockImplementation(async (id, ack) => { h.items.find(i => i.id === id).acknowledgement = ack })
    // Paneless sender: recorded in the ledger only. 282: never a founder toast.
    const item = { id: 'parked', at: h.now - 3_600_000, updatedAt: h.now - 3_600_000, kind: 'delegation', status: 'pending', confirmation: 'unconfirmed', source: { sessionId: 'external', title: 'Unidentified caller' }, target: { sessionId: 'worker', title: 'Worker' } }
    h.items = [item]
    const host = agentLivenessHost()
    await host.sweep(); expect(h.mark).not.toHaveBeenCalled()
    item.status = 'delivered'; item.updatedAt = h.now
    await host.sweep(); expect(h.mark).not.toHaveBeenCalled(); expect(h.notify).not.toHaveBeenCalled()
    h.now += ACK_DEADLINE_MS - 1
    await host.sweep(); expect(h.mark).not.toHaveBeenCalled()
    h.now++
    await host.sweep()
    expect(h.mark).toHaveBeenCalledTimes(1)
    expect(h.mark.mock.calls[0][1]).toMatchObject({ state: 'unacknowledged' })
    expect(h.mark.mock.calls[0][1]).toMatchObject({ evidence: expect.stringContaining('told nobody') })
    expect(h.notify).not.toHaveBeenCalled()
    await host.sweep(); expect(h.mark).toHaveBeenCalledTimes(1); expect(h.notify).not.toHaveBeenCalled()
    expect(h.finish).not.toHaveBeenCalled() // delivery status is never rewritten as failed
    h.items = ['transcript', 'hook'].map(confirmation => ({ ...item, id: confirmation, status: 'delivered', confirmation, acknowledgement: undefined }))
    h.items.push({ ...item, id: 'legacy', status: 'delivered', updatedAt: undefined, acknowledgement: undefined })
    await host.sweep(); expect(h.mark).toHaveBeenCalledTimes(1); expect(h.notify).not.toHaveBeenCalled()

    // An AGENT's silent delegation goes to that agent's inbox, never the founder.
    h.items = [{ ...item, id: 'agent-sent', status: 'delivered', updatedAt: h.now - ACK_DEADLINE_MS, acknowledgement: undefined, source: { sessionId: 'lead', title: 'Lead', paneId: 'lead-pane' } }]
    await host.sweep()
    expect(h.queueInput).toHaveBeenCalledTimes(1)
    expect(h.queueInput.mock.calls[0][0]).toBe('lead')
    expect(h.notify).not.toHaveBeenCalled()

    // A WORKING target is acknowledgement: recorded, nobody told.
    h.output = h.now - 60_000
    h.items = [{ ...item, id: 'working', status: 'delivered', updatedAt: h.now - ACK_DEADLINE_MS - 1, acknowledgement: undefined, source: { sessionId: 'lead', title: 'Lead', paneId: 'lead-pane' } }]
    await host.sweep()
    expect(h.mark).toHaveBeenLastCalledWith('working', expect.objectContaining({ state: 'acknowledged' }))
    expect(h.queueInput).toHaveBeenCalledTimes(1)
  } finally { clock.mockRestore() }
})
