/** 580: Home's ledger read: the time window, plus the receipts behind every live wait, so a request still waited on keeps a real
 *  wire (with its records) after it leaves the window. A wait main has dropped brings nothing back. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentInteraction } from '../../shared/agent-interactions'
import { WIRE_QUIET_MS } from '../../shared/wire-quiet'
import { __resetHandoffWaits, handoffWaitsFor, homeReceipts } from './handoff-waits-host'

const NOW = 1_800_000_000_000
const H = 3_600_000
const rec = (id: string, at: number, over: Partial<AgentInteraction> = {}) => ({ id, at, updatedAt: at, kind: 'delegation', status: 'delivered', text: 'x', truncated: false, source: { paneId: 'p', sessionId: 'ps', title: 'P' }, target: { paneId: 'x', sessionId: 'xs', title: 'X' }, ...over }) as AgentInteraction
const panes = [{ paneId: 'p', sessionId: 'ps', state: 'idle', name: 'P', lastAgentOutputAt: 0 }, { paneId: 'x', sessionId: 'xs', state: 'working', name: 'X', lastAgentOutputAt: 0 }]
const ledger = (rows: AgentInteraction[]) => ({ recent: vi.fn(async () => rows.filter(r => r.at >= NOW - WIRE_QUIET_MS)), get: vi.fn(async (id: string) => rows.find(r => r.id === id)) })

afterEach(() => __resetHandoffWaits())

describe('homeReceipts', () => {
  it('reads the quiet window from the store', async () => {
    const s = ledger([])
    await homeReceipts(s, NOW)
    expect(s.recent).toHaveBeenCalledWith(NOW - WIRE_QUIET_MS)
  })
  it('adds the receipt behind a live wait that is older than the window', async () => {
    const old = rec('old', NOW - 5 * H), fresh = rec('fresh', NOW - 1000, { kind: 'message' })
    await handoffWaitsFor(panes, NOW, (async () => ({ records: [old], completeFrom: 0 })) as never)
    expect((await homeReceipts(ledger([old, fresh]), NOW)).map(r => r.id)).toEqual(['old', 'fresh'])
  })
  it('does not fetch a receipt already in the window, and brings nothing back with no wait', async () => {
    const inWindow = rec('in', NOW - 1000), old = rec('old', NOW - 5 * H)
    await handoffWaitsFor(panes, NOW, (async () => ({ records: [inWindow], completeFrom: 0 })) as never)
    const s = ledger([inWindow, old])
    expect((await homeReceipts(s, NOW)).map(r => r.id)).toEqual(['in'])
    expect(s.get).not.toHaveBeenCalled()
  })
  it('a receipt that no longer exists is skipped, never a hole in the list', async () => {
    await handoffWaitsFor(panes, NOW, (async () => ({ records: [rec('gone', NOW - 5 * H)], completeFrom: 0 })) as never)
    expect(await homeReceipts(ledger([]), NOW)).toEqual([])
  })
})
