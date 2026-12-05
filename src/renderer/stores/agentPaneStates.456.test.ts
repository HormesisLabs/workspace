import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import { __resetAgentPaneStates, useSuspendedSessionIds, useHandoffWaitingPaneIds, subscribeAgentPanes, requestAgentPanesPoll } from './agentPaneStates'

/**
 * 456 s2: `getSuspended` / `getHandoffWaiting` are useSyncExternalStore snapshots, called by every subscriber (one per
 * sidebar row) on every notify and render. They filtered + sorted + joined all pane rows on each call (751 ms of a 6.6 s
 * long-task budget for 60 tab changes on the rig). Now derived once per rows array.
 */

const rows = (n: number, suspended: number[] = []) => Array.from({ length: n }, (_, i) => ({
  sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'P', title: `a${i}`, state: 'idle',
  ...(suspended.includes(i) ? { availability: 'suspended' } : {}),
}))

let reply: unknown[] = []
beforeEach(() => {
  __resetAgentPaneStates()
  reply = rows(200, [3, 9])
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => reply),
    tabs: { onChange: () => () => {} },
  }
})
afterEach(() => cleanup())

describe('456 s2: suspended / hand-off sets are derived once per rows array', () => {
  it('many readers, many reads: rows are scanned once; a new rows array is scanned again', async () => {
    const off = subscribeAgentPanes(() => {})
    try {
      const readers = Array.from({ length: 40 }, () => renderHook(() => useSuspendedSessionIds()))
      await waitFor(() => expect(readers[0].result.current.has('s3')).toBe(true))
      const filter = vi.spyOn(Array.prototype, 'filter')
      for (const r of readers) r.rerender()
      const scans = filter.mock.contexts.filter((c) => Array.isArray(c) && c.length === 200).length
      filter.mockRestore()
      expect(scans).toBe(0)
      // Same Set object for every reader while membership is unchanged.
      expect(new Set(readers.map((r) => r.result.current)).size).toBe(1)
      expect([...readers[0].result.current].sort()).toEqual(['s3', 's9'])
    } finally { off() }
  })

  it('a poll that changes membership gives a new set', async () => {
    const off = subscribeAgentPanes(() => {})
    try {
      const a = renderHook(() => useSuspendedSessionIds())
      const h = renderHook(() => useHandoffWaitingPaneIds())
      requestAgentPanesPoll()
      await waitFor(() => expect(a.result.current.has('s9')).toBe(true))
      reply = rows(200, [4]).map((r, i) => (i === 5 ? { ...r, handoffWait: { since: 1 } } : r))
      requestAgentPanesPoll()
      await waitFor(() => expect([...a.result.current]).toEqual(['s4']))
      await waitFor(() => expect([...h.result.current]).toEqual(['p5']))
    } finally { off() }
  })
})
