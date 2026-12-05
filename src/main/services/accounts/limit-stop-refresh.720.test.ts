/** 720: a move reads a `blocked` pane's transcript itself instead of waiting minutes for Health's sweep. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
const m = vi.hoisted(() => ({
  snap: { state: 'blocked' } as { state: string; capacityStop?: unknown },
  leaf: { paneKind: 'claude', sessionId: 's1', accountMovedAt: 0 } as Record<string, unknown>,
  msg: {} as Record<string, unknown>,
  set: vi.fn(), read: vi.fn(),
}))
vi.mock('../pty-manager', () => ({ ptyManager: { getMoveSnapshot: () => m.snap, setCapacityStop: m.set } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => ({ leaf: m.leaf }) } }))
vi.mock('../agent-last-message', () => ({ readAgentLastMessage: m.read }))
import { refreshLimitStop } from './limit-stop-refresh'

const stop = { kind: 'usage', at: 1_000 }
beforeEach(() => {
  m.snap = { state: 'blocked' }; m.leaf = { paneKind: 'claude', sessionId: 's1', accountMovedAt: 0 }
  m.set.mockReset(); m.read.mockReset(); m.read.mockImplementation(async () => ({ found: true, turnEnded: true, limitStop: stop, ...m.msg })); m.msg = {}
})

describe('720: refreshLimitStop', () => {
  it('hands the stop of a blocked pane to the pty manager', async () => {
    await refreshLimitStop('p1', 's1')
    expect(m.set).toHaveBeenCalledWith('s1', stop)
  })
  it('reads nothing for a pane that is not blocked, or already known stopped', async () => {
    m.snap = { state: 'working' }; await refreshLimitStop('p1', 's1')
    m.snap = { state: 'blocked', capacityStop: stop }; await refreshLimitStop('p1', 's1')
    expect(m.read).not.toHaveBeenCalled()
  })
  it.each([[{ turnEnded: false }], [{ limitStop: undefined }]])('%o is no stop', async (msg) => {
    m.msg = msg; await refreshLimitStop('p1', 's1')
    expect(m.set).not.toHaveBeenCalled()
  })
  it('a stop from before the pane moved here, or a pane restarted during the read, is ignored', async () => {
    m.leaf.accountMovedAt = 2_000; await refreshLimitStop('p1', 's1')
    m.leaf.accountMovedAt = 0
    m.read.mockImplementation(async () => { m.leaf.sessionId = 's2'; return { found: true, turnEnded: true, limitStop: stop } })
    await refreshLimitStop('p1', 's1')
    expect(m.set).not.toHaveBeenCalled()
  })
})
