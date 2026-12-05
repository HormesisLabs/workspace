import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TabChange } from './terminalStore'
import { useTerminalStore } from './terminalStore'
import { useDomainStore } from './domainStore'
import { useNavigationHistory } from './navigationHistory'
import { makeLeaf } from '../utils/splitTree'
import { createTabChangeQueue, RECONCILE_TIMEOUT_MS } from './tab-change-queue'

// 508 (498 review follow-up): a reconcile whose getMany never settles must not hold every later tab update.
beforeEach(() => {
  vi.useFakeTimers()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.push(fn); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('__frames', frames)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const frames = () => (globalThis as unknown as { __frames: FrameRequestCallback[] }).__frames
const flushFrame = () => frames().shift()!(0)

it('abandons a reconcile that never settles and retries its changes with the newer ones', async () => {
  const signals: AbortSignal[] = []
  const reconcile = vi.fn((_changes: TabChange[], signal: AbortSignal) => { signals.push(signal); return new Promise<void>(() => {}) })
  const queue = createTabChangeQueue(reconcile)
  queue.enqueue([{ id: 'a', kind: 'added' }])
  flushFrame()
  expect(reconcile).toHaveBeenCalledTimes(1)
  queue.enqueue([{ id: 'b', kind: 'updated' }])
  expect(frames()).toHaveLength(0) // held while the first is in flight
  await vi.advanceTimersByTimeAsync(RECONCILE_TIMEOUT_MS + 1000)
  expect(frames()).toHaveLength(1) // the hung run no longer holds the queue
  flushFrame()
  expect(reconcile).toHaveBeenCalledTimes(2)
  expect(reconcile.mock.calls[1][0]).toEqual([{ id: 'a', kind: 'added' }, { id: 'b', kind: 'updated' }])
  expect(signals.map(s => s?.aborted)).toEqual([true, false])
  queue.dispose()
})

it('does not time out a reconcile that settles in time', async () => {
  let finish!: () => void
  const reconcile = vi.fn((_changes: TabChange[], _signal: AbortSignal) => new Promise<void>(resolve => { finish = resolve }))
  const queue = createTabChangeQueue(reconcile)
  queue.enqueue([{ id: 'a', kind: 'updated' }])
  flushFrame()
  await vi.advanceTimersByTimeAsync(RECONCILE_TIMEOUT_MS - 1)
  finish()
  await vi.advanceTimersByTimeAsync(RECONCILE_TIMEOUT_MS * 2)
  expect(reconcile).toHaveBeenCalledTimes(1)
  expect(reconcile.mock.calls[0][1]?.aborted).toBe(false)
  expect(console.warn).not.toHaveBeenCalled()
  queue.dispose()
})

it('an abandoned reconcile that answers late publishes nothing and forgets nothing', async () => {
  const leaf = (id: string) => ({ id, domainId: null, cwd: '/synthetic', title: id, tree: makeLeaf(`pane-${id}`, `pty-${id}`), activePaneId: `pane-${id}` })
  useTerminalStore.setState({ tabs: { a: leaf('a') }, tabsByDomain: { __global__: ['a'] }, activeTabByDomain: { __global__: 'a' } })
  useDomainStore.setState({ domains: [], unknownDomainIds: new Set() })
  let answer!: (rows: Record<string, unknown>) => void
  window.workspace = { tabs: { getMany: () => new Promise(resolve => { answer = resolve }) } } as unknown as typeof window.workspace
  const forget = vi.spyOn(useNavigationHistory.getState(), 'forgetTab')
  const notify = vi.fn(), unsubscribe = useTerminalStore.subscribe(notify)
  try {
    const controller = new AbortController()
    const run = useTerminalStore.getState().reconcileTabs([{ id: 'a', kind: 'updated' }, { id: 'b', kind: 'added' }], controller.signal)
    controller.abort()
    answer({ a: null, b: leaf('b') })
    await run
    expect(notify).not.toHaveBeenCalled()
    expect(forget).not.toHaveBeenCalled()
    expect(Object.keys(useTerminalStore.getState().tabs)).toEqual(['a'])
  } finally { unsubscribe() }
})
