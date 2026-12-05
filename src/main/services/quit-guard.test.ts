import { describe, it, expect, vi } from 'vitest'
import { decideTeardown, decideTeardownAsync, teardownNeedsAsking, type BusyAgent } from './quit-guard'

const working = (id: string, name?: string): BusyAgent => ({ sessionId: id, state: 'working', name })
const blocked = (id: string, name?: string): BusyAgent => ({ sessionId: id, state: 'blocked', name })

/**
 * The bug these lock down: cancelling the "agents are still working" dialog
 * appeared to restart the whole workspace. It didn't — closing the window
 * destroyed the renderer BEFORE the guard ran, so cancelling had to build a new
 * window, and a fresh renderer remounts every pane and replays every journal.
 *
 * The guard therefore has to (a) be consultable before the window closes and
 * (b) remember consent, so the same teardown never asks twice.
 */

describe('decideTeardown', () => {
  it('proceeds without a dialog when no agent is busy', () => {
    const ask = vi.fn(() => true)
    expect(decideTeardown({ busy: [], alreadyConfirmed: false, ask })).toEqual({
      proceed: true,
      consentGiven: false,
    })
    expect(ask).not.toHaveBeenCalled() // an idle workspace must close silently
  })

  it('blocks teardown when the user cancels', () => {
    const ask = vi.fn(() => false)
    const busy = [working('s1'), working('s2')]
    expect(decideTeardown({ busy, alreadyConfirmed: false, ask })).toEqual({
      proceed: false,
      consentGiven: false,
    })
    expect(ask).toHaveBeenCalledWith(busy, [])
  })

  it('proceeds and records consent when the user confirms', () => {
    const ask = vi.fn(() => true)
    expect(decideTeardown({ busy: [working('s1')], alreadyConfirmed: false, ask })).toEqual({
      proceed: true,
      consentGiven: true,
    })
  })

  // The double-prompt this prevents: close → "quit anyway" → window-all-closed
  // → app.quit() → before-quit would otherwise ask a second time.
  it('never asks twice once consent is recorded', () => {
    const ask = vi.fn(() => true)
    expect(decideTeardown({ busy: [working('s1')], alreadyConfirmed: true, ask })).toEqual({
      proceed: true,
      consentGiven: false,
    })
    expect(ask).not.toHaveBeenCalled()
  })

  it('cancelling leaves no consent behind, so the next attempt asks again', () => {
    const ask = vi.fn(() => false)
    const first = decideTeardown({ busy: [working('s1')], alreadyConfirmed: false, ask })
    expect(first.consentGiven).toBe(false)
    // Second attempt (user tries to quit again) must re-prompt, not silently quit.
    const second = decideTeardown({ busy: [working('s1')], alreadyConfirmed: first.consentGiven, ask })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(second.proceed).toBe(false)
  })
})

// #102 (name the panes; a pane waiting on you is not "working") and the copy itself: quit-guard.243.test.ts.

/**
 * D44: an install restart cut a scheduled graph run mid-node and nothing said
 * so. The guard now counts runs in flight beside the agents (wording and buttons: quit-guard.243.test.ts).
 */
describe('graph runs in the teardown guard (D44)', () => {
  const run = (graph: string, nodes: string[] = ['report']) => ({ runId: `r_${graph}`, graph, nodes, scheduled: false })

  it('asks when only runs are in flight', () => {
    const ask = vi.fn(() => 'cancel' as const)
    const d = decideTeardown({ busy: [], runs: [run('prod-daily-report')], alreadyConfirmed: false, ask })
    expect(d).toEqual({ proceed: false, consentGiven: false })
    expect(ask).toHaveBeenCalledWith([], [run('prod-daily-report')])
  })

  it('"wait" defers: no consent, no proceed, wait flagged', () => {
    const d = decideTeardown({ busy: [working('s1')], runs: [], alreadyConfirmed: false, ask: () => 'wait' })
    expect(d).toEqual({ proceed: false, consentGiven: false, wait: true })
  })

  it("'proceed' and true both mean quit anyway; a prior confirmation skips the runs question too", () => {
    expect(decideTeardown({ busy: [], runs: [run('x')], alreadyConfirmed: false, ask: () => 'proceed' })).toEqual({ proceed: true, consentGiven: true })
    const ask = vi.fn(() => true)
    expect(decideTeardown({ busy: [], runs: [run('x')], alreadyConfirmed: true, ask })).toEqual({ proceed: true, consentGiven: false })
    expect(ask).not.toHaveBeenCalled()
  })

})

// 232 (QA-14): the synchronous modal held the main thread — and the single-instance lock — so a relaunch while it was
// open (nobody at it after a SIGTERM) hung invisibly after "Logger ready". The question is now asked asynchronously.
describe('decideTeardownAsync (232)', () => {
  it('asks through an async question and maps the answer exactly like the modal did', async () => {
    const busy = [working('a', 'Mila E.')]
    await expect(decideTeardownAsync({ busy, alreadyConfirmed: false, ask: async () => 'proceed' })).resolves.toEqual({ proceed: true, consentGiven: true })
    await expect(decideTeardownAsync({ busy, alreadyConfirmed: false, ask: async () => 'cancel' })).resolves.toEqual({ proceed: false, consentGiven: false })
    await expect(decideTeardownAsync({ busy, runs: [{ runId: 'r', graph: 'g', nodes: ['n'], scheduled: false }], alreadyConfirmed: false, ask: async () => 'wait' })).resolves.toEqual({ proceed: false, consentGiven: false, wait: true })
  })

  it('does not ask when nothing is busy or the human already said "quit anyway"', async () => {
    const ask = vi.fn(async () => 'cancel' as const)
    await expect(decideTeardownAsync({ busy: [], alreadyConfirmed: false, ask })).resolves.toEqual({ proceed: true, consentGiven: false })
    await expect(decideTeardownAsync({ busy: [blocked('b')], alreadyConfirmed: true, ask })).resolves.toEqual({ proceed: true, consentGiven: false })
    expect(ask).not.toHaveBeenCalled()
  })

  it('teardownNeedsAsking is the one rule both decisions (and the window-close guard) read', () => {
    expect(teardownNeedsAsking({ busy: [working('a')], alreadyConfirmed: false })).toBe(true)
    expect(teardownNeedsAsking({ busy: [], runs: [{ runId: 'r', graph: 'g', nodes: ['n'], scheduled: false }], alreadyConfirmed: false })).toBe(true)
    expect(teardownNeedsAsking({ busy: [], alreadyConfirmed: false })).toBe(false)
    expect(teardownNeedsAsking({ busy: [working('a')], alreadyConfirmed: true })).toBe(false)
  })
})
