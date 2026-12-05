import { beforeEach, expect, it, vi } from 'vitest'
const { observe, panes } = vi.hoisted(() => ({ observe: vi.fn(), panes: vi.fn() }))
vi.mock('./index', () => ({ agentActivity: { observeClaudePhase: observe } }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: panes } }))
import { handleAgentCompaction } from './route'
import type { Request, Response } from 'express'
beforeEach(() => { vi.clearAllMocks(); panes.mockReturnValue([{ sessionId: 'pty', kind: 'claude', claudeSessionId: 'native' }]) })
function invoke(body: unknown) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  handleAgentCompaction({ body } as Request, res as unknown as Response)
  return res
}
it('requires exact current Claude pane/session identity before observing phases', () => {
  expect(invoke({ paneId: 'pty', sessionId: 'old-native', event: 'PreCompact' }).status).toHaveBeenCalledWith(409)
  expect(invoke({ paneId: 'other', sessionId: 'native', event: 'PreCompact' }).status).toHaveBeenCalledWith(409)
  expect(observe).not.toHaveBeenCalled()
  invoke({ paneId: 'pty', sessionId: 'native', event: 'PostCompact', compact_summary: 'never consumed' })
  expect(observe).toHaveBeenCalledExactlyOnceWith('native', 'PostCompact')
})
it('rejects arbitrary events and a Codex pane claiming Claude hooks', () => {
  expect(invoke({ paneId: 'pty', sessionId: 'native', event: '50%' }).status).toHaveBeenCalledWith(400)
  panes.mockReturnValue([{ sessionId: 'pty', kind: 'codex', claudeSessionId: 'native' }])
  expect(invoke({ paneId: 'pty', sessionId: 'native', event: 'PreCompact' }).status).toHaveBeenCalledWith(409)
  expect(observe).not.toHaveBeenCalled()
})
